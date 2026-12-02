// Workspace branding (GET-1231): only an owner or admin can change it, and the server validates
// every field (hex, enums, image URL/size) whatever the app sent.
//
// Run: cd apps/api && node --test tests/workspaceBranding.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startFakePostgrest, serveApp } from './fakePostgrest.mjs';
import { validateBranding, brandingUnavailable, MAX_IMAGE_CHARS } from '../src/lib/branding.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
let tables;
const fresh = () => ({
  workspaces: [{ id: WS, name: 'Harborline', branding: {} }, { id: OTHER, name: 'Fernpoint', branding: {} }],
  workspace_members: [
    { workspace_id: WS, user_id: 'owner-1', role: 'owner' },
    { workspace_id: WS, user_id: 'admin-1', role: 'admin' },
    { workspace_id: WS, user_id: 'member-1', role: 'member' },
    { workspace_id: WS, user_id: 'viewer-1', role: 'viewer' },
    { workspace_id: WS, user_id: 'founder-1', role: 'founder' },
    { workspace_id: OTHER, user_id: 'admin-2', role: 'admin' },
  ],
});

let pgrest, server;
before(async () => {
  tables = fresh();
  pgrest = await startFakePostgrest(() => tables);
  const { brandingHandler } = await import('../src/lib/branding.mjs');
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  // Stand-in for verifySupabaseAuth + ensureUserAndTeam: the caller's internal user id.
  app.put('/api/workspaces/:workspaceId/branding', brandingHandler({ resolveUserId: async (req) => req.get('x-user') }));
  server = await serveApp(app);
});
after(async () => { await server?.close(); await pgrest?.close(); });

const put = (user, body, ws = WS) => fetch(`${server.url}/api/workspaces/${ws}/branding`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-user': user }, body: JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

const GOOD = { accent: '#2563EB', sidebar: 'tinted', corners: 'round', font: 'manrope', browser_tab: true,
  logo_light: 'https://cdn.harborline.example/logo.svg', icon: 'data:image/png;base64,iVBORw0KGgo=' };

test('an admin can save, and the saved value is the cleaned one', async () => {
  tables = fresh();
  const r = await put('admin-1', { branding: GOOD });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.branding, { ...GOOD, accent: '#2563eb' });
  assert.deepEqual(tables.workspaces[0].branding, r.body.branding);
  assert.deepEqual(tables.workspaces[1].branding, {}, 'another workspace is untouched');
});

test('an owner can save; null resets to Root', async () => {
  tables = fresh();
  assert.equal((await put('owner-1', { branding: GOOD })).status, 200);
  const r = await put('owner-1', { branding: null });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.branding, {});
  assert.deepEqual(tables.workspaces[0].branding, {});
});

test('a member or viewer gets 403 and nothing is written', async () => {
  for (const who of ['member-1', 'viewer-1']) {
    tables = fresh();
    const r = await put(who, { branding: GOOD });
    assert.equal(r.status, 403, who);
    assert.equal(r.body.error, 'insufficient_permissions', who);
    assert.deepEqual(tables.workspaces[0].branding, {}, who);
  }
});

test('an admin of another workspace gets 403, a bad id 400', async () => {
  tables = fresh();
  assert.equal((await put('admin-2', { branding: GOOD })).status, 403);
  assert.equal((await put('admin-1', { branding: GOOD }, 'not-a-uuid')).status, 400);
});

test('bad input gets 400 with the field, and nothing is written', async () => {
  const bad = [
    [{ accent: 'red' }, 'accent'],
    [{ accent: '#ff5e00;}body{display:none' }, 'accent'],
    [{ sidebar: 'neon' }, 'sidebar'],
    [{ corners: 'pill' }, 'corners'],
    [{ font: 'Comic Sans' }, 'font'],
    [{ browser_tab: 'yes' }, 'browser_tab'],
    [{ logo_light: 'http://insecure.example/logo.png' }, 'logo_light'],
    [{ logo_dark: 'javascript:alert(1)' }, 'logo_dark'],
    [{ icon: 'data:text/html;base64,PHNjcmlwdD4=' }, 'icon'],
    [{ icon: 'data:image/png;base64,' + 'A'.repeat(MAX_IMAGE_CHARS) }, 'icon'],
    [{ logo_light: 'https://x.example/' + 'a'.repeat(2100) }, 'logo_light'],
    [{ surprise: 1 }, 'surprise'],
  ];
  for (const [branding, field] of bad) {
    tables = fresh();
    const r = await put('admin-1', { branding });
    assert.equal(r.status, 400, JSON.stringify(branding).slice(0, 80));
    assert.equal(r.body.error, 'invalid_branding');
    assert.equal(r.body.field, field);
    assert.deepEqual(tables.workspaces[0].branding, {});
  }
  tables = fresh();
  assert.equal((await put('admin-1', { branding: 'blue' })).status, 400);
  assert.equal((await put('admin-1', {})).status, 400);
});

test('validateBranding drops defaults so an unbranded workspace stores {}', () => {
  assert.deepEqual(validateBranding({ sidebar: 'light', corners: 'default', font: 'default', browser_tab: false, accent: null }), { value: {} });
  assert.deepEqual(validateBranding({}), { value: {} });
  assert.deepEqual(validateBranding({ accent: '#ABC' }), { value: { accent: '#aabbcc' } });
});

test('a missing column (migration not applied) is told apart from other errors', () => {
  assert.equal(brandingUnavailable({ code: 'PGRST204' }), true);
  assert.equal(brandingUnavailable({ code: '42703' }), true);
  assert.equal(brandingUnavailable({ code: '23505' }), false);
  assert.equal(brandingUnavailable(null), false);
});

test('"From website" may proxy the site favicon endpoint and nothing else on google.com', async () => {
  const { isSiteLogo } = await import('../src/routes/api/img.mjs');
  assert.equal(isSiteLogo(new URL('https://www.google.com/s2/favicons?domain=harborline.example&sz=128')), true);
  assert.equal(isSiteLogo(new URL('https://www.google.com/search?q=x')), false);
  assert.equal(isSiteLogo(new URL('https://evil.example/s2/favicons')), false);
  assert.equal(isSiteLogo(new URL('https://mail.google.com/s2/favicons')), false);
});

test('a founder counts as an admin, as the Settings page reads it', async () => {
  tables = fresh();
  assert.equal((await put('founder-1', { branding: GOOD })).status, 200);
});

// GET-1232: the auto-branding marks ride in the same jsonb.
test('the auto-branding marks are accepted and kept; junk in them is refused', async () => {
  const at = '2026-11-09T10:00:00.000Z';
  assert.deepEqual(validateBranding({ accent: '#2563eb', auto: true, auto_at: at, auto_seen: true }),
    { value: { accent: '#2563eb', auto: true, auto_at: at, auto_seen: true } });
  // false is the default, so it is dropped like the other defaults.
  assert.deepEqual(validateBranding({ auto: false, auto_seen: false, auto_at: at }), { value: { auto_at: at } });
  for (const [field, v] of [['auto', 'yes'], ['auto_seen', 1], ['auto_at', 'last tuesday'], ['auto_at', 12345], ['auto_at', 'x'.repeat(100)]]) {
    assert.deepEqual(validateBranding({ [field]: v }), { error: 'invalid_branding', field }, `${field}=${v}`);
  }
  tables = fresh();
  const r = await put('admin-1', { branding: { icon: 'https://harborline.example/logo.png', browser_tab: true, auto: true, auto_at: at } });
  assert.equal(r.status, 200);
  assert.deepEqual(tables.workspaces[0].branding, { icon: 'https://harborline.example/logo.png', browser_tab: true, auto: true, auto_at: at });
});
