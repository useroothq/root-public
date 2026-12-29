import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { encrypt, decrypt } from '../dist/utils/encryption.js';

const TEST_KEY = 'a'.repeat(64);

function withKey(key, fn) {
  const prev = process.env.ENCRYPTION_KEY;
  if (key === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = key;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = prev;
  }
}

test('encrypt fails CLOSED when ENCRYPTION_KEY is missing', () => {
  withKey(undefined, () => {
    assert.throws(() => encrypt('ya29.secret-token'), /ENCRYPTION_KEY is not configured/);
    assert.equal(encrypt(null), null);
    assert.equal(encrypt(undefined), null);
  });
});

test('encrypt uses authenticated AES-256-GCM (iv:data:tag) and round-trips via decrypt', () => {
  withKey(TEST_KEY, () => {
    const plain = 'ya29.refresh-token-with-unicode-äöü';
    const enc = encrypt(plain);
    assert.ok(typeof enc === 'string');
    const parts = enc.split(':');
    assert.equal(parts.length, 3);
    assert.match(parts[0], /^[0-9a-f]{32}$/);
    assert.match(parts[2], /^[0-9a-f]{32}$/);
    assert.notEqual(enc, plain);
    assert.equal(decrypt(enc), plain);

    // Tampered auth tag must not decrypt to plaintext
    const tampered = `${parts[0]}:${parts[1]}:${parts[2].slice(0, -1)}${parts[2].endsWith('0') ? '1' : '0'}`;
    assert.equal(decrypt(tampered), tampered);
  });
});

test('decrypt still reads legacy AES-256-CBC and worker 12-byte-IV GCM formats', () => {
  withKey(TEST_KEY, () => {
    const keyBuf = Buffer.from(TEST_KEY, 'hex');

    // Legacy CBC: iv(16B):data
    const cbcIv = crypto.randomBytes(16);
    const cbcCipher = crypto.createCipheriv('aes-256-cbc', keyBuf, cbcIv);
    const cbcValue = `${cbcIv.toString('hex')}:${cbcCipher.update('legacy-cbc-secret', 'utf8', 'hex')}${cbcCipher.final('hex')}`;
    assert.equal(decrypt(cbcValue), 'legacy-cbc-secret');

    // Worker GCM: iv(12B):tag(16B):data
    const gcmIv = crypto.randomBytes(12);
    const gcmCipher = crypto.createCipheriv('aes-256-gcm', keyBuf, gcmIv);
    const gcmData = Buffer.concat([gcmCipher.update('worker-gcm-secret', 'utf8'), gcmCipher.final()]).toString('hex');
    const gcmValue = `${gcmIv.toString('hex')}:${gcmCipher.getAuthTag().toString('hex')}:${gcmData}`;
    assert.equal(decrypt(gcmValue), 'worker-gcm-secret');

    // Plain values pass through unchanged
    assert.equal(decrypt('https://example.com'), 'https://example.com');
    assert.equal(decrypt('2026-12-29T10:00:00.000Z'), '2026-12-29T10:00:00.000Z');
  });
});

test('encrypt throws a clear hex error when ENCRYPTION_KEY is not valid hex (GET-1997)', () => {
  withKey('not-a-hex-passphrase-at-all!!', () => {
    assert.throws(() => encrypt('secret-token'), /ENCRYPTION_KEY must be a 64-character hex string/);
  });
});
