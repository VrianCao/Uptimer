import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../src/snapshots', () => ({
  refreshPublicHomepageSnapshotIfNeeded: vi.fn().mockResolvedValue(false),
}));
vi.mock('../src/monitor/tcp', () => ({
  runTcpCheck: vi.fn(),
}));

import type { Env } from '../src/env';
import { handleError, handleNotFound } from '../src/middleware/errors';
import { adminRoutes } from '../src/routes/admin';
import { withLegacyWriter } from '../src/legacy-upgrade';
import { createSqliteD1 } from './helpers/sqlite-d1';

function createAdminApp() {
  const app = new Hono<{ Bindings: Env }>();
  app.onError(handleError);
  app.notFound(handleNotFound);
  app.route('/api/v1/admin', adminRoutes);
  return app;
}

function createEnv(guarded = false): Env {
  const { db, sqlite } = createSqliteD1();
  onTestFinished(() => sqlite.close());
  sqlite
    .prepare('INSERT INTO monitors (id, name, type, target) VALUES (?, ?, ?, ?)')
    .run(7, 'TCP Service', 'tcp', 'example.com:443');
  if (guarded) {
    sqlite.exec(`CREATE TRIGGER guard_insert BEFORE INSERT ON monitors
      WHEN (SELECT defer_foreign_keys FROM pragma_defer_foreign_keys) IS NOT 1
      BEGIN SELECT RAISE(ABORT, 'obsolete writer'); END;
      CREATE TRIGGER guard_update BEFORE UPDATE ON monitors
      WHEN (SELECT defer_foreign_keys FROM pragma_defer_foreign_keys) IS NOT 1
      BEGIN SELECT RAISE(ABORT, 'obsolete writer'); END;`);
  }
  return withLegacyWriter({
    DB: db,
    UPTIMER_D1_LEGACY_FENCE: guarded ? '1' : '0',
    ADMIN_TOKEN: 'test-admin-token',
    ADMIN_RATE_LIMIT_MAX: '100',
    ADMIN_RATE_LIMIT_WINDOW_SEC: '60',
  });
}

async function requestAdmin(
  app: ReturnType<typeof createAdminApp>,
  env: Env,
  path: string,
  init: {
    method?: string;
    body?: unknown;
  } = {},
): Promise<Response> {
  const headers = new Headers({
    Authorization: 'Bearer test-admin-token',
  });
  let body: string | undefined;

  if (init.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(init.body);
  }

  return app.fetch(
    new Request(`https://status.example.com${path}`, {
      method: init.method ?? 'GET',
      headers,
      body,
    }),
    env,
    { waitUntil: vi.fn() } as unknown as ExecutionContext,
  );
}

describe('admin monitor response assertion routes', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each([
    { type: 'tcp', target: 'example.com:22' },
    { type: 'http', target: 'https://example.com/health' },
  ])('creates a $type monitor behind the legacy write fence', async ({ type, target }) => {
    const env = createEnv(true);
    const body = {
      name: 'Guarded',
      type,
      target,
      group_name: 'Server',
      show_on_status_page: false,
    };
    const response = await requestAdmin(createAdminApp(), env, '/api/v1/admin/monitors', {
      method: 'POST',
      body,
    });
    expect(response.status).toBe(201);
    const { monitor } = (await response.json()) as { monitor: { id: number } };
    expect(monitor).toMatchObject({ ...body, id: expect.any(Number), is_active: true });
    expect(
      await env.DB.prepare('SELECT name, target, show_on_status_page FROM monitors WHERE id = ?')
        .bind(monitor.id)
        .first(),
    ).toEqual({ name: body.name, target, show_on_status_page: 0 });
  });

  it('updates through the fence without authorizing later raw writes', async () => {
    const env = createEnv(true);
    const response = await requestAdmin(createAdminApp(), env, '/api/v1/admin/monitors/7', {
      method: 'PATCH',
      body: { name: 'Edited', timeout_ms: 5000 },
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      monitor: { id: 7, name: 'Edited', timeout_ms: 5000, target: 'example.com:443' },
    });
    await expect(
      env.DB.prepare('UPDATE monitors SET name = ? WHERE id = ?').bind('obsolete', 7).raw(),
    ).rejects.toThrow('obsolete writer');
    expect(
      await env.DB.prepare('SELECT name FROM monitors WHERE id = ?').bind(7).first('name'),
    ).toBe('Edited');
  });

  it('persists only opt-in auth mode and resolves an authenticated manual check', async () => {
    const app = createAdminApp();
    const env = createEnv();
    const target = 'https://api.synthetic-monitor-fixture.com/readiness';
    env.CLOUDFLARE_ACCESS_TRUSTED_ZONE = 'synthetic-monitor-fixture.com';
    env.CLOUDFLARE_CLIENT_ID = 'synthetic-id';
    env.CLOUDFLARE_CLIENT_SECRET = 'synthetic-secret';
    const response = await requestAdmin(app, env, '/api/v1/admin/monitors', {
      method: 'POST',
      body: {
        name: 'Protected readiness',
        type: 'http',
        target,
        http_auth_mode: 'cloudflare_access',
        follow_redirects: false,
        show_on_status_page: false,
      },
    });
    expect(response.status).toBe(201);
    const payload = (await response.json()) as {
      monitor: { id: number; http_auth_mode: string; http_headers_json: unknown };
    };
    expect(payload.monitor.http_auth_mode).toBe('cloudflare_access');
    expect(payload.monitor.http_headers_json).toBeNull();
    expect(JSON.stringify(payload)).not.toContain('synthetic-secret');
    const id = payload.monitor.id;
    expect(
      await env.DB.prepare('SELECT http_auth_mode,http_headers_json FROM monitors WHERE id=?')
        .bind(id)
        .first(),
    ).toEqual({ http_auth_mode: 'cloudflare_access', http_headers_json: null });
    const listing = await requestAdmin(app, env, '/api/v1/admin/monitors');
    const listed = await listing.json();
    expect(listed).toMatchObject({ cloudflare_access_available: true });
    expect(JSON.stringify(listed)).not.toContain('synthetic-secret');
    expect(
      (
        await requestAdmin(app, env, '/api/v1/admin/monitors/' + id, {
          method: 'PATCH',
          body: { target: 'https://outside.example.org/' },
        })
      ).status,
    ).toBe(400);
    const network = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      expect(new Headers(init?.headers).get('cf-access-client-secret')).toBe('synthetic-secret');
      return new Response('ok');
    });
    globalThis.fetch = network as unknown as typeof fetch;
    const test = await requestAdmin(app, env, '/api/v1/admin/monitors/' + id + '/test', {
      method: 'POST',
    });
    expect(test.status).toBe(200);
    const result = await test.json();
    expect(result).toMatchObject({ result: { status: 'up', http_status: 200 } });
    expect(JSON.stringify(result)).not.toContain('synthetic-secret');
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('persists explicit assertion modes and reuses them for manual monitor tests', async () => {
    vi.useFakeTimers();
    const app = createAdminApp();
    const env = createEnv();

    const createRes = await requestAdmin(app, env, '/api/v1/admin/monitors', {
      method: 'POST',
      body: {
        name: 'Regex API',
        type: 'http',
        target: 'https://example.com/health',
        response_keyword: 'ready:\\d+',
        response_keyword_mode: 'regex',
        response_forbidden_keyword: 'FAIL_[A-Z]+',
        response_forbidden_keyword_mode: 'regex',
      },
    });

    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      monitor: {
        id: number;
        response_keyword_mode: string | null;
        response_forbidden_keyword_mode: string | null;
      };
    };
    expect(created.monitor.response_keyword_mode).toBe('regex');
    expect(created.monitor.response_forbidden_keyword_mode).toBe('regex');

    const createdId = created.monitor.id;

    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('ready:42', { status: 200 }))
      .mockResolvedValueOnce(new Response('ready:42\nFAIL_TOKEN', { status: 200 }))
      .mockResolvedValueOnce(new Response('ready:42\nFAIL_TOKEN', { status: 200 }))
      .mockResolvedValueOnce(new Response('ready:42\nFAIL_TOKEN', { status: 200 }))
      .mockResolvedValueOnce(new Response('starting up', { status: 200 }))
      .mockResolvedValueOnce(new Response('starting up', { status: 200 }))
      .mockResolvedValueOnce(
        new Response('starting up', { status: 200 }),
      ) as unknown as typeof fetch;

    const upRes = await requestAdmin(app, env, `/api/v1/admin/monitors/${createdId}/test`, {
      method: 'POST',
    });
    expect(upRes.status).toBe(200);
    await expect(upRes.json()).resolves.toMatchObject({
      result: {
        status: 'up',
        error: null,
      },
    });

    const forbiddenHitPromise = requestAdmin(app, env, `/api/v1/admin/monitors/${createdId}/test`, {
      method: 'POST',
    });
    await vi.advanceTimersByTimeAsync(1_200);
    const forbiddenHitRes = await forbiddenHitPromise;
    expect(forbiddenHitRes.status).toBe(200);
    await expect(forbiddenHitRes.json()).resolves.toMatchObject({
      result: {
        status: 'down',
        error: 'Forbidden response regex matched',
      },
    });

    const requiredMissPromise = requestAdmin(app, env, `/api/v1/admin/monitors/${createdId}/test`, {
      method: 'POST',
    });
    await vi.advanceTimersByTimeAsync(1_200);
    const requiredMissRes = await requiredMissPromise;
    expect(requiredMissRes.status).toBe(200);
    await expect(requiredMissRes.json()).resolves.toMatchObject({
      result: {
        status: 'down',
        error: 'Required response regex not matched',
      },
    });
  });

  it('persists display URL and disabled redirect following for manual monitor tests', async () => {
    const app = createAdminApp();
    const env = createEnv();

    const createRes = await requestAdmin(app, env, '/api/v1/admin/monitors', {
      method: 'POST',
      body: {
        name: 'Redirect API',
        type: 'http',
        target: 'https://example.com/redirect',
        display_url: '  https://example.com/status  ',
        follow_redirects: false,
        expected_status_json: [302],
      },
    });

    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      monitor: {
        id: number;
        display_url: string | null;
        follow_redirects: boolean;
        expected_status_json: number[] | null;
      };
    };
    expect(created.monitor.display_url).toBe('https://example.com/status');
    expect(created.monitor.follow_redirects).toBe(false);
    expect(created.monitor.expected_status_json).toEqual([302]);

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://example.com/final' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const testRes = await requestAdmin(
      app,
      env,
      `/api/v1/admin/monitors/${created.monitor.id}/test`,
      {
        method: 'POST',
      },
    );

    expect(testRes.status).toBe(200);
    await expect(testRes.json()).resolves.toMatchObject({
      result: {
        status: 'up',
        http_status: 302,
        error: null,
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid regex patterns at API validation time', async () => {
    const app = createAdminApp();
    const env = createEnv();

    const res = await requestAdmin(app, env, '/api/v1/admin/monitors', {
      method: 'POST',
      body: {
        name: 'Bad Regex API',
        type: 'http',
        target: 'https://example.com/health',
        response_keyword: '(',
        response_keyword_mode: 'regex',
      },
    });

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: {
        code: 'INVALID_ARGUMENT',
        message: expect.stringMatching(/invalid regex/i),
      },
    });
  });

  it('rejects new HTTP-only assertion mode fields for tcp monitors on create and patch', async () => {
    const app = createAdminApp();
    const env = createEnv();

    const createRes = await requestAdmin(app, env, '/api/v1/admin/monitors', {
      method: 'POST',
      body: {
        name: 'TCP Create',
        type: 'tcp',
        target: 'example.com:5432',
        response_keyword: 'ready',
        response_keyword_mode: 'regex',
      },
    });
    expect(createRes.status).toBe(400);
    await expect(createRes.json()).resolves.toMatchObject({
      error: {
        code: 'INVALID_ARGUMENT',
        message: expect.stringMatching(/http_\* fields are not allowed for tcp monitors/i),
      },
    });

    const patchRes = await requestAdmin(app, env, '/api/v1/admin/monitors/7', {
      method: 'PATCH',
      body: {
        response_keyword: 'ready',
        response_keyword_mode: 'regex',
      },
    });
    expect(patchRes.status).toBe(400);
    await expect(patchRes.json()).resolves.toMatchObject({
      error: {
        code: 'INVALID_ARGUMENT',
        message: expect.stringMatching(/http_\* fields are not allowed for tcp monitors/i),
      },
    });
  });
});
