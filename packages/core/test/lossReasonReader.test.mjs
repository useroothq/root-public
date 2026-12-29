// The reason they gave (GET-1847): a small pass reads the last conversations before a lost deal closed
// and files the buyer's own reason on the deal; the main loss reason prefers it over the word rules,
// which stay as they were when there is none. Invented names only.
// Run: node --test packages/core/test/lossReasonReader.test.mjs (after npx tsc in packages/core)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  lossDealsFor, lossReadLines, buildLossReasonPrompt, checkLossReason, readLossReason, lossReasonFact, fileLossReasons,
  statedReasonFromClaim, lossReasonProperty, LOSS_REASON_STATED_PREFIX, STATED_KINDS,
} from '../dist/engineV2/lossReason.mjs';
import { primaryLossReason, primaryReasonFact } from '../dist/services/lossReason.mjs';
import { buildCloseRecord } from '../dist/services/dealCloseRecord.js';

const CLOSE = '2026-10-30T12:00:00.000Z';
const ago = (days) => new Date(Date.parse(CLOSE) - days * 86_400_000).toISOString();

const PEOPLE = [
  { ref: 'u1', name: 'Theo Bramwell', side: 'us', id: 'us-1', aliases: [] },
  { ref: 'p1', name: 'Mara Fenwick', side: 'them', id: 'c-mara', company: 'Harborline' },
];
const TRANSCRIPT = `Theo Bramwell: Thanks for making time. Where did you land?
Mara Fenwick: Honestly, nobody wants to own it. It has been sitting there since the offsite.
Theo Bramwell: Sounds like budget is tight this year?
Mara Fenwick: It's not the money. Nobody wants to own it, so we'll revisit next year.
Theo Bramwell: Understood, I'll check back in January.`;

const read = () => lossReadLines({ content: TRANSCRIPT, people: PEOPLE });

test('lossDealsFor: a deal that did not close, with this conversation in the window before its close', () => {
  const deals = [
    { deal_id: 'd-lost', outcome: 'lost', closed_at: CLOSE },
    { deal_id: 'd-nodec', outcome: 'no_decision', closed_at: CLOSE },
    { deal_id: 'd-won', outcome: 'won', closed_at: CLOSE },
    { deal_id: 'd-later', outcome: 'lost', closed_at: '2027-06-01T00:00:00.000Z' },
  ];
  assert.deepEqual(lossDealsFor(deals, ago(10)).map(d => d.deal_id), ['d-lost', 'd-nodec']);
  assert.deepEqual(lossDealsFor(deals, ago(60)), [], 'too long before the close');
  assert.deepEqual(lossDealsFor(deals, new Date(Date.parse(CLOSE) + 3 * 86_400_000).toISOString()), [], 'after the close');
  assert.deepEqual(lossDealsFor(deals, null), []);
});

test('the prompt carries the rules, the deal, the competitors on file and the numbered lines', () => {
  const { lines, roster } = read();
  const p = buildLossReasonPrompt({ ourCompany: 'Lumen', whatWeSell: 'deal notes', date: ago(3), deals: [{ name: 'Harborline rollout', outcome: 'lost', closed_at: CLOSE }],
    competitorNames: ['Fernpoint Notes'], roster, lines });
  for (const rule of ['Only the buyer\'s words count', 'A question or a hypothetical is not a reason', 'is not who', 'already does the job',
    'nobody wants to own it', 'revisit next year', '"loss_reason"']) {
    assert.ok(p.system.toLowerCase().includes(rule.toLowerCase()), `the prompt says: ${rule}`);
  }
  assert.match(p.system, /Harborline rollout/);
  assert.match(p.system, /Fernpoint Notes/);
  for (const k of STATED_KINDS) assert.ok(p.system.includes(`  ${k}`), `the prompt lists the kind ${k}`);
  assert.match(p.user, /^CONVERSATION/);
  assert.match(p.user, /L2 Mara Fenwick \(p1\): Honestly, nobody wants to own it/);
});

test('checkLossReason keeps a reason in the buyer\'s words, tied to its line', () => {
  const { lines, roster } = read();
  const r = checkLossReason({ loss_reason: { kind: 'no_decision', competitor: null, quote: 'Nobody wants to own it, so we\'ll revisit next year', lines: ['L4'], speaker: 'p1', why: 'Nobody owns it; parked until next year' } }, { lines, roster });
  assert.deepEqual(r, { kind: 'no_decision', competitor: null, quote: 'Nobody wants to own it, so we\'ll revisit next year', lines: ['L4'], speaker: 'Mara Fenwick', speaker_ref: 'p1', why: 'Nobody owns it; parked until next year' });
});

test('checkLossReason: no field (an older model), none, an unknown kind, a made-up quote or our own words are no reason', () => {
  const { lines, roster } = read();
  assert.equal(checkLossReason({ items: [] }, { lines, roster }), null, 'an answer without loss_reason is tolerated');
  assert.equal(checkLossReason(null, { lines, roster }), null);
  assert.equal(checkLossReason({ loss_reason: null }, { lines, roster }), null);
  assert.equal(checkLossReason({ loss_reason: { kind: 'none' } }, { lines, roster }), null);
  assert.equal(checkLossReason({ loss_reason: { kind: 'vibes', quote: 'Nobody wants to own it', lines: ['L2'] } }, { lines, roster }), null);
  assert.equal(checkLossReason({ loss_reason: { kind: 'budget', quote: 'We ran out of money for this', lines: ['L4'] } }, { lines, roster }), null, 'not in the conversation');
  assert.equal(checkLossReason({ loss_reason: { kind: 'budget', quote: 'Sounds like budget is tight this year', lines: ['L3'] } }, { lines, roster }), null, 'our side said it');
});

test('checkLossReason finds the quote on another line when the cited one is wrong, and names a competitor only for a competitor', () => {
  const { lines, roster } = read();
  const r = checkLossReason({ loss_reason: { kind: 'no_decision', competitor: 'Fernpoint', quote: 'nobody wants to own it. It has been sitting there', lines: ['L5'] } }, { lines, roster });
  assert.equal(r.lines[0], 'L2');
  assert.equal(r.competitor, null);
  const c = checkLossReason({ loss_reason: { kind: 'competitor', competitor: 'unknown', quote: 'Nobody wants to own it', lines: ['L4'] } }, { lines, roster });
  assert.equal(c.competitor, null, 'a placeholder is no name');
});

test('readLossReason asks once on the pass "loss_reason" and returns the checked reason', async () => {
  const { lines, roster } = read();
  const asked = [];
  const ask = async (pass, model, system, user) => {
    asked.push({ pass, model, system, user });
    return { parsed: { loss_reason: { kind: 'no_decision', quote: 'Nobody wants to own it', lines: ['L4'], speaker: 'p1' } } };
  };
  const { reason } = await readLossReason({ ask, model: 'm-1', lines, roster, deals: [{ outcome: 'lost', closed_at: CLOSE }], ourCompany: 'Lumen', date: ago(3) });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].pass, 'loss_reason');
  assert.equal(asked[0].model, 'm-1');
  assert.equal(reason.kind, 'no_decision');
  const none = await readLossReason({ ask: async () => ({ parsed: { frame: {} } }), model: 'm', lines, roster, ourCompany: 'Lumen' });
  assert.equal(none.reason, null, 'an answer without the field files nothing');
  const empty = await readLossReason({ ask: async () => { throw new Error('never asked'); }, model: 'm', lines: [], roster: [] });
  assert.equal(empty.reason, null);
});

/** Enough of the Supabase client for assertClaims: upsert on (workspace_id, entity_id, property) and invalidate. */
function claimsDb(rows = []) {
  return {
    rows,
    from(table) {
      assert.equal(table, 'claims');
      const filters = [];
      let op = null, payload = null, opts = null;
      const q = {
        upsert(v, o) { op = 'upsert'; payload = v; opts = o; return q; },
        update(v) { op = 'update'; payload = v; return q; },
        eq(c, v) { filters.push(r => r[c] === v); return q; },
        is(c, v) { filters.push(r => (r[c] ?? null) === v); return q; },
        then(res, rej) {
          if (op === 'upsert') {
            const keys = opts.onConflict.split(',');
            const hit = rows.find(r => keys.every(k => r[k] === payload[k]));
            if (hit) Object.assign(hit, payload); else rows.push({ id: `cl-${rows.length + 1}`, ...payload });
          } else if (op === 'update') for (const r of rows.filter(r => filters.every(f => f(r)))) Object.assign(r, payload);
          return Promise.resolve({ data: null, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

test('fileLossReasons files one fact per deal per conversation, resolves the competitor, and a re-read replaces it', async () => {
  const db = claimsDb();
  const reason = { kind: 'competitor', competitor: 'fernpoint notes', quote: 'Fernpoint already covers it', lines: ['L7'], speaker: 'Mara Fenwick', why: 'Their Fernpoint renewal covers it' };
  const deals = [{ deal_id: 'deal-1', outcome: 'lost', closed_at: CLOSE }, { deal_id: 'deal-2', outcome: 'no_decision', closed_at: CLOSE }];
  const resolve = async (_sb, ws, kind, name) => { assert.equal(kind, 'competitor'); return { entityId: 'me-fernpoint', canonicalName: 'Fernpoint Notes' }; };
  const n = await fileLossReasons(db, 'ws-1', { reason, deals, sourceRef: 'source://fireflies/call-9', title: 'Harborline check-in', occurredAt: ago(4), resolve });
  assert.equal(n, 2);
  assert.equal(db.rows.length, 2);
  const row = db.rows[0];
  assert.equal(row.entity_id, 'deal-1');
  assert.equal(row.property, lossReasonProperty('source://fireflies/call-9'));
  assert.ok(row.property.startsWith(LOSS_REASON_STATED_PREFIX));
  assert.equal(row.value.kind, 'competitor');
  assert.deepEqual(row.value.competitor, { name: 'Fernpoint Notes', said_as: 'fernpoint notes', market_entity_id: 'me-fernpoint' });
  assert.equal(row.value.quote, 'Fernpoint already covers it');
  assert.equal(row.value.source_ref, 'source://fireflies/call-9');
  assert.equal(row.value.said_at, ago(4));
  assert.equal(row.value.deal_id, 'deal-1');

  // The same conversation read again: one fact still, now what the new read says.
  await fileLossReasons(db, 'ws-1', { reason: { ...reason, kind: 'budget', competitor: null }, deals: deals.slice(0, 1), sourceRef: 'source://fireflies/call-9', occurredAt: ago(4), resolve });
  assert.equal(db.rows.filter(r => r.entity_id === 'deal-1').length, 1);
  assert.equal(db.rows[0].value.kind, 'budget');
  assert.equal(db.rows[0].value.competitor, null);
  // Read again and no reason now: the earlier one does not stand; the "none" marker says it was read.
  assert.equal(await fileLossReasons(db, 'ws-1', { reason: null, deals: deals.slice(0, 1), sourceRef: 'source://fireflies/call-9', occurredAt: ago(4) }), 0);
  assert.equal(db.rows[0].value.kind, 'none');
  assert.equal(statedReasonFromClaim(db.rows[0]), null, 'the marker is never a reason');

  // A competitor that cannot be resolved still files, without an entity id; a dry run writes nothing.
  const db2 = claimsDb();
  await fileLossReasons(db2, 'ws-1', { reason, deals: deals.slice(0, 1), sourceRef: 'r', occurredAt: ago(4), resolve: async () => { throw new Error('no table'); } });
  assert.equal(db2.rows[0].value.competitor.market_entity_id, null);
  const db3 = claimsDb();
  await fileLossReasons(db3, 'ws-1', { reason, deals, sourceRef: 'r', dry: true, resolve: async () => { throw new Error('never in a dry run'); } });
  assert.equal(db3.rows.length, 0);
});

test('statedReasonFromClaim reads a filed fact back, and nothing else', () => {
  const value = lossReasonFact({ kind: 'competitor', competitor: 'Fernpoint', quote: 'Fernpoint covers it', lines: ['L2'], speaker: 'Mara Fenwick', why: 'Fernpoint covers it' },
    { deal: { deal_id: 'deal-1', outcome: 'lost', closed_at: CLOSE }, sourceRef: 'call:9', occurredAt: ago(2), marketEntityId: 'me-1' });
  assert.deepEqual(statedReasonFromClaim({ id: 'cl-1', value }), {
    id: 'cl-1', kind: 'competitor', competitor: 'Fernpoint', competitor_entity_id: 'me-1', quote: 'Fernpoint covers it', text: 'Fernpoint covers it', source_ref: 'call:9', said_at: ago(2),
  });
  assert.equal(statedReasonFromClaim({ id: 'x', value: { kind: 'unexplained' } }), null);
  assert.equal(statedReasonFromClaim({ id: 'x', value: 'Lost to competitor' }), null);
});

// ── primaryLossReason prefers the stated reason ─────────────────────────────────────────────

const base = { outcome: 'lost', openedAt: ago(120), closedAt: CLOSE, touches: [ago(2)] };
// What the rules alone call this deal: an old security question, said in decision words near the close.
const RULE_CLAIMS = [
  { id: 's1', category: 'objection', content: 'Failed the security review on data residency', at: ago(6), status: 'open' },
];

test('the stated reason wins over the rules, with basis stated and its quote and source', () => {
  assert.equal(primaryLossReason({ ...base, claims: RULE_CLAIMS }).key, 'security', 'the rules alone');
  const r = primaryLossReason({ ...base, claims: RULE_CLAIMS, stated: [
    { id: 'st1', kind: 'no_decision', quote: 'Nobody wants to own it', text: 'Nobody owns it', source_ref: 'call:last', said_at: ago(3) },
  ] });
  assert.equal(r.key, 'no_decision');
  assert.equal(r.basis, 'stated');
  assert.equal(r.reader, true);
  assert.equal(r.quote, 'Nobody wants to own it');
  assert.equal(r.text, 'Nobody owns it');
  assert.equal(r.source_ref, 'call:last');
  assert.equal(r.claim_id, 'st1');
  assert.equal(r.days_before_close, 3);
  assert.equal(r.competitor, null);
});

test('several stated reasons: the latest conversation before the close wins; one after the close does not count', () => {
  const r = primaryLossReason({ ...base, claims: [], stated: [
    { id: 'a', kind: 'budget', quote: 'The price is high', said_at: ago(20) },
    { id: 'b', kind: 'competitor', competitor: 'Fernpoint Notes', competitor_entity_id: 'me-1', quote: 'Fernpoint already covers it', said_at: ago(5) },
    { id: 'c', kind: 'timing', quote: 'We are busy', said_at: new Date(Date.parse(CLOSE) + 5 * 86_400_000).toISOString() },
  ] });
  assert.equal(r.key, 'competitor');
  assert.equal(r.competitor, 'Fernpoint Notes');
  assert.equal(r.competitor_entity_id, 'me-1');
  assert.equal(r.claim_id, 'b');
});

test('with no stated reason (or only unusable ones) the rules decide exactly as before', () => {
  const before = primaryLossReason({ ...base, claims: RULE_CLAIMS });
  for (const stated of [undefined, [], [{ id: 'z', kind: 'unexplained', said_at: ago(2) }], [{ id: 'y', kind: 'budget', said_at: null }]]) {
    const r = primaryLossReason({ ...base, claims: RULE_CLAIMS, stated });
    assert.deepEqual({ ...r, reader: undefined }, { ...before, reader: undefined });
    assert.equal(r.reader, false);
  }
  // A quiet deal with no stated reason is still no decision by silence.
  const quiet = primaryLossReason({ ...base, touches: [ago(40)], claims: [] });
  assert.equal(quiet.basis, 'silence');
});

test('the CRM reason still sits beside a stated reason, and the fact on the deal says it came from the reader', () => {
  const r = primaryLossReason({ ...base, claims: [], repReason: 'Budget', stated: [{ id: 'b', kind: 'competitor', competitor: 'Fernpoint', quote: 'Fernpoint covers it', said_at: ago(5) }] });
  assert.equal(r.crm.verdict, 'contradicts');
  const f = primaryReasonFact(r, { outcome: 'lost', closedAt: CLOSE });
  assert.equal(f.reason_kind, 'competitor');
  assert.equal(f.basis, 'stated');
  assert.equal(f.from_reader, true);
  assert.equal(f.competitor.name, 'Fernpoint');
});

test('buildCloseRecord passes the stated reasons through to the main reason', () => {
  const rec = buildCloseRecord({ ...base, closeDateChanges: [], claims: RULE_CLAIMS,
    statedReasons: [{ id: 'st', kind: 'no_decision', quote: 'Nobody wants to own it', said_at: ago(3) }] });
  assert.equal(rec.primary_reason.key, 'no_decision');
  assert.equal(rec.primary_reason.reader, true);
  assert.equal(buildCloseRecord({ ...base, closeDateChanges: [], claims: RULE_CLAIMS }).primary_reason.key, 'security');
});
