// Intelligence · Map (GET-1593): every claim from a conversation, ours and the buyer's, tagged to the
// Brain file it used or raised, and our side scored against the account's Brain cell.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainMap.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapEntries, brainRev, revFor, kindsFor, MAP, MAP_BY_CATEGORY, shortlist, decideMatch, judgeMapPrompt, parseMapJudge, adherenceOf, missedOf,
  touchRow, mapBrainTouches, cellOf } from '../dist/brain/mapTouches.mjs';
import { targetOf, applyChange } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws-1';
const AT = new Date('2026-11-26T10:00:00Z').getTime();
const DAY = 86_400_000;

const file = (section, title, fields = {}, body = '') => {
  const t = targetOf({ section, title });
  return { path: t.path, body: applyChange(t, '', { title, body, fields }) };
};
const PILLAR = file('pillars', 'Stale pipeline', { pain: 'Forecast calls run on a stale pipeline', value: 'A Monday view that is current', for: ['RevOps lead'] });
const PILLAR_ALL = file('pillars', 'Security review', { pain: 'Security review slows every deal', value: 'Answers ready before procurement asks' });
const OBJ = file('objections', 'Too expensive', { response: 'Lumen pays for itself in one forecast cycle', phrasings: ['"the price is too high"'] });
const OBJ_NO_ANSWER = file('objections', 'No CRM sync', { phrasings: ['"does it sync with our CRM"'] });
const SIGNAL = file('signals', 'Hiring RevOps', { type: 'hiring', look_for: ['RevOps job posts'], why: 'A new RevOps hire rebuilds the pipeline' });
const PERSONA = file('personas', 'RevOps lead', { titles: ['revops', 'revenue operations'] });
const PRODUCT = {
  path: 'brain/products/lumen-pulse.md',
  body: `---\nsection: products\ntitle: Lumen Pulse\nstatus: hypothesis\n---\n\n# Lumen Pulse\n\nThe pipeline view.\n\n## Capabilities\n\n### Monday pipeline view\n\n- **Solves:** [Stale pipeline](../pillars/stale-pipeline.md)\n- **Outcome:** Forecast calls start from current numbers\n`,
};

// Embeddings in a tiny vocabulary: a text's vector counts the topic words it has, so meaning is testable.
const VOCAB = [['pipeline', 'stale', 'forecast', 'monday'], ['security', 'procurement', 'review'], ['price', 'expensive', 'cost', 'pays'], ['crm', 'sync'], ['hiring', 'revops', 'hire', 'posts']];
const vec = (t) => { const s = String(t).toLowerCase(); return VOCAB.map(ws => ws.filter(w => s.includes(w)).length); };
const embed = async (texts) => texts.map(vec);

const fileRow = (f, i) => ({ id: `f${i}`, workspace_id: WS, path: f.path, body: f.body, kind: null, folder: f.path.split('/')[1], visibility: 'workspace', title: null, updated_at: new Date(AT).toISOString(), created_at: new Date(AT).toISOString() });
const FILES = [PILLAR, PILLAR_ALL, OBJ, OBJ_NO_ANSWER, SIGNAL, PERSONA, PRODUCT];

async function entries() {
  const { listFiles } = await import('../dist/brain/files.mjs');
  return mapEntries(await listFiles(memDb({ workspace_context_files: FILES.map(fileRow) }), WS));
}

test('mapEntries: pillars, capabilities from products, objections and signals, each with the text it is matched on', async () => {
  const e = await entries();
  const by = (k) => e.filter(x => x.kind === k).map(x => x.path);
  assert.deepEqual(by('pillar').sort(), [PILLAR_ALL.path, PILLAR.path].sort());
  assert.deepEqual(by('capability'), ['brain/products/lumen-pulse.md#monday-pipeline-view']);
  assert.deepEqual(by('objection').sort(), [OBJ_NO_ANSWER.path, OBJ.path].sort());
  assert.deepEqual(by('signal'), [SIGNAL.path]);
  const pillar = e.find(x => x.path === PILLAR.path);
  assert.match(pillar.text, /stale pipeline/i);
  assert.deepEqual(pillar.for, ['RevOps lead']);
  assert.deepEqual(e.find(x => x.kind === 'capability').solves, [PILLAR.path]);
  assert.equal(e.find(x => x.path === OBJ.path).answered, true);
  assert.equal(e.find(x => x.path === OBJ_NO_ANSWER.path).answered, false);
  assert.equal(e.some(x => x.path === PERSONA.path), false, 'personas are the cell, not a tag');
});

test('brainRev changes when a mapped file changes, not otherwise', async () => {
  const e = await entries();
  assert.equal(brainRev(e), brainRev([...e].reverse()));
  const edited = e.map(x => (x.path === PILLAR.path ? { ...x, text: `${x.text} and more` } : x));
  assert.notEqual(brainRev(e), brainRev(edited));
});

test('the fingerprint is per kind: a daily phrasing on an objection re-maps nothing, a changed pillar re-maps only what maps to pillars', async () => {
  const e = await entries();
  const rev = brainRev(e);
  const phrased = e.map(x => (x.path === OBJ.path ? { ...x, text: `${x.text}. "costs too much"` } : x));
  assert.equal(brainRev(phrased), rev, 'new phrasings and counts are the loop writing, not a new Brain');
  const unanswered = e.map(x => (x.path === OBJ.path ? { ...x, answered: false } : x));
  assert.notEqual(revFor(brainRev(unanswered), 'objection'), revFor(rev, 'objection'), 'an answer added or removed changes what is missed');
  const pillar = e.map(x => (x.path === PILLAR.path ? { ...x, for: ['CFO'] } : x));
  assert.notEqual(revFor(brainRev(pillar), 'pitch_line'), revFor(rev, 'pitch_line'));
  assert.equal(revFor(brainRev(pillar), 'objection'), revFor(rev, 'objection'));
  assert.equal(revFor(rev, 'budget'), '');
});

test('each category maps to its own folders: buyer pains to pillars, objections to objections, ours too', () => {
  assert.deepEqual(MAP_BY_CATEGORY.pain, ['pillar', 'capability']);
  assert.deepEqual(MAP_BY_CATEGORY.objection, ['objection']);
  assert.deepEqual(MAP_BY_CATEGORY.buying_signal, ['signal']);
  assert.deepEqual(MAP_BY_CATEGORY.pitch_line, ['pillar', 'capability']);
  assert.deepEqual(MAP_BY_CATEGORY.our_reply, ['objection']);
  assert.equal(MAP_BY_CATEGORY.budget, undefined);
});

test('decideMatch: sure and clear takes it; close or weak asks; nothing above the floor is none', () => {
  const a = { path: 'a' }, b = { path: 'b' };
  assert.deepEqual(decideMatch([]), { how: 'none' });
  assert.equal(decideMatch([{ entry: a, cos: MAP.sure + 0.01 }]).how, 'meaning');
  assert.equal(decideMatch([{ entry: a, cos: MAP.sure + 0.01 }, { entry: b, cos: MAP.sure }]).how, 'ask', 'two close options: ask');
  assert.equal(decideMatch([{ entry: a, cos: MAP.floor + 0.01 }]).how, 'ask');
});

test('shortlist keeps only the allowed kinds above the floor, best first', async () => {
  const e = await entries();
  const vecs = new Map(e.map(x => [x.path, vec(x.text)]));
  const s = shortlist(vec('our forecast runs on a stale pipeline'), ['pillar', 'capability'], e, vecs);
  assert.ok(s.length >= 1);
  assert.ok(s.every(x => ['pillar', 'capability'].includes(x.entry.kind)));
  assert.ok(s[0].entry.path === PILLAR.path || s[0].entry.kind === 'capability');
  assert.ok(s.every((x, i) => i === 0 || s[i - 1].cos >= x.cos));
});

test('the judge is asked per conversation, and its picks are read back; a pick out of range is none', () => {
  const items = [{ text: 'They said the price is too high', options: [{ title: 'Too expensive', text: 'Too expensive. price' }] },
    { text: 'We showed the Monday view', options: [{ title: 'Stale pipeline', text: 'x' }, { title: 'Monday pipeline view', text: 'y' }] }];
  const { system, prompt } = judgeMapPrompt(items);
  assert.match(system, /never invent/i);
  assert.match(prompt, /1\. .*price is too high/);
  assert.match(prompt, /Too expensive/);
  const picks = parseMapJudge('[{"item":1,"pick":1,"confidence":0.9},{"item":2,"pick":5,"confidence":0.9}]', items);
  assert.deepEqual(picks, [{ pick: 0, confidence: 0.9 }, { pick: null, confidence: 0.9 }]);
  assert.deepEqual(parseMapJudge('nonsense', items), [null, null]);
});

test('adherence: on when the pillar aims at the cell or at everyone, off when aimed elsewhere or nothing matched', async () => {
  const e = await entries();
  const byPath = new Map(e.map(x => [x.path, x]));
  const ours = (path) => ({ side: 'ours', brain_path: path, brain_kind: path ? byPath.get(path).kind : null });
  assert.equal(adherenceOf(ours(PILLAR.path), { persona: 'RevOps lead' }, byPath), 'on');
  assert.equal(adherenceOf(ours(PILLAR.path), { persona: 'CFO' }, byPath), 'off');
  assert.equal(adherenceOf(ours(PILLAR_ALL.path), { persona: 'CFO' }, byPath), 'on', 'a pillar aimed at no one in particular is for everyone');
  assert.equal(adherenceOf(ours('brain/products/lumen-pulse.md#monday-pipeline-view'), { persona: 'RevOps lead' }, byPath), 'on', 'a capability counts through the pillar it solves');
  assert.equal(adherenceOf(ours(null), { persona: 'RevOps lead' }, byPath), 'off', 'a pitch line that matches nothing is off the Brain');
  assert.equal(adherenceOf(ours(PILLAR.path), {}, byPath), null, 'no cell known: no verdict');
  assert.equal(adherenceOf({ side: 'buyer', brain_path: PILLAR.path, brain_kind: 'pillar' }, { persona: 'RevOps lead' }, byPath), null);
});

test('missed: the buyer raised an objection the Brain answers and our side did not use the answer in that conversation', async () => {
  const e = await entries();
  const byPath = new Map(e.map(x => [x.path, x]));
  const t = (o) => ({ side: 'buyer', source_ref: 'call-1', brain_kind: 'objection', ...o });
  const raised = t({ claim_id: 'c1', brain_path: OBJ.path });
  const raisedNoAnswer = t({ claim_id: 'c2', brain_path: OBJ_NO_ANSWER.path });
  const answered = { side: 'ours', source_ref: 'call-2', brain_kind: 'objection', claim_id: 'c3', brain_path: OBJ.path };
  const raised2 = t({ claim_id: 'c4', brain_path: OBJ.path, source_ref: 'call-2' });
  const missed = missedOf([raised, raisedNoAnswer, answered, raised2], byPath);
  assert.deepEqual(missed.map(m => [m.claim_id, m.row_type, m.adherence, m.side]), [['c1', 'missed', 'missed', 'ours']]);
});

test('cellOf: the persona from the contact title, the segment from the account score', () => {
  const personas = [{ title: 'RevOps lead', fields: { titles: ['revops'] } }];
  assert.deepEqual(cellOf({ title: 'Director of RevOps', segment: 'Mid-market' }, personas), { persona: 'RevOps lead', segment: 'Mid-market' });
  assert.deepEqual(cellOf({ title: null, segment: null }, personas), { persona: null, segment: null });
});

// ── The runner ──────────────────────────────────────────────────────────────

const claim = (id, category, content, meta = {}, at = AT - DAY) => ({
  id, workspace_id: WS, entity_id: 'co-1', property: `note.${id}`, invalid_at: null, computed_at: new Date(at).toISOString(), valid_from: new Date(at).toISOString(),
  supporting_observation_ids: [`obs-${id}`], embedding: null,
  value: { category, content, metadata: { source_ref: 'source://fireflies/call-1', frame_type: 'sale', quote: content, ...meta } },
});

function seed(extra = {}) {
  return {
    workspace_context_files: FILES.map(fileRow),
    claims: [
      claim('c1', 'pain', 'Their forecast runs on a stale pipeline every Monday', { voiced_by_contact_id: 'p-1' }),
      claim('c2', 'objection', 'They said the price is too expensive', { voiced_by_contact_id: 'p-1' }),
      // Our side's lines carry no frame or class of their own (ourSide.mjs): they count through their conversation.
      claim('c3', 'pitch_line', 'We pitched the Monday pipeline forecast view', { side: 'ours', speaker: 'Ana', said_to_contact_id: 'p-1', frame_type: undefined, graph_layer: 'private' }),
      claim('c4', 'budget', 'Budget is 20k', { voiced_by_contact_id: 'p-1' }),
      claim('c5', 'buying_signal', 'They are hiring a RevOps lead, new job posts', { voiced_by_contact_id: 'p-1' }),
    ],
    companies: [{ id: 'co-1', workspace_id: WS, name: 'Harborline', domain: 'harborline.example' }],
    contacts: [{ id: 'p-1', workspace_id: WS, company_id: 'co-1', job_title: 'Head of RevOps' }],
    predictions: [{ id: 'pr-1', workspace_id: WS, entity_id: 'co-1', kind: 'icp_fit', created_at: new Date(AT - 2 * DAY).toISOString(), predicted_value: { score: 80, segment_label: 'Mid-market' } }],
    workspace_members: [], pillar_touches: [], brain_map_state: [],
    ...extra,
  };
}
const buyerOk = { buyerVerdict: () => true };

test('mapBrainTouches tags each mapped claim, leaves budget out, scores our side, and remembers the Brain it used', async () => {
  const db = memDb(seed());
  const r = await mapBrainTouches(db, WS, { now: AT, embed, judge: null, ...buyerOk });
  assert.equal(r.facts, 4);
  const rows = db.tables.pillar_touches;
  const byClaim = Object.fromEntries(rows.map(x => [`${x.claim_id}:${x.row_type}`, x]));
  assert.equal(byClaim['c1:touch'].brain_path, PILLAR.path);
  assert.equal(byClaim['c1:touch'].side, 'buyer');
  assert.equal(byClaim['c2:touch'].brain_path, OBJ.path);
  assert.equal(byClaim['c5:touch'].brain_path, SIGNAL.path);
  assert.equal(byClaim['c3:touch'].side, 'ours');
  assert.equal(byClaim['c3:touch'].rep, 'Ana');
  assert.equal(byClaim['c3:touch'].persona, 'RevOps lead');
  assert.equal(byClaim['c3:touch'].segment, 'Mid-market');
  assert.equal(byClaim['c3:touch'].adherence, 'on');
  assert.equal(byClaim['c3:touch'].observation_id, 'obs-c3');
  assert.equal(byClaim['c4:touch'], undefined, 'budget is not a Brain touch');
  assert.ok(byClaim['c2:missed'], 'the price objection has an answer we did not use');
  const state = db.tables.brain_map_state[0];
  assert.equal(state.brain_rev, r.brain_rev);
});

test('without a judge, a borderline claim stays untagged: it never guesses', async () => {
  const db = memDb(seed({ claims: [claim('c9', 'pain', 'Pipeline and security both worry them', { voiced_by_contact_id: 'p-1' })] }));
  await mapBrainTouches(db, WS, { now: AT, embed, judge: null, ...buyerOk });
  const row = db.tables.pillar_touches.find(x => x.claim_id === 'c9');
  assert.equal(row.brain_path, null);
  assert.equal(row.match_how, 'unsure');
});

test('the judge settles a borderline claim, asked once for the conversation', async () => {
  const db = memDb(seed({ claims: [claim('c9', 'pain', 'Pipeline and security both worry them', { voiced_by_contact_id: 'p-1' })] }));
  let asked = 0;
  const judge = async ({ prompt }) => { asked++; const n = prompt.split('\n').filter(l => /^\s+\d+\)/.test(l)).findIndex(l => /Security review/.test(l)); return JSON.stringify([{ item: 1, pick: n + 1, confidence: 0.9 }]); };
  await mapBrainTouches(db, WS, { now: AT, embed, judge, ...buyerOk });
  const row = db.tables.pillar_touches.find(x => x.claim_id === 'c9');
  assert.equal(asked, 1);
  assert.equal(row.brain_path, PILLAR_ALL.path);
  assert.equal(row.match_how, 'judge');
});

test('re-map: when a mapped Brain file changes, the whole window is mapped again; otherwise only what is new', async () => {
  const old = claim('c1', 'pain', 'Their forecast runs on a stale pipeline every Monday', { voiced_by_contact_id: 'p-1' }, AT - 60 * DAY);
  const db = memDb(seed({ claims: [old] }));
  const first = await mapBrainTouches(db, WS, { now: AT, embed, judge: null, ...buyerOk });
  assert.equal(first.facts, 1);
  const again = await mapBrainTouches(db, WS, { now: AT + DAY, embed, judge: null, ...buyerOk });
  assert.equal(again.facts, 0, 'nothing new, the Brain unchanged: an old claim is not read again');
  const files = db.tables.workspace_context_files;
  const p = files.find(f => f.path === PILLAR_ALL.path);
  p.body = p.body.replace('Security review slows every deal', 'Security review slows every enterprise deal');
  const remap = await mapBrainTouches(db, WS, { now: AT + 2 * DAY, embed, judge: null, ...buyerOk });
  assert.equal(remap.remapped, true);
  assert.equal(remap.facts, 1, 'the changed Brain re-reads the last 90 days');
});

test('touchRow carries what Synthesize needs and nothing it cannot use', () => {
  const r = touchRow({ ws: WS, fact: { id: 'c1', category: 'pain', side: null, source_ref: 'r', said_at: '2026-11-01', speaker: null, entity_id: 'co-1', observation_id: 'o' },
    match: { entry: { path: PILLAR.path, kind: 'pillar' }, how: 'meaning', score: 0.81 }, cell: { persona: 'RevOps lead', segment: null }, company: 'co-1', contact: 'p-1', rev: 'abc', adherence: null });
  assert.deepEqual(Object.keys(r).sort(), ['adherence', 'brain_kind', 'brain_path', 'brain_rev', 'category', 'claim_id', 'company_id', 'contact_id', 'match_how', 'match_score',
    'motion', 'observation_id', 'persona', 'rep', 'row_type', 'said_at', 'segment', 'side', 'source_ref', 'workspace_id'].sort());
  assert.equal(r.side, 'buyer');
  assert.equal(r.motion, null, 'motion comes with GET-1596');
});

test('kindsFor: the buyer by category; ours by what it does, so the newer read\'s pains on our side are messages', () => {
  assert.deepEqual(kindsFor({ category: 'pain', side: null }), ['pillar', 'capability']);
  assert.deepEqual(kindsFor({ category: 'pain', side: 'ours' }), ['pillar', 'capability']);
  assert.deepEqual(kindsFor({ category: 'requirement', side: 'ours' }), ['pillar', 'capability']);
  assert.deepEqual(kindsFor({ category: 'our_reply', side: 'ours' }), ['objection']);
  assert.deepEqual(kindsFor({ category: 'budget', side: 'ours' }), []);
});

test('our side counts only through a shared buyer conversation: a line from a conversation with no buyer fact is not read', async () => {
  const lone = claim('c7', 'pitch_line', 'We pitched the Monday pipeline view', { side: 'ours', frame_type: undefined, source_ref: 'source://fireflies/internal-9' });
  const db = memDb(seed({ claims: [...seed().claims, lone] }));
  await mapBrainTouches(db, WS, { now: AT, embed, judge: null, ...buyerOk });
  assert.equal(db.tables.pillar_touches.some(x => x.claim_id === 'c7'), false);
  assert.equal(db.tables.pillar_touches.some(x => x.claim_id === 'c3'), true);
});

test('a judge that does not answer leaves the claim for the next pass, and keeps the window open', async () => {
  const db = memDb(seed({ claims: [claim('c9', 'pain', 'Pipeline and security both worry them', { voiced_by_contact_id: 'p-1' })] }));
  const r = await mapBrainTouches(db, WS, { now: AT, embed, judge: async () => { throw new Error('timeout'); }, ...buyerOk });
  assert.equal(r.deferred, 1);
  assert.equal(db.tables.pillar_touches.some(x => x.claim_id === 'c9'), false);
  assert.equal(db.tables.brain_map_state[0].mapped_through, null);
  const again = await mapBrainTouches(db, WS, { now: AT + 3600_000, embed, judge: async ({ prompt }) => { const n = prompt.split('\n').filter(l => /^\s+\d+\)/.test(l)).findIndex(l => /Security review/.test(l)); return JSON.stringify([{ item: 1, pick: n + 1, confidence: 0.9 }]); }, ...buyerOk });
  assert.equal(again.tagged, 1);
  assert.equal(db.tables.pillar_touches.find(x => x.claim_id === 'c9').brain_path, PILLAR_ALL.path);
});

test('an answer mapped in a later pass clears the missed row for that conversation', async () => {
  const objection = claim('c2', 'objection', 'They said the price is too expensive', { voiced_by_contact_id: 'p-1' });
  const db = memDb(seed({ claims: [objection] }));
  await mapBrainTouches(db, WS, { now: AT, embed, judge: null, ...buyerOk });
  assert.ok(db.tables.pillar_touches.find(x => x.row_type === 'missed'));
  db.tables.claims.push(claim('c8', 'our_reply', 'Said it pays for itself', { side: 'ours', answers: 'price too expensive', frame_type: undefined }, AT));
  await mapBrainTouches(db, WS, { now: AT + 3600_000, embed, judge: null, ...buyerOk });
  assert.equal(db.tables.pillar_touches.find(x => x.claim_id === 'c8').brain_path, OBJ.path);
  assert.equal(db.tables.pillar_touches.some(x => x.row_type === 'missed'), false);
});
