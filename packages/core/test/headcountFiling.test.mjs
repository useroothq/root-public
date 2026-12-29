// Filing a read files a company's stated size as a `headcount` state observation on the company,
// with its quote and the conversation it came from (GET-1838). An in-memory stand-in for the
// Supabase client; invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileConversation } from '../dist/engineV2/file.mjs';
import { headcountByEntity, backfillHeadcountFromFacts } from '../dist/db/headcount.mjs';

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

test('a company size stated on a call becomes a headcount observation on the company', async () => {
  const tables = seed();
  const { counts } = await fileConversation(fakeDb(tables), WS, run([
    { id: 'i1', kind: 'learned', about: 'c:Fernpoint', fact: 'About 120 people in Lyon and Turin', quote: "We're about 120 people", speaker: 'p1', lines: ['L5', 'L5'], section: 'situation', certainty: 'committed', headcount: 120 },
    { id: 'i2', kind: 'learned', about: 'c:Fernpoint', fact: 'Runs on HubSpot', quote: 'everything lives in HubSpot', speaker: 'p1', lines: ['L8', 'L8'], section: 'situation' },
  ]), { label: 'test' });
  assert.equal(counts.facts, 2);
  assert.equal(counts.headcount, 1);
  const obs = tables.observations.filter((o) => o.property === 'headcount');
  assert.equal(obs.length, 1);
  assert.equal(obs[0].entity_id, FERNPOINT);
  assert.equal(obs[0].kind, 'state');
  assert.equal(obs[0].value, 120);
  assert.equal(obs[0].source, 'conversation');
  assert.equal(obs[0].source_ref, 'source://fellow/call-9');
  assert.equal(obs[0].observed_at, '2026-11-02T10:00:00Z');
  assert.equal(obs[0].raw.quote, "We're about 120 people");
  assert.equal(obs[0].raw.speaker, 'Mara Fenwick');
  // The free-text fact is still filed as before.
  assert.ok(tables.claims.some((c) => c.entity_id === FERNPOINT && c.value?.content === 'About 120 people in Lyon and Turin'));
});

test('without the reader\'s field, the words of the fact give the headcount; a range stays a range', async () => {
  const tables = seed();
  await fileConversation(fakeDb(tables), WS, run([
    { id: 'i1', kind: 'learned', about: 'c:Fernpoint', fact: 'Between 100 and 150 employees after the merger', quote: 'somewhere between a hundred and a hundred fifty', speaker: 'p1', lines: ['L2', 'L2'], section: 'situation' },
  ]), { label: 'test' });
  const obs = tables.observations.filter((o) => o.property === 'headcount');
  assert.deepEqual(obs.map((o) => o.value), [{ min: 100, max: 150 }]);
});

test('a person\'s team, or a conversation kept private, files no headcount', async () => {
  const tables = seed();
  await fileConversation(fakeDb(tables), WS, run([
    { id: 'i1', kind: 'learned', about: 'p1', fact: 'Manages a team of 40', quote: 'I run a team of forty', speaker: 'p1', lines: ['L3', 'L3'], section: 'people' },
  ]), { label: 'test' });
  assert.equal(tables.observations.filter((o) => o.property === 'headcount').length, 0);

  const priv = seed();
  priv.conversations = [{ workspace_id: WS, ref: 'source://fellow/call-9', memory_visibility: 'private' }];
  await fileConversation(fakeDb(priv), WS, run([
    { id: 'i1', kind: 'learned', about: 'c:Fernpoint', fact: 'About 120 people', quote: "We're about 120 people", speaker: 'p1', lines: ['L5', 'L5'], section: 'situation', headcount: 120 },
  ]), { label: 'test' });
  assert.equal(priv.observations.filter((o) => o.property === 'headcount').length, 0);
});

test('a list of accounts reads the headcount with each source side by side', async () => {
  const tables = seed();
  tables.claims.push({ id: 'hc', workspace_id: WS, entity_id: FERNPOINT, property: 'headcount', value: 120, invalid_at: null });
  tables.observations.push(
    { id: 'o1', workspace_id: WS, entity_id: FERNPOINT, kind: 'state', property: 'headcount', value: 120, source: 'conversation', observed_at: '2026-11-02T10:00:00Z', source_ref: 'source://fellow/call-9', owner_user_id: null },
    { id: 'o2', workspace_id: WS, entity_id: FERNPOINT, kind: 'state', property: 'headcount', value: 95, source: 'hubspot', observed_at: '2026-06-01T00:00:00Z', source_ref: null, owner_user_id: null },
    { id: 'o3', workspace_id: WS, entity_id: FERNPOINT, kind: 'state', property: 'headcount', value: 80, source: 'hubspot', observed_at: '2026-01-01T00:00:00Z', source_ref: null, owner_user_id: null },
    { id: 'o4', workspace_id: WS, entity_id: 'co-harborline', kind: 'state', property: 'headcount', value: { min: 10, max: 20 }, source: 'conversation', observed_at: '2026-10-01T00:00:00Z', source_ref: null, owner_user_id: null },
  );
  const m = await headcountByEntity(fakeDb(tables), WS, [FERNPOINT, 'co-harborline', 'co-none']);
  assert.equal(m.get(FERNPOINT).headcount, 120);
  assert.deepEqual(m.get(FERNPOINT).sources.map((s) => [s.source, s.value]), [['conversation', 120], ['hubspot', 95]]);
  // No claim derived yet: the newest observation stands in.
  assert.deepEqual(m.get('co-harborline').headcount, { min: 10, max: 20 });
  assert.equal(m.has('co-none'), false);
});

test('facts already on file that state a company\'s size are filed as headcount, once', async () => {
  const tables = seed();
  tables.entities.push({ id: FERNPOINT, workspace_id: WS, type: 'company' }, { id: MARA, workspace_id: WS, type: 'person' });
  const note = (id, entity, content, md = {}) => ({ id, workspace_id: WS, entity_id: entity, property: `note.${id}`, invalid_at: null, valid_from: '2026-09-01T00:00:00Z',
    value: { category: 'status_quo', content, metadata: { source_ref: `source://fellow/${id}`, quote: md.quote ?? null, kind: 'learned', ...md } } });
  tables.claims.push(
    note('n1', FERNPOINT, 'About 120 people in Lyon and Turin', { quote: "We're about 120 people" }),
    note('n2', FERNPOINT, 'Runs on HubSpot'),
    note('n3', FERNPOINT, 'Asked about onboarding for a 40-person team', { kind: 'question' }),
    note('n4', FERNPOINT, 'About 300 people', { visibility: 'personal' }),
    note('n5', MARA, 'Manages 40 people'),
    // GET-1841: a team or people doing something, on a company record, is not its size.
    note('n6', FERNPOINT, 'Scheduling calls is enormous; four people, ten emails'),
    note('n7', FERNPOINT, 'Has a CS team of 10 or more'),
  );
  const dry = await backfillHeadcountFromFacts(fakeDb(tables), WS, { dry: true });
  assert.equal(dry.found, 1);
  assert.equal(dry.filed, 0);
  assert.equal(tables.observations.length, 0);
  const done = await backfillHeadcountFromFacts(fakeDb(tables), WS, { dry: false });
  assert.equal(done.filed, 1);
  const obs = tables.observations.filter((o) => o.property === 'headcount');
  assert.deepEqual(obs.map((o) => [o.entity_id, o.value, o.source_ref, o.raw.quote]), [[FERNPOINT, 120, 'source://fellow/n1', "We're about 120 people"]]);
  const again = await backfillHeadcountFromFacts(fakeDb(tables), WS, { dry: false });
  assert.equal(again.filed, 0);
  assert.equal(tables.observations.filter((o) => o.property === 'headcount').length, 1);
});

test('a CS team size stated on a call becomes a cs_team_size observation on the company (GET-1858)', async () => {
  const tables = seed();
  const { counts } = await fileConversation(fakeDb(tables), WS, run([
    { id: 'i1', kind: 'learned', about: 'c:Fernpoint', fact: 'CS team is three: the lead and two CSMs', quote: "It's me and two CSMs", speaker: 'p1', lines: ['L9', 'L9'], section: 'situation', cs_team: 3 },
  ]), { label: 'test' });
  assert.equal(counts.cs_team, 1);
  assert.equal(counts.headcount, undefined);
  const obs = tables.observations.filter((o) => o.property === 'cs_team_size');
  assert.deepEqual(obs.map((o) => [o.entity_id, o.value, o.kind]), [[FERNPOINT, 3, 'state']]);
  assert.equal(tables.observations.filter((o) => o.property === 'headcount').length, 0);
});
