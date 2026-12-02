// The Logs drawer's API (GET-1155): routing held to the viewer's book, a person's correction kept as
// theirs and certain, identity merges only on records the viewer may see.
//
// Run: cd apps/api && node --test tests/logsDrawer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { logsRouter, callGroupOf, peopleOf, verdictVisible, personRows, callView, withProposals, unmatchedRows } from '../src/routes/api/logs.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const PRIVATE = '33333333-3333-4333-8333-333333333333';

function fakeDb(state) {
  return () => ({
    from(table) {
      const filters = [];
      const preds = [];
      const rows = () => (state[table] ?? []).filter(r => filters.every(([k, v]) => !(k in r) || r[k] === v) && preds.every(f => f(r)));
      const q = {
        select() { return q; }, order() { return q; }, limit() { return q; }, like() { return q; }, is() { return q; },
        in(k, vs) { preds.push(r => !(k in r) || vs.includes(r[k])); return q; },
        overlaps(k, vs) { preds.push(r => (r[k] ?? []).some(x => vs.includes(x))); return q; },
        eq(k, v) { filters.push([k, v]); return q; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then(resolve, reject) { return Promise.resolve({ data: rows(), error: null }).then(resolve, reject); },
        // Any chain of eq/in, awaited at the end (GET-1159: confirm updates by status and ids).
        update(patch) {
          const conds = [];
          const u = {
            eq(k, v) { conds.push(r => r[k] === v); return u; },
            in(k, vs) { conds.push(r => vs.includes(r[k])); return u; },
            then(resolve, reject) { for (const r of state[table] ?? []) if (conds.every(f => f(r))) Object.assign(r, patch); return Promise.resolve({ error: null }).then(resolve, reject); },
          };
          return u;
        },
        ilike(k, pat) { const suffix = String(pat).replace(/^%/, '').toLowerCase(); preds.push(r => String(r[k] ?? '').toLowerCase().endsWith(suffix)); return q; },
        upsert: async (row) => {
          state[table] = state[table] ?? [];
          const i = state[table].findIndex(r => r.workspace_id === row.workspace_id && r.contact_id === row.contact_id);
          if (i >= 0) state[table][i] = row; else state[table].push(row);
          return { error: null };
        },
        insert: async (row) => { (state[table] = state[table] ?? []).push(row); return { error: null }; },
        delete() { return { eq: (k1, v1) => ({ eq: async (k2, v2) => { state[table] = (state[table] ?? []).filter(r => !(r[k1] === v1 && r[k2] === v2)); return { error: null }; } }) }; },
      };
      return q;
    },
  });
}

async function start(state, { writable = true, merged = [], retired = [], team = [], internal = [], resolveRow, hidden = [], restored = [] } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.internalUserId = 'u-1'; next(); });
  app.use('/api/logs', logsRouter({
    db: fakeDb(state), auth: (_q, _s, next) => next(), member: async () => true, writer: async () => writable,
    // The viewer's book: everyone but the private record.
    book: async () => ({ has: (id) => id !== PRIVATE }),
    audit: async () => ({ findings: [{ check: 'resolved', severity: 'high', subjects: [{ entity_ids: [A, B], why: 'Same email local part', confidence: 'certain' }, { entity_ids: [A, PRIVATE], why: 'x' }] }] }),
    merge: async (_db, _ws, keep, drop) => { merged.push([keep, drop]); return { ok: true }; },
    unmerge: async () => ({ ok: true }),
    retire: async (_db, _ws, ref, args) => { retired.push([ref, args.contactIds, args.people]); return { claims: 1, about_us: 0 }; },
    members: async () => team, markInternal: async (_db, _ws, id, uid) => { internal.push([id, uid]); },
    hideAlias: async (_db, _ws, id, uid) => { hidden.push([id, uid]); }, restoreAlias: async (_db, _ws, id) => { restored.push(id); },
    ...(resolveRow ? { resolveRow } : {}),
    newEntity: async () => '88888888-8888-4888-8888-888888888888',
  }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/logs`;
  const call = async (method, path, body) => {
    const r = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}workspaceId=ws`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify({ workspaceId: 'ws', ...body }) : undefined });
    return { status: r.status, body: await r.json() };
  };
  return { call, close: () => new Promise(r => server.close(r)) };
}

const state = () => ({
  call_relationships: [
    { workspace_id: 'ws', source_ref: 'source://gmail/1', group_key: 'prospect', people: ['prospect'], contact_ids: [A], unsure: true, confidence: 0.3, decided_by: 'agent', title: 'Catch-up' },
    { workspace_id: 'ws', source_ref: 'source://wispr/2', group_key: 'friend', people: ['friend'], contact_ids: [PRIVATE], unsure: false, decided_by: 'agent', title: 'Private dinner' },
  ],
  contacts: [{ workspace_id: 'ws', id: A, first_name: 'Mira', last_name: 'Holt' }],
  extraction_groups: [],
});

test("routing lists what the viewer may see, never someone else's personal call", async () => {
  const app = await start(state());
  try {
    const { status, body } = await app.call('GET', '/routing');
    assert.equal(status, 200);
    assert.deepEqual(body.rows.map(r => r.title), ['Catch-up']);
    assert.deepEqual(body.rows[0].people, [{ contact_id: A, name: 'Mira Holt', group: 'prospect' }]);
    assert.ok(body.groups.some(g => g.key === 'network'));
  } finally { await app.close(); }
});

test("a person's correction is kept as theirs and certain; bad input and someone else's call are refused", async () => {
  const s = state();
  const app = await start(s);
  try {
    const ok = await app.call('PUT', '/routing', { source_ref: 'source://gmail/1', people: ['network'] });
    assert.equal(ok.status, 200);
    const row = s.call_relationships[0];
    assert.deepEqual([row.group_key, row.unsure, row.confidence, row.decided_by], ['network', false, 1, 'person']);
    assert.equal((await app.call('PUT', '/routing', { source_ref: 'source://gmail/1', people: ['aliens'] })).status, 400);
    assert.equal((await app.call('PUT', '/routing', { source_ref: 'source://gmail/1', people: ['network', 'friend'] })).status, 400, 'one group per person');
    assert.equal((await app.call('PUT', '/routing', { source_ref: 'source://wispr/2', people: ['network'] })).status, 404);
  } finally { await app.close(); }
});

test('a viewer who may only read changes nothing', async () => {
  const app = await start(state(), { writable: false });
  try {
    assert.equal((await app.call('PUT', '/routing', { source_ref: 'source://gmail/1', people: ['network'] })).status, 403);
    assert.equal((await app.call('POST', '/identity/merge', { keep: A, drop: [B] })).status, 403);
  } finally { await app.close(); }
});

test('identity shows look-alikes the viewer may see, and merges only those', async () => {
  const merged = [];
  const app = await start(state(), { merged });
  try {
    const { body } = await app.call('GET', '/identity');
    assert.equal(body.rows.length, 1, "a pair with someone else's personal record isn't shown");
    assert.deepEqual(body.rows[0].entity_ids, [A, B]);
    assert.equal((await app.call('POST', '/identity/merge', { keep: A, drop: [PRIVATE] })).status, 404);
    assert.equal((await app.call('POST', '/identity/merge', { keep: A, drop: [B] })).status, 200);
    assert.deepEqual(merged, [[A, B]]);
  } finally { await app.close(); }
});

test('the call group follows its outside people; a verdict with nobody visible is hidden', () => {
  const groups = [{ key: 'teammate', team: true }, { key: 'network' }, { key: 'prospect' }];
  assert.equal(callGroupOf(['teammate', 'network', 'network', 'prospect'], groups), 'network');
  assert.equal(callGroupOf(['teammate'], groups), 'teammate');
  assert.equal(verdictVisible({ contact_ids: [''] }, { has: () => true }), false);
  assert.deepEqual(peopleOf({ contact_ids: [A], people: [], group_key: 'partner' }, new Map()), [{ contact_id: A, name: null, group: 'partner' }]);
});

// ── One row per person, and a relationship set on a person (GET-1157) ──────────────────────────
const C = '44444444-4444-4444-8444-444444444444';
const people = () => ({
  call_relationships: [
    { workspace_id: 'ws', source_ref: 'source://granola/n1', group_key: 'prospect', read_key: 'network', people: ['network', 'prospect'], contact_ids: [A, C], unsure: true, confidence: 0.4, decided_by: 'agent', title: 'Sync', occurred_at: '2026-11-03T10:00:00Z', why: 'Talks about intros.' },
    { workspace_id: 'ws', source_ref: 'source://gmail/t2', group_key: 'prospect', read_key: null, people: ['prospect'], contact_ids: [A], unsure: true, confidence: 0, decided_by: 'agent', read_failed: true, title: 'Re: deck', occurred_at: '2026-11-02T10:00:00Z' },
    { workspace_id: 'ws', source_ref: 'source://fathom/f3', group_key: 'prospect', read_key: 'prospect', people: ['prospect'], contact_ids: [A], unsure: true, confidence: 0.3, decided_by: 'agent', title: 'Invite', occurred_at: '2026-11-01T10:00:00Z', why: 'Only a calendar invite, nothing else.' },
    { workspace_id: 'ws', source_ref: 'source://wispr/w4', group_key: 'investor', read_key: 'investor', people: ['investor'], contact_ids: [C], unsure: false, confidence: 0.9, decided_by: 'agent', title: 'Fund update', occurred_at: '2026-10-30T10:00:00Z' },
  ],
  contacts: [{ workspace_id: 'ws', id: A, first_name: 'Mira', last_name: 'Holt' }, { workspace_id: 'ws', id: C, first_name: 'Oren', last_name: 'Pike' }],
  contact_relationships: [],
  extraction_groups: [],
});

test('routing is one row per person: latest relationship, calls, unsure and not read counted apart', async () => {
  const app = await start(people());
  try {
    const { body } = await app.call('GET', '/routing');
    const mira = body.people.find(p => p.contact_id === A);
    assert.deepEqual([mira.name, mira.group, mira.calls, mira.unsure, mira.not_read, mira.needs_you, mira.set], ['Mira Holt', 'network', 3, 2, 1, true, null]);
    const oren = body.people.find(p => p.contact_id === C);
    assert.deepEqual([oren.group, oren.calls, oren.at], ['prospect', 2, '2026-11-03T10:00:00Z']);
    const failed = body.rows.find(r => r.source_ref === 'source://gmail/t2');
    assert.deepEqual([failed.not_read, failed.unsure, failed.why], [true, false, null], 'a failed read is "Not read", not "Unsure 0%"');
    const invite = body.rows.find(r => r.source_ref === 'source://fathom/f3');
    assert.deepEqual([invite.thin, invite.why], [true, null], 'boilerplate is not a reason');
    assert.equal(body.rows.find(r => r.source_ref === 'source://granola/n1').why, 'Talks about intros.');
  } finally { await app.close(); }
});

test('setting a person sticks: every call they are on follows it, is decided by a person, and is queued to be read again', async () => {
  const s = people();
  const app = await start(s);
  try {
    const r = await app.call('PUT', '/routing/person', { contact_id: A, group: 'teammate' });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.calls, r.body.queued], [3, 2], 'Fathom cannot be re-read from here');
    assert.deepEqual(s.contact_relationships.map(x => [x.contact_id, x.group_key, x.set_by]), [[A, 'teammate', 'u-1']]);
    const [n1, t2, f3] = s.call_relationships;
    assert.deepEqual(n1.people, ['teammate', 'prospect']);
    assert.equal(n1.group_key, 'prospect', 'the call takes its outside person');
    assert.equal(n1.decided_by, 'person');
    assert.equal(n1.unsure, true, 'Oren is still unsure: nothing is set on him');
    assert.ok(n1.reread_requested_at);
    assert.deepEqual([t2.people, t2.group_key, t2.unsure, t2.read_failed], [['teammate'], 'teammate', false, false]);
    assert.ok(t2.reread_requested_at);
    assert.equal(f3.reread_requested_at, undefined);
    assert.equal(s.call_relationships[3].decided_by, 'agent', "a call they aren't on is untouched");

    // The unsure filter shows people who need you; Mira is set now, Oren still does.
    const { body } = await app.call('GET', '/routing?filter=unsure');
    assert.deepEqual(body.people.map(p => p.contact_id), [C]);
    const all = await app.call('GET', '/routing');
    assert.equal(all.body.people.find(p => p.contact_id === A).group, 'teammate');

    // Cleared: the setting goes; the calls keep their place until read again.
    assert.equal((await app.call('PUT', '/routing/person', { contact_id: A, group: null })).status, 200);
    assert.equal(s.contact_relationships.length, 0);
  } finally { await app.close(); }
});

test("setting a person: writers only, a known group, someone in the viewer's book", async () => {
  const ro = await start(people(), { writable: false });
  try { assert.equal((await ro.call('PUT', '/routing/person', { contact_id: A, group: 'friend' })).status, 403); } finally { await ro.close(); }
  const app = await start(people());
  try {
    assert.equal((await app.call('PUT', '/routing/person', { contact_id: A, group: 'aliens' })).status, 400);
    assert.equal((await app.call('PUT', '/routing/person', { contact_id: 'nope', group: 'friend' })).status, 400);
    assert.equal((await app.call('PUT', '/routing/person', { contact_id: PRIVATE, group: 'friend' })).status, 404);
  } finally { await app.close(); }
});

test('retry queues the calls whose read failed, and only those', async () => {
  const s = people();
  const app = await start(s);
  try {
    const r = await app.call('POST', '/routing/retry', {});
    assert.deepEqual(r.body, { queued: 1 });
    assert.ok(s.call_relationships[1].reread_requested_at);
    assert.equal(s.call_relationships[0].reread_requested_at, undefined);
    assert.equal((await app.call('POST', '/routing/retry', { source_ref: 'source://wispr/w4' })).status, 404);
  } finally { await app.close(); }
});

test('the per-call exception still works, and queues that call to be read again', async () => {
  const s = people();
  const app = await start(s);
  try {
    assert.equal((await app.call('PUT', '/routing', { source_ref: 'source://wispr/w4', people: ['partner'] })).status, 200);
    const row = s.call_relationships[3];
    assert.deepEqual([row.group_key, row.decided_by, row.read_failed], ['partner', 'person', false]);
    assert.ok(row.reread_requested_at);
  } finally { await app.close(); }
});

test('person rows and call views (pure)', () => {
  const named = new Map([[A, 'Mira Holt']]);
  const v = callView({ source_ref: 'source://gmail/1', contact_ids: [A], people: ['prospect'], group_key: 'prospect', decided_by: 'agent', read_key: null, unsure: true }, named);
  assert.equal(v.not_read, true);
  const rows = personRows([v], new Map([[A, { group: 'friend' }]]));
  assert.deepEqual([rows[0].group, rows[0].set, rows[0].needs_you], ['friend', 'friend', false]);
});

test("setting a person retires what each of their calls filed that the new groups don't allow, every source included", async () => {
  const retired = [];
  const s = people();
  const app = await start(s, { retired });
  try {
    const r = await app.call('PUT', '/routing/person', { contact_id: A, group: 'teammate' });
    assert.deepEqual(r.body.retired, { claims: 3, about_us: 0 });
    assert.deepEqual(retired.map(x => x[0]).sort(), ['source://fathom/f3', 'source://gmail/t2', 'source://granola/n1'], 'Fathom too: it has no re-read');
    assert.deepEqual(retired.find(x => x[0] === 'source://fathom/f3').slice(1), [[A], ['teammate']]);
    assert.deepEqual(retired.find(x => x[0] === 'source://granola/n1').slice(1), [[A, C], ['teammate', 'prospect']]);
    // A per-call exception retires for that call.
    await app.call('PUT', '/routing', { source_ref: 'source://wispr/w4', people: ['friend'] });
    assert.deepEqual(retired.at(-1), ['source://wispr/w4', [C], ['friend']]);
  } finally { await app.close(); }
});

// ── One of us under another address (GET-1159) ──────────────────────────────────────────────────
const D = '55555555-5555-4555-8555-555555555555';
const mine = () => {
  const s = people();
  s.contacts.push({ workspace_id: 'ws', id: D, first_name: 'Ren', last_name: 'Ashby', email: 'ren.a@mail.example' });
  s.call_relationships.push({ workspace_id: 'ws', source_ref: 'source://gmail/m5', group_key: 'prospect', read_key: 'prospect', people: ['prospect'], contact_ids: [D], unsure: false, confidence: 0.8, decided_by: 'agent', title: 'Fwd: notes', occurred_at: '2026-11-04T10:00:00Z' });
  s.member_addresses = [];
  return s;
};
const ren = [{ userId: 'u-1', name: 'Ren Ashby', emails: ['ren@fernpoint.example'] }];

test('a teammate\'s full name shows as "You?", asked, never as a prospect', async () => {
  const app = await start(mine(), { team: [{ userId: 'u-2', name: 'Ren Ashby', emails: ['ren@fernpoint.example'] }] });
  try {
    const { body } = await app.call('GET', '/routing?filter=unsure');
    const r = body.people.find(p => p.contact_id === D);
    assert.deepEqual([r.you, r.me, r.needs_you, r.group], ['name', false, true, 'teammate']);
  } finally { await app.close(); }
});

// GET-1166: the viewer's own name is never a contact to route, whatever the stored verdicts say.
test('my own full name reads "Me", needs nothing, and is not in Unsure', async () => {
  const app = await start(mine(), { team: ren });
  try {
    const all = await app.call('GET', '/routing');
    const r = all.body.people.find(p => p.contact_id === D);
    assert.deepEqual([r.me, r.you, r.needs_you, r.group], [true, null, false, 'teammate']);
    const unsure = await app.call('GET', '/routing?filter=unsure');
    assert.equal(unsure.body.people.some(p => p.contact_id === D), false);
  } finally { await app.close(); }
  // A login handle for a name ("renashby") is the same person written as one word.
  const handle = await start(mine(), { team: [{ userId: 'u-1', name: 'renashby', emails: ['renashby@mail.example'] }] });
  try {
    const { body } = await handle.call('GET', '/routing');
    assert.equal(body.people.find(p => p.contact_id === D).me, true);
  } finally { await handle.close(); }
});

test('"Me" keeps the address as mine, makes the record mine, and every call follows as ours', async () => {
  const s = mine();
  const internal = [], retired = [];
  const app = await start(s, { team: ren, internal, retired });
  try {
    const r = await app.call('PUT', '/routing/person', { contact_id: D, group: 'me' });
    assert.equal(r.status, 200);
    assert.equal(r.body.group, 'me');
    assert.deepEqual(s.member_addresses.map(a => [a.user_id, a.email, a.contact_id]), [['u-1', 'ren.a@mail.example', D]]);
    assert.deepEqual(internal, [[D, 'u-1']]);
    assert.equal(s.contact_relationships.find(x => x.contact_id === D).group_key, 'teammate');
    assert.deepEqual(s.call_relationships.at(-1).people, ['teammate']);
    assert.ok(s.call_relationships.at(-1).reread_requested_at);
    assert.deepEqual(retired.at(-1), ['source://gmail/m5', [D], ['teammate']]);
  } finally { await app.close(); }
  // With the address on file, the row reads "Me" and needs nothing.
  const after = await start(s, { team: [{ ...ren[0], emails: [...ren[0].emails, 'ren.a@mail.example'] }] });
  try {
    const { body } = await after.call('GET', '/routing');
    const r = body.people.find(p => p.contact_id === D);
    assert.deepEqual([r.me, r.you, r.needs_you], [true, null, false]);
  } finally { await after.close(); }
});

// ── Who each person is, proposed once per person (GET-1159) ─────────────────────────────────────
const E = '66666666-6666-4666-8666-666666666666';
const proposed = () => {
  const s = people();
  s.contacts.push({ workspace_id: 'ws', id: E, first_name: 'Nell', last_name: 'Ortiz', email: 'nell@lane.example' });
  s.contact_relationships = [
    { workspace_id: 'ws', contact_id: C, group_key: 'investor', status: 'proposed', confidence: 0.4, evidence: 'Talks term sheets', ask_priority: 2.1, volume: 8 },
    { workspace_id: 'ws', contact_id: E, group_key: 'partner', status: 'proposed', confidence: 0.6, evidence: 'Sends referrals', ask_priority: 0.9, volume: 4, secondary_group: 'friend' },
  ];
  s.relationship_domain_rules = [{ workspace_id: 'ws', domain: 'lane.example', group_key: 'partner', status: 'proposed', people: 2 }];
  return s;
};

test('proposed people come first, worth-asking ones by priority, even with no call read yet; rules are listed', async () => {
  const app = await start(proposed());
  try {
    const { body } = await app.call('GET', '/routing?filter=unsure');
    assert.deepEqual(body.people.slice(0, 2).map(p => [p.contact_id, p.group, p.proposed?.reason]), [[C, 'investor', 'Talks term sheets'], [E, 'partner', 'Sends referrals']]);
    const nell = body.people.find(p => p.contact_id === E);
    assert.deepEqual([nell.name, nell.calls, nell.proposed.secondary, nell.needs_you], ['Nell Ortiz', 0, 'friend', true]);
    assert.deepEqual(body.rules, [{ domain: 'lane.example', group: 'partner', people: 2 }]);
  } finally { await app.close(); }
});

test('"Looks right" makes every proposal the owner\'s word; picking a group sets it', async () => {
  const s = proposed();
  const app = await start(s);
  try {
    const r = await app.call('POST', '/routing/confirm', {});
    assert.deepEqual(r.body, { confirmed: 2 });
    assert.deepEqual(s.contact_relationships.map(x => [x.status, x.set_by]), [['set', 'u-1'], ['set', 'u-1']]);
  } finally { await app.close(); }
  const t = proposed();
  const app2 = await start(t);
  try {
    await app2.call('PUT', '/routing/person', { contact_id: C, group: 'network' });
    const row = t.contact_relationships.find(x => x.contact_id === C);
    assert.deepEqual([row.group_key, row.status, row.confidence], ['network', 'set', 1]);
  } finally { await app2.close(); }
});

test('a domain rule, applied, sets everyone at it who has no word of their own; dismissed, nothing', async () => {
  const s = proposed();
  const app = await start(s);
  try {
    const r = await app.call('POST', '/routing/rule', { domain: 'lane.example', apply: true });
    assert.deepEqual(r.body, { domain: 'lane.example', applied: 1 });
    assert.equal(s.relationship_domain_rules[0].status, 'set');
    assert.deepEqual(s.contact_relationships.find(x => x.contact_id === E).status, 'set');
    assert.equal((await app.call('POST', '/routing/rule', { domain: 'nowhere.example' })).status, 404);
  } finally { await app.close(); }
  const d = proposed();
  const app2 = await start(d);
  try {
    assert.deepEqual((await app2.call('POST', '/routing/rule', { domain: 'lane.example', apply: false })).body, { domain: 'lane.example', applied: 0 });
    assert.equal(d.relationship_domain_rules[0].status, 'dismissed');
  } finally { await app2.close(); }
});

test('proposals over person rows (pure): a set person keeps their word', () => {
  const rows = withProposals([{ contact_id: 'a', set: 'friend', at: '2026-11-01', needs_you: false, refs: [] }],
    [{ contact_id: 'a', group_key: 'prospect', ask_priority: 3, confidence: 0.2 }, { contact_id: 'b', group_key: 'vendor', ask_priority: 0, confidence: 0.3 }],
    new Map([['b', 'Pia Lund']]));
  assert.equal(rows.find(r => r.contact_id === 'a').proposed, undefined);
  assert.deepEqual([rows.find(r => r.contact_id === 'b').needs_you, rows.find(r => r.contact_id === 'b').name], [false, 'Pia Lund'], 'a one-off is not asked');
});

// ── Unmatched (GET-1166) ─────────────────────────────────────────────────────────────────────────
const U1 = '66666666-6666-4666-8666-666666666666';
const U2 = '77777777-7777-4777-8777-777777777777';
const parked = () => ({
  ...people(),
  unresolved_ingest: [
    { id: U1, workspace_id: 'ws', source: 'wispr', external_id: 'm-1', title: 'Formation plan', occurred_at: '2026-11-04T20:07:00Z', summary: 'Speaker 2 laid out  a plan.', detected_names: [], detected_emails: [], status: 'pending', raw: { owner_user_id: 'u-1' } },
    { id: U2, workspace_id: 'ws', source: 'wispr', external_id: 'm-2', title: 'Theirs', occurred_at: '2026-11-04T19:00:00Z', summary: null, detected_names: [], detected_emails: [], status: 'pending', raw: { owner_user_id: 'u-2' } },
  ],
});

test('Unmatched lists my parked calls: date, source, title, the start of the summary', async () => {
  const app = await start(parked());
  try {
    const { body } = await app.call('GET', '/unmatched');
    assert.deepEqual(body.rows.map(r => [r.id, r.source, r.title, r.at, r.summary]), [[U1, 'wispr', 'Formation plan', '2026-11-04T20:07:00Z', 'Speaker 2 laid out a plan.']]);
  } finally { await app.close(); }
  assert.equal(unmatchedRows([{ id: 'x', summary: 'a'.repeat(400), raw: null }])[0].summary.length, 160);
});

test('picking a contact attaches the call to them and reads it again', async () => {
  const s = parked();
  const ran = [];
  const app = await start(s, { resolveRow: async (db, ws, row, id) => {
    ran.push([row.external_id, id]);
    await db.from('unresolved_ingest').update({ status: 'resolved', resolved_entity_id: id }).eq('id', row.id);
    return { ok: true, resolved: true };
  } });
  try {
    const r = await app.call('POST', `/unmatched/${U1}`, { contact_id: A });
    assert.equal(r.status, 200);
    assert.deepEqual(ran, [['m-1', A]]);
    assert.equal(s.unresolved_ingest[0].status, 'resolved');
    assert.equal((await app.call('POST', `/unmatched/${U2}`, { contact_id: A })).status, 404, "a teammate's call is theirs");
    assert.equal((await app.call('POST', `/unmatched/${U1}`, { contact_id: PRIVATE })).body.already, true);
  } finally { await app.close(); }
});

test('someone who is not on file is added from a name and an address, then attached', async () => {
  const s = { ...parked(), entities: [], entity_identifiers: [] };
  const ran = [];
  const app = await start(s, { resolveRow: async (_db, _ws, row, id) => { ran.push(id); return { ok: true, resolved: false }; } });
  try {
    assert.equal((await app.call('POST', `/unmatched/${U1}`, { name: '', email: '' })).status, 400);
    assert.equal((await app.call('POST', `/unmatched/${U1}`, { name: 'Tove Sand', email: 'not-an-address' })).body.error, 'bad_email');
    const r = await app.call('POST', `/unmatched/${U1}`, { name: 'Tove Sand', email: 'Tove@Fernpoint.example' });
    assert.equal(r.status, 200);
    const made = s.contacts.find(c => c.first_name === 'Tove');
    assert.deepEqual([made.last_name, made.email, made.source], ['Sand', 'tove@fernpoint.example', 'manual']);
    assert.deepEqual(ran, [made.id]);
    assert.equal(s.unresolved_ingest[0].resolved_entity_id, made.id, 'kept as theirs while the read runs');
  } finally { await app.close(); }
});

test('a private record cannot be picked', async () => {
  const app = await start(parked(), { resolveRow: async () => { throw new Error('must not run'); } });
  try {
    assert.equal((await app.call('POST', `/unmatched/${U1}`, { contact_id: PRIVATE })).status, 404);
  } finally { await app.close(); }
});

// ── "This is me" / "This is a teammate" on a contact (GET-1228) ────────────────────────────────
test('"This is a teammate" keeps the address as theirs and hides the record; null puts it back', async () => {
  const s = mine();
  const internal = [], hidden = [], restored = [];
  const team = [{ userId: 'u-1', name: 'Ren Ashby', emails: ['ren@fernpoint.example'] }, { userId: 'u-2', name: 'Ida Holm', emails: ['ida@fernpoint.example'] }];
  const app = await start(s, { team, internal, hidden, restored });
  try {
    const r = await app.call('PUT', '/routing/teammate', { contact_id: D, user_id: 'u-2' });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.teammate, r.body.me, r.body.hidden], ['u-2', false, true]);
    assert.deepEqual(s.member_addresses.map(a => [a.user_id, a.email, a.contact_id, a.source, a.set_by]), [['u-2', 'ren.a@mail.example', D, 'manual', 'u-1']]);
    assert.deepEqual(internal, [[D, 'u-2']]);
    assert.deepEqual(hidden, [[D, 'u-2']]);
    const me = await app.call('PUT', '/routing/teammate', { contact_id: D, user_id: 'me' });
    assert.deepEqual([me.body.teammate, me.body.me], ['u-1', true]);
    const back = await app.call('PUT', '/routing/teammate', { contact_id: D, user_id: null });
    assert.deepEqual([back.status, back.body.hidden], [200, false]);
    assert.deepEqual(restored, [D]);
    assert.equal((await app.call('PUT', '/routing/teammate', { contact_id: D, user_id: 'u-9' })).status, 400, 'only a member');
    assert.equal((await app.call('PUT', '/routing/teammate', { contact_id: PRIVATE, user_id: 'me' })).status, 404, 'only a record I can see');
  } finally { await app.close(); }
  const ro = await start(mine(), { writable: false, team });
  try { assert.equal((await ro.call('PUT', '/routing/teammate', { contact_id: D, user_id: 'me' })).status, 403); } finally { await ro.close(); }
});
