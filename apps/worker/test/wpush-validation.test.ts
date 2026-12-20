import { afterEach, describe, expect, it, vi } from 'vitest';
import { webhookChannelConfigSchema } from '@uptimer/db';

import { decryptTelegramBotToken } from '../src/notify/telegram-token';
import { sendWpush } from '../src/notify/wpush';
import { decryptWpushApiKey, encryptWpushApiKey } from '../src/notify/wpush-token';
import {
  wpushChannelCreateInputSchema,
  wpushChannelPatchInputSchema,
} from '../src/schemas/notification-channels';

const key = 'fixture-key-103';
const ref = 'UPTIMER_WPUSH_API_KEY_OPS';
const config = { preset: 'wpush' as const, channel: 'wechat', api_key_secret_ref: ref };
const message = { vars: {}, message: 'hello', defaultMessage: 'test' };
const send = () => sendWpush({ [ref]: key }, config, message, 'test.ping');

describe('WPush validation and credential handling', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('preserves existing Telegram ciphertext and separates the provider contexts', async () => {
    // Generated using the pre-refactor Telegram implementation with synthetic inputs.
    const v1 = 'v1:xTxESOpC6Dv24oyM:dS8lwXPVbHCaRsLhaQ3kV+nClF2AyGsIO4I=';
    await expect(decryptTelegramBotToken('fixture', v1)).resolves.toBe('test-token');
    await expect(decryptWpushApiKey('fixture', v1)).rejects.toThrow();
    const encrypted = await encryptWpushApiKey('fixture', key);
    await expect(decryptTelegramBotToken('fixture', encrypted)).rejects.toThrow();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const result = await sendWpush(
      { ADMIN_TOKEN: 'rotated' },
      { preset: 'wpush', channel: 'wechat', api_key_encrypted: encrypted },
      message,
      'test.ping',
    );
    expect(result.status).toBe('failed');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects unrelated bindings in create, edit, storage and dispatch', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const name of [
      'ADMIN_TOKEN',
      'UPTIMER_TELEGRAM_BOT_TOKEN',
      'UPTIMER_WPUSH_API_KEYX',
      'UPTIMER_WPUSH_API_KEY_',
      'constructor',
    ]) {
      const input = { ...config, api_key_secret_ref: name };
      for (const schema of [
        wpushChannelCreateInputSchema,
        wpushChannelPatchInputSchema,
        webhookChannelConfigSchema,
      ]) {
        expect(schema.safeParse(input).success).toBe(false);
      }
      expect((await sendWpush({ [name]: key }, input, message, 'test.ping')).status).toBe('failed');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not keep credentials echoed by a provider or a network exception', async () => {
    const echoed = 'invalid ' + key;
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ code: 501, success: true, message: echoed }))
      .mockResolvedValueOnce(Response.json({ code: 0, success: false, message: echoed }))
      .mockResolvedValueOnce(new Response(echoed, { status: 401 }))
      .mockResolvedValueOnce(new Response(echoed))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, message: 'x'.repeat(17000) })))
      .mockRejectedValueOnce(new Error(echoed))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ code: 0 }));
    vi.stubGlobal('fetch', fetch);
    for (let i = 0; i < 7; i++) {
      const result = await send();
      expect(result.status).toBe('failed');
      expect(result.error).not.toContain(key);
    }
    expect((await send()).status).toBe('success');
  });

  it('aborts slow requests', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url, init) =>
          new Promise((_, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ),
    );
    const result = await sendWpush(
      { [ref]: key },
      { ...config, timeout_ms: 5 },
      message,
      'test.ping',
    );
    expect(result.error).toBe('Timeout after 5ms');
  });

  it('fuzzes 4096 combinations of input sources, options and monitor IDs', () => {
    let seed = 103;
    const rand = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
    for (let i = 0; i < 4096; i++) {
      const direct = !!rand(2),
        secret = !!rand(2),
        validScope = !!rand(2),
        validChannel = !!rand(2);
      const input = {
        preset: 'wpush',
        ...(direct ? { api_key: key } : {}),
        ...(secret ? { api_key_secret_ref: ref } : {}),
        channel: validChannel ? 'wechat, app' : 'wechat,,app',
        monitor_ids: [validScope ? rand(200) + 1 : -rand(100)],
        option: 'ops' + rand(10000),
      };
      const created = wpushChannelCreateInputSchema.safeParse(input);
      expect(created.success).toBe(validScope && validChannel && direct !== secret);
      expect(wpushChannelPatchInputSchema.safeParse(input).success).toBe(
        validScope && validChannel && !(direct && secret),
      );
      if (created.success) expect(created.data.channel).toBe('wechat,app');
    }
  });
});
