// GET-1900: the live read loads the promises still open on the account, and picks the known records a
// conversation names from one load of the workspace's names. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountState, workspaceNames, knownFor } from '../src/signals/engineV2Live.mjs';

function at(row, path) {
  const parts = String(path).split(/->>?/);
  let v = row[parts[0]];
  for (const p of parts.slice(1)) v = v == null ? undefined : v[p];
  return v;
}
/** A stand-in for the Supabase client that records every table read. Selected columns are ignored. */
function fakeDb(tables, reads = []) {
  const from = (name) => {
    reads.push(name);
    const rows = tables[name] ?? [];
    const filters = [];
    let lim = null;
    const q = {
      select() { return q; },
      eq(c, v) { filters.push((r) => at(r, c) != null && String(at(r, c)) === String(v)); return q; },
      is(c, v) { filters.push((r) => (v === null ? at(r, c) == null : at(r, c) === v)); return q; },
      in(c, vs) { filters.push((r) => vs.map(String).includes(String(at(r, c)))); return q; },
      like(c, pat) { const re = new RegExp(`^${pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`); filters.push((r) => re.test(String(at(r, c) ?? ''))); return q; },
      not(c, o, v) { filters.push((r) => (o === 'is' && v === null ? at(r, c) != null : true)); return q; },
      order() { return q; },
      limit(n) { lim = n; return q; },
      then(res, rej) {
        let hit = rows.filter((r) => filters.every((f) => f(r)));
        if (lim != null) hit = hit.slice(0, lim);
        return Promise.resolve({ data: hit, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { from };
}

const WS = 'ws-1';
const promise = (id, content, promise, extra = {}) => ({ id, workspace_id: WS, entity_id: 'co-fern', property: `note.${id}`, invalid_at: null, valid_from: '2026-11-02T10:00:00Z',
  value: { content, said_at: '2026-11-02T10:00:00Z', metadata: { engine: 'v2', side: 'ours', promise } }, ...extra });

test('accountState lists the open promises with their claims; retired and delivered ones are left out', async () => {
  const tables = {
    engine_v2_runs: [], relationships: [],
    // Newest first, as the query orders them.
    claims: [
      promise('c3', 'Promised SSO', { deliverable: 'SSO' }),
      promise('c1', 'Promised a two-way Jira sync by March', { deliverable: 'Jira sync, both ways', promised_to: 'Dana Whitlow', due_phrase: 'by March', due_at: '2027-03-31' }),
      promise('c2', 'Promised a Slack digest', { deliverable: 'Slack digest' }, { invalid_at: '2026-11-20T00:00:00Z' }),
      { ...promise('c4', 'Promised CSV export', { deliverable: 'CSV export' }), value: { content: 'Promised CSV export', metadata: { engine: 'v2', side: 'ours', promise: { deliverable: 'CSV export' }, promise_check: { delivered: 'yes' } } } },
      { id: 'f1', workspace_id: WS, entity_id: 'co-fern', property: 'note.f1', invalid_at: null, valid_from: '2026-11-01T00:00:00Z', value: { content: 'Budget is $55k', metadata: { engine: 'v2' } } },
    ],
  };
  const { state, known } = await accountState(fakeDb(tables), WS, { name: 'Fernpoint', entity_id: 'co-fern' });
  assert.deepEqual(state.open.map(o => [o.fact, o.claim]), [['Budget is $55k', 'f1']]);
  assert.deepEqual(state.promises.map(p => [p.id, p.deliverable, p.to, p.by, p.when, p.on, p.claim]), [
    ['pr1', 'Jira sync, both ways', 'Dana Whitlow', 'by March', '2027-03-31', '2026-11-02', 'c1'],
    ['pr2', 'SSO', null, null, null, '2026-11-02', 'c3'],
  ]);
  assert.equal(known.get('promised sso'), 'c3');
});

test('the workspace names load once, and knownFor picks from them without our members', async () => {
  const reads = [];
  const tables = {
    contacts: [{ id: 'p-ivo', workspace_id: WS, first_name: 'Ivo', last_name: 'Marsh', email: 'ivo@wyndrel.example', job_title: 'CTO', company: 'Wyndrel Data', company_id: 'co-wyn' },
      { id: 'p-theo', workspace_id: WS, first_name: 'Theo', last_name: 'Lind', email: 'theo@harborline.example' }],
    companies: [{ id: 'co-wyn', workspace_id: WS, name: 'Wyndrel Data', domain: 'wyndrel.example', industry: null }],
    entity_aliases: [],
    workspace_members: [{ workspace_id: WS, users: { name: 'Theo Lind', email: 'theo@harborline.example' } }],
  };
  const names = await workspaceNames(fakeDb(tables, reads), WS);
  assert.deepEqual(reads.sort(), ['companies', 'contacts', 'entity_aliases', 'workspace_members']);
  const k = knownFor('Theo Lind said Wyndrel and Ivo Marsh are moving.', names);
  assert.deepEqual(k.map(x => [x.ref, x.id, x.match]), [['k1', 'co-wyn', 'prefix'], ['k2', 'p-ivo', 'name']]);
  assert.deepEqual(knownFor('Ivo Marsh again', names, ['p-ivo']), []);
});
