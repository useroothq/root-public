// Encrypts and decrypts stored credentials using authenticated AES-256-GCM.
// Also reads legacy AES-256-CBC (iv:data) and worker 12-byte-IV GCM (iv:tag:data) rows.
// Plain strings (instance_url, scope, ISO dates) pass through decrypt() unchanged so callers
// can iterate encrypted_credentials JSON without special-casing each field.

import crypto from 'crypto';

function getPaddedKey(): Buffer | null {
  const raw = process.env.ENCRYPTION_KEY || '';
  if (!raw) return null;
  if (!/^[0-9a-f]+$/i.test(raw)) {
    throw new Error('ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  }
  const buf = Buffer.from(raw.slice(0, 64).padEnd(64, '0'), 'hex');
  if (buf.length !== 32) {
    throw new Error('ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  }
  return buf;
}

function getRawHexKey(): Buffer | null {
  const raw = process.env.ENCRYPTION_KEY || '';
  return raw ? Buffer.from(raw, 'hex') : null;
}

// Encrypts to authenticated AES-256-GCM `iv(16B=32hex):data:tag(16B=32hex)`, matching
// apps/api/src/providers/crypto.mjs so every reader (core, api, worker) can decrypt it.
// Fails CLOSED when ENCRYPTION_KEY is missing so secrets are never stored in plaintext.
export function encrypt(value: string | null | undefined): string | null {
  if (value == null) return null;
  const key = getPaddedKey();
  if (!key) {
    throw new Error('ENCRYPTION_KEY is not configured — refusing to store a credential unencrypted');
  }
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = cipher.update(String(value), 'utf8', 'hex') + cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${enc}:${tag}`;
}

export function decrypt(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return value ?? null;
  const parts = value.split(':');
  const paddedKey = getPaddedKey();
  const rawKey = getRawHexKey();

  // Legacy CBC: iv(16B=32hex):data
  if (parts.length === 2 && /^[0-9a-f]{32}$/i.test(parts[0]) && paddedKey) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-cbc', paddedKey, Buffer.from(parts[0], 'hex'));
      return decipher.update(parts[1], 'hex', 'utf8') + decipher.final('utf8');
    } catch { return value; }
  }

  // Worker GCM: iv(12B=24hex):tag(16B=32hex):data
  if (parts.length === 3 && parts[0].length === 24 && rawKey?.length === 32) {
    try {
      const [ivHex, tagHex, dataHex] = parts;
      const decipher = crypto.createDecipheriv('aes-256-gcm', rawKey, Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      return decipher.update(dataHex, 'hex', 'utf8') + decipher.final('utf8');
    } catch { return value; }
  }

  // API/core GCM: iv(16B=32hex):data:tag(16B=32hex)
  if (parts.length === 3 && /^[0-9a-f]{32}$/i.test(parts[0]) && /^[0-9a-f]{32}$/i.test(parts[2]) && paddedKey) {
    try {
      const [ivHex, dataHex, tagHex] = parts;
      const decipher = crypto.createDecipheriv('aes-256-gcm', paddedKey, Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      return decipher.update(dataHex, 'hex', 'utf8') + decipher.final('utf8');
    } catch { return value; }
  }

  return value;  // not encrypted (plain instance_url, scope, etc.)
}
