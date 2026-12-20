const CIPHER_PREFIX = 'v1';
const contexts = {
  telegram: 'uptimer.telegram.bot-token.v1',
  wpush: 'uptimer.wpush.api-key.v1',
} as const;

type Provider = keyof typeof contexts;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveKey(provider: Provider, adminToken: string): Promise<CryptoKey> {
  const token = adminToken.trim();
  if (!token) {
    throw new Error('ADMIN_TOKEN is required for channel secret encryption');
  }

  const enc = new TextEncoder();
  const material = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(`${contexts[provider]}:${token}`),
  );
  return crypto.subtle.importKey('raw', material, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function encryptChannelSecret(
  provider: Provider,
  adminToken: string,
  secret: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(provider, adminToken);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(secret),
  );

  return `${CIPHER_PREFIX}:${toBase64(iv)}:${toBase64(new Uint8Array(ciphertext))}`;
}

export async function decryptChannelSecret(
  provider: Provider,
  adminToken: string,
  encrypted: string,
): Promise<string> {
  const [version, ivBase64, ciphertextBase64, extra] = encrypted.split(':');
  if (extra !== undefined || version !== CIPHER_PREFIX || !ivBase64 || !ciphertextBase64) {
    throw new Error('Invalid channel secret ciphertext');
  }

  const key = await deriveKey(provider, adminToken);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(ivBase64) },
    key,
    fromBase64(ciphertextBase64),
  );

  return new TextDecoder().decode(plaintext);
}
