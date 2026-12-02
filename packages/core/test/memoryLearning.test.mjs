// Review that learns (GET-1157), the pure parts: a title is not a quote; a confirmed alias holds with
// the people it was confirmed alongside and only hints elsewhere; "Not them" is never offered again;
// calibration links or quiets a kind of match from the workspace's answers. Invented names, fake
// judges, no model, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRecordProfile, resolveMentions, retrieveCandidates, decisive, memoryRows, planPendingResolution,
  isTitleQuote, looksLikeTitleLine, aliasHolds, aliasContext, mergeAliasContext, nameRejected, calibrationRules, tallyAnswers,
  reviewBundleKey, normalizeName, soundKey, DATA_OPEN, DATA_CLOSE,
  CALIBRATION_MIN_ANSWERS, AUTO_LINK_YES_RATE, QUIET_YES_RATE,
} from '../dist/index.js';

const person = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'person', name, ...extra });
const company = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'company', name, ...extra });
const FERN = company('c-fern', 'Fernway');
const HARBOR = company('c-harbor', 'Harborline');
const CLAIRE = person('p-pia', 'Pia Nordeng', { title: 'COO', company: 'Fernway', companyId: 'c-fern' });
const ROWAN = person('p-rowan', 'Rowan Pike', { title: 'CRO', company: 'Harborline', companyId: 'c-harbor' });
const WORLD = [FERN, HARBOR, CLAIRE, ROWAN];

const dataLines = (prompt) => {
  const lines = prompt.split('\n');
  return lines.slice(lines.indexOf(DATA_OPEN) + 1, lines.indexOf(DATA_CLOSE)).map(l => JSON.parse(l));
};
/** Picks the record named `name` for every mention, citing the first words of its quote. */
const judgePicking = (name, confidence = 0.95) => {
  const prompts = [];
  const fn = async (prompt) => {
    prompts.push(prompt);
    return JSON.stringify({ answers: dataLines(prompt).filter(x => x.mention).map(it => ({
      mention: it.mention, pick: it.candidates.find(c => c.record.includes(name))?.key ?? 'cant_tell',
      evidence: String(it.quote ?? '').split(' ').slice(0, 4).join(' '), confidence,
    })) });
  };
  fn.prompts = prompts;
  return fn;
};

const TITLE = 'Pia <> Avery <> Rowan';
const transcript = [
  `Meeting: ${TITLE}`,
  'Avery: Pia said the pilot can start in March if legal signs off.',
  'Rowan: Good, then the order form goes out this week.',
].join('\n');
const said = { name: 'Pia', kind: 'person', quote: 'Pia said the pilot can start in March', why: 'Owns the pilot', share: 'main', speaker: 'Avery', standing: 'first_hand' };
const fromTitle = { name: 'Pia', kind: 'person', quote: TITLE, why: 'On the invite', share: 'main', speaker: '', standing: 'first_hand' };
const run = (over) => resolveMentions({ profiles: WORLD, aliases: [], scopeEntityIds: [], ownNames: ['Lumen'], peopleOnCall: 3, source: transcript, title: TITLE, mentions: [said], ...over });

// ── 2. Titles are not quotes ──────────────────────────────────────────────────

test('a meeting title is recognised as a title, a sentence is not', () => {
  assert.ok(isTitleQuote(TITLE, TITLE));
  assert.ok(isTitleQuote(`Meeting: ${TITLE}`, TITLE));
  assert.ok(isTitleQuote('Pia <> Avery', null), 'a calendar-style join of names, with no title given');
  assert.ok(isTitleQuote('Fernway | Lumen weekly', 'Fernway | Lumen weekly'));
  assert.ok(isTitleQuote('Subject: Fernway pilot', null));
  assert.ok(!isTitleQuote('Pia said the pilot can start in March', TITLE));
  assert.ok(!isTitleQuote('we could do option a / option b next quarter', null));
  assert.ok(!looksLikeTitleLine('Pia said the pilot can start'));
});

test('a title-only mention of a name said in the call is folded into it: one row, the judge told it is in the title', async () => {
  const judge = judgePicking('Pia Nordeng');
  const res = await run({ mentions: [fromTitle, said], judge });
  const [item] = dataLines(judge.prompts[0]).filter(x => x.mention);
  assert.equal(dataLines(judge.prompts[0]).filter(x => x.mention).length, 1, 'the title is never sent to the judge as a quote');
  assert.equal(item.in_title, true);
  assert.equal(item.quote, said.quote);
  assert.ok(res.mentions[0].folded);
  const rows = memoryRows('w', { ownerUserId: 'u1', sourceKind: 'meeting', sourceId: 's1', channel: 'call', sourceTitle: TITLE }, res.mentions);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quote, said.quote);
  assert.equal(rows[0].from_title, false);
  assert.equal(rows[0].match_kind, 'first_name');
});

test('a name only in the title is never judged and never Probably; kept quote-less, marked from the title', async () => {
  const judge = judgePicking('Pia Nordeng');
  const res = await run({ mentions: [fromTitle], judge });
  assert.equal(judge.prompts.length, 0);
  const [m] = res.mentions;
  assert.deepEqual([m.tier, m.entityId, m.quote, m.fromTitle, m.folded ?? false], ['unresolved', null, null, true, false]);
  assert.ok(m.failures.includes('title_only'));
  const [row] = memoryRows('w', { ownerUserId: 'u1', sourceKind: 'meeting', sourceId: 's1', channel: 'call' }, res.mentions);
  assert.equal(row.from_title, true);
  // A stored alias still decides it: an alias is not the title's evidence.
  const alias = { entityId: 'p-pia', spoken: 'Pia', normalized: 'pia', soundKey: soundKey('Pia'), scopeEntityId: null, source: 'confirmed', contextEntityIds: [] };
  const [linked] = (await run({ mentions: [fromTitle], aliases: [alias], judge })).mentions;
  assert.deepEqual([linked.tier, linked.entityId, linked.method], ['linked', 'p-pia', 'alias']);
});

// ── 3. Remembered answers ─────────────────────────────────────────────────────

const piaAlias = (ctx) => ({ entityId: 'p-pia', spoken: 'Pia', normalized: 'pia', soundKey: soundKey('Pia'), scopeEntityId: null, source: 'confirmed', contextEntityIds: ctx });

test('a Yes remembered with its context: the same name with the same people links with no judge; elsewhere the judge still asks', async () => {
  assert.equal(aliasHolds({ scopeEntityId: null, contextEntityIds: ['p-rowan'] }, new Set(['p-rowan'])), 'yes');
  assert.equal(aliasHolds({ scopeEntityId: null, contextEntityIds: ['p-rowan'] }, new Set(['c-other'])), 'elsewhere');
  assert.equal(aliasHolds({ scopeEntityId: 'c-fern', contextEntityIds: [] }, new Set(['p-rowan'])), 'no');
  assert.equal(aliasHolds({ scopeEntityId: null, contextEntityIds: [] }, new Set()), 'yes');

  const aliases = [piaAlias(['p-rowan'])];
  // Rowan is on this call: the remembered alias decides it.
  const withRowan = judgePicking('Pia Nordeng');
  const [a] = (await run({ aliases, scopeEntityIds: ['p-rowan'], judge: withRowan })).mentions;
  assert.equal(withRowan.prompts.length, 0);
  assert.deepEqual([a.tier, a.entityId, a.method], ['linked', 'p-pia', 'alias']);
  // Nobody from that call: only a hint, and the judge decides.
  const cands = retrieveCandidates(said, { profiles: WORLD, aliases, scopeEntityIds: ['c-harbor-2'] });
  assert.equal(cands.find(c => c.entityId === 'p-pia')?.matchedOn, 'remembered');
  assert.equal(decisive(cands), null);
  const elsewhere = judgePicking('Pia Nordeng');
  const [b] = (await run({ aliases, scopeEntityIds: [], judge: elsewhere })).mentions;
  assert.equal(elsewhere.prompts.length, 1);
  assert.equal(b.method, 'judge');
});

test('alias context: the other linked records of the call, merged, and an alias with none stays global', () => {
  assert.deepEqual(aliasContext(['p-rowan', 'p-pia', 'c-harbor', null, 'p-rowan'], 'p-pia', 'c-harbor'), ['p-rowan']);
  assert.deepEqual(mergeAliasContext(['p-rowan'], ['p-avery']), ['p-avery', 'p-rowan']);
  assert.deepEqual(mergeAliasContext([], ['p-avery']), [], 'an alias that already holds everywhere is not narrowed');
  assert.deepEqual(mergeAliasContext(['p-rowan'], []), ['p-rowan']);
});

test('Not them, remembered: that record is never offered for that name again; other names still find it', () => {
  const rejections = [{ entityId: 'p-pia', kind: 'person', normalized: normalizeName('Pia') }];
  assert.ok(nameRejected(rejections, 'pia', 'person', 'p-pia'));
  const ctx = { profiles: WORLD, aliases: [piaAlias([])], scopeEntityIds: [], rejections };
  assert.deepEqual(retrieveCandidates(said, ctx).map(c => c.entityId), []);
  assert.deepEqual(retrieveCandidates({ name: 'Pia Nordeng', kind: 'person' }, ctx).map(c => c.entityId), ['p-pia']);
});

test('the resolver never links a turned-down name, even when the judge picks it', async () => {
  const judge = judgePicking('Pia Nordeng');
  const [m] = (await run({ judge, rejections: [{ entityId: 'p-pia', kind: 'person', normalized: 'pia' }] })).mentions;
  assert.equal(m.entityId, null);
  assert.equal(judge.prompts.length, 0, 'no candidate left, nothing to ask');
});

// ── 4. Calibration ───────────────────────────────────────────────────────────

test('calibration rules: at least five answers; 90% Yes links, 10% or less stops asking', () => {
  assert.equal(CALIBRATION_MIN_ANSWERS, 5);
  assert.equal(AUTO_LINK_YES_RATE, 0.9);
  assert.equal(QUIET_YES_RATE, 0.1);
  const answers = (kind, yes, no) => [...Array(yes).fill({ match_kind: kind, verdict: 'yes' }), ...Array(no).fill({ match_kind: kind, verdict: 'no' })];
  const rules = calibrationRules(tallyAnswers([
    ...answers('first_name', 5, 0), ...answers('sound', 0, 5), ...answers('variant', 4, 0), ...answers('attribute', 9, 1),
    ...answers('descriptor', 8, 2), ...answers(null, 9, 0),
  ]));
  assert.deepEqual(rules, { first_name: 'auto_link', sound: 'quiet', variant: 'ask', attribute: 'auto_link', descriptor: 'ask', unknown: 'ask' });
});

test('a kind answered Yes nearly always links on its own, marked history; one nearly always No stops asking', async () => {
  const [plain] = (await run({ judge: judgePicking('Pia Nordeng') })).mentions;
  assert.deepEqual([plain.tier, plain.method, plain.matchKind], ['probably', 'judge', 'first_name']);
  const [auto] = (await run({ judge: judgePicking('Pia Nordeng'), calibration: { first_name: 'auto_link' } })).mentions;
  assert.deepEqual([auto.tier, auto.entityId, auto.method], ['linked', 'p-pia', 'history']);
  assert.match(auto.evidence, /^history/);
  const [quiet] = (await run({ judge: judgePicking('Pia Nordeng'), calibration: { first_name: 'quiet' } })).mentions;
  assert.deepEqual([quiet.tier, quiet.entityId], ['unresolved', null]);
  assert.ok(quiet.failures.includes('history_quiet'));
  // A pick the checks already doubt is not lifted: a capped name stays Probably.
  const [capped] = (await run({ judge: judgePicking('Pia Nordeng'), calibration: { first_name: 'auto_link' }, truncatedNames: ['pia'] })).mentions;
  assert.equal(capped.tier, 'probably');
});

test('the later pass links a stored Probably row of a trusted kind with no model call', async () => {
  const row = {
    id: 'm1', workspace_id: 'w', owner_user_id: 'u1', source_kind: 'meeting', source_id: 's1', channel: 'call', source_title: 'Pilot call',
    spoken_name: 'Pia', mention_kind: 'person', quote: said.quote, why: null, share: 'main', speaker: 'Avery', standing: 'first_hand',
    visibility: 'personal', sensitive: false, resolved_entity_id: 'p-pia', tier: 'probably', method: 'judge', match_kind: 'first_name',
    evidence: 'Pia said', confidence: 0.9, rejected_entity_ids: [], retry_key: 'v1:x', said_at: '2026-10-01T10:00:00Z', created_at: '2026-10-01T10:00:00Z',
  };
  let asked = 0;
  const judge = async () => { asked++; return null; };
  const plan = await planPendingResolution({ rows: [row], linked: [], profiles: WORLD, aliases: [], judge, calibration: { first_name: 'auto_link' } });
  assert.equal(asked, 0);
  assert.deepEqual(plan.updates.map(u => [u.id, u.resolve, u.tier, u.method, u.resolved_entity_id]), [['m1', true, 'linked', 'history', 'p-pia']]);
  // Without the rule nothing moves.
  const none = await planPendingResolution({ rows: [row], linked: [], profiles: WORLD, aliases: [], judge: null });
  assert.ok(none.updates.every(u => !u.resolve));
});

// ── 1. One question per name ──────────────────────────────────────────────────

test('one review row per name and record', () => {
  const a = { spoken_name: 'Pia', mention_kind: 'person', resolved_entity_id: 'p-pia' };
  assert.equal(reviewBundleKey(a), reviewBundleKey({ ...a, spoken_name: ' pia ' }));
  assert.notEqual(reviewBundleKey(a), reviewBundleKey({ ...a, resolved_entity_id: 'p-other' }));
  assert.notEqual(reviewBundleKey(a), reviewBundleKey({ ...a, spoken_name: 'Clara' }));
});
