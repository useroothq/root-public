// Filing a read files a promise our side made as one fact on the account it was made to, with who,
// what and by when, never as a task (GET-1856). An in-memory stand-in for the Supabase client;
// invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileConversation } from '../dist/engineV2/file.mjs';
import { promisesFor } from '../dist/services/promises.mjs';

const WS = 'ws-1';
const FERNPOINT = 'co-fernpoint';
const MARA = 'p-mara';

/** Reads a column or a json path ("value->metadata->>engine") off a row. */
function at(row, path) {
  const parts = String(path).split(/->>?/);
  let v = row[parts[0]];
  for (const p of parts.slice(1)) v = v == null ? undefined : v[p];
  return v;
}

function fakeDb(tables) {
  let seq = 0;
  const from = (name) => {
    const rows = (tables[name] ??= []);
    const filters = [];
    let op = 'select'; let payload = null; let lim = null; let single = false;
    const q = {
      select() { return q; },
      eq(c, v) { filters.push((r) => at(r, c) != null && String(at(r, c)) === String(v)); return q; },
      is(c, v) { filters.push((r) => (v === null ? at(r, c) == null : at(r, c) === v)); return q; },
      in(c, vs) { filters.push((r) => vs.map(String).includes(String(at(r, c)))); return q; },
      like(c, pat) { const re = new RegExp(`^${pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`); filters.push((r) => re.test(String(at(r, c) ?? ''))); return q; },
      ilike(c, pat) { filters.push((r) => String(at(r, c) ?? '').toLowerCase() === String(pat).toLowerCase()); return q; },
      not(c, o, v) { filters.push((r) => !(o === 'is' && v === null ? at(r, c) == null : false)); return q; },
      gte() { return q; }, order() { return q; }, range(a, b) { lim = null; filters.push(((n) => () => n++ >= a && n <= b + 1)(0)); return q; },
      limit(n) { lim = n; return q; },
      maybeSingle() { single = true; return q; },
      single() { single = true; return q; },
      insert(p) { op = 'insert'; payload = p; return q; },
      update(p) { op = 'update'; payload = p; return q; },
      then(res, rej) {
        try {
          if (op === 'insert') {
            const list = (Array.isArray(payload) ? payload : [payload]).map((r) => ({ id: r.id ?? `${name}-${++seq}`, ...r }));
            rows.push(...list);
            return Promise.resolve({ data: single ? list[0] : list, error: null }).then(res, rej);
          }
          let hit = rows.filter((r) => filters.every((f) => f(r)));
          if (op === 'update') { for (const r of hit) Object.assign(r, payload); return Promise.resolve({ data: hit, error: null }).then(res, rej); }
          if (lim != null) hit = hit.slice(0, lim);
          return Promise.resolve({ data: single ? (hit[0] ?? null) : hit, error: null }).then(res, rej);
        } catch (e) { return Promise.reject(e).then(res, rej); }
      },
    };
    return q;
  };
  return { from, rpc: async () => ({ data: null, error: null }) };
}

const seed = () => ({
  workspace_members: [{ workspace_id: WS, user_id: 'u-theo', users: { name: 'Theo Lind', email: 'theo@harborline.example' } }],
  companies: [{ id: FERNPOINT, workspace_id: WS, name: 'Fernpoint', domain: 'fernpoint.example' }],
  contacts: [{ id: MARA, workspace_id: WS, first_name: 'Mara', last_name: 'Fenwick', email: 'mara@fernpoint.example', company: 'Fernpoint', company_id: FERNPOINT }],
  call_relationships: [{ workspace_id: WS, source_ref: 'source://fellow/call-9', contact_ids: [MARA], group_key: null, people: [] }],
  workspaces: [{ id: WS, share_business_memory: true, partner_calls_business: false }],
  claims: [], observations: [], entities: [{ id: 'ws-entity', workspace_id: WS, type: 'workspace' }],
});

const run = (items) => ({
  source_ref: 'source://fellow/call-9', occurred_at: '2026-11-02T10:00:00Z', title: 'Fernpoint intro',
  output: {
    roster: [{ ref: 'p1', name: 'Mara Fenwick', side: 'them' }, { ref: 'u1', name: 'Theo Lind', side: 'us' }],
    frame: { type: 'sale', same_side: ['u1'], other_side: ['p1'], discussed: [] },
    items,
  },
});

test('a promise is filed once on the account it was made to, with who, what and by when; never a task', async () => {
  const tables = seed();
  tables.entities.push({ id: FERNPOINT, workspace_id: WS, type: 'company' }, { id: MARA, workspace_id: WS, type: 'person' });
  tables.relationships = [{ workspace_id: WS, from_entity_id: MARA, to_entity_id: FERNPOINT, type: 'works_at', valid_to: null }];
  const filed = [];
  const { counts } = await fileConversation(fakeDb(tables), WS, run([
    { id: 'i1', kind: 'promise', about: 'p1', fact: 'Promised a two-way Jira sync before their March renewal', quote: 'the Jira sync will be live before your renewal',
      speaker: 'u1', lines: ['L25', 'L25'], deliverable: 'Jira sync: tickets and status, both ways', by: 'before your renewal in March', when: '2027-03-31' },
    { id: 'i2', kind: 'todo', about: 'u1', fact: 'Send the field list', quote: "I'll send you the field list", speaker: 'u1', lines: ['L27', 'L27'] },
  ]), { label: 'test', fileTodos: async (plans) => { filed.push(...plans); return []; } });
  assert.equal(counts.promises, 1);
  assert.deepEqual(filed.map(p => p.title), ['Send the field list']);
  const c = tables.claims.find(x => x.value?.metadata?.promise);
  assert.equal(c.entity_id, FERNPOINT);
  assert.equal(c.value.category, 'our_commitment');
  assert.equal(c.value.metadata.side, 'ours');
  assert.deepEqual(c.value.metadata.promise, { deliverable: 'Jira sync: tickets and status, both ways', due_at: '2027-03-31', due_phrase: 'before your renewal in March',
    promised_by: 'Theo Lind', promised_to: 'Mara Fenwick', promised_to_contact_id: MARA });
  // Read back for the account, and for the person it was made to.
  const db = fakeDb(tables);
  const forAccount = await promisesFor(db, WS, { id: FERNPOINT, type: 'company' });
  assert.deepEqual(forAccount.map(p => [p.deliverable, p.promised_by, p.due_phrase]), [['Jira sync: tickets and status, both ways', 'Theo Lind', 'before your renewal in March']]);
  const forMara = await promisesFor(db, WS, { id: MARA, type: 'person' });
  assert.equal(forMara.length, 1);
  assert.equal((await promisesFor(db, WS, { id: 'p-other', type: 'person' })).length, 0);
});

test('a promise from a conversation kept private reaches its owner only', async () => {
  const tables = seed();
  tables.conversations = [{ workspace_id: WS, ref: 'source://fellow/call-9', memory_visibility: 'private' }];
  await fileConversation(fakeDb(tables), WS, run([
    { id: 'i1', kind: 'promise', about: 'p1', fact: 'Promised the first two months free', quote: 'first two months are on us', speaker: 'u1', lines: ['L4', 'L4'], deliverable: 'First two months free' },
  ]), { label: 'test' });
  const db = fakeDb(tables);
  assert.equal((await promisesFor(db, WS, { id: FERNPOINT, type: 'company' })).length, 0);
  assert.equal((await promisesFor(db, WS, { id: FERNPOINT, type: 'company' }, { viewerId: 'u-theo' })).length, 1);
});

test('a fact from a conversation kept private never reaches a promise check', async () => {
  const { loadPromiseEvidence } = await import('../dist/services/promises.mjs');
  const tables = seed();
  tables.entities.push({ id: FERNPOINT, workspace_id: WS, type: 'company' });
  tables.claims.push(
    { id: 'pr', workspace_id: WS, entity_id: FERNPOINT, property: 'note.pr', invalid_at: null, valid_from: '2026-08-01T00:00:00Z', value: { content: 'Promised a Jira sync', metadata: { promise: { deliverable: 'Jira sync' } } } },
    { id: 'f-shared', workspace_id: WS, entity_id: FERNPOINT, property: 'note.f1', invalid_at: null, valid_from: '2026-09-01T00:00:00Z', value: { content: 'Asked about the Jira sync', metadata: { visibility: 'shared' } } },
    { id: 'f-private', workspace_id: WS, entity_id: FERNPOINT, property: 'note.f2', invalid_at: null, valid_from: '2026-09-02T00:00:00Z', value: { content: 'Said privately the sync is late', metadata: { visibility: 'personal', owner_user_id: 'u-other' } } },
  );
  const ev = await loadPromiseEvidence(fakeDb(tables), WS, tables.claims[0]);
  assert.deepEqual(ev.facts.map(f => f.id), ['f-shared']);
});
