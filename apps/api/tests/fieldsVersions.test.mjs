// Data model history through the API (GET-1173): a scaffold, a rename and an archive each leave one
// version; Undo puts the model back, is itself a version, and refuses when the model moved on.
//
// Run: cd apps/api && node --test tests/fieldsVersions.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { fieldsRouter } from '../src/routes/api/fields.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const ADMIN = '33333333-3333-4333-8333-333333333333';

/** Enough of supabase-js for the definition tables and the history: eq, is, order, limit, insert, update. */
function fakeDb({ withVersions = true } = {}) {
  const tables = { object_definitions: [], field_definitions: [], link_definitions: [] };
  if (withVersions) tables.data_model_versions = [];
  let clock = 0;
  const from = (name) => {
    const rows = tables[name];
    if (!rows) {
      const missing = { error: { code: '42P01', message: `relation "${name}" does not exist` }, data: null };
      const q = { select: () => q, eq: () => q, is: () => q, order: () => q, limit: () => q, range: () => q, insert: async () => missing, then: (ok, bad) => Promise.resolve(missing).then(ok, bad) };
      return q;
    }
    const filters = [];
    let patch = null;
    let order = null;
    let limit = Infinity;
    const matching = () => rows.filter(r => filters.every(([k, v]) => (v === null ? r[k] == null : r[k] === v)));
    const q = {
      select: () => q,
      eq: (k, v) => { filters.push([k, v]); return q; },
      is: (k, v) => { filters.push([k, v]); return q; },
      order: (k, { ascending = true } = {}) => { order = [k, ascending]; return q; },
      limit: (n) => { limit = n; return q; },
      update: (set) => { patch = set; return q; },
      insert: async (row) => {
        for (const r of Array.isArray(row) ? row : [row]) rows.push({ created_at: new Date(Date.UTC(2026, 10, 6, 0, 0, clock++)).toISOString(), ...r });
        return { error: null };
      },
      then: (ok, bad) => {
        if (patch) { for (const r of matching()) Object.assign(r, patch); return Promise.resolve({ data: null, error: null }).then(ok, bad); }
        let data = matching();
        if (order) data = [...data].sort((a, b) => (a[order[0]] < b[order[0]] ? -1 : a[order[0]] > b[order[0]] ? 1 : 0) * (order[1] ? 1 : -1));
        return Promise.resolve({ data: data.slice(0, limit).map(r => structuredClone(r)), error: null }).then(ok, bad);
      },
    };
    return q;
  };
  return { tables, db: () => ({ from }) };
}

async function start({ viewerScope = 'admin', withVersions = true, designer = null, credits = true } = {}) {
  const fake = fakeDb({ withVersions });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = WS; req.memberUserId = ADMIN; req.viewerScope = viewerScope; req.keyCapability = 'read_write'; next(); });
  app.use('/v2/fields', fieldsRouter({ db: fake.db, auth: (_q, _s, n) => n(), keyMode: true,
    newObjects: true, sees: async () => true, hiddenOf: async () => new Set(),
    designer, creditGate: async () => (credits ? { ok: true } : { ok: false, status: 402, body: { error: 'out_of_credits' } }) }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/v2/fields`;
  const call = (method, path, body) => fetch(url + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async r => ({ status: r.status, body: await r.json() }));
  return { fake, call, close: () => server.close() };
}

const ROCKETS = {
  note: 'set up rockets with a status',
  objects: [{ label: 'Rocket', plural: 'Rockets', fields: [{ label: 'Status', type: 'select', options: ['Active', 'Retired'] }, { label: 'Reusable', type: 'boolean' }] }],
  links: [{ from: 'rocket', to: 'company', label: 'Manufacturer', inverse_label: 'Rockets' }],
};

test('a scaffold is one version, with the request, the agent and each definition it added', async (t) => {
  const app = await start();
  t.after(app.close);
  assert.equal((await app.call('POST', '/scaffold', ROCKETS)).status, 201);
  const h = await app.call('GET', '/versions');
  assert.equal(h.status, 200);
  assert.equal(h.body.versions.length, 1);
  const v = h.body.versions[0];
  assert.equal(v.via, 'agent');
  assert.equal(v.note, 'set up rockets with a status');
  assert.equal(v.actor_user_id, ADMIN);
  assert.equal(v.summary, 'Added Rockets and link Manufacturer (rocket → company); added Status and Reusable on rocket');
  assert.deepEqual(v.changes.map(c => [c.kind, c.key, c.before]), [
    ['object', 'rocket', null], ['link', 'rocket_manufacturer', null], ['field', 'status', null], ['field', 'reusable', null],
  ]);
  assert.equal(v.undoable, true);
});

test('Undo archives what a scaffold added; Undo of the Undo brings it back', async (t) => {
  const app = await start();
  t.after(app.close);
  await app.call('POST', '/scaffold', ROCKETS);
  const [v] = (await app.call('GET', '/versions')).body.versions;
  const u = await app.call('POST', `/versions/${v.id}/undo`);
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.ok(app.fake.tables.object_definitions.every(o => o.archived_at));
  assert.ok(app.fake.tables.field_definitions.every(f => f.archived_at));
  assert.ok(app.fake.tables.link_definitions.every(l => l.archived_at));
  assert.ok(!(await app.call('GET', '/')).body.object_list.some(o => o.key === 'rocket'));

  const h = (await app.call('GET', '/versions')).body.versions;
  assert.equal(h.length, 2);
  assert.equal(h[0].reverts, v.id);
  assert.equal(h[0].via, 'agent');
  assert.match(h[0].summary, /^Undid: Added Rockets/);
  assert.equal(h[1].undone_by, h[0].id);
  assert.equal(h[1].undoable, false);
  assert.equal((await app.call('POST', `/versions/${v.id}/undo`)).body.error, 'already_undone');

  assert.equal((await app.call('POST', `/versions/${h[0].id}/undo`)).status, 200);
  assert.ok(app.fake.tables.object_definitions.every(o => !o.archived_at));
  assert.ok((await app.call('GET', '/')).body.object_list.some(o => o.key === 'rocket'));
});

test('a rename and an archive from the routes are versions too, and Undo restores the old label', async (t) => {
  const app = await start();
  t.after(app.close);
  await app.call('POST', '/scaffold', ROCKETS);
  assert.equal((await app.call('PATCH', '/rocket/status', { label: 'Stage' })).status, 200);
  assert.equal((await app.call('DELETE', '/rocket/reusable')).status, 200);
  const h = (await app.call('GET', '/versions')).body.versions;
  assert.deepEqual(h.map(v => v.summary), ['Archived Reusable on rocket', 'Changed Stage (label) on rocket', h[2].summary]);
  assert.equal((await app.call('POST', `/versions/${h[1].id}/undo`)).status, 200);
  assert.equal(app.fake.tables.field_definitions.find(f => f.key === 'status').label, 'Status');
  assert.equal((await app.call('POST', `/versions/${h[0].id}/undo`)).status, 200);
  assert.equal(app.fake.tables.field_definitions.find(f => f.key === 'reusable').archived_at, null);
});

test('Undo refuses when a definition changed since, names it, and writes nothing', async (t) => {
  const app = await start();
  t.after(app.close);
  await app.call('POST', '/scaffold', ROCKETS);
  const [scaffold] = (await app.call('GET', '/versions')).body.versions;
  await app.call('PATCH', '/rocket/status', { label: 'Stage' });
  const u = await app.call('POST', `/versions/${scaffold.id}/undo`);
  assert.equal(u.status, 409);
  assert.equal(u.body.error, 'changed_since');
  assert.deepEqual(u.body.conflicts.map(c => [c.key, c.label]), [['status', 'Stage']]);
  assert.ok(app.fake.tables.field_definitions.every(f => !f.archived_at));
  assert.equal((await app.call('GET', '/versions')).body.versions.length, 2);
});

test('a change that changes nothing leaves no version', async (t) => {
  const app = await start();
  t.after(app.close);
  await app.call('POST', '/scaffold', ROCKETS);
  await app.call('POST', '/scaffold', ROCKETS);   // everything exists: skipped
  await app.call('PATCH', '/rocket/status', { label: 'Status' });
  assert.equal((await app.call('GET', '/versions')).body.versions.length, 1);
});

test('only an admin undoes; a member still reads the history', async (t) => {
  const app = await start({ viewerScope: 'member' });
  t.after(app.close);
  assert.equal((await app.call('GET', '/versions')).status, 200);
  assert.equal((await app.call('POST', '/versions/00000000-0000-4000-8000-000000000000/undo')).status, 403);
});

test('before the migration the model still changes, and history says it is not set up', async (t) => {
  const app = await start({ withVersions: false });
  t.after(app.close);
  assert.equal((await app.call('POST', '/scaffold', ROCKETS)).status, 201);
  assert.equal((await app.call('PATCH', '/rocket/status', { label: 'Stage' })).status, 200);
  const h = await app.call('GET', '/versions');
  assert.equal(h.status, 200);
  assert.deepEqual(h.body, { versions: [], set_up: false });
});

// ---- Describe a change in words (GET-1175) ----
const LAUNCH_SITES = JSON.stringify({
  summary: 'Launch sites with a code, linked to rockets',
  objects: [{ label: 'Launch site', plural: 'Launch sites', icon: 'map', fields: [{ label: 'Site code', type: 'text' }, { label: 'Name', type: 'text' }] }],
  fields: [{ object: 'rocket', label: 'Status', type: 'select', options: ['Active'] }],
  links: [{ from: 'Launch site', to: 'rocket', label: 'Rockets', inverse_label: 'Launch site', cardinality: 'many' }],
});

test('propose shows what would change and writes nothing; applying it is one version with the request', async (t) => {
  let seen = null;
  const app = await start({ designer: async ({ system, user }) => { seen = { system, user }; return LAUNCH_SITES; } });
  t.after(app.close);
  await app.call('POST', '/scaffold', ROCKETS);
  const before = structuredClone(app.fake.tables);

  const p = await app.call('POST', '/propose', { prompt: 'track launch sites with a site code' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.match(seen.user, /Rockets \(rocket\): .*Status/);
  assert.match(seen.user, /track launch sites with a site code/);
  assert.equal(p.body.summary, 'Launch sites with a code, linked to rockets');
  assert.deepEqual(p.body.made.objects.map(o => o.key), ['launch_site']);
  assert.deepEqual(p.body.made.fields.map(f => `${f.object}.${f.label}`), ['launch_site.Site code']);
  assert.deepEqual(p.body.made.links.map(l => [l.from_object, l.to_object]), [['launch_site', 'rocket']]);
  assert.deepEqual(p.body.skipped.map(x => x.name).sort(), ['Name', 'Status']);
  assert.deepEqual(app.fake.tables, before, 'a proposal writes nothing');

  const applied = await app.call('POST', '/scaffold', { ...p.body.plan, note: 'track launch sites with a site code' });
  assert.equal(applied.status, 201);
  assert.ok(applied.body.version_id);
  const [v] = (await app.call('GET', '/versions')).body.versions;
  assert.equal(v.id, applied.body.version_id);
  assert.equal(v.note, 'track launch sites with a site code');
});

test('propose passes on a question, refuses an empty request, and stops without credits', async (t) => {
  const app = await start({ designer: async () => '{"question":"Link sites to launches or rockets?"}' });
  t.after(app.close);
  const q = await app.call('POST', '/propose', { prompt: 'sites' });
  assert.equal(q.status, 200);
  assert.deepEqual(q.body, { question: 'Link sites to launches or rockets?' });
  assert.equal((await app.call('POST', '/propose', { prompt: '  ' })).body.error, 'prompt_required');

  const broke = await start({ designer: async () => LAUNCH_SITES, credits: false });
  t.after(broke.close);
  assert.equal((await broke.call('POST', '/propose', { prompt: 'sites' })).status, 402);
});

test('only an admin proposes', async (t) => {
  const app = await start({ viewerScope: 'member', designer: async () => LAUNCH_SITES });
  t.after(app.close);
  assert.equal((await app.call('POST', '/propose', { prompt: 'sites' })).status, 403);
});
