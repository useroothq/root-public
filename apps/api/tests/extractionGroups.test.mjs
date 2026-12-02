// Settings > Extraction (GET-1147): members read the groups, admins add items to a default or a
// group of their own, and a default can't be changed away or removed.
//
// Run: cd apps/api && node --test tests/extractionGroups.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { extractionRouter, keyFor, callsByGroup } from '../src/routes/api/extraction.mjs';

const WS = 'ws-1';

// extraction_groups rows, narrowed by eq; upsert and update write into them. call_relationships
// reads `verdicts`.
function fakeDb(rows = [], verdicts = []) {
  return () => ({
    from(table) {
      const filters = [];
      const source = () => (table === 'call_relationships' ? verdicts : rows);
      const q = {
        select() { return q; },
        order() { return q; },
        limit() { return q; },
        eq(k, v) { filters.push([k, v]); return q; },
        then(resolve) { resolve({ data: source().filter(r => filters.every(([k, v]) => !(k in r) || r[k] === v)), error: null }); },
        async upsert(row) {
          const at = rows.findIndex(r => r.workspace_id === row.workspace_id && r.key === row.key);
          if (at >= 0) rows[at] = { ...rows[at], ...row }; else rows.push(row);
          return { error: null };
        },
        update(patch) {
          return { eq: (k1, v1) => ({ eq: async (k2, v2) => {
            for (const r of rows) if (r[k1] === v1 && r[k2] === v2) Object.assign(r, patch);
            return { error: null };
          } }) };
        },
      };
      return q;
    },
  });
}

async function startApp({ rows = [], admin = true, verdicts = [] } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.internalUserId = 'u-1'; next(); });
  app.use('/api/extraction', extractionRouter({
    db: fakeDb(rows, verdicts), auth: (_req, _res, next) => next(),
    roles: { member: async () => true, admin: async () => admin },
  }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/extraction`;
  const call = async (method, path, body) => {
    const r = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}workspaceId=${WS}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify({ workspaceId: WS, ...body }) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  return { call, rows, close: () => new Promise((r) => server.close(r)) };
}

test('members read the default groups and the categories a group can file', async () => {
  const app = await startApp({ admin: false });
  try {
    const { status, body } = await app.call('GET', '');
    assert.equal(status, 200);
    assert.deepEqual(body.groups.map(g => g.key), ['prospect', 'customer', 'partner', 'vendor', 'investor', 'network', 'friend', 'candidate', 'other_business', 'teammate']);
    assert.equal(body.is_admin, false);
    assert.ok(body.categories.some(c => c.key === 'buying_signal' && c.label));
  } finally { await app.close(); }
});

test('a member changes nothing', async () => {
  const app = await startApp({ admin: false });
  try {
    assert.equal((await app.call('PUT', '/groups/investor/items', { items: ['Check size'] })).status, 403);
    assert.equal((await app.call('POST', '/groups', { label: 'Press', description: 'Journalists.' })).status, 403);
    assert.equal(app.rows.length, 0);
  } finally { await app.close(); }
});

test('an admin adds items to a default group, and they come back on the read', async () => {
  const app = await startApp();
  try {
    const put = await app.call('PUT', '/groups/investor/items', { items: ["Their fund's check size", ''] });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.items.map(i => i.text), ["Their fund's check size"]);
    const { body } = await app.call('GET', '');
    assert.deepEqual(body.groups.find(g => g.key === 'investor').items.map(i => i.text), ["Their fund's check size"]);
  } finally { await app.close(); }
});

test('an admin adds a group of their own, changes it, then archives it; a default stays', async () => {
  const app = await startApp();
  try {
    const made = await app.call('POST', '/groups', { label: 'Press', description: 'Journalists and podcasts.', categories: ['relationship'], items: ['The story angle'] });
    assert.equal(made.status, 201);
    assert.equal(made.body.key, 'press');
    assert.equal((await app.call('POST', '/groups', { label: 'No description' })).status, 400);
    const changed = await app.call('PUT', '/groups/press', { description: 'Journalists, podcasts and analysts.' });
    assert.equal(changed.body.description, 'Journalists, podcasts and analysts.');
    assert.deepEqual(changed.body.items.map(i => i.text), ['The story angle']);
    assert.equal((await app.call('DELETE', '/groups/press')).status, 200);
    assert.equal((await app.call('GET', '')).body.groups.some(g => g.key === 'press'), false);
    assert.equal((await app.call('DELETE', '/groups/prospect')).status, 400);
    assert.equal((await app.call('PUT', '/groups/prospect', { label: 'x', description: 'y' })).status, 400, 'a default takes switches only');
    assert.equal((await app.call('PUT', '/groups/nope/items', { items: ['x'] })).status, 404);
  } finally { await app.close(); }
});

test("a new group's key never takes a default's or one already used", () => {
  assert.equal(keyFor('Press'), 'press');
  assert.equal(keyFor('Prospect'), 'prospect_2');
  assert.equal(keyFor('Press', new Set(['press'])), 'press_2');
  assert.equal(keyFor('!!'), 'group');
  assert.equal(keyFor('9 Board'), 'board');
});

test('a database error while checking the seat answers 500, never hangs', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.internalUserId = 'u-1'; next(); });
  app.use('/api/extraction', extractionRouter({
    db: fakeDb([]), auth: (_req, _res, next) => next(),
    roles: { member: async () => { throw new Error('db down'); }, admin: async () => true },
  }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/extraction?workspaceId=${WS}`, { signal: AbortSignal.timeout(3000) });
    assert.equal(r.status, 500);
  } finally { await new Promise((r) => server.close(r)); }
});

test("an admin switches a default group and puts it back; a teammate's group can't be switched", async () => {
  const app = await startApp();
  try {
    const off = await app.call('PUT', '/groups/investor', { categories: ['relationship'], insights: false });
    assert.equal(off.status, 200);
    assert.deepEqual(off.body.categories, ['relationship']);
    assert.equal(off.body.insights, false);
    assert.equal(off.body.changed, true);
    const back = await app.call('DELETE', '/groups/investor/changes');
    assert.deepEqual(back.body.categories, ['relationship', 'preference', 'general']);
    assert.equal(back.body.changed, false);
    assert.equal((await app.call('PUT', '/groups/teammate', { insights: true })).status, 400);
    assert.equal((await app.call('DELETE', '/groups/press/changes')).status, 400);
  } finally { await app.close(); }
});

test('each tab shows how many calls the agent placed in it and the latest, with its reason', async () => {
  const verdicts = [
    { workspace_id: WS, group_key: 'investor', title: 'Fund update', occurred_at: '2026-11-02T10:00:00Z', why: 'Quarterly update to our investor.', unsure: false },
    { workspace_id: WS, group_key: 'prospect', title: 'Harborline intro', occurred_at: '2026-11-01T10:00:00Z', why: 'Asked for pricing.', unsure: true },
    { workspace_id: WS, group_key: 'investor', title: null, occurred_at: null, why: null, unsure: false },
  ];
  const app = await startApp({ verdicts });
  try {
    const { body } = await app.call('GET', '');
    const investor = body.groups.find(g => g.key === 'investor');
    assert.equal(investor.calls, 2);
    assert.deepEqual(investor.recent.map(c => c.title), ['Fund update', 'Meeting']);
    assert.equal(body.groups.find(g => g.key === 'prospect').recent[0].unsure, true);
    assert.equal(body.groups.find(g => g.key === 'friend').calls, 0);
  } finally { await app.close(); }
});

test('callsByGroup keeps the five latest per group', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ group_key: 'prospect', title: `Call ${i}` }));
  const g = callsByGroup(rows).get('prospect');
  assert.equal(g.calls, 7);
  assert.equal(g.recent.length, 5);
});
