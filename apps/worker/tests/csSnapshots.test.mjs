// The CS snapshot job's pure parts: what a day's snapshot holds, and when a change of CS owner is
// a handoff.
//
// The failure that matters is noise, not a miss: the first run filing a "handoff" for every
// assigned customer, or the same change filed every day. Each test pins one of those.
//
// Run: node --test apps/worker/tests/csSnapshots.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshotRows, ownerOf, ownerHandoffs } from '../src/workers/csSnapshots.mjs';

const WS = 'ws-1';
const DAY = '2026-10-02';
const row = (entity_id, cs) => ({ entity_id, cs });
const wren = { owner_external_id: '111', owner_name: 'Wren Halloway', owner_email: 'wren@harborline.example' };
const odin = { owner_external_id: '222', owner_name: 'Odin Fairweather', owner_email: 'odin@harborline.example' };
const owners = (rows) => snapshotRows(WS, rows, DAY).filter(s => s.metric === 'cs_owner');
const before = (entries) => new Map(Object.entries(entries).map(([id, cs]) => {
  const o = ownerOf(cs);
  return [id, { value_text: o.key, meta: o.key ? { name: o.name, email: o.email } : null }];
}));

test('a day holds customers only: users when the CRM has a number, an owner row always', () => {
  const snaps = snapshotRows(WS, [
    row('a', { status: 'client', active_users_30d: 12, ...wren }),
    row('b', { status: 'client', active_users_30d: null }),   // no number: no users row, still an owner row
    row('c', { status: 'cancelled', active_users_30d: 3, ...odin }),
    row('d', { status: 'prospect', active_users_30d: 0 }),
    row('e', { status: 'client', active_users_30d: '0' }),    // zero is a number, and the strongest one
  ], DAY);
  const users = snaps.filter(s => s.metric === 'active_users_30d').map(s => [s.entity_id, s.value]);
  assert.deepEqual(users, [['a', 12], ['e', 0]]);
  const own = snaps.filter(s => s.metric === 'cs_owner').map(s => [s.entity_id, s.value_text]);
  assert.deepEqual(own, [['a', 'id:111'], ['b', null], ['e', null]]);
  assert.ok(snaps.every(s => s.captured_on === DAY && s.workspace_id === WS));
});

test('the owner key is the CRM id, so a renamed owner is not a handoff', () => {
  assert.equal(ownerOf({ owner_external_id: '111', owner_name: 'Wren Halloway' }).key, 'id:111');
  assert.equal(ownerOf({ owner_external_id: '111', owner_name: 'Wren Halloway-Ness' }).key, 'id:111');
  assert.equal(ownerOf({ owner_email: 'Wren@Harborline.example' }).key, 'email:wren@harborline.example');
  assert.equal(ownerOf({}).key, null);
});

test('the first run is a baseline and files nothing', () => {
  const events = ownerHandoffs({ workspaceId: WS, current: owners([row('a', { status: 'client', ...wren })]), previous: new Map() });
  assert.deepEqual(events, []);
});

test('a change of CS owner is one handoff naming both people', () => {
  const events = ownerHandoffs({
    workspaceId: WS,
    current: owners([row('a', { status: 'client', ...odin }), row('b', { status: 'client', ...wren })]),
    previous: before({ a: wren, b: wren }),
    stages: new Map([['a', 'active_customer']]),
  });
  assert.equal(events.length, 1);
  const e = events[0];
  assert.equal(e.company_id, 'a');
  assert.equal(e.reason, 'cs_owner_change');
  assert.equal(e.from_owner, 'Wren Halloway');
  assert.equal(e.to_owner, 'Odin Fairweather');
  assert.equal(e.dedupe_key, 'cs_owner:id:222');
  assert.equal(e.acknowledged_at, undefined, 'filed unacknowledged');
  // A change of hands inside CS: the lifecycle stage does not move.
  assert.equal(e.from_stage, 'active_customer');
  assert.equal(e.to_stage, 'active_customer');
  assert.equal(e.from_dept, 'customer_success');
  assert.equal(e.to_dept, 'customer_success');
});

test('an owner set where there was none is a handoff from sales', () => {
  const [e] = ownerHandoffs({
    workspaceId: WS,
    current: owners([row('a', { status: 'client', ...wren })]),
    previous: before({ a: {} }),
  });
  assert.equal(e.from_owner, null);
  assert.equal(e.to_owner, 'Wren Halloway');
  assert.equal(e.from_dept, 'sales');
  assert.match(e.note, /set to Wren Halloway/);
});

test('never twice for the same account and new owner', () => {
  const args = {
    workspaceId: WS,
    current: owners([row('a', { status: 'client', ...odin })]),
    previous: before({ a: wren }),
  };
  assert.equal(ownerHandoffs(args).length, 1);
  // Already filed (yesterday's run, or a run racing this one): nothing.
  assert.equal(ownerHandoffs({ ...args, existing: new Set(['a|cs_owner:id:222']) }).length, 0);
  // The same account listed twice in one batch still files once.
  assert.equal(ownerHandoffs({ ...args, current: [...args.current, ...args.current] }).length, 1);
});

test('an owner removed, or an account seen for the first time, is not a handoff', () => {
  const events = ownerHandoffs({
    workspaceId: WS,
    current: owners([row('a', { status: 'client' }), row('new', { status: 'client', ...odin })]),
    previous: before({ a: wren }),
  });
  assert.deepEqual(events, []);
});
