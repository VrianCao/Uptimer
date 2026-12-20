import { timingSafeEqual } from 'node:crypto';

// Node's Web Crypto lacks the synchronous Workers extension.
if (!('timingSafeEqual' in crypto.subtle)) {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
    configurable: true,
    writable: true,
    value: timingSafeEqual,
  });
}
