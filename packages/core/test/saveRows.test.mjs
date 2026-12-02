// Save rows (GET-1372): a workflow step that saves a list of rows into a named workspace table,
// making the table and its missing fields when absent, and skipping rows already there.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/saveRows.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerStepHandler, runStepsForTest as runSteps } from '../dist/services/automationRun.mjs';
import {
  saveRowsTable, parseRows, rowFields, rowName, rowValues, rowIdentity, dedupeRows, singular, slugKey, runSaveRowsStep, ensureRowsTable,
} from '../dist/services/saveRows.mjs';

function fakeDb(tables = {}) {
  const inserted = [];
  const updated = [];
  const db = {
    inserted, updated, tables,
    from(table) {
      let row = null;
      const filters = [];
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)));
      const q = {
        select: () => q, order: () => q, limit: () => q, is: () => q,
        eq: (k, v) => { filters.push(r => r[k] === v); return q; },
        in: (k, vs) => { filters.push(r => vs.includes(r[k])); return q; },
        update: (p) => { updated.push({ table, patch: p }); return q; },
        insert: (r) => { row = r; inserted.push({ table, row: r }); (tables[table] ??= []).push(...(Array.isArray(r) ? r : [r])); return q; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (ok) => Promise.resolve({ data: row ? null : rows(), error: null }).then(ok),
      };
      return q;
    },
  };
  return db;
}

// ── The table ───────────────────────────────────────────────────────────────

test('table: the plural name people see, a singular label, a key from it; built-ins refused', () => {
  const t = saveRowsTable({ table: 'Target accounts', fields: [{ label: 'Fit score', type: 'number' }, { key: 'name', label: 'Name' }, { label: 'Stage', type: 'select', options: ['New', 'New', 'Won'] }] });
  assert.deepEqual(t.table.key, 'target_account');
  assert.equal(t.table.label, 'Target account');
  assert.equal(t.table.plural, 'Target accounts');
  assert.deepEqual(t.fields, [{ key: 'fit_score', label: 'Fit score', type: 'number' }, { key: 'stage', label: 'Stage', type: 'select', options: ['New', 'Won'] }]);
  assert.equal(saveRowsTable({ table: 'Leads', key: 'my_leads' }).table.key, 'my_leads');
  assert.equal(saveRowsTable({ table: 'Leads', key: 'Bad Key!' }).table.key, 'bad_key');
  assert.equal(saveRowsTable({}).error, 'save_rows_no_table');
  assert.equal(saveRowsTable({ table: 'Companies' }).error, 'save_rows_reserved_table');
  assert.equal(singular('Opportunities'), 'Opportunity');
  assert.equal(singular('Matches'), 'Match');
  assert.equal(singular('Press'), 'Press');
  assert.equal(slugKey('2024 budget'), 'budget_2024');
});

// ── Reading the rows ────────────────────────────────────────────────────────

test('rows: a JSON list in an AI answer, fenced or in prose, or an object holding one', () => {
  assert.deepEqual(parseRows('```json\n[{"name":"Harborline","url":"harborline.example"}]\n```').rows, [{ name: 'Harborline', url: 'harborline.example' }]);
  assert.deepEqual(parseRows('Here are the accounts:\n[{"name":"A"},{"name":"B"}]\nThat is all.').rows.map(r => r.name), ['A', 'B']);
  assert.deepEqual(parseRows('{"rows":[{"name":"A"}]}').rows, [{ name: 'A' }]);
  assert.deepEqual(parseRows({ accounts: [{ name: 'A' }] }).rows, [{ name: 'A' }]);
  assert.deepEqual(parseRows(['Acme', '', 7, null]).rows, [{ name: 'Acme' }, { name: '7' }]);
  assert.deepEqual(parseRows('').rows, []);
  assert.equal(parseRows('no list here at all').error, 'save_rows_unreadable');
  assert.equal(parseRows(Array.from({ length: 500 }, (_, i) => ({ name: `R${i}` }))).rows.length, 200);
});

test('fields: declared first, the rest typed from their values; name is the record name', () => {
  const rows = [
    { name: 'Harborline', website: 'https://harborline.example', employees: 120, hiring: true, notes: 'Uses HubSpot', 'Fit score': 8 },
    { name: 'Northwind', website: 'northwind.example', employees: 40, hiring: false, tags: ['saas', 'eu'] },
  ];
  const f = rowFields(rows, [{ key: 'fit', label: 'Fit score', type: 'number' }]);
  assert.deepEqual(f.map(x => [x.key, x.type]), [['fit', 'number'], ['website', 'url'], ['employees', 'number'], ['hiring', 'boolean'], ['notes', 'text'], ['tags', 'text']]);
  // A declared field is matched by its label too, and a list is saved as text.
  assert.deepEqual(rowValues(rows[0], f).find(v => v.field === 'fit'), { field: 'fit', value: 8 });
  assert.deepEqual(rowValues(rows[1], f).find(v => v.field === 'tags'), { field: 'tags', value: 'saas, eu' });
  assert.equal(rowValues(rows[0], f).some(v => v.field === 'name'), false);
  assert.equal(rowName({ title: 'A post', url: 'x.example' }), 'A post');
  assert.equal(rowName({ url: 'https://x.example/a' }), 'https://x.example/a');
});

test('dedupe: on the url when there is one, else the name; across the list and the table', () => {
  assert.deepEqual(rowIdentity({ name: 'X', url: 'HTTPS://www.Harborline.example/' }), { kind: 'url', value: 'harborline.example' });
  assert.deepEqual(rowIdentity({ name: '  Acme  Corp ' }), { kind: 'name', value: 'acme corp' });
  assert.equal(rowIdentity({ employees: 3 }), null);
  const rows = [
    { name: 'Harborline', url: 'https://harborline.example' },
    { name: 'Harborline again', url: 'http://www.harborline.example/' },   // same url
    { name: 'Acme' },
    { name: 'ACME' },                                                    // same name
    { name: 'Northwind', url: 'northwind.example' },                     // in the table already
    { name: 'Globex' },                                                  // in the table already, by name
    { name: 'Initech', url: 'initech.example' },
  ];
  const { fresh, skipped } = dedupeRows(rows, { urls: new Set(['northwind.example']), names: new Set(['globex']) });
  assert.deepEqual(fresh.map(r => r.name), ['Harborline', 'Acme', 'Initech']);
  assert.equal(skipped, 4);
});

// ── The step ────────────────────────────────────────────────────────────────

test('step: makes the table and its fields, saves the new rows leniently, skips the ones already there', async () => {
  const db = fakeDb({
    entities: [{ id: 'e0', workspace_id: 'ws1', type: 'record', object: 'target_account', status: 'active' }],
    claims: [{ entity_id: 'e0', workspace_id: 'ws1', property: 'field.website', value: { value: 'https://northwind.example' } }],
  });
  const writes = [];
  const write = async (a) => { writes.push(a); return { ok: true, id: `rec-${writes.length}`, name: a.name }; };
  const answer = '[{"name":"Harborline","website":"harborline.example","employees":120},{"name":"Northwind","website":"northwind.example"},{"name":"Initech"}]';
  const r = await runSaveRowsStep({ id: 'save', type: 'save_rows', config: { table: 'Target accounts', rows: '{{steps.find.output}}' } }, {
    supabase: db, workspaceId: 'ws1', automation: { id: 'wf1', name: 'Monday targets' }, ctx: { runId: 'run1' }, hold: false, write,
    fill: async (t) => t.replace('{{steps.find.output}}', answer),
  });
  assert.equal(r.stop, undefined, r.stop);
  const obj = db.inserted.find(i => i.table === 'object_definitions').row;
  assert.deepEqual([obj.key, obj.label, obj.plural], ['target_account', 'Target account', 'Target accounts']);
  const fields = db.inserted.find(i => i.table === 'field_definitions').row;
  assert.deepEqual(fields.map(f => [f.key, f.type, f.filled_by]), [['website', 'url', 'person'], ['employees', 'number', 'person']]);
  assert.deepEqual(writes.map(w => w.name), ['Harborline', 'Initech']);
  assert.equal(writes[0].object, 'target_account');
  assert.equal(writes[0].lenient, true);
  assert.deepEqual(writes[0].values, [{ field: 'website', value: 'harborline.example' }, { field: 'employees', value: 120 }]);
  assert.equal(writes[0].source.routineId, 'wf1');
  assert.equal(r.vars['steps.save.count'], '2');
  assert.equal(r.vars['steps.save.table'], 'Target accounts');
  assert.equal(r.detail, 'Saved 2 rows to Target accounts, 1 already there');
  assert.deepEqual(r.extra, { table: 'target_account', table_label: 'Target accounts', count: 2, record_ids: ['rec-1', 'rec-2'] });
});

test('step: a test WRITES its rows, marked as a test; previewRows only says what it would; unreadable rows stop it', async () => {
  // Since GET-1530 a test saves what it found, so the person opens the Play to rows they can see and
  // judge, not an empty table. Each write is marked a test, so it wakes no other Play.
  const writes = [];
  const r = await runSaveRowsStep({ id: 's', type: 'save_rows', config: { table: 'Leads' } }, {
    supabase: fakeDb({}), workspaceId: 'ws1', ctx: { test: true }, hold: false, write: async (a) => { writes.push(a); return { ok: true, id: `rec-${writes.length}` }; },
    fallback: 'Leads:\n[{"name":"A"},{"name":"B"},{"name":"a"}]',
  });
  assert.equal(r.held, undefined);
  assert.deepEqual(writes.map(w => w.name), ['A', 'B'], 'a and A are one row');
  assert.ok(writes.every(w => w.source.test === true), 'every test write is marked');
  // A held run (the agent's test) is a test too.
  const heldWrites = [];
  await runSaveRowsStep({ type: 'save_rows', config: { table: 'Leads', rows: [{ name: 'C' }] } }, { supabase: fakeDb({}), workspaceId: 'ws1', ctx: {}, hold: true, write: async (a) => { heldWrites.push(a); return { ok: true, id: 'x' }; } });
  assert.equal(heldWrites[0].source.test, true);
  // A real run is not marked.
  const realWrites = [];
  await runSaveRowsStep({ type: 'save_rows', config: { table: 'Leads', rows: [{ name: 'D' }] } }, { supabase: fakeDb({}), workspaceId: 'ws1', ctx: {}, hold: false, write: async (a) => { realWrites.push(a); return { ok: true, id: 'y' }; } });
  assert.equal(realWrites[0].source.test, undefined);
  // previewRows keeps the say-only behaviour for a caller that asks for it.
  const db = fakeDb({});
  const preview = [];
  const p = await runSaveRowsStep({ id: 's', type: 'save_rows', config: { table: 'Leads' } }, {
    supabase: db, workspaceId: 'ws1', ctx: { test: true, previewRows: true }, hold: false, write: async (a) => { preview.push(a); return { ok: true }; },
    fallback: 'Leads:\n[{"name":"A"},{"name":"B"},{"name":"a"}]',
  });
  assert.equal(p.held, true);
  assert.equal(p.detail, 'Would save 2 rows to Leads, 1 already there');
  assert.equal(preview.length, 0);
  assert.equal(db.inserted.length, 0);
  const bad = await runSaveRowsStep({ type: 'save_rows', config: { table: 'Leads', rows: 'sorry, nothing' } }, { supabase: db, workspaceId: 'ws1', write: async () => ({ ok: true }) });
  assert.equal(bad.stop, 'save_rows_unreadable');
  const none = await runSaveRowsStep({ type: 'save_rows', config: { table: 'Leads', rows: [{ name: 'A' }] } }, { supabase: db, workspaceId: 'ws1', write: async () => ({ ok: false, reason: 'x' }) });
  assert.equal(none.stop, 'save_rows_none_saved');
});

test('ensure: an archived table comes back, and only missing fields are added', async () => {
  const db = fakeDb({
    object_definitions: [{ workspace_id: 'ws1', key: 'lead', archived_at: '2026-11-01' }],
    field_definitions: [{ workspace_id: 'ws1', object: 'lead', key: 'url', position: 4 }],
  });
  await ensureRowsTable(db, 'ws1', saveRowsTable({ table: 'Leads' }).table, [{ key: 'url', label: 'Url', type: 'url' }, { key: 'score', label: 'Score', type: 'number' }]);
  assert.equal(db.inserted.some(i => i.table === 'object_definitions'), false);
  assert.deepEqual(db.updated.find(u => u.table === 'object_definitions').patch, { archived_at: null });
  const added = db.inserted.find(i => i.table === 'field_definitions').row;
  assert.deepEqual(added.map(f => [f.key, f.position]), [['score', 5]]);
});

test('engine: save_rows runs in a flow, logs where the rows went, and leaves its vars for the next step', async () => {
  const writes = [];
  registerStepHandler('record_write', async (a) => { writes.push(a); return { ok: true, id: `rec-${writes.length}`, name: a.name }; });
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const steps = [
    { id: 'save', type: 'save_rows', config: { table: 'Target accounts', rows: [{ name: 'Harborline', url: 'harborline.example' }, { name: 'Acme' }] } },
    { id: 'tell', type: 'slack', config: { channel: '#gtm', text: 'Saved {{steps.save.count}} to {{steps.save.table}}' } },
  ];
  const out = await runSteps({ id: 'wf1', name: 'Targets', steps }, null, { stage: 'clock', ctx: { supabase: fakeDb({}), workspaceId: 'ws1', runId: 'r1', writeAllInLoop: true } });
  assert.equal(writes.length, 2);
  assert.deepEqual(posted, ['Saved 2 to Target accounts']);
  const line = out.log.find(x => x.type === 'save_rows');
  assert.equal(line.status, 'ok');
  assert.equal(line.name, 'Save rows');
  assert.equal(line.table, 'target_account');
  assert.equal(line.count, 2);
  assert.deepEqual(line.record_ids, ['rec-1', 'rec-2']);
  assert.match(out.delivered, /rows_saved:2 rows to Target accounts/);

  // Held (the agent's test): the rows ARE written (GET-1530), each marked a test.
  writes.length = 0;
  const held = await runSteps({ id: 'wf1', name: 'Targets', steps: steps.slice(0, 1) }, null, { stage: 'clock', ctx: { supabase: fakeDb({}), workspaceId: 'ws1', runId: 'r2', holdSends: true, writeAllInLoop: true } });
  assert.equal(writes.length, 2);
  assert.ok(writes.every(w => w.source.test === true));
  const h = held.log.find(x => x.type === 'save_rows');
  assert.equal(h.status, 'ok');
  assert.equal(h.count, 2);
});

// The real recipe's shape, through the engine (GET-1529). The bug lived here: every lead recipe ends
// in data steps and a bare save, and the save only ever looked at an AI step's answer, so it saved
// nothing. A test that hand-filled `rows` could never see it.
async function withExa(results, fn) {
  const prevFetch = globalThis.fetch, prevKey = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = 'e';
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ results }) });
  try { return await fn(); } finally { globalThis.fetch = prevFetch; if (prevKey === undefined) delete process.env.EXA_API_KEY; else process.env.EXA_API_KEY = prevKey; }
}
const FOUND = [{ title: 'Harborline', url: 'https://harborline.example' }, { title: 'Fernpoint', url: 'https://fernpoint.example' }];
const RECIPE = [{ id: 'companies', type: 'find_companies', config: { query: 'fleet software', max: 5 } }, { id: 'save', type: 'save_rows', config: { table: 'ICP buyers' } }];

test('engine (GET-1529): data steps then a bare save saves the rows they found', async () => {
  const writes = [];
  registerStepHandler('record_write', async (a) => { writes.push(a); return { ok: true, id: `rec-${writes.length}`, name: a.name }; });
  const out = await withExa(FOUND, () => runSteps({ id: 'wf1', name: 'Buyers', steps: RECIPE }, null, { stage: 'clock', ctx: { supabase: fakeDb({}), workspaceId: 'ws1', runId: 'r1', writeAllInLoop: true } }));
  assert.deepEqual(writes.map(w => w.name), ['Harborline', 'Fernpoint']);
  const line = out.log.find(x => x.type === 'save_rows');
  assert.equal(line.status, 'ok');
  assert.equal(line.count, 2);
  assert.notEqual(line.detail, 'No rows to save');
});

test('engine (GET-1530): the agent\'s test of that recipe saves its rows too, marked a test', async () => {
  const writes = [];
  registerStepHandler('record_write', async (a) => { writes.push(a); return { ok: true, id: `rec-${writes.length}`, name: a.name }; });
  await withExa(FOUND, () => runSteps({ id: 'wf1', name: 'Buyers', steps: RECIPE }, null, { stage: 'clock', ctx: { supabase: fakeDb({}), workspaceId: 'ws1', runId: 'r2', test: true, holdSends: true, writeAllInLoop: true } }));
  assert.deepEqual(writes.map(w => w.name), ['Harborline', 'Fernpoint']);
  assert.ok(writes.every(w => w.source.test === true), 'so they wake no other Play');
});

test('engine (GET-1530): a living table in a test writes, marked a test, without throwing', async () => {
  // upsertRows is its own function; it must read the hold from rc, not a name it doesn't have.
  const writes = [];
  registerStepHandler('record_write', async (a) => { writes.push(a); return { ok: true, id: `rec-${writes.length}`, name: a.name }; });
  const steps = [{ id: 'save', type: 'save_rows', config: { table: 'Win/loss', upsert_on: 'deal_id', rows: [{ name: 'Harborline renewal', deal_id: 'd1', outcome: 'lost' }] } }];
  const out = await runSteps({ id: 'wf1', name: 'WL', steps }, null, { stage: 'clock', ctx: { supabase: fakeDb({}), workspaceId: 'ws1', runId: 'r3', holdSends: true, writeAllInLoop: true } });
  const line = out.log.find(x => x.type === 'save_rows');
  assert.notEqual(line.status, 'failed', JSON.stringify(line));
  assert.ok(writes.length >= 1);
  assert.ok(writes.every(w => w.source.test === true));
});
