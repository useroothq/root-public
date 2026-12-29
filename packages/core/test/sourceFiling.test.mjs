// Filing a read files where a company came from as an `acquisition_source` state observation on that
// company (GET-1857), found by its exact name, never on whoever we were talking to. An in-memory
// stand-in for the Supabase client; invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileConversation } from '../dist/engineV2/file.mjs';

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
      ilike(c, pat) { const re = new RegExp(`^${String(pat).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`, 'i'); filters.push((r) => re.test(String(at(r, c) ?? ''))); return q; },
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
  companies: [{ id: FERNPOINT, workspace_id: WS, name: 'Fernpoint', domain: 'fernpoint.example' }, { id: 'co-kestrel', workspace_id: WS, name: 'Kestrel', domain: 'kestrel.example' }, { id: 'co-marlow', workspace_id: WS, name: 'Marlow', domain: 'marlow.example' }],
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

test('a tally of where wins came from files one source on each company named, not on the partner in the room', async () => {
  const tables = seed();
  const { counts } = await fileConversation(fakeDb(tables), WS, run([
    { id: 'i1', kind: 'mention', about: 'x:Kestrel', fact: "Came in through our founder's own network", quote: 'Kestrel came through people I know', speaker: 'u1', lines: ['L4', 'L4'], source: { channel: 'founder_network', via: 'Theo Lind' } },
    { id: 'i2', kind: 'mention', about: 'x:Marlow', fact: 'Came in through Fernpoint', quote: 'Marlow, that one is yours', speaker: 'u1', lines: ['L5', 'L5'], source: { channel: 'partner', via: 'Fernpoint' } },
    { id: 'i3', kind: 'mention', about: 'x:Nobody Known', fact: 'Came in through the trial', quote: 'and one on the trial', speaker: 'u1', lines: ['L6', 'L6'], source: { channel: 'inbound_trial', via: null } },
  ]), { label: 'test' });
  assert.equal(counts.sources, 2);
  const obs = tables.observations.filter((o) => o.property === 'acquisition_source');
  assert.deepEqual(obs.map((o) => [o.entity_id, o.value.channel, o.value.via]).sort(), [['co-kestrel', 'founder_network', 'Theo Lind'], ['co-marlow', 'partner', 'Fernpoint']]);
  assert.equal(obs[0].kind, 'state');
  assert.equal(obs[0].source_ref, 'source://fellow/call-9');
  assert.ok(obs.every((o) => o.entity_id !== FERNPOINT), 'never falls back to the company we were talking to');
  assert.equal(obs.find((o) => o.entity_id === 'co-marlow').raw.quote, 'Marlow, that one is yours');
});

test('a conversation kept private files no source', async () => {
  const priv = seed();
  priv.conversations = [{ workspace_id: WS, ref: 'source://fellow/call-9', memory_visibility: 'private' }];
  await fileConversation(fakeDb(priv), WS, run([
    { id: 'i1', kind: 'learned', about: 'c:Fernpoint', fact: 'Found us on the free trial', quote: 'we found you on the trial', speaker: 'p1', lines: ['L2', 'L2'], source: { channel: 'inbound_trial', via: null } },
  ]), { label: 'test' });
  assert.equal(priv.observations.filter((o) => o.property === 'acquisition_source').length, 0);
});

test('a company said by its short name is found when exactly one company starts with it, never a guess between two (GET-1885)', async () => {
  const tables = seed();
  tables.companies.push({ id: 'co-wyndrel', workspace_id: WS, name: 'Wyndrel Data', domain: 'wyndrel.example' },
    { id: 'co-alder-1', workspace_id: WS, name: 'Alder Labs', domain: 'alderlabs.example' }, { id: 'co-alder-2', workspace_id: WS, name: 'Alder Group', domain: 'aldergroup.example' });
  const { counts } = await fileConversation(fakeDb(tables), WS, run([
    { id: 'i1', kind: 'mention', about: 'x:Wyndrel', fact: 'Came in through the free trial', quote: 'Wyndrel came in through the trial', speaker: 'u1', lines: ['L4', 'L4'], source: { channel: 'inbound_trial', via: null } },
    { id: 'i2', kind: 'mention', about: 'x:Alder', fact: 'Came in through outbound', quote: 'Alder from outbound', speaker: 'u1', lines: ['L5', 'L5'], source: { channel: 'outbound', via: null } },
  ]), { label: 'test' });
  assert.equal(counts.sources, 1);
  const obs = tables.observations.filter((o) => o.property === 'acquisition_source');
  assert.deepEqual(obs.map((o) => [o.entity_id, o.value.channel]), [['co-wyndrel', 'inbound_trial']]);
});
