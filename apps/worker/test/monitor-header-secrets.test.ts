import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloudflareAccessAvailable } from '../src/monitor/header-secrets';
import { runHttpCheck, type HttpCheckConfig } from '../src/monitor/http';

// All network requests in this file are mocked; no DNS or live service checks.
const zone = 'synthetic-monitor-fixture.com';
const target = 'https://api.synthetic-monitor-fixture.com/readiness';
const headerSecrets = {
  trustedZone: zone,
  clientId: 'synthetic-id',
  clientSecret: 'synthetic-secret',
};
const config: HttpCheckConfig = {
  url: target,
  timeoutMs: 200,
  method: 'GET',
  authMode: 'cloudflare_access',
  headers: null,
  headerSecrets,
  body: null,
  followRedirects: false,
  expectedStatus: null,
  forbiddenStatus: null,
  responseKeyword: null,
  responseKeywordMode: null,
  responseForbiddenKeyword: null,
  responseForbiddenKeywordMode: null,
};

describe('scope-bound Cloudflare Access monitor authentication', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('reports only capability, requiring both credentials and an approved scope', () => {
    expect(cloudflareAccessAvailable(headerSecrets)).toBe(true);
    expect(cloudflareAccessAvailable({ ...headerSecrets, clientId: undefined })).toBe(false);
    expect(cloudflareAccessAvailable({ ...headerSecrets, clientSecret: undefined })).toBe(false);
    expect(cloudflareAccessAvailable({ ...headerSecrets, trustedZone: undefined })).toBe(false);
  });

  it.each([
    target,
    'https://new.synthetic-monitor-fixture.com/another',
    'https://synthetic-monitor-fixture.com/',
  ])('uses credentials only within the configured scope (%s)', async (url) => {
    const fetchMock = vi.fn(async (actual: string, init?: RequestInit) => {
      expect(actual).toBe(url);
      expect(init?.method).toBe('GET');
      expect(init?.redirect).toBe('manual');
      expect(init?.cache).toBe('no-store');
      expect(new Headers(init?.headers).get('cf-access-client-id')).toBe('synthetic-id');
      expect(new Headers(init?.headers).get('cf-access-client-secret')).toBe('synthetic-secret');
      return new Response('ok', { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const result = await runHttpCheck({ ...config, url });
    expect(result.status).toBe('up');
    expect(JSON.stringify(result)).not.toContain('synthetic-secret');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('supports exact origin scope without granting sibling hosts', async () => {
    const scoped = {
      ...headerSecrets,
      trustedZone: undefined,
      trustedOrigins: JSON.stringify(['https://api.synthetic-monitor-fixture.com']),
    };
    const fetchMock = vi.fn(async () => new Response('ok'));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    expect((await runHttpCheck({ ...config, headerSecrets: scoped })).status).toBe('up');
    expect(
      (
        await runHttpCheck({
          ...config,
          headerSecrets: scoped,
          url: 'https://other.synthetic-monitor-fixture.com/',
        })
      ).status,
    ).toBe('unknown');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing configuration', { headerSecrets: undefined }],
    ['missing secret', { headerSecrets: { ...headerSecrets, clientSecret: undefined } }],
    ['no scope', { headerSecrets: { ...headerSecrets, trustedZone: undefined } }],
    ['public suffix', { headerSecrets: { ...headerSecrets, trustedZone: 'co.uk' } }],
    ['shared suffix', { headerSecrets: { ...headerSecrets, trustedZone: 'github.io' } }],
    [
      'private tenant suffix',
      { headerSecrets: { ...headerSecrets, trustedZone: 'tenant.github.io' } },
    ],
    [
      'wildcard',
      { headerSecrets: { ...headerSecrets, trustedZone: '*.synthetic-monitor-fixture.com' } },
    ],
    [
      'subdomain as zone',
      { headerSecrets: { ...headerSecrets, trustedZone: 'api.synthetic-monitor-fixture.com' } },
    ],
    ['unrelated hostname', { url: 'https://outside.example.org/readiness' }],
    ['suffix-lookalike', { url: 'https://synthetic-monitor-fixture.com.other-site.com/' }],
    ['prefix-lookalike', { url: 'https://notsynthetic-monitor-fixture.com/' }],
    ['non-default port', { url: 'https://api.synthetic-monitor-fixture.com:8443/' }],
    ['userinfo', { url: 'https://user@api.synthetic-monitor-fixture.com/' }],
    ['IP', { url: 'https://8.8.8.8/' }],
    ['wrong scheme', { url: 'http://api.synthetic-monitor-fixture.com/' }],
    ['redirect following', { followRedirects: true }],
    ['mutation method', { method: 'POST' }],
    ['request body', { body: 'payload' }],
    ['routing override', { headers: { Host: 'outside.example.org' } }],
    ['duplicate casing', { headers: { Accept: 'a', accept: 'b' } }],
    ['credential override', { headers: { 'CF-Access-Client-Secret': 'bad' } }],
  ] as Array<[string, Partial<HttpCheckConfig>]>)(
    'fails closed: %s',
    async (_description, overrides) => {
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const result = await runHttpCheck({ ...config, ...overrides });
      expect(result.status).toBe('unknown');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('does not send credentials when authentication is not explicitly selected', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).has('cf-access-client-secret')).toBe(false);
      expect(init?.redirect).toBe('follow');
      return new Response('ok');
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    expect(
      (await runHttpCheck({ ...config, authMode: 'none', followRedirects: true })).status,
    ).toBe('up');
  });

  it('does not follow redirect responses', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://outside.example.org/' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const result = await runHttpCheck({ ...config, expectedStatus: [302] });
    expect(result.httpStatus).toBe(302);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never exposes transport exceptions containing a resolved credential', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn(async () => {
      throw new Error('transport synthetic-secret');
    });
    const pending = runHttpCheck(config);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.error).toBe('Authenticated HTTP request failed');
    expect(JSON.stringify(result)).not.toContain('synthetic-secret');
  });
});
