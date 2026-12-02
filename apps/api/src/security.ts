import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const digest = scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${digest}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(password, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createToken(prefix: string): string {
  return `${prefix}_${randomBytes(24).toString('base64url')}`;
}

function accountApiKeyEncryptionKey(): Buffer {
  const configured = process.env.ACCOUNT_API_KEY_ENCRYPTION_KEY ?? process.env.WEBHOOK_ENCRYPTION_KEY;
  if (process.env.NODE_ENV === 'production' && !configured) {
    throw new Error('生产环境必须设置 ACCOUNT_API_KEY_ENCRYPTION_KEY 或 WEBHOOK_ENCRYPTION_KEY');
  }
  return createHash('sha256').update(configured ?? 'local-development-account-api-key').digest();
}

export function encryptAccountApiKey(apiKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', accountApiKeyEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptAccountApiKey(value: string): string {
  const [ivValue, tagValue, encryptedValue] = value.split('.');
  if (!ivValue || !tagValue || !encryptedValue) throw new Error('AI API Key 加密数据格式无效');
  const decipher = createDecipheriv('aes-256-gcm', accountApiKeyEncryptionKey(), Buffer.from(ivValue, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagValue, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encryptedValue, 'base64url')), decipher.final()]).toString('utf8');
}
