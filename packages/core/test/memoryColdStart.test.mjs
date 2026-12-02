// Memory's cold start (GET-1152): mentions read before their records were on file resolve later, from
// what memory stored, with one judge call per source; what is still open groups across sources by
// shared descriptors. Invented names, fake judges, no model, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRecordProfile, extractDescriptors, mentionDescriptors, planPendingResolution, pendingKey, isOpenRow,
  clusterOpenMentions, proposeCandidate, groupKey, identityFact, DATA_OPEN, DATA_CLOSE,
  strongPair, isReviewableGroup, nameLikeWords,
} from '../dist/index.js';

const person = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'person', name, ...extra });
const company = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'company', name, ...extra });

let n = 0;
const row = (over) => ({
  id: `m${++n}`, workspace_id: 'ws', owner_user_id: 'owner-a', source_kind: 'meeting', source_id: 'source://t/1', document_id: null,
  channel: 'call', source_title: 'Co-founder sync', spoken_name: 'Harborline', mention_kind: 'company', quote: null, why: null,
  share: 'main', speaker: 'Avery', speaker_uncertain: false, line_start: 1, line_end: 1, said_at: '2026-10-01T10:00:00Z',
  happened_at: null, standing: 'first_hand', visibility: 'personal', sensitive: false, resolved_entity_id: null, tier: 'unresolved',
  method: 'none', evidence: null, confidence: null, rejected_entity_ids: [], retry_key: null, created_at: '2026-10-01T10:05:00Z', ...over,
});

const dataLines = (prompt) => {
  const lines = prompt.split('\n');
  return lines.slice(lines.indexOf(DATA_OPEN) + 1, lines.indexOf(DATA_CLOSE)).map(l => JSON.parse(l));
};
/** Picks the candidate whose record line holds `name` for each mention, citing `evidence(mention)`. */
const judgePicking = (name, evidence, confidence = 0.95) => {
  const prompts = [];
  const fn = async (prompt) => {
    prompts.push(prompt);
    const answers = dataLines(prompt).filter(x => x.mention).map(it => ({
      mention: it.mention, pick: it.candidates.find(c => c.record.includes(name))?.key ?? 'cant_tell',
      evidence: typeof evidence === 'function' ? evidence(it) : evidence, confidence,
    }));
    return JSON.stringify({ answers });
  };
  fn.prompts = prompts;
  return fn;
};
/** Applies updates the way update_memory_resolution does: up only, never confirmed, never rejected. */
const RANK = { unresolved: 0, probably: 1, linked: 2 };
function apply(rows, updates) {
  for (const u of updates) {
    const r = rows.find(x => x.id === u.id);
    if (!r || r.method === 'confirmed' || !['probably', 'unresolved'].includes(r.tier)) continue;
    if (u.resolve && u.resolved_entity_id && !(r.rejected_entity_ids ?? []).includes(u.resolved_entity_id) && RANK[u.tier] > RANK[r.tier]) {
      Object.assign(r, { resolved_entity_id: u.resolved_entity_id, tier: u.tier, method: u.method, evidence: u.evidence, confidence: u.confidence });
    }
    if (u.retry_key) r.retry_key = u.retry_key;
  }
}

// ── Descriptors and profiles ─────────────────────────────────────────────────

test('descriptors: places, nationalities as their country, roles, terms, names mid-sentence', () => {
  const t = extractDescriptors('my Icelandic friend building a PE OS in London');
  for (const x of ['place:iceland', 'place:london', 'term:os', 'term:pe']) assert.ok(t.includes(x), x);
  assert.ok(extractDescriptors('their chief revenue officer signed').includes('role:cro'));
  // A company is an org when it is on file, a product, or shaped like one; a capitalised name alone is not.
  assert.ok(extractDescriptors('we met the Fernway team at the Kormakur offsite', { orgs: ['fernway'] }).includes('org:fernway'));
  assert.ok(!extractDescriptors('we met the Fernway team at the Kormakur offsite', { orgs: ['fernway'] }).includes('org:kormakur'));
  // A record's own text still reads loosely.
  assert.ok(extractDescriptors('we met the Fernway team at the Kormakur offsite', { looseOrgs: true }).includes('org:kormakur'));
  // "us" the pronoun is never the country; a weekday is never a name.
  assert.ok(!extractDescriptors('they told us on Friday').some(x => x.startsWith('place:') || x.startsWith('org:')));
  assert.ok(extractDescriptors('expanding into the US next year').includes('place:us'));
});

test('a mention\'s own name is matched by sound, never counted as a descriptor', () => {
  const tags = mentionDescriptors({ spoken_name: 'Aron Knowtham', quote: 'Aron Knowtham asked whether the job offer stands', why: 'Icelandic founder in London' });
  assert.ok(!tags.includes('org:knowtham'));
  for (const x of ['place:iceland', 'place:london', 'role:founder', 'term:offer']) assert.ok(tags.includes(x), x);
  assert.ok(mentionDescriptors({ spoken_name: 'the London team', quote: null, why: null }).includes('place:london'));
});

test('a profile carries facts learned later, and a company its leaders: deterministic, no model', () => {
  const fern = company('c-fern', 'Fernway', { facts: ['Fernway is based in London, CEO Theo Lind. They also want a demo.'], leaders: [{ name: 'Theo Lind', title: 'CEO' }] });
  assert.equal(fern.line, 'company · Fernway · CEO Theo Lind · known: Fernway is based in London, CEO Theo Lind');
  assert.ok(fern.descriptors.includes('place:london') && fern.descriptors.includes('role:ceo'));
  assert.ok(!fern.descriptors.some(d => d.endsWith('fernway')), 'its own name is not a descriptor');
  // Same input, same profile.
  assert.deepEqual(company('c-fern', 'Fernway', { facts: ['Fernway is based in London, CEO Theo Lind. They also want a demo.'], leaders: [{ name: 'Theo Lind', title: 'CEO' }] }), fern);
  // A line that says who someone is counts as a fact; a to-do does not.
  assert.equal(identityFact('Fernway is based in London', ['Fernway']), true);
  assert.equal(identityFact('wants the draft by Friday', ['Fernway']), false);
});

// ── Re-resolve after a backfill ───────────────────────────────────────────────

test('cold start: "the London team" from call 1 links to Fernway once call 3 put London on file', async () => {
  const london = row({ source_id: 'source://t/1', spoken_name: 'the London team', quote: 'the London team wants the pilot next quarter', why: 'Prospect' });
  // Before call 3: nobody is in London, nothing to ask.
  const before = await planPendingResolution({ rows: [london], linked: [], profiles: [company('c-fern', 'Fernway')], aliases: [], judge: judgePicking('Fernway', 'the London team') });
  assert.equal(before.judgeCalls, 0);
  assert.deepEqual(before.updates, []);
  // Call 3: "Fernway is based in London, CEO Theo Lind."
  const fern = company('c-fern', 'Fernway', { facts: ['Fernway is based in London, CEO Theo Lind'], leaders: [{ name: 'Theo Lind', title: 'CEO' }] });
  const judge = judgePicking('Fernway', 'the London team');
  const after = await planPendingResolution({ rows: [london], linked: [], profiles: [fern, company('c-harbor', 'Harborline', { location: 'Leeds' })], aliases: [], judge });
  assert.equal(after.judgeCalls, 1);
  const [u] = after.updates;
  assert.equal(u.resolved_entity_id, 'c-fern');
  // A description is a weak match: Probably, not Linked, at today's thresholds.
  assert.ok(['linked', 'probably'].includes(u.tier));
  assert.equal(u.tier, 'probably');
  assert.match(dataLines(judge.prompts[0]).find(x => x.mention).candidates[0].record, /London/);
});

test('"Tia" on a Harborline call links once a later call establishes Thea Rask, CRO at Harborline', async () => {
  const harbor = company('c-harbor', 'Harborline');
  const tia = row({ source_id: 'source://t/2', spoken_name: 'Tia', mention_kind: 'person', quote: 'Tia wants the renewal draft before the board meets', why: 'Owns the renewal' });
  const linked = [{ source_kind: 'meeting', source_id: 'source://t/2', resolved_entity_id: 'c-harbor' }];
  const early = await planPendingResolution({ rows: [tia], linked, profiles: [harbor], aliases: [], judge: judgePicking('Thea', 'Tia wants the renewal') });
  assert.deepEqual(early.updates, []);
  const thea = person('p-thea', 'Thea Rask', { title: 'CRO', company: 'Harborline', companyId: 'c-harbor' });
  const later = await planPendingResolution({ rows: [tia], linked, profiles: [harbor, thea], aliases: [], judge: judgePicking('Thea Rask', 'Tia wants the renewal') });
  assert.deepEqual(later.updates.map(u => [u.resolved_entity_id, u.tier]), [['p-thea', 'linked']]);
});

test('a friend with a client contact\'s first name is never Linked to the client, and never again after "Not them"', async () => {
  const cole = person('p-cole', 'Cole Ward', { title: 'CRO', company: 'Harborline', companyId: 'c-harbor' });
  const friend = row({ source_id: 'source://t/9', spoken_name: 'Cole', mention_kind: 'person', quote: 'my friend Cole is moving to Lisbon in spring', why: 'A friend, personal news', share: 'aside' });
  // Even a judge that wrongly picks the client, citing the name, gets no further than Probably: a first
  // name off the client's call is a weak match.
  const wrong = judgePicking('Cole Ward', 'my friend Cole is moving');
  const res = await planPendingResolution({ rows: [friend], linked: [], profiles: [cole], aliases: [], judge: wrong });
  assert.ok(res.updates.every(u => !(u.resolve && u.tier === 'linked')));
  // The owner said "Not them": no pass links it there again, whatever the judge says.
  const turned = { ...friend, rejected_entity_ids: ['p-cole'], method: 'rejected' };
  const again = await planPendingResolution({ rows: [turned], linked: [], profiles: [cole], aliases: [], judge: wrong });
  assert.equal(again.judgeCalls, 0, 'the turned-down record is not even offered');
  assert.ok(again.updates.every(u => !u.resolve));
  // And a group of the friend's mentions never proposes the client.
  const f2 = row({ source_id: 'source://t/10', spoken_name: 'Cole', mention_kind: 'person', quote: 'Cole from Lisbon sent the surf photos', why: 'Friend in Lisbon' });
  const [g] = clusterOpenMentions([friend, f2]);
  assert.ok(g, 'the two friend mentions group');
  assert.equal(proposeCandidate(g, [friend, f2], [cole]).entityId, null);
});

test('confirmed and rejected rows are never changed', async () => {
  const thea = person('p-thea', 'Thea Rask', { title: 'CRO', company: 'Harborline', companyId: 'c-harbor' });
  const rowan = person('p-rowan', 'Theo Rowan', { title: 'Analyst', company: 'Harborline', companyId: 'c-harbor' });
  const confirmed = row({ source_id: 'source://t/3', spoken_name: 'Tia', mention_kind: 'person', quote: 'Tia wants the renewal draft before the board', tier: 'linked', method: 'confirmed', resolved_entity_id: 'p-rowan' });
  const probablyConfirmed = row({ source_id: 'source://t/3', spoken_name: 'Thea', mention_kind: 'person', quote: 'Thea wants the renewal draft before the board', tier: 'probably', method: 'confirmed', resolved_entity_id: 'p-rowan' });
  const rejected = row({ source_id: 'source://t/4', spoken_name: 'Tia', mention_kind: 'person', quote: 'Tia wants the renewal draft before the board', method: 'rejected', rejected_entity_ids: ['p-thea'] });
  assert.equal(isOpenRow(confirmed), false);
  assert.equal(isOpenRow(probablyConfirmed), false);
  const rows = [confirmed, probablyConfirmed, rejected];
  const snapshot = JSON.parse(JSON.stringify(rows));
  const res = await planPendingResolution({ rows, linked: [{ source_kind: 'meeting', source_id: 'source://t/4', resolved_entity_id: 'c-harbor' }],
    profiles: [thea, rowan], aliases: [], judge: judgePicking('Thea Rask', 'Tia wants the renewal') });
  assert.ok(res.updates.every(u => u.id === rejected.id), 'only the open row is touched');
  assert.ok(res.updates.every(u => !(u.resolve && u.resolved_entity_id === 'p-thea')), 'never onto the turned-down record');
  apply(rows, res.updates);
  assert.deepEqual(rows.slice(0, 2), snapshot.slice(0, 2));
  assert.notEqual(rows[2].resolved_entity_id, 'p-thea');
});

test('one judge call per source with open mentions, capped per run', async () => {
  const fern = company('c-fern', 'Fernway', { facts: ['Fernway is based in London'] });
  const harbor = company('c-harbor', 'Harborline', { location: 'Leeds, UK' });
  const rows = [
    // Source 1: two open mentions, one call.
    row({ source_id: 'source://t/a', spoken_name: 'the London team', quote: 'the London team wants the pilot', said_at: '2026-10-01T10:00:00Z' }),
    row({ source_id: 'source://t/a', spoken_name: 'Harborlin', quote: 'Harborlin asked about the pilot', said_at: '2026-10-01T10:00:00Z' }),
    // Source 2 and 3: one each.
    row({ source_id: 'source://t/b', spoken_name: 'the Leeds team', quote: 'the Leeds team signed off on scope', said_at: '2026-10-02T10:00:00Z' }),
    row({ source_id: 'source://t/c', spoken_name: 'the London folks', quote: 'the London folks sent the deck', said_at: '2026-10-03T10:00:00Z' }),
    // Source 4: an open mention with no candidate at all: no call.
    row({ source_id: 'source://t/d', spoken_name: 'Zephyrine', quote: 'Zephyrine might join the call', said_at: '2026-10-04T10:00:00Z' }),
  ];
  const judge = judgePicking('Fernway', (it) => it.quote?.slice(0, 15));
  const res = await planPendingResolution({ rows, linked: [], profiles: [fern, harbor], aliases: [], judge });
  assert.equal(res.judgeCalls, 3);
  assert.equal(judge.prompts.length, 3);
  assert.equal(dataLines(judge.prompts[0]).filter(x => x.mention).length, 2, 'both open mentions of source 1 in one call');
  const capped = await planPendingResolution({ rows: rows.map(r => ({ ...r })), linked: [], profiles: [fern, harbor], aliases: [], judge: judgePicking('Fernway', 'x'), maxJudgeCalls: 2 });
  assert.equal(capped.judgeCalls, 2);
  assert.equal(capped.capped, 1);
  // The capped source keeps no retry key, so the next run asks it.
  const askedC = capped.updates.some(u => rows.find(r => r.id === u.id)?.source_id === 'source://t/c');
  assert.equal(askedC, false);
});

test('idempotent: a second run over the same memory asks nothing and changes nothing', async () => {
  const fern = company('c-fern', 'Fernway', { facts: ['Fernway is based in London'] });
  const rows = [
    row({ source_id: 'source://t/x', spoken_name: 'the London team', quote: 'the London team wants the pilot' }),
    row({ source_id: 'source://t/y', spoken_name: 'Fernwey', quote: 'Fernwey sent the security questionnaire' }),
  ];
  const judge = judgePicking('Fernway', 'cant', 0.3);  // can't tell: nothing better, only the keys move
  const first = await planPendingResolution({ rows, linked: [], profiles: [fern], aliases: [], judge });
  apply(rows, first.updates);
  const snapshot = JSON.parse(JSON.stringify(rows));
  const second = await planPendingResolution({ rows, linked: [], profiles: [fern], aliases: [], judge });
  assert.equal(second.judgeCalls, 0);
  assert.deepEqual(second.updates, []);
  assert.deepEqual(rows, snapshot);
  // A richer profile is new information: the mentions are asked again.
  const richer = company('c-fern', 'Fernway', { facts: ['Fernway is based in London'], leaders: [{ name: 'Theo Lind', title: 'CEO' }] });
  const third = await planPendingResolution({ rows, linked: [], profiles: [richer], aliases: [], judge });
  assert.equal(third.judgeCalls, 2);
  assert.notEqual(pendingKey([], ['a', 'b']), pendingKey([], ['a']));
});

test('a personal record of someone else never reaches the judge', async () => {
  const theirs = company('c-zz', 'Zzsecret Labs', { location: 'London', private: true });
  const mine = company('c-fern', 'Fernway', { facts: ['Fernway is based in London'] });
  const judge = judgePicking('Fernway', 'the London team');
  await planPendingResolution({ rows: [row({ spoken_name: 'the London team', quote: 'the London team wants the pilot' }), row({ spoken_name: 'Zzsecret', quote: 'Zzsecret asked for a call' })],
    linked: [], profiles: [theirs, mine], aliases: [], judge });
  assert.ok(judge.prompts.length >= 1);
  for (const p of judge.prompts) assert.ok(!p.includes('Zzsecret Labs'), 'never in a prompt');
});

// ── Groups ───────────────────────────────────────────────────────────────────

const aron = [
  row({ id: 'g1', source_id: 'source://t/g1', mention_kind: 'person', spoken_name: 'my Icelandic friend', quote: 'my Icelandic friend in London is building an OS for PE firms', why: 'Founder friend, job offer' }),
  row({ id: 'g2', source_id: 'source://t/g2', mention_kind: 'person', spoken_name: 'Aron', quote: 'Aron from London said the PE offer is still open', why: 'Icelandic founder building a PE OS' }),
  row({ id: 'g3', source_id: 'source://t/g3', mention_kind: 'person', spoken_name: 'Aron Knowtham', quote: 'Aron Knowtham asked whether the job offer stands', why: 'Icelandic founder, PE OS, London' }),
  // Unrelated: shares London only.
  row({ id: 'g4', source_id: 'source://t/g4', mention_kind: 'person', spoken_name: 'Mira', quote: 'Mira moved to the London office last week', why: 'Ex-colleague' }),
];

test('three mentions on three calls sharing london, iceland, pe and the offer become one group', () => {
  const groups = clusterOpenMentions(aron);
  assert.equal(groups.length, 1);
  const [g] = groups;
  assert.deepEqual(g.mentionIds, ['g1', 'g2', 'g3']);
  assert.equal(g.sourceIds.length, 3);
  for (const t of ['place:london', 'place:iceland', 'term:pe']) assert.ok(g.descriptors.includes(t), t);
  // One source alone is never a group.
  assert.deepEqual(clusterOpenMentions(aron.map(r => ({ ...r, source_id: 'source://t/same' }))), []);
  assert.equal(groupKey(['g3', 'g1', 'g2']), groupKey(['g1', 'g2', 'g3']));
});

test('a group proposes the record whose profile matches enough, else "new person?"', () => {
  const [g] = clusterOpenMentions(aron);
  const theo = person('p-theo', 'Theo Lind', { city: 'London', title: 'Founder', facts: ['Icelandic founder building an operating system for PE firms'] });
  const other = person('p-other', 'Ola Berg', { city: 'Leeds', title: 'Analyst' });
  assert.equal(proposeCandidate(g, aron, [theo, other]).entityId, 'p-theo');
  // Two that fit equally well: no proposal.
  const twin = person('p-twin', 'Tove Lind', { city: 'London', title: 'Founder', facts: ['Icelandic founder building an operating system for PE firms'] });
  assert.equal(proposeCandidate(g, aron, [theo, twin]).entityId, null);
  // Turned down for one of them: never proposed.
  assert.equal(proposeCandidate(g, aron.map(r => r.id === 'g2' ? { ...r, rejected_entity_ids: ['p-theo'] } : r), [theo]).entityId, null);
  // Only London in common: not enough.
  assert.equal(proposeCandidate(g, aron, [person('p-lon', 'Lena Dahl', { city: 'London' })]).entityId, null);
});

// ── Review noise (GET-1152): own names, person names, not on file, weak groups ─────────────────

test('the owner\'s and teammates\' names never become descriptors', () => {
  const us = ['Avery Quill', 'Rowan Tidewell', 'Lumenfield'];
  const tags = mentionDescriptors(
    { spoken_name: 'Theo', quote: 'Avery and Rowan Tidewell told Theo about Lumenfield Labs in London', why: 'Rowan introduced him to Avery' },
    { exclude: us },
  );
  for (const t of tags) assert.ok(!/avery|quill|rowan|tidewell|lumenfield/.test(t), t);
  assert.ok(tags.includes('place:london'));
  // A group of two mentions whose only shared words are our own people has nothing to show.
  const a = row({ id: 'own-1', source_id: 'source://t/o1', spoken_name: 'Bram', mention_kind: 'person', quote: 'Avery said Rowan Tidewell met Bram', why: 'Avery and Rowan' });
  const b = row({ id: 'own-2', source_id: 'source://t/o2', spoken_name: 'Saskia', mention_kind: 'person', quote: 'Rowan Tidewell and Avery Quill called Saskia', why: 'Rowan, Avery' });
  assert.deepEqual(clusterOpenMentions([a, b], { exclude: us }), []);
});

test('a capitalised person name is not an org; a company on file, a product or an org-shaped name is', () => {
  const t = extractDescriptors('Then Kormakur and Tom talked to Edwin about it');
  assert.ok(!t.some(x => x.startsWith('org:')), t.join(','));
  assert.ok(extractDescriptors('they run it all on HubSpot today').includes('org:hubspot'));
  assert.ok(extractDescriptors('she joined Northwind Labs last year').includes('org:northwind'));
  assert.ok(extractDescriptors('he left for fernpoint.example in May').includes('org:fernpoint'));
  assert.ok(extractDescriptors('they met Tom from Harborline', { orgs: ['harborline'] }).includes('org:harborline'));
  assert.deepEqual(nameLikeWords('Tom from Harborline said it, then Friday'), ['tom', 'harborline']);
});

test('a mention with no candidate goes not on file, and links once the record appears', async () => {
  const parents = row({ id: 'nof-1', source_id: 'source://t/n1', spoken_name: 'my parents', mention_kind: 'person', quote: 'my parents are visiting', why: 'Personal' });
  const oskar = row({ id: 'nof-2', source_id: 'source://t/n2', spoken_name: 'Oskar Vell', mention_kind: 'person', quote: 'Oskar Vell wants the deck', why: 'Prospect' });
  const first = await planPendingResolution({ rows: [parents, oskar], linked: [], profiles: [company('c-harbor', 'Harborline')], aliases: [], judge: null });
  assert.deepEqual(first.notOnFile.sort(), ['nof-1', 'nof-2']);
  assert.deepEqual(first.updates, []);
  // Flagged: never grouped.
  const quiet = [{ ...parents, not_on_file: true }, { ...oskar, not_on_file: true },
    row({ id: 'nof-3', source_id: 'source://t/n3', spoken_name: 'Oskar Vell', mention_kind: 'person', quote: 'Oskar Vell in London', why: 'Prospect', not_on_file: true })];
  assert.deepEqual(clusterOpenMentions(quiet), []);
  // The record appears: the next pass finds it, clears the flag and links on its alias.
  const vell = person('p-vell', 'Oskar Vell');
  const alias = { entityId: 'p-vell', kind: 'person', spoken: 'Oskar Vell', normalized: 'oskar vell', soundKey: '', scopeEntityId: null, source: 'confirmed' };
  const later = await planPendingResolution({ rows: quiet.slice(0, 2), linked: [], profiles: [vell], aliases: [alias], judge: null });
  assert.deepEqual(later.backOnFile, ['nof-2']);
  assert.deepEqual(later.notOnFile, [], 'already flagged rows are not flagged again');
  assert.deepEqual(later.updates.filter(u => u.resolve).map(u => [u.id, u.resolved_entity_id, u.tier]), [['nof-2', 'p-vell', 'linked']]);
});

test('empty and single groups are dropped; a group with no record needs a place plus a role or org', () => {
  // Joined on the same full name only: nothing in common to show.
  const x1 = row({ id: 'g-1', source_id: 'source://t/g1', spoken_name: 'Ilse Marrow', mention_kind: 'person', quote: 'Ilse Marrow said hi', why: null });
  const x2 = row({ id: 'g-2', source_id: 'source://t/g2', spoken_name: 'Ilse Marrow', mention_kind: 'person', quote: 'Ilse Marrow again', why: null });
  assert.deepEqual(clusterOpenMentions([x1, x2]), []);
  // One mention alone is never a group.
  assert.deepEqual(clusterOpenMentions([row({ id: 'g-3', source_id: 'source://t/g3', spoken_name: 'the London CRO', mention_kind: 'person', quote: 'the London CRO' })]), []);
  assert.equal(isReviewableGroup({ mentionIds: ['a'], descriptors: ['place:london'] }, 'p-1'), false);
  assert.equal(isReviewableGroup({ mentionIds: ['a', 'b'], descriptors: [] }, 'p-1'), false);
  assert.equal(isReviewableGroup({ mentionIds: ['a', 'b'], descriptors: ['term:pe', 'word:offer'] }, null), false);
  assert.equal(isReviewableGroup({ mentionIds: ['a', 'b'], descriptors: ['place:london', 'role:cro'] }, null), true);
  assert.equal(isReviewableGroup({ mentionIds: ['a', 'b'], descriptors: ['term:pe'] }, 'p-1'), true);
  assert.equal(strongPair(['place:london', 'org:northwind']), true);
  assert.equal(strongPair(['role:cro', 'org:northwind']), false);
});
