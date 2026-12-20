import { decryptChannelSecret, encryptChannelSecret } from './channel-secret';

export const encryptWpushApiKey = (adminToken: string, secret: string) =>
  encryptChannelSecret('wpush', adminToken, secret);

export const decryptWpushApiKey = (adminToken: string, encrypted: string) =>
  decryptChannelSecret('wpush', adminToken, encrypted);
