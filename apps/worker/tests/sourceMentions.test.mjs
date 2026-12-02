// Mentions from external conversations into memory (GET-1152, slice 2): calls with customers, email
// threads, DMs and Slack. The extractor that already reads them carries a `mentions` element in the
// same answer, so no model call is added; one judge call resolves a conversation's open mentions.
// A participant is the subject, never a mention; an identifier in body text never resolves anyone;
// quoted email history counts once; an example is never linked; rows are personal to the source's
// owner, and with no owner nobody reads them. Invented names; a fake model and a fake judge.
//
// Run: node --test apps/worker/tests/sourceMentions.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { forgetPrivateIds, registerAnthropicClient, listEntityMemory } from '@useroothq/core';
import { fakeDb } from './fakeDb.mjs';
import { writeSourceMentions, collectMentions } from '../src/memory/sourceMentions.mjs';
import { readReply, needsRepair } from '../src/signals/extractionReply.mjs';
import { extractFactsFromText } from '../src/signals/index.mjs';
import { renderThread } from '../src/noema/emailThreads.mjs';

const WS = '00000000-0000-4000-8000-000000000002';
const OWNER = '00000000-0000-4000-8000-0000000000a1';
const MATE = '00000000-0000-4000-8000-0000000000b2';

beforeEach(() => forgetPrivateIds());

const seed = () => ({
  workspaces: [{ id: WS, name: 'Lumen', open_account_visibility: null }],
  workspace_members: [{ workspace_id: WS, user_id: OWNER, users: { name: 'Avery Castellan' } }],
  entities: [{ id: 'self', workspace_id: WS, type: 'workspace' }],
  entity_aliases: [],
  companies: [
    { id: 'c-tess', workspace_id: WS, name: 'Tessmoor', location: 'Bristol, UK', industry: 'Retail', domain: 'tessmoor.example' },
    { id: 'c-fern', workspace_id: WS, name: 'Fernway', location: 'York, UK', industry: 'Logistics', domain: 'fernway.example' },
    { id: 'c-pell', workspace_id: WS, name: 'Pellbrook', location: 'Cork', industry: 'Freight', domain: 'pellbrook.example' },
  ],
  contacts: [
    { id: 'p-odile', workspace_id: WS, first_name: 'Odile', last_name: 'Varga', job_title: 'Head of Ops', company: 'Tessmoor', company_id: 'c-tess' },
    { id: 'p-corwin', workspace_id: WS, first_name: 'Corwin', last_name: 'Hale', job_title: 'COO', company: 'Fernway', company_id: 'c-fern' },
    { id: 'p-ines', workspace_id: WS, first_name: 'Ines', last_name: 'Marlow', job_title: 'Buyer', company: 'Pellbrook', company_id: 'c-pell' },
    { id: 'p-avery', workspace_id: WS, first_name: 'Avery', last_name: 'Castellan', job_title: 'Founder', company: 'Lumen', company_id: null },
  ],
  claims: [{ workspace_id: WS, entity_id: 'p-avery', property: 'is_internal', value: true, invalid_at: null }],
  observations: [
    { id: 'act-call-odile', workspace_id: WS, owner_user_id: OWNER },
    { id: 'act-dm', workspace_id: WS, owner_user_id: OWNER },
    { id: 'act-orphan', workspace_id: WS, owner_user_id: null },
  ],
  memory_mentions: [],
});

/** replace_memory_mentions, as the migrations compute it (same stand-in as meetingMentions.test.mjs). */
function replaceMentions({ p_workspace, p_source_kind, p_source_id, p_rows }, tables) {
  const all = (tables.memory_mentions ??= []);
  const mine = (r) => r.workspace_id === p_workspace && r.source_kind === p_source_kind && r.source_id === p_source_id;
  const key = (r) => `${r.spoken_name.toLowerCase()}|${r.mention_kind}`;
  const confirmed = new Map(all.filter(r => mine(r) && r.method === 'confirmed' && r.resolved_entity_id).map(r => [key(r), r.resolved_entity_id]));
  tables.memory_mentions = all.filter(r => !mine(r));
  for (const r of p_rows ?? []) {
    const keep = !['joke', 'hypothetical', 'agenda'].includes(r.standing) ? confirmed.get(key(r)) : null;
    tables.memory_mentions.push({ id: `mm-${tables.memory_mentions.length + 1}`, ...r, workspace_id: p_workspace, source_kind: p_source_kind, source_id: p_source_id,
      ...(keep ? { resolved_entity_id: keep, tier: 'linked', method: 'confirmed', confidence: 1 } : {}) });
  }
  return (p_rows ?? []).length;
}
const db = () => fakeDb(seed(), { rpc: { replace_memory_mentions: replaceMentions, private_entity_ids: () => [] } });

const dataLines = (prompt) => {
  const lines = prompt.split('\n');
  return lines.slice(lines.indexOf('<<<DATA') + 1, lines.indexOf('DATA>>>')).map(l => JSON.parse(l));
};
/** Picks by the candidate's name, with the given evidence, read off the DATA block like a model would. */
function judgeBy(names) {
  const calls = [];
  const fn = async (prompt) => {
    calls.push(prompt);
    const answers = [];
    for (const it of dataLines(prompt).filter(x => x.mention)) {
      const want = names[it.said_as];
      const c = want && it.candidates.find(c => c.record.split(' · ')[1].replace(/ \(aka .*$/, '') === want[0]);
      if (c) answers.push({ mention: it.mention, pick: c.key, evidence: want[1], confidence: 0.92 });
    }
    return JSON.stringify({ answers });
  };
  fn.calls = calls;
  return fn;
}
const m = (name, kind, quote, extra = {}) => ({ name, kind, quote, why: 'came up', share: 'main', speaker: '', standing: 'first_hand', ...extra });
/** A model answer: facts, then the mentions element, as the prompt asks. */
const answer = (facts, mentions) => ({ model: 'fake', content: [{ type: 'text', text: JSON.stringify(mentions ? [...facts, { mentions }] : facts) }] });
const rowsOf = (d) => d.tables.memory_mentions;

// ── Email ───────────────────────────────────────────────────────────────────────────────────

const thread = {
  messages: [
    { id: 'e1', side: 'us', from: 'avery@lumen.example', to: 'Odile Varga <odile@tessmoor.example>', observedAt: '2026-11-01T09:00:00Z', owner_user_id: OWNER,
      body: 'Hi Odile,\nCorwin Hale at Fernway owns the renewal now, so I will loop him in.\nAvery' },
    { id: 'e2', side: 'them', from: 'odile@tessmoor.example', to: 'avery@lumen.example', observedAt: '2026-11-02T09:00:00Z', owner_user_id: OWNER,
      body: 'Thanks, fine by me.\n\nOn Sun, 1 Nov 2026, Avery Castellan <avery@lumen.example> wrote:\n> Corwin Hale at Fernway owns the renewal now, so I will loop him in.' },
    { id: 'e3', side: 'us', from: 'avery@lumen.example', to: 'odile@tessmoor.example', observedAt: '2026-11-02T10:00:00Z', owner_user_id: OWNER,
      body: 'Done.\n> Thanks, fine by me.\n> > Corwin Hale at Fernway owns the renewal now, so I will loop him in.' },
  ],
};
const SAID = 'Corwin Hale at Fernway owns the renewal now';
const email = (d, mentions, judge, extra = {}) => writeSourceMentions({
  supabase: d, workspaceId: WS, answers: [answer([], mentions)], text: renderThread(thread), type: 'email_thread', source: 'gmail',
  sourceRef: 'source://gmail/t1', messages: thread.messages, participants: [{ contactId: 'p-odile' }], ourNames: ['Avery Castellan'], judge, ...extra,
});

test('an email to Odile mentioning Corwin at Fernway lands on Corwin, never on Odile', async () => {
  const d = db();
  const judge = judgeBy({ 'Corwin Hale': ['Corwin Hale', 'Corwin Hale at Fernway'], Fernway: ['Fernway', 'Corwin Hale at Fernway'] });
  const r = await email(d, [m('Corwin Hale', 'person', SAID), m('Fernway', 'company', SAID), m('Odile', 'person', 'Hi Odile,')], judge);
  assert.equal(judge.calls.length, 1, 'one judge call for the thread');
  assert.deepEqual(r.dropped, ['Odile'], 'the person the email is to is its subject, not a mention');
  const rows = rowsOf(d);
  assert.deepEqual(rows.map(x => [x.spoken_name, x.resolved_entity_id, x.tier]).sort(), [['Corwin Hale', 'p-corwin', 'linked'], ['Fernway', 'c-fern', 'linked']]);
  assert.equal(rows.some(x => x.resolved_entity_id === 'p-odile'), false);
  for (const row of rows) {
    assert.deepEqual([row.channel, row.source_kind, row.source_id, row.visibility, row.owner_user_id], ['email', 'activity', 'source://gmail/t1', 'personal', OWNER]);
  }
});

test('quoted history repeating the same sentence three times yields one mention, at the message that wrote it', async () => {
  const d = db();
  const judge = judgeBy({ 'Corwin Hale': ['Corwin Hale', 'Corwin Hale at Fernway'] });
  await email(d, [m('Corwin Hale', 'person', SAID), m('Corwin Hale', 'person', `> ${SAID}`), m('Corwin Hale', 'person', `> > ${SAID}`)], judge);
  const rows = rowsOf(d);
  assert.equal(rows.length, 1);
  // Line 3 of the rendered thread: e1's header, "Hi Odile,", then the line itself.
  assert.deepEqual([rows[0].line_start, rows[0].speaker, rows[0].speaker_uncertain], [3, 'avery@lumen.example', false]);
});

test('an email address in body text never resolves anyone, person or company', async () => {
  const d = db();
  const judge = judgeBy({});
  await email(d, [
    m('corwin@fernway.example', 'person', 'Corwin Hale at Fernway owns the renewal'),
    m('fernway.example', 'company', 'Corwin Hale at Fernway owns the renewal'),
  ], judge);
  assert.equal(judge.calls.length, 0, 'nothing open: no judge call');
  const rows = rowsOf(d);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual([row.resolved_entity_id, row.tier], [null, 'unresolved']);
    assert.match(row.evidence, /identifier_in_body/);
  }
});

test('a header address is a participant, not a mention', async () => {
  const d = db();
  const r = await email(d, [m('odile@tessmoor.example', 'person', 'Thanks, fine by me')], judgeBy({}));
  assert.deepEqual(r.dropped, ['odile@tessmoor.example']);
  assert.equal(rowsOf(d).length, 0);
});

// ── Calls ───────────────────────────────────────────────────────────────────────────────────

const transcript = [
  'Odile Varga: We want the pilot extended through December.',
  'Avery Castellan: Understood, I will draft it.',
  'Odile Varga: Ines Marlow at Pellbrook runs the same setup, by the way, ask her for a reference.',
  'Avery Castellan: Good to know, I will ask Odile for an intro later.',
  "Odile Varga: And let's say Corwin Hale at Fernway signs, we would need two seats.",
].join('\n');
const call = (d, mentions, judge, extra = {}) => writeSourceMentions({
  supabase: d, workspaceId: WS, answers: [readReply(JSON.stringify([{ mentions }]))], text: transcript, type: 'meeting_held', source: 'fireflies',
  sourceRef: 'source://fireflies/c1', activityIds: ['act-call-odile'], ourNames: ['Avery Castellan'],
  participants: [{ contactId: 'p-odile', name: 'Odile Varga', company: 'Tessmoor', companyId: 'c-tess' }], judge, ...extra,
});

test('an external call with an aside about a second account writes an aside row with its lines', async () => {
  const d = db();
  const judge = judgeBy({ Pellbrook: ['Pellbrook', 'Ines Marlow at Pellbrook'], 'Ines Marlow': ['Ines Marlow', 'Ines Marlow at Pellbrook'] });
  await call(d, [
    m('Pellbrook', 'company', 'Ines Marlow at Pellbrook runs the same setup', { share: 'aside', speaker: 'Odile Varga' }),
    m('Ines Marlow', 'person', 'Ines Marlow at Pellbrook runs the same setup', { share: 'aside' }),
  ], judge);
  assert.equal(judge.calls.length, 1);
  const pell = rowsOf(d).find(x => x.spoken_name === 'Pellbrook');
  assert.deepEqual([pell.resolved_entity_id, pell.share, pell.line_start, pell.line_end, pell.speaker], ['c-pell', 'aside', 3, 3, 'Odile Varga']);
  assert.deepEqual([pell.channel, pell.source_kind, pell.owner_user_id, pell.visibility], ['call', 'meeting', OWNER, 'personal']);
  assert.equal(rowsOf(d).find(x => x.spoken_name === 'Ines Marlow').resolved_entity_id, 'p-ines');
});

test('a participant named in the transcript is not stored as a mention, nor their company, nor our own people', async () => {
  const d = db();
  const judge = judgeBy({ 'Odile Varga': ['Odile Varga', 'ask Odile for an intro'] });
  const r = await call(d, [
    m('Odile', 'person', 'I will ask Odile for an intro later'),
    m('Odile Varga', 'person', 'I will ask Odile for an intro later'),
    m('Tessmoor', 'company', 'We want the pilot extended through December'),
    m('Avery', 'person', 'Understood, I will draft it'),
  ], judge);
  assert.deepEqual(r.dropped.sort(), ['Avery', 'Odile', 'Odile Varga', 'Tessmoor']);
  assert.equal(judge.calls.length, 0);
  assert.equal(rowsOf(d).length, 0);
});

test('"let\'s say" hypotheticals are stored for audit and never linked, whatever standing the model gave', async () => {
  const d = db();
  const judge = judgeBy({ 'Corwin Hale': ['Corwin Hale', 'Corwin Hale at Fernway'] });
  await call(d, [m('Corwin Hale', 'person', "let's say Corwin Hale at Fernway signs")], judge);
  assert.equal(judge.calls.length, 0, 'an example never reaches the judge');
  const [row] = rowsOf(d);
  assert.deepEqual([row.standing, row.tier, row.resolved_entity_id], ['hypothetical', 'unresolved', null]);
});

// ── No extra model call ─────────────────────────────────────────────────────────────────────

/** A fake model door client: answers in order, counting what it was sent. */
function fakeModel(answers) {
  const sent = [];
  registerAnthropicClient({
    messages: {
      create: async (params) => {
        sent.push(params);
        const text = answers[Math.min(sent.length - 1, answers.length - 1)];
        return { model: params.model, content: [{ type: 'text', text }], usage: { input_tokens: 100, output_tokens: 20 }, stop_reason: 'end_turn' };
      },
    },
  }, { acceptsFeature: false });
  return sent;
}
const FACT = { content: 'Odile Varga is extending the pilot through December.', quote: 'We want the pilot extended through December.', speaker: 'Odile Varga', category: 'timeline', about: 'person', label: 'Pilot extension' };
const extract = () => extractFactsFromText({ contactName: 'Odile Varga', company: 'Tessmoor', type: 'meeting_held', text: transcript, fallback: false, check: false });

test('no extra model call: extraction is one call with or without mentions, and one judge call only when there are some', async () => {
  // Without mentions.
  let sent = fakeModel([JSON.stringify([FACT])]);
  const plain = await extract();
  assert.equal(sent.length, 1);
  // With mentions, in the same answer: still one call, no repair turn (the element is not a malformed fact).
  sent = fakeModel([JSON.stringify([FACT, { mentions: [m('Pellbrook', 'company', 'Ines Marlow at Pellbrook runs the same setup', { share: 'aside' })] }])]);
  const read = await extract();
  assert.equal(sent.length, 1, 'the extraction call count is unchanged');
  assert.equal(read.facts.length, plain.facts.length, 'the facts are the same');
  assert.match(sent[0].system, /ONE extra element at the END of the same JSON array/, 'the prompt asks for it');

  const judge = judgeBy({ Pellbrook: ['Pellbrook', 'Ines Marlow at Pellbrook'] });
  const d = db();
  await call(d, null, judge, { answers: read.calls });
  assert.equal(judge.calls.length, 1, 'exactly one judge call when mentions exist');
  assert.equal(rowsOf(d)[0].resolved_entity_id, 'c-pell');

  const none = judgeBy({});
  await call(db(), null, none, { answers: plain.calls });
  assert.equal(none.calls.length, 0, 'zero judge calls when there are none');
});

test('the mentions element never sends an answer for repair, in either form', () => {
  const one = readReply(JSON.stringify([FACT, { mentions: [m('Fernway', 'company', 'x')] }]));
  assert.deepEqual([one.status, one.facts.length, one.problems.length, one.mentions.length], ['facts', 1, 0, 1]);
  assert.equal(needsRepair(one), false);
  const only = readReply(JSON.stringify([{ mentions: [m('Fernway', 'company', 'x')] }]));
  assert.deepEqual([only.status, only.mentions.length], ['empty', 1]);
  const obj = readReply(JSON.stringify({ facts: [FACT], mentions: [m('Fernway', 'company', 'x')] }));
  assert.deepEqual([obj.status, obj.facts.length, obj.mentions.length], ['facts', 1, 1]);
  const objOnly = readReply(JSON.stringify({ mentions: [m('Fernway', 'company', 'x')] }));
  assert.deepEqual([objOnly.status, objOnly.mentions.length], ['empty', 1]);
  // An answer nobody could read is not "no mentions": what is stored stays.
  assert.equal(collectMentions([{ content: [{ type: 'text', text: 'sorry' }] }]).answered, false);
});

// ── Visibility, idempotence, corroboration ──────────────────────────────────────────────────

test('personal by default to the seat whose connection it came from; no owner means nobody can read it', async () => {
  const d = db();
  const judge = () => judgeBy({ 'Corwin Hale': ['Corwin Hale', 'Corwin Hale at Fernway'] });
  const dm = (activityId) => writeSourceMentions({ supabase: d, workspaceId: WS, answers: [answer([], [m('Corwin Hale', 'person', 'Corwin Hale at Fernway asked about pricing')])],
    text: 'Corwin Hale at Fernway asked about pricing yesterday.', type: 'linkedin_message', source: 'linkedin', activityId,
    participants: [{ contactId: 'p-odile' }], judge: judge() });
  const owned = await dm('act-dm');
  const orphan = await dm('act-orphan');
  assert.deepEqual([owned.owner, owned.sourceId], [OWNER, 'activity://act-dm']);
  assert.deepEqual([orphan.owner, orphan.sourceId], [null, 'activity://act-orphan']);
  const rows = rowsOf(d);
  assert.deepEqual(rows.map(r => [r.channel, r.visibility, r.owner_user_id, r.resolved_entity_id]),
    [['dm', 'personal', OWNER, 'p-corwin'], ['dm', 'personal', null, 'p-corwin']]);

  // Even if the read function handed every row back, the owner alone sees theirs and nobody sees the orphan.
  const lax = fakeDb({}, { rpc: { memory_for_entity: () => rows, private_entity_ids: () => [] } });
  const seen = async (viewer) => (await listEntityMemory(lax, WS, 'p-corwin', { viewerUserId: viewer })).map(r => r.owner_user_id);
  assert.deepEqual(await seen(OWNER), [OWNER]);
  assert.deepEqual(await seen(MATE), []);
  assert.deepEqual(await seen(null), []);
});

test('idempotent per source: a re-read rewrites, a confirmation carries forward; another source keeps its own row', async () => {
  const d = db();
  const mentions = [m('Corwin Hale', 'person', SAID)];
  await email(d, mentions, judgeBy({}));
  assert.equal(rowsOf(d).length, 1);
  assert.equal(rowsOf(d)[0].tier, 'unresolved', 'no pick from the judge');
  rowsOf(d)[0].method = 'confirmed'; rowsOf(d)[0].resolved_entity_id = 'p-corwin';
  await email(d, mentions, judgeBy({}));
  assert.equal(rowsOf(d).length, 1, 'never a second copy');
  assert.deepEqual([rowsOf(d)[0].resolved_entity_id, rowsOf(d)[0].method], ['p-corwin', 'confirmed']);
  // The same line about the same person on a call: corroboration, kept as its own row.
  await writeSourceMentions({ supabase: d, workspaceId: WS, answers: [answer([], mentions)], text: `Odile Varga: ${SAID}.`, type: 'meeting_held', source: 'fathom',
    sourceRef: 'source://fathom/c9', ownerUserId: OWNER, participants: [{ contactId: 'p-odile' }], judge: judgeBy({ 'Corwin Hale': ['Corwin Hale', 'Corwin Hale at Fernway'] }) });
  assert.deepEqual(rowsOf(d).map(r => [r.source_id, r.resolved_entity_id]).sort(), [['source://fathom/c9', 'p-corwin'], ['source://gmail/t1', 'p-corwin']]);
});

test('a failed read never clears what is stored; a dry run and our own research write nothing', async () => {
  const d = db();
  await email(d, [m('Corwin Hale', 'person', SAID)], judgeBy({}));
  const r = await writeSourceMentions({ supabase: d, workspaceId: WS, answers: [{ content: [{ type: 'text', text: 'no json' }] }], text: 'x', type: 'email_thread', source: 'gmail', sourceRef: 'source://gmail/t1' });
  assert.equal(r.skipped, 'no_answer');
  assert.equal(rowsOf(d).length, 1);
  assert.equal((await email(d, [], judgeBy({}), { dryRun: true })).skipped, 'dry_run');
  assert.equal((await writeSourceMentions({ supabase: d, workspaceId: WS, answers: [answer([], [])], text: 'x', type: 'research_brief', activityId: 'act-dm' })).skipped, 'not_a_conversation');
  assert.equal(rowsOf(d).length, 1);
});
