// Every Company Brain account is on the deals board (2026-11-05): an account with no deal shows
// its implied deal, read off the account, never stored. Invented names only.
//
// Run: cd apps/api && node --test tests/impliedDeals.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { impliedRows, impliedStatus } from '../src/lib/impliedDeals.mjs';

const accounts = [
  { entity_id: 'a1', name: 'Northwind', domain: 'northwind.example', stage: 'qualified', owner_name: 'Mara Fenwick', last_activity_at: '2026-11-01' },
  { entity_id: 'a2', name: 'Harbor & Co', stage: 'closed_won' },
  { entity_id: 'a3', name: 'Quillfield', stage: null },
  { entity_id: 'a4', name: 'Has a CRM deal', stage: 'proposal' },
];

test('an account without a deal is on the board as "<Account> deal" at its own stage', () => {
  const rows = impliedRows(accounts, new Set(['a4']), {
    stageLabel: (s) => ({ qualified: 'Qualified', closed_won: 'Won', identified: 'Identified' })[s] ?? s,
    values: new Map([['a1', 12000]]),
  });
  assert.deepEqual(rows.map((r) => [r.id, r.name, r.stage, r.status, r.value]), [
    ['implied:a1', 'Northwind deal', 'Qualified', 'open', 12000],
    ['implied:a2', 'Harbor & Co deal', 'Won', 'won', null],
    ['implied:a3', 'Quillfield deal', 'Identified', 'open', null],
  ]);
  assert.ok(rows.every((r) => r.implied && r.company_id && r.close_date === null));
  assert.equal(rows[0].owner_name, 'Mara Fenwick');
  assert.equal(rows[0].company_domain, 'northwind.example');
});

test('an account the CRM has a deal for is not implied', () => {
  assert.equal(impliedRows(accounts, new Set(['a1', 'a2', 'a3', 'a4'])).length, 0);
});

test("the account's stage decides the outcome", () => {
  assert.equal(impliedStatus('closed_won'), 'won');
  assert.equal(impliedStatus('closed_lost'), 'lost');
  assert.equal(impliedStatus('churned'), 'lost');
  assert.equal(impliedStatus('proposal'), 'open');
});

// The whole read, against a stand-in database: the account's stage from its people, its name from
// its domain when it has none, and an account with a deal left out.
import { listImpliedDeals } from '../src/lib/impliedDeals.mjs';

function fakeDb(tables) {
  const from = (name) => {
    const tests = [];
    const q = {
      select: () => q, order: () => q, range: () => q, limit: () => q, not: () => q,
      eq: (k, v) => { tests.push((r) => r[k] === v); return q; },
      in: (k, vs) => { tests.push((r) => vs.includes(r[k])); return q; },
      maybeSingle: () => q,
      then: (ok, bad) => Promise.resolve({ data: (tables[name] ?? []).filter((r) => tests.every((t) => t(r))), error: null }).then(ok, bad),
    };
    return q;
  };
  return { from, rpc: async () => ({ data: [], error: null }) };
}

test('listImpliedDeals reads the accounts, their people and their deals into board rows', async () => {
  const ws = 'ws';
  const db = fakeDb({
    company_list_rows: [
      { workspace_id: ws, kind: 'account', entity_id: 'a1', name: null, domain: 'northwind.example', stage: null },
      { workspace_id: ws, kind: 'account', entity_id: 'a2', name: 'Has a deal', stage: null },
    ],
    entity_list_rows: [
      { workspace_id: ws, kind: 'deal', company_id: 'a2', entity_id: 'd1' },
      { workspace_id: ws, kind: 'person', company_id: 'a1', entity_id: 'p1', name: 'Mara Fenwick', stage: 'discovery', last_activity_at: '2026-11-01' },
      { workspace_id: ws, kind: 'person', company_id: 'a1', entity_id: 'p2', name: 'Theo Lind', stage: 'negotiation', last_activity_at: '2026-11-02' },
    ],
    contacts: [],
    workspace_stages: [],
  });
  const rows = await listImpliedDeals(db, ws, {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'implied:a1');
  assert.equal(rows[0].name, 'northwind.example deal');
  assert.equal(rows[0].stage, 'Negotiation');
  assert.equal(rows[0].status, 'open');
  assert.equal(rows[0].roster_count, 2);
});
