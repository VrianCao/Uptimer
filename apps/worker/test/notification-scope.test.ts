import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { webhookChannelConfigSchema, notificationMonitorIdsSchema } from '@uptimer/db';

import type { Env } from '../src/env';
import { handleError } from '../src/middleware/errors';
import { channelFilter } from '../src/notify/scope';
import { dispatchWebhookToChannels } from '../src/notify/webhook';
import { adminRoutes } from '../src/routes/admin';
import { createNotifyContext } from '../src/scheduler/notifications';
import { createSqliteD1 } from './helpers/sqlite-d1';

const custom = { preset: 'custom', url: 'https://example.com/notify' };
const telegram = { preset: 'telegram', bot_token_secret_ref: 'TEST_BOT', chat_id: '1' };

const wpush = { preset: 'wpush', api_key_secret_ref: 'UPTIMER_WPUSH_API_KEY' };
const presets = [custom, telegram, wpush];

describe('notification audience', () => {
  it.each(presets)('retains and explicitly clears $preset scopes across edits', async (preset) => {
    const { db, sqlite } = createSqliteD1();
    try {
      sqlite.exec(
        "INSERT INTO monitors(id,name,type,target) VALUES(1,'A','http','https://example.com'), (2,'B','http','https://example.org')",
      );
      const env = { DB: db, ADMIN_TOKEN: 'fixture' } as Env;
      const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;
      const app = new Hono<{ Bindings: Env }>().onError(handleError).route('/admin', adminRoutes);
      const save = (method: string, monitor_ids?: number[]) =>
        app.fetch(
          new Request(
            'https://fixture.example/admin/notification-channels' +
              (method === 'PATCH' ? '/1' : ''),
            {
              method,
              headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: 'Test', config_json: { ...preset, monitor_ids } }),
            },
          ),
          env,
          ctx,
        );
      const read = async () => (await createNotifyContext(env, ctx))!.channels[0]!.config;
      expect((await save('POST', [99])).status).toBe(400);
      expect((await save('POST', [1, 1])).status).toBe(201);
      expect((await read()).monitor_ids).toEqual([1]);
      expect((await save('PATCH')).status).toBe(200);
      expect((await read()).monitor_ids).toEqual([1]);
      expect((await save('PATCH', [2])).status).toBe(200);
      expect((await read()).monitor_ids).toEqual([2]);
      sqlite.prepare('DELETE FROM monitors WHERE id=?').run(2);
      expect(channelFilter('monitor.down', { monitor: { id: 1 } })({ config: await read() })).toBe(
        false,
      );
      expect((await save('PATCH', [2])).status).toBe(400);
      expect((await save('PATCH', [])).status).toBe(200);
      expect(channelFilter('monitor.down', { monitor: { id: 1 } })({ config: await read() })).toBe(
        true,
      );
    } finally {
      sqlite.close();
    }
  });

  it('claims a delivery only for matching channels and never twice', async () => {
    const { db, sqlite } = createSqliteD1();
    const send = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', send);
    try {
      const channels = [1, 2].map((id) => ({
        id,
        name: 'Test',
        config: webhookChannelConfigSchema.parse({ ...custom, monitor_ids: [id] }),
      }));
      const dispatch = () =>
        dispatchWebhookToChannels({
          db,
          env: {},
          channels,
          eventType: 'incident.updated',
          eventKey: 'example',
          payload: { incident: { monitor_ids: [2, 3] } },
        });
      await dispatch();
      await dispatch();
      expect(send).toHaveBeenCalledTimes(1);
      expect(sqlite.prepare('SELECT channel_id,status FROM notification_deliveries').all()).toEqual(
        [{ channel_id: 2, status: 'success' }],
      );
    } finally {
      vi.unstubAllGlobals();
      sqlite.close();
    }
  });

  it('rejects malformed scopes, checks event selection and always allows tests', () => {
    for (const invalid of [
      [0],
      [-1],
      [1.5],
      ['1'],
      [Number.MAX_SAFE_INTEGER + 1],
      Array(201).fill(1),
      null,
    ]) {
      expect(notificationMonitorIdsSchema.safeParse(invalid).success).toBe(false);
    }
    const channel = {
      config: webhookChannelConfigSchema.parse({
        ...telegram,
        enabled_events: ['incident.created'],
        monitor_ids: [1],
      }),
    };
    expect(channelFilter('test.ping', null)(channel)).toBe(true);
    expect(channelFilter('monitor.up', { monitor: { id: 1 } })(channel)).toBe(false);
    for (const payload of [
      null,
      { monitor: { id: 1 } },
      { incident: { monitor_ids: [] } },
      { incident: { monitor_ids: [1, '2'] } },
    ]) {
      expect(channelFilter('incident.created', payload)(channel)).toBe(false);
    }
  });

  it('fuzzes 4096 event and channel combinations against set intersection', () => {
    let seed = 102;
    const rand = (limit: number) =>
      ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % limit;
    const events = [
      'monitor.down',
      'monitor.up',
      'incident.created',
      'incident.updated',
      'incident.resolved',
      'maintenance.started',
      'maintenance.ended',
    ];
    const list = () => Array.from({ length: rand(12) }, () => rand(20) + 1);
    for (let i = 0; i < 4096; i++) {
      const scope = list();
      const event = events[rand(events.length)]!;
      const kind = event.split('.')[0]!;
      const ids = kind === 'monitor' ? [rand(20) + 1] : list();
      const payload = { [kind]: kind === 'monitor' ? { id: ids[0] } : { monitor_ids: ids } };
      const config = webhookChannelConfigSchema.parse({
        ...presets[i % presets.length],
        monitor_ids: scope,
      });
      expect(channelFilter(event, payload)({ config })).toBe(
        !scope.length || ids.some((id) => scope.includes(id)),
      );
    }
  });
});
