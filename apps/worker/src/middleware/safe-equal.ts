/**
 * Compare two secrets without short-circuiting on the first differing
 * character, so response time does not reveal how much of a guessed token
 * was correct. Workers have no sync `timingSafeEqual` without `nodejs_compat`,
 * so this folds every UTF-16 code unit into one accumulator.
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}
