import { describe, expect, it, vi } from 'vitest';

import { hasValidAdminBearer } from '../src/middleware/admin-token';

describe('admin bearer comparison', () => {
  it('uses native comparison for both matching and different same-length values', () => {
    const compare = vi.spyOn(crypto.subtle, 'timingSafeEqual');
    try {
      expect(hasValidAdminBearer('bEaReR  a1', 'a1')).toBe(true);
      expect(hasValidAdminBearer('Bearer a2', 'a1')).toBe(false);
      expect(hasValidAdminBearer('Bearer a', 'a1')).toBe(false);
      expect(compare).toHaveBeenCalledTimes(2);
    } finally {
      compare.mockRestore();
    }
  });

  it.each([
    [null, 'ok'],
    [undefined, 'ok'],
    ['Bearer ok', undefined],
    ['Bearer ', ''],
    ['Basic ok', 'ok'],
    ['Bearer ok ', 'ok'],
    ['Bearer \ud800', '\ufffd'],
    ['Bearer a\0', 'a'],
    ['Bearer aa', 'a\0'],
  ])('rejects missing, malformed or distinct input %#', (header, expected) => {
    expect(hasValidAdminBearer(header, expected)).toBe(false);
  });

  it('fuzzes exact comparison over 4096 reproducible synthetic UTF-16 strings', () => {
    let state = 0x113;
    const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
    for (let i = 0; i < 4096; i++) {
      const value = String.fromCharCode(
        ...Array.from({ length: next() % 96 }, () => next() >>> 16),
      );
      const expected = 'x' + value.replace(/[\r\n\u2028\u2029]/g, '.');
      const pos = next() % expected.length;
      const changed =
        expected.slice(0, pos) +
        String.fromCharCode(expected.charCodeAt(pos) ^ 1) +
        expected.slice(pos + 1);
      expect(hasValidAdminBearer('Bearer ' + expected, expected)).toBe(true);
      expect(hasValidAdminBearer('Bearer ' + changed, expected)).toBe(false);
      expect(hasValidAdminBearer('Bearer ' + expected + 'x', expected)).toBe(false);
    }
  });
});
