// The app's public address (lib/oauth.mjs appUrl). With APP_URL unset it must follow
// APP_DOMAIN, not fall back to Root Cloud's address: the MCP OAuth consent redirect,
// sign-in links and call-review links are built from it.
//
// Run: cd apps/api && node --test tests/appUrl.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appUrl } from '../src/lib/oauth.mjs';

function withEnv(env, fn) {
  const saved = { APP_URL: process.env.APP_URL, APP_DOMAIN: process.env.APP_DOMAIN };
  for (const k of Object.keys(saved)) delete process.env[k];
  Object.assign(process.env, env);
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

test('APP_URL wins when set (trailing slash trimmed)', () => {
  withEnv({ APP_URL: 'https://app.example.com/', APP_DOMAIN: 'other.example.com' }, () => {
    assert.equal(appUrl(), 'https://app.example.com');
  });
});

test('APP_URL unset: follows APP_DOMAIN', () => {
  withEnv({ APP_DOMAIN: 'app.example.com' }, () => {
    assert.equal(appUrl(), 'https://app.example.com');
  });
});

test('APP_URL empty string counts as unset', () => {
  withEnv({ APP_URL: '', APP_DOMAIN: 'app.example.com' }, () => {
    assert.equal(appUrl(), 'https://app.example.com');
  });
});

test('neither set: the Cloud default', () => {
  withEnv({}, () => {
    assert.equal(appUrl(), 'https://app.useroothq.com');
  });
});
