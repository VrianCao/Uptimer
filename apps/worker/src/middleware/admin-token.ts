import type { SubtleCrypto as WorkersSubtleCrypto } from '@cloudflare/workers-types';

// Preserve JS string equality exactly, including lone UTF-16 surrogates.
// UTF-8 encoding would replace those with the same replacement character.
function codeUnits(value: string): Uint16Array {
  const units = new Uint16Array(value.length);
  for (let i = 0; i < value.length; i++) units[i] = value.charCodeAt(i);
  return units;
}

export function hasValidAdminBearer(
  authorization: string | null | undefined,
  expected: string | undefined,
): boolean {
  if (!expected || !authorization) return false;
  const presented = /^Bearer\s+(.+)$/i.exec(authorization)?.[1];
  // Workers requires equally sized inputs. Compare their contents in native code.
  if (!presented || presented.length !== expected.length) return false;
  // The WebWorker lib declares only standard Web Crypto methods.
  const subtle = crypto.subtle as SubtleCrypto & Pick<WorkersSubtleCrypto, 'timingSafeEqual'>;
  return subtle.timingSafeEqual(codeUnits(presented), codeUnits(expected));
}
