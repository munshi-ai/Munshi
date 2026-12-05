/**
 * Symmetric AES-256-GCM encryption & masking for user-supplied BYOK API keys.
 * Plaintext keys are never returned to clients or logged.
 */
import crypto from 'node:crypto';
import { getConfiguredEnv } from '../env';

const DEV_FALLBACK_SECRET = 'munshi-dev-secret-change-in-production-32b';

function getEncryptionKey(): Uint8Array {
  const secret =
    getConfiguredEnv('BYOK_ENCRYPTION_SECRET') ||
    getConfiguredEnv('BETTER_AUTH_SECRET') ||
    DEV_FALLBACK_SECRET;
  return new Uint8Array(crypto.createHash('sha256').update(secret).digest());
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export interface EncryptedPayload {
  iv: string;
  tag: string;
  data: string;
}

export function encryptSecret(plaintext: string): EncryptedPayload {
  const key = getEncryptionKey();
  const iv = new Uint8Array(crypto.randomBytes(12));
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let encrypted = cipher.update(plaintext, 'utf8', 'base64');
  encrypted += cipher.final('base64');
  const tag = new Uint8Array(cipher.getAuthTag());
  let tagBin = '';
  for (let i = 0; i < tag.length; i++) tagBin += String.fromCharCode(tag[i]);
  let ivBin = '';
  for (let i = 0; i < iv.length; i++) ivBin += String.fromCharCode(iv[i]);
  return {
    iv: btoa(ivBin),
    tag: btoa(tagBin),
    data: encrypted,
  };
}

export function decryptSecret(payload: EncryptedPayload): string {
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    base64ToBytes(payload.iv),
  );
  decipher.setAuthTag(base64ToBytes(payload.tag));
  let decrypted = decipher.update(payload.data, 'base64', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

export function maskApiKey(key: string | null | undefined): string | null {
  if (!key || !key.trim()) return null;
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}
