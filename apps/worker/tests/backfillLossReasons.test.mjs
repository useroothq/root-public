// The one-time loss-reason pass (GET-1847): for each deal that did not close, read only its last
// conversations before the close, print the reason in a dry run, file it with --apply, and skip what
// was read already. On an in-memory database (rows hold only columns in supabase/schema.sql); the
// model is a fake. Invented names only. Run: node --test apps/worker/tests/backfillLossReasons.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfillLossReasons, judgeLostDeals, args, emailLines, ownWords, senderName, callPeople, REBUILD_HINT } from '../src/backfillLossReasons.mjs';
import { statedReasonsByDeal } from '../src/workers/closeRecords.mjs';
import { lossReasonProperty, LOSS_JUDGE_PROPERTY, LOSS_JUDGE_VERSION } from '@useroothq/core';

const WS = 'ws-1';
const CLOSE = '2026-10-30T12:00:00.000Z';
const ago = (days) => new Date(Date.parse(CLOSE) - days * 86_400_000).toISOString();

/** A column or a json path ("value->metadata->>source_ref", "raw->>thread_id") off a row. */
function at(row, path) {
  const parts = String(path).split(/->>?/);
  let v = row[parts[0]];
  for (const p of parts.slice(1)) v = v == null ? undefined : v[p];
  return v;
}

/** Enough of the Supabase client: filters with json paths, order, limit, upsert on a conflict key. */
function fakeDb(tables) {
  const writes = [];
  const from = (name) => {
    const rows = (tables[name] ??= []);
    const filters = [];
    let op = 'select', payload = null, opts = null, lim = null, order = null;
    const q = {
      select() { return q; },
      eq(c, v) { filters.push(r => at(r, c) === v); return q; },
      neq(c, v) { filters.push(r => at(r, c) !== v); return q; },
      in(c, vs) { filters.push(r => vs.includes(at(r, c))); return q; },
      is(c, v) { filters.push(r => (at(r, c) ?? null) === v); return q; },
      not(c, o, v) { if (o === 'is') filters.push(r => (at(r, c) ?? null) !== v); return q; },
      lte(c, v) { filters.push(r => String(at(r, c)) <= String(v)); return q; },
      like(c, p) { const re = new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`); filters.push(r => re.test(String(at(r, c) ?? ''))); return q; },
      order(c, o) { order = { c, asc: o?.ascending !== false }; return q; },
      limit(n) { lim = n; return q; },
      upsert(v, o) { op = 'upsert'; payload = v; opts = o; return q; },
      update(v) { op = 'update'; payload = v; return q; },
      then(res, rej) {
        let data = null;
        if (op === 'select') {
          data = rows.filter(r => filters.every(f => f(r)));
          if (order) data.sort((a, b) => (order.asc ? 1 : -1) * String(at(a, order.c)).localeCompare(String(at(b, order.c))));
          if (lim != null) data = data.slice(0, lim);
        } else if (op === 'upsert') {
          const keys = opts.onConflict.split(',');
          const hit = rows.find(r => keys.every(k => r[k] === payload[k]));
          if (hit) Object.assign(hit, payload); else rows.push({ id: `cl-${rows.length + 1}`, ...payload });
          writes.push({ table: name, op, row: payload });
        } else if (op === 'update') {
          for (const r of rows.filter(r => filters.every(f => f(r)))) Object.assign(r, payload);
          writes.push({ table: name, op, set: payload });
        }
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { tables, writes, from };
}

const transcript = (lines) => `Transcript\n${lines.join('\n')}`;

function seed() {
  return {
    // deal_outcomes: deal_id, entity_id, outcome, closed_at (+ the rest of the row, as the table has it).
    deal_outcomes: [
      { id: 'o1', workspace_id: WS, entity_id: 'co-harborline', deal_id: 'deal-h', outcome: 'lost', closed_at: CLOSE, opened_at: ago(120), outcome_key: 'k1', source: 'graph' },
      { id: 'o2', workspace_id: WS, entity_id: 'co-brindle', deal_id: 'deal-b', outcome: 'no_decision', closed_at: ago(10), opened_at: ago(90), outcome_key: 'k2', source: 'graph' },
      { id: 'o3', workspace_id: WS, entity_id: 'co-won', deal_id: 'deal-w', outcome: 'won', closed_at: CLOSE, opened_at: ago(90), outcome_key: 'k3', source: 'graph' },
    ],
    claims: [
      { id: 'n1', workspace_id: WS, entity_id: 'deal-h', property: 'name', value: 'Harborline rollout', invalid_at: null },
      // The call transcript, filed as a notes document.
      { id: 'doc1', workspace_id: WS, entity_id: 'c-mara', property: 'note.doc1', invalid_at: null,
        value: { content: transcript([
          'Theo Bramwell: Where did you land on the rollout?',
          'Mara Fenwick: Honestly, nobody wants to own it. It has been sitting there.',
          'Theo Bramwell: Sounds like budget is tight this year?',
          'Mara Fenwick: It is not the money. Nobody wants to own it, so we will revisit next year.',
        ]), metadata: { source_ref: 'source://fireflies/h-last', doc_type: 'transcript' } } },
      { id: 'doc2', workspace_id: WS, entity_id: 'c-mara', property: 'note.doc2', invalid_at: null,
        value: { content: transcript([
          'Theo Bramwell: Any questions on security?',
          'Mara Fenwick: Does the data leave the EU?',
          'Theo Bramwell: No, it stays in Frankfurt.',
          'Mara Fenwick: Good, that settles it.',
        ]), metadata: { source_ref: 'source://fireflies/h-early', doc_type: 'transcript' } } },
    ],
    conversations: [
      { id: 'cv1', workspace_id: WS, ref: 'source://fireflies/h-last', kind: 'call', tool: 'fireflies', title: 'Harborline check-in', occurred_at: ago(5), account_id: 'co-harborline',
        participants: [{ entity_id: 'c-mara', name: 'Mara Fenwick', side: 'them' }] },
      { id: 'cv2', workspace_id: WS, ref: 'source://fireflies/h-early', kind: 'call', tool: 'fireflies', title: 'Security review', occurred_at: ago(40), account_id: 'co-harborline',
        participants: [{ entity_id: 'c-mara', name: 'Mara Fenwick', side: 'them' }] },
      { id: 'cv3', workspace_id: WS, ref: 'source://fireflies/h-old', kind: 'call', tool: 'fireflies', title: 'Kickoff', occurred_at: ago(100), account_id: 'co-harborline', participants: [] },
      { id: 'cv4', workspace_id: WS, ref: 'source://fireflies/h-after', kind: 'call', tool: 'fireflies', title: 'After the close', occurred_at: ago(-5), account_id: 'co-harborline', participants: [] },
      { id: 'cv5', workspace_id: WS, ref: 'source://gmail/thread-b', kind: 'email_thread', tool: 'gmail', title: 'Re: next steps', occurred_at: ago(12), account_id: 'co-brindle', participants: [] },
    ],
    observations: [
      { id: 'm1', workspace_id: WS, entity_id: 'c-ivo', property: 'interaction.email_received', observed_at: ago(14),
        raw: { thread_id: 'thread-b', from: 'Ivo Tallis <ivo@brindle.example>', text: 'We looked again. Tallowry Notes already covers what we need, the renewal includes it.\n\nOn Tue, Theo wrote:\n> any update?' } },
      { id: 'm2', workspace_id: WS, entity_id: 'c-ivo', property: 'interaction.email_sent', observed_at: ago(13),
        raw: { thread_id: 'thread-b', from: 'Theo Bramwell <theo@ours.example>', text: 'Understood. Is it the budget?' } },
    ],
    workspace_members: [{ workspace_id: WS, user_id: 'u-theo', users: { name: 'Theo Bramwell', email: 'theo@ours.example' } }],
  };
}

/** The fake model: answers from the conversation it is shown. */
function fakeAsk(calls) {
  return async (pass, model, system, user) => {
    calls.push({ pass, model, user });
    if (/nobody wants to own it/i.test(user)) return { parsed: { loss_reason: { kind: 'no_decision', quote: 'Nobody wants to own it, so we will revisit next year', lines: ['L4'], speaker: 'p1' } } };
    if (/already covers/i.test(user)) return { parsed: { loss_reason: { kind: 'competitor', competitor: 'Tallowry Notes', quote: 'already covers what we need, the renewal includes it', lines: ['L1'], speaker: 'p1' } } };
    return { parsed: { loss_reason: { kind: 'none' } } };
  };
}

test('a dry run reads the last two conversations before each lost close, prints the reason and writes nothing', async () => {
  const db = fakeDb(seed());
  const calls = [];
  const logs = [];
  const r = await backfillLossReasons(db, WS, { ask: fakeAsk(calls), model: 'm-1', ourCompany: 'Lumen', log: (l) => logs.push(l) });
  assert.equal(r.deals, 2, 'won deals are not read');
  assert.equal(calls.length, 3, 'two calls for one deal (not the one after the close, not the third), one thread for the other');
  assert.ok(calls.every(c => c.pass === 'loss_reason' && c.model === 'm-1'));
  assert.equal(db.writes.length, 0);
  const h = r.rows.find(x => x.ref === 'source://fireflies/h-last');
  assert.equal(h.kind, 'no_decision');
  assert.equal(h.deal, 'Harborline rollout');
  assert.equal(r.rows.find(x => x.ref === 'source://fireflies/h-early').kind, 'none');
  const f = r.rows.find(x => x.deal_id === 'deal-b');
  assert.equal(f.kind, 'competitor');
  assert.equal(f.competitor, 'Tallowry Notes');
  assert.ok(logs.some(l => l.includes('deal-h (Harborline rollout)') && l.includes('no_decision') && l.includes('"Nobody wants to own it')));
  assert.ok(logs.some(l => l.includes('competitor · Tallowry Notes')));
  // The thread is read as messages: theirs, then ours, the quoted history left out.
  const thread = calls.find(c => c.user.includes('already covers')).user;
  assert.match(thread, /L1 \[[\d-]+\] Ivo Tallis \(p1\): We looked again/);
  assert.match(thread, /L2 \[[\d-]+\] Theo Bramwell \(u1\): Understood/);
  assert.doesNotMatch(thread, /any update/);
});

test('--apply files one fact per deal per conversation; a second run reads nothing again; --force does', async () => {
  const db = fakeDb(seed());
  const calls = [];
  const r = await backfillLossReasons(db, WS, { ask: fakeAsk(calls), model: 'm', apply: true });
  assert.equal(r.filed, 3);
  const stated = db.tables.claims.filter(c => c.property.startsWith('deal.loss_reason_stated.'));
  assert.equal(stated.length, 3);
  const last = stated.find(c => c.property === lossReasonProperty('source://fireflies/h-last'));
  assert.equal(last.entity_id, 'deal-h');
  assert.equal(last.value.kind, 'no_decision');
  assert.equal(last.value.source_ref, 'source://fireflies/h-last');
  assert.equal(last.value.said_at, ago(5));
  assert.equal(stated.find(c => c.property === lossReasonProperty('source://fireflies/h-early')).value.kind, 'none');
  const brindle = stated.find(c => c.entity_id === 'deal-b').value;
  assert.equal(brindle.kind, 'competitor');
  assert.equal(brindle.competitor.said_as, 'Tallowry Notes');

  // What the close-record rebuild reads: the stated reasons per deal, the "none" marker left out.
  const byDeal = statedReasonsByDeal(stated);
  assert.deepEqual(byDeal.get('deal-h').map(s => s.kind), ['no_decision']);
  assert.equal(byDeal.get('deal-b')[0].competitor, brindle.competitor.name);

  const again = await backfillLossReasons(db, WS, { ask: fakeAsk([]), model: 'm', apply: true });
  assert.equal(again.read, 0);
  assert.equal(again.skipped, 3, 'idempotent: every conversation already read');
  const forced = await backfillLossReasons(db, WS, { ask: fakeAsk([]), model: 'm', apply: true, force: true });
  assert.equal(forced.read, 3);
  assert.equal(db.tables.claims.filter(c => c.property.startsWith('deal.loss_reason_stated.')).length, 3, 'replaced, not added');
});

test('--limit, --deal and --per-deal narrow the pass; a model that fails is counted, not fatal', async () => {
  const one = await backfillLossReasons(fakeDb(seed()), WS, { ask: fakeAsk([]), model: 'm', limit: 1 });
  assert.equal(one.deals, 1);
  assert.equal(one.rows[0].deal_id, 'deal-h', 'newest close first');
  const deal = await backfillLossReasons(fakeDb(seed()), WS, { ask: fakeAsk([]), model: 'm', deal: 'deal-b' });
  assert.deepEqual(deal.rows.map(x => x.deal_id), ['deal-b']);
  const per = await backfillLossReasons(fakeDb(seed()), WS, { ask: fakeAsk([]), model: 'm', perDeal: 1, deal: 'deal-h' });
  assert.deepEqual(per.rows.map(x => x.ref), ['source://fireflies/h-last']);
  const broken = await backfillLossReasons(fakeDb(seed()), WS, { ask: async () => { throw new Error('door closed'); }, model: 'm', log: () => {} });
  assert.equal(broken.failed, 3);
  assert.equal(broken.read, 0);
});

test('args, email helpers, call people and the rebuild command', () => {
  assert.deepEqual(args(['--workspace', 'w', '--apply', '--limit', '5', '--per-deal', '1', '--rebuild']),
    { apply: true, force: false, rebuild: true, rebuildOnly: false, judge: false, limit: 5, perDeal: 1, deal: null, model: null, workspace: 'w' });
  assert.equal(args(['--workspace', 'w', '--rebuild-only']).rebuildOnly, true);
  assert.equal(args(['--workspace', 'w']).apply, false, 'a dry run by default');
  assert.equal(senderName('Ivo Tallis <ivo@brindle.example>'), 'Ivo Tallis');
  assert.equal(senderName('ivo@brindle.example'), 'ivo@brindle.example');
  assert.equal(ownWords('Thanks.\nNot now.\n\nOn Mon, Theo wrote:\n> hello'), 'Thanks. Not now.');
  assert.equal(emailLines([]), null);
  const people = callPeople([{ user_id: 'u', users: { name: 'Theo Bramwell', email: 'theo@ours.example' } }], [{ entity_id: 'c1', name: 'Mara Fenwick', side: 'them' }, { name: 'Theo Bramwell', side: 'us' }]);
  assert.deepEqual(people.map(p => [p.ref, p.name, p.side]), [['u1', 'Theo Bramwell', 'us'], ['p1', 'Mara Fenwick', 'them']]);
  assert.equal(REBUILD_HINT('w-1'), 'node src/backfillLossReasons.mjs --workspace w-1 --rebuild-only');
});

test('judgeLostDeals: judges each lost deal from its facts once, files the verdict with its version and facts hash, and judges again only when the facts change (GET-1855)', async () => {
  const db = fakeDb(seed());
  db.tables.claims.push(
    { id: 'f1', workspace_id: WS, entity_id: 'co-harborline', property: 'note.f1', invalid_at: null, valid_from: ago(12),
      value: { category: 'risk_signal', content: 'Evaluation stopped; nobody wants to own it', metadata: { quote: 'nobody wants to own it', source_ref: 'source://fireflies/h-last', occurred_at: ago(12), speaker: 'Mara Fenwick' } } },
    { id: 'f2', workspace_id: WS, entity_id: 'co-brindle', property: 'note.f2', invalid_at: null, valid_from: ago(20),
      value: { category: 'competitor', content: 'Fernpoint added an onboarding module at no extra cost', metadata: { source_ref: 'source://fireflies/b-1', occurred_at: ago(20) } } },
  );
  let asks = 0;
  const ask = async (pass, model, system, user) => {
    asks++;
    const kind = /Fernpoint/.test(user) ? 'competitor' : 'no_decision';
    return { text: '', parsed: { loss_judgment: { kind, competitor: kind === 'competitor' ? 'Fernpoint' : null, basis: 'stated', facts: ['F1'], why: 'x' } } };
  };
  const first = await judgeLostDeals(db, WS, { ask, model: 'm', apply: true, log: () => {} });
  assert.equal(first.deals, 2, 'the won deal is not judged');
  assert.equal(first.judged, 2);
  assert.equal(first.filed, 2);
  assert.equal(asks, 6, 'three votes per deal');
  const filed = db.tables.claims.filter(c => c.property === LOSS_JUDGE_PROPERTY);
  assert.deepEqual(filed.map(c => [c.entity_id, c.value.kind]).sort(), [['deal-b', 'competitor'], ['deal-h', 'no_decision']]);
  assert.ok(filed.every(c => c.value.judge_version === LOSS_JUDGE_VERSION && c.value.facts_hash));

  const again = await judgeLostDeals(db, WS, { ask, model: 'm', apply: true, log: () => {} });
  assert.equal(again.skipped, 2, 'same facts, same version: not asked again');
  assert.equal(asks, 6);

  db.tables.claims.push({ id: 'f3', workspace_id: WS, entity_id: 'co-harborline', property: 'note.f3', invalid_at: null, valid_from: ago(5),
    value: { category: 'budget', content: 'Finance froze every new tool', metadata: { occurred_at: ago(5), source_ref: 'source://fireflies/h-2' } } });
  const changed = await judgeLostDeals(db, WS, { ask, model: 'm', apply: true, log: () => {} });
  assert.equal(changed.judged, 1, 'the deal whose facts changed');
  assert.equal(changed.skipped, 1);
  const dry = await judgeLostDeals(fakeDb(seed()), WS, { ask, model: 'm', log: () => {} });
  assert.equal(dry.no_facts, 2, 'no facts, no ask');
});
