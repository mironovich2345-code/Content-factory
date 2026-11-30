import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { CfError } from './errors.js';

/**
 * Шифрование небольших секретов на диске (refresh token на Railway Volume).
 * AES-256-GCM, ключ — 32 байта в base64 из TOKEN_ENCRYPTION_KEY (Railway Variables).
 * Без ключа файл на томе бесполезен: даже при утечке снимка тома токен не раскрывается.
 */

export interface SealedBox {
  v: 1;
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

export function parseKey(keyB64: string | undefined): Buffer {
  if (!keyB64) throw new CfError('TOKEN_ENCRYPTION_KEY не задан', 'NO_ENCRYPTION_KEY');
  const key = Buffer.from(keyB64, 'base64');
  if (key.length !== 32) throw new CfError('TOKEN_ENCRYPTION_KEY должен быть 32 байта в base64 (openssl rand -base64 32)', 'BAD_ENCRYPTION_KEY');
  return key;
}

export function seal(plaintext: string, keyB64: string | undefined): SealedBox {
  const key = parseKey(keyB64);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function open(box: SealedBox, keyB64: string | undefined): string {
  const key = parseKey(keyB64);
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
    d.setAuthTag(Buffer.from(box.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8');
  } catch {
    throw new CfError('не удалось расшифровать файл токена (неверный TOKEN_ENCRYPTION_KEY или файл повреждён)', 'DECRYPT_FAILED');
  }
}

export function isSealedBox(v: unknown): v is SealedBox {
  return typeof v === 'object' && v !== null && (v as SealedBox).alg === 'aes-256-gcm' && (v as SealedBox).v === 1;
}
