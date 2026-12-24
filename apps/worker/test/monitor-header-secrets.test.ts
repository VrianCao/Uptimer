import { afterEach, describe, expect, it, vi } from 'vitest';

import { httpHeadersJsonSchema } from '@uptimer/db/json';
import { runHttpCheck, type HttpCheckConfig } from '../src/monitor/http';

const target = 'https://example.com/readiness';
const headerSecrets = {
  targets: JSON.stringify([target]),
  clientId: 'synthetic-id',
  clientSecret: 'synthetic-secret',
};
const config: HttpCheckConfig = {
  url: target,
  timeoutMs: 200,
  method: 'GET',
  headers: {
    'CF-Access-Client-Id': { secret_ref: 'CLOUDFLARE_CLIENT_ID' },
    'CF-Access-Client-Secret': { secret_ref: 'CLOUDFLARE_CLIENT_SECRET' },
  },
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

describe('destination-scoped monitor header secrets', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('stores references as references, not literal values', () => {
    const parsed = httpHeadersJsonSchema.parse(config.headers);
    expect(parsed).toEqual(config.headers);
    expect(JSON.stringify(parsed)).not.toContain('synthetic-secret');
    expect(
      httpHeadersJsonSchema.safeParse({
        'CF-Access-Client-Secret': { secret_ref: 'CLOUDFLARE_CLIENT_SECRET', extra: 'bad' },
      }).success,
    ).toBe(false);
    expect(httpHeadersJsonSchema.parse({ Accept: 'application/json' })).toEqual({
      Accept: 'application/json',
    });
  });

  it('sends only the scoped credentials to the exact destination without following redirects', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe(target);
      expect(init?.method).toBe('GET');
      expect(init?.redirect).toBe('manual');
      expect(init?.cache).toBe('no-store');
      expect(new Headers(init?.headers).get('cf-access-client-id')).toBe('synthetic-id');
      expect(new Headers(init?.headers).get('cf-access-client-secret')).toBe('synthetic-secret');
      return new Response('ok', { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const result = await runHttpCheck(config);
    expect(result.status).toBe('up');
    expect(JSON.stringify(result)).not.toContain('synthetic-secret');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing configuration', { headerSecrets: undefined }],
    ['missing secret', { headerSecrets: { ...headerSecrets, clientSecret: undefined } }],
    ['missing client id', { headerSecrets: { ...headerSecrets, clientId: undefined } }],
    [
      'missing pair',
      { headers: { 'CF-Access-Client-Secret': { secret_ref: 'CLOUDFLARE_CLIENT_SECRET' } } },
    ],
    ['invalid configuration', { headerSecrets: { ...headerSecrets, targets: 'not json' } }],
    [
      'unregistered alias',
      { headers: { 'CF-Access-Client-Secret': { secret_ref: 'ADMIN_TOKEN' } } },
    ],
    ['wrong destination', { url: 'https://example.org/readiness' }],
    ['wrong path', { url: 'https://example.com/another' }],
    ['wrong scheme', { url: 'http://example.com/readiness' }],
    ['wrong header', { headers: { Authorization: { secret_ref: 'CLOUDFLARE_CLIENT_SECRET' } } }],
    ['redirect following', { followRedirects: true }],
    ['mutation method', { method: 'POST' }],
    ['request body', { body: 'payload' }],
    ['routing override', { headers: { ...config.headers, Host: 'example.org' } }],
    ['duplicate casing', { headers: { ...config.headers, 'cf-access-client-id': 'other' } }],
  ] as Array<[string, Partial<HttpCheckConfig>]>)(
    'fails closed: %s',
    async (_description, overrides) => {
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const result = await runHttpCheck({ ...config, ...overrides });
      expect(result.status).toBe('unknown');
      expect(result.error).toBe('Invalid or unavailable monitor header secret configuration');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('does not follow redirect responses even if they point to another origin', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://example.org/other' },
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
