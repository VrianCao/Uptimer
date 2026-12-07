import { describe, expect, it, vi } from 'vitest';

import { hasValidAdminTokenRequest } from '../src/middleware/auth';
import { timingSafeStringEqual } from '../src/middleware/safe-equal';

vi.mock('../src/middleware/safe-equal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/middleware/safe-equal')>();
  return { ...actual, timingSafeStringEqual: vi.fn(actual.timingSafeStringEqual) };
});

describe('timingSafeStringEqual', () => {
  it('accepts equal strings', () => {
    expect(timingSafeStringEqual('secret-token', 'secret-token')).toBe(true);
    expect(timingSafeStringEqual('', '')).toBe(true);
  });

  it('rejects differing strings of any length', () => {
    expect(timingSafeStringEqual('secret-token', 'secret-tokeN')).toBe(false);
    expect(timingSafeStringEqual('secret-token', 'secret')).toBe(false);
    expect(timingSafeStringEqual('secret', 'secret-token')).toBe(false);
    expect(timingSafeStringEqual('secret\0', 'secret')).toBe(false);
  });
});

describe('hasValidAdminTokenRequest', () => {
  const req = (authorization: string | undefined) => ({
    header: (name: string) => (name.toLowerCase() === 'authorization' ? authorization : undefined),
  });

  it('accepts the exact bearer token and rejects near misses', () => {
    const env = { ADMIN_TOKEN: 'secret-token' };
    expect(hasValidAdminTokenRequest({ env, req: req('Bearer secret-token') })).toBe(true);
    expect(hasValidAdminTokenRequest({ env, req: req('Bearer secret-tokeN') })).toBe(false);
    expect(hasValidAdminTokenRequest({ env, req: req('Bearer secret') })).toBe(false);
    expect(hasValidAdminTokenRequest({ env, req: req(undefined) })).toBe(false);
    expect(hasValidAdminTokenRequest({ env: { ADMIN_TOKEN: '' }, req: req('Bearer ') })).toBe(
      false,
    );
  });

  it('compares the presented token through timingSafeStringEqual, not ===', () => {
    vi.mocked(timingSafeStringEqual).mockClear();
    hasValidAdminTokenRequest({
      env: { ADMIN_TOKEN: 'secret-token' },
      req: req('Bearer guess'),
    });
    expect(timingSafeStringEqual).toHaveBeenCalledWith('guess', 'secret-token');
  });
});
