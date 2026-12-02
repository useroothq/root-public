// Intelligence · Synthesize (GET-1594): what the buyer did next after each of our touches, and how
// well each pillar lands per slice, with "not enough data" instead of a borrowed number.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainResonance.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RES, OUTCOME_SCORE, windowOf, eventsOf, outcomeOf, resonanceCells, fillTouchOutcomes } from '../dist/brain/resonance.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws-1';
const DAY = 86_400_000;
const T0 = Date.parse('2026-11-01T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const touch = (o = {}) => ({ id: 't1', workspace_id: WS, claim_id: 'c1', row_type: 'touch', side: 'ours', category: 'pitch_line', source_ref: 'source://gmail/m1',
  company_id: 'co-1', contact_id: 'p-1', brain_path: 'brain/pillars/stale-pipeline.md', segment: 'Mid-market', persona: 'RevOps lead', said_at: iso(T0), ...o });

test('the window: 14 days after an email; after a call, until the next meeting with the account, else 14 days', () => {
  assert.equal(windowOf(touch(), []), T0 + RES.emailDays * DAY);
  const call = touch({ source_ref: 'source://fireflies/call-1' });
  const next = { kind: 'meeting', at: T0 + 5 * DAY };
  assert.equal(windowOf(call, [{ kind: 'meeting', at: T0 + 30 * 60_000 }, next]), T0 + 5 * DAY, 'the call itself is not the next meeting');
  assert.equal(windowOf(call, []), T0 + RES.emailDays * DAY);
  assert.equal(windowOf(call, [{ kind: 'meeting', at: T0 + 60 * DAY }]), T0 + RES.callMaxDays * DAY, 'a far next meeting is capped');
});

test('eventsOf reads replies by their signal, meetings, stage moves, deals and claims into one timeline', () => {
  const ev = eventsOf({
    observations: [
      { property: 'interaction.email_received', observed_at: iso(T0 + DAY), raw: { reply_signal: 'positive' }, source_ref: 'source://gmail/m2' },
      { property: 'interaction.email_reply', observed_at: iso(T0 + DAY), raw: { reply_signal: 'objection' } },
      { property: 'interaction.email_received', observed_at: iso(T0 + DAY), raw: { reply_signal: 'auto_reply' } },
      { property: 'interaction.email_sent', observed_at: iso(T0 + DAY), raw: {} },
      { property: 'interaction.meeting_scheduled', observed_at: iso(T0 + 2 * DAY), raw: {} },
      { property: 'interaction.meeting_held', observed_at: iso(T0 + 3 * DAY), raw: {} },
      { property: 'pipeline_stage', value: 'demo', observed_at: iso(T0 + 4 * DAY), raw: {} },
    ],
    deals: [{ outcome: 'won', closed_at: iso(T0 + 20 * DAY) }],
    claims: [{ value: { category: 'buying_signal', metadata: { source_ref: 'source://gmail/m2' } }, computed_at: iso(T0 + DAY) }],
  });
  const kinds = ev.map(e => e.kind).sort();
  assert.deepEqual(kinds, ['booked', 'meeting', 'meeting', 'objection', 'positive_reply', 'signal', 'stage', 'won'].sort());
});

const at = (d) => T0 + d * DAY;
test('outcome: a deal won is strongest; a positive move beats an objection; a negative alone counts; nothing is no reply or quiet', () => {
  const t = touch();
  assert.deepEqual(outcomeOf(t, [{ kind: 'won', at: at(40) }, { kind: 'objection', at: at(2) }], at(100)).outcome, 'won');
  assert.equal(outcomeOf(t, [{ kind: 'lost', at: at(40) }], at(100)).outcome, 'lost');
  assert.equal(outcomeOf(t, [{ kind: 'objection', at: at(2) }, { kind: 'booked', at: at(5) }], at(100)).outcome, 'booked');
  assert.equal(outcomeOf(t, [{ kind: 'objection', at: at(2) }], at(100)).outcome, 'objection');
  assert.equal(outcomeOf(t, [{ kind: 'positive_reply', at: at(20) }], at(100)).outcome, 'no_reply', 'a reply after the window is not this touch\'s; the account was not quiet');
  assert.equal(outcomeOf(t, [], at(100)).outcome, 'quiet');
  assert.equal(outcomeOf(t, [], at(5)), null, 'still inside the window with nothing yet: wait');
  assert.equal(outcomeOf(t, [{ kind: 'booked', at: at(2) }], at(5)).outcome, 'booked', 'a move inside the window settles it early');
  assert.equal(outcomeOf(t, [{ kind: 'won', at: at(RES.dealDays + 5) }], at(200)).outcome, 'quiet', 'a deal won long after is not this touch\'s');
  assert.equal(OUTCOME_SCORE.won, 1);
  assert.ok(OUTCOME_SCORE.quiet < 0 && OUTCOME_SCORE.no_reply === 0);
});

test('outcome: a stage move counts only when it climbs above where the account stood before the touch', () => {
  const t = touch();
  const ev = [{ kind: 'stage', at: at(-10), rank: 4 }, { kind: 'stage', at: at(3), rank: 3 }];
  assert.equal(outcomeOf(t, ev, at(100)).outcome, 'quiet', 'falling back is no advance');
  assert.equal(outcomeOf(t, [...ev, { kind: 'stage', at: at(4), rank: 5 }], at(100)).outcome, 'advanced');
});

test('outcome: an objection in the same conversation as the touch is not the next move', () => {
  const t = touch({ source_ref: 'source://fireflies/call-1' });
  assert.equal(outcomeOf(t, [{ kind: 'objection', at: at(0.01), source_ref: 'source://fireflies/call-1' }], at(100)).outcome, 'quiet');
});

const row = (path, value, outcome, o = {}) => ({ side: 'ours', row_type: 'touch', brain_path: path, segment: value, outcome, outcome_score: OUTCOME_SCORE[outcome], ...o });
test('resonance per pillar and slice; a cell under the minimum says not enough data and never borrows its parent', () => {
  const rows = [
    ...Array.from({ length: RES.minSample }, (_, i) => row('p/a', 'Mid-market', i < 6 ? 'booked' : 'quiet')),
    ...Array.from({ length: 3 }, () => row('p/a', 'Enterprise', 'won')),
    row('p/a', 'Mid-market', null),
    row(null, 'Mid-market', 'won'),
  ];
  const cells = resonanceCells(rows, { slice: 'segment' });
  const mid = cells.find(c => c.brain_path === 'p/a' && c.value === 'Mid-market');
  const ent = cells.find(c => c.brain_path === 'p/a' && c.value === 'Enterprise');
  assert.equal(mid.n, RES.minSample, 'a pending touch is not counted');
  assert.equal(mid.verdict, 'ok');
  assert.equal(mid.positive, 6);
  assert.ok(Math.abs(mid.score - (6 * OUTCOME_SCORE.booked + 2 * OUTCOME_SCORE.quiet) / RES.minSample) < 1e-9);
  assert.equal(ent.verdict, 'not_enough_data');
  assert.equal(ent.score, null);
  assert.equal(ent.n, 3);
  const off = cells.find(c => c.brain_path === null);
  assert.equal(off.label, 'off the Brain', 'lines that matched no file are their own row, the promote quadrant reads it');
  const all = resonanceCells(rows, { slice: null });
  assert.equal(all.find(c => c.brain_path === 'p/a').n, RES.minSample + 3);
});

test('resonance by objection or competitor uses what came up in that conversation; buyer rows and missed rows are not resonance', () => {
  const rows = [row('p/a', null, 'won', { source_ref: 'r1' }), { side: 'buyer', row_type: 'touch', brain_path: 'p/a', outcome: 'won' }, { side: 'ours', row_type: 'missed', brain_path: 'o/x', outcome: 'won' }];
  const cells = resonanceCells(rows, { slice: 'objection', sliceOf: { objection: new Map([['r1', ['brain/objections/too-expensive.md']]]) } });
  assert.deepEqual(cells.map(c => [c.brain_path, c.value, c.n]), [['p/a', 'brain/objections/too-expensive.md', 1]]);
});

// ── The pass ────────────────────────────────────────────────────────────────

test('fillTouchOutcomes writes each settled touch\'s outcome and leaves the open ones for later', async () => {
  const db = memDb({
    pillar_touches: [touch({ id: 't1', claim_id: 'c1' }), touch({ id: 't2', claim_id: 'c2', said_at: iso(T0 + 9 * DAY) }), touch({ id: 't3', claim_id: 'c3', side: 'buyer' })],
    contacts: [{ id: 'p-1', workspace_id: WS, company_id: 'co-1' }],
    observations: [{ id: 'o1', workspace_id: WS, entity_id: 'p-1', kind: 'event', property: 'interaction.meeting_scheduled', observed_at: iso(T0 + 2 * DAY), raw: {} }],
    deal_outcomes: [], claims: [],
  });
  const r = await fillTouchOutcomes(db, WS, { now: T0 + 12 * DAY });
  const t1 = db.tables.pillar_touches.find(x => x.id === 't1');
  const t2 = db.tables.pillar_touches.find(x => x.id === 't2');
  const t3 = db.tables.pillar_touches.find(x => x.id === 't3');
  assert.equal(t1.outcome, 'booked');
  assert.equal(t1.outcome_score, OUTCOME_SCORE.booked);
  assert.equal(t1.outcome_at, iso(T0 + 2 * DAY));
  assert.equal(t2.outcome ?? null, null, 'nine days into its window, nothing yet: still open');
  assert.equal(t3.outcome ?? null, null, 'resonance is how buyers answer our side');
  assert.equal(r.settled, 1);
});

test('a booking counts when it was booked, not when the meeting starts', () => {
  const t = touch();
  const bookedLater = eventsOf({ observations: [{ property: 'interaction.meeting_scheduled', observed_at: iso(at(20)), ingested_at: iso(at(2)), raw: {} }] });
  assert.equal(outcomeOf(t, bookedLater, at(100)).outcome, 'booked', 'booked on day 2 for day 20 answers the day-0 touch');
  const bookedBefore = eventsOf({ observations: [{ property: 'interaction.meeting_scheduled', observed_at: iso(at(5)), ingested_at: iso(at(-3)), raw: {} }] });
  assert.notEqual(outcomeOf(t, bookedBefore, at(100)).outcome, 'booked', 'a demo booked before the touch answers nothing');
});

test('a call followed by a meeting booked long before it is not "booked"', () => {
  const call = touch({ source_ref: 'source://fireflies/call-1' });
  const ev = eventsOf({ observations: [{ property: 'interaction.meeting_scheduled', observed_at: iso(at(7)), ingested_at: iso(at(-40)), raw: {} }] });
  assert.notEqual(outcomeOf(call, ev, at(100)).outcome, 'booked');
});

test('LinkedIn and outbound-tool replies count as replies', () => {
  const t = touch({ source_ref: 'source://heyreach/m1' });
  for (const property of ['interaction.linkedin_message_received', 'interaction.linkedin_reply', 'interaction.reply']) {
    assert.equal(outcomeOf(t, eventsOf({ observations: [{ property, observed_at: iso(at(2)), raw: {} }] }), at(100)).outcome, 'replied', property);
  }
  assert.equal(outcomeOf(t, eventsOf({ observations: [{ property: 'interaction.positive_reply', observed_at: iso(at(2)), raw: {} }] }), at(100)).outcome, 'positive_reply');
});

test('a buying signal from the same call is not the call\'s outcome', () => {
  const call = touch({ source_ref: 'source://fireflies/call-1' });
  const ev = eventsOf({ claims: [{ value: { category: 'buying_signal', metadata: { source_ref: 'source://fireflies/call-1' } }, computed_at: iso(at(0.001)) }] });
  assert.equal(outcomeOf(call, ev, at(100)).outcome, 'quiet');
});

test('the pass: cancelled bookings drop out, the stage baseline reaches back past the window, and people outside the People view count', async () => {
  const db = memDb({
    pillar_touches: [touch({ id: 't1' }), touch({ id: 't2', company_id: 'co-2', contact_id: null })],
    contacts: [{ id: 'p-1', workspace_id: WS, company_id: 'co-1' }],
    relationships: [{ id: 'r1', workspace_id: WS, from_entity_id: 'cold-1', to_entity_id: 'co-2', type: 'works_at', valid_to: null }],
    observations: [
      { id: 'o1', workspace_id: WS, entity_id: 'p-1', property: 'interaction.meeting_scheduled', observed_at: iso(at(6)), ingested_at: iso(at(1)), source: 'calcom', raw: {} },
      { id: 'o2', workspace_id: WS, entity_id: 'p-1', property: 'interaction.meeting_cancelled', observed_at: iso(at(6)), source: 'calcom', raw: {} },
      { id: 'o3', workspace_id: WS, entity_id: 'p-1', property: 'pipeline_stage', value: 'demo', observed_at: iso(at(-200)) },
      { id: 'o4', workspace_id: WS, entity_id: 'p-1', property: 'pipeline_stage', value: 'discovery', observed_at: iso(at(3)) },
      { id: 'o5', workspace_id: WS, entity_id: 'cold-1', property: 'interaction.linkedin_reply', observed_at: iso(at(2)), raw: { reply_signal: 'positive' } },
    ],
    deal_outcomes: [], claims: [],
  });
  await fillTouchOutcomes(db, WS, { now: at(100) });
  assert.equal(db.tables.pillar_touches.find(x => x.id === 't1').outcome, 'quiet', 'the booking was cancelled; discovery is below the demo it stood at');
  assert.equal(db.tables.pillar_touches.find(x => x.id === 't2').outcome, 'positive_reply', 'a cold contact who works there replied');
});
