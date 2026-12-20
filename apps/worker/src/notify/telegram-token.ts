import { decryptChannelSecret, encryptChannelSecret } from './channel-secret';

export const encryptTelegramBotToken = (adminToken: string, secret: string) =>
  encryptChannelSecret('telegram', adminToken, secret);

export const decryptTelegramBotToken = (adminToken: string, encrypted: string) =>
  decryptChannelSecret('telegram', adminToken, encrypted);
