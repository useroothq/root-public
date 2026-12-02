// Candidate lookup (GET-1152): a company on file with only a domain is found by its label, a spelling
// variant of a name is found, a contact's profile says when the reader met them. Retrieval only ever
// proposes; scope and cited words still decide the tier. Invented names, fake judges, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRecordProfile, retrieveCandidates, resolveMentions, nameVariant, labelMatch, domainLabel, companyNameFromDomain,
  metLabel, DATA_OPEN, DATA_CLOSE,
} from '../dist/index.js';

const person = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'person', name, ...extra });
const company = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'company', name, ...extra });

const dataLines = (prompt) => {
  const lines = prompt.split('\n');
  return lines.slice(lines.indexOf(DATA_OPEN) + 1, lines.indexOf(DATA_CLOSE)).map(l => JSON.parse(l));
};
/** Picks the candidate whose record line holds `name`, citing `evidence`. */
const judgePicking = (name, evidence, confidence = 0.95) => {
  const prompts = [];
  const fn = async (prompt) => {
    prompts.push(prompt);
    const answers = dataLines(prompt).filter(x => x.mention).map(it => ({
      mention: it.mention, pick: it.candidates.find(c => c.record.includes(name))?.key ?? 'cant_tell', evidence, confidence,
    }));
    return JSON.stringify({ answers });
  };
  fn.prompts = prompts;
  return fn;
};
const resolve = (over) => resolveMentions({ aliases: [], scopeEntityIds: [], ownNames: ['Lumen'], peopleOnCall: 2, ...over });

// ── Names ────────────────────────────────────────────────────────────────────

test('the domain label is the app\'s own name for a domain-only company', () => {
  assert.equal(domainLabel('fernway.io'), 'fernway');
  assert.equal(domainLabel('saltmerecap.co.uk'), 'saltmerecap');
  assert.equal(domainLabel('www.fern-way.io'), 'fernway');
  assert.equal(domainLabel('gmail.com'), null);
  assert.equal(companyNameFromDomain('saltmerecap.co.uk'), 'Saltmerecap');
  assert.equal(labelMatch('Fernway', 'fernway'), 'exact');
  assert.equal(labelMatch('Saltmere', 'saltmerecap'), 'variant');
  assert.equal(labelMatch('Fernwey', 'fernway'), 'variant');
  assert.equal(labelMatch('Salt', 'saltmerecap'), 'variant');
  assert.equal(labelMatch('Sal', 'saltmerecap'), null, 'three letters are too few to be a prefix');
  assert.equal(labelMatch('Harborline', 'fernway'), null);
});

test('a spelling variant shares the first three letters and a sound or two edits', () => {
  assert.equal(nameVariant('Aleks', 'Alex'), true);
  assert.equal(nameVariant('Kathryn', 'Katrin'), true);
  assert.equal(nameVariant('Thea', 'Theodore'), false, 'a longer name is not a variant');
  assert.equal(nameVariant('Katrin', 'Catrin'), false, 'a different first letter is out of the search');
  assert.equal(nameVariant('Al', 'Alex'), false);
});

// ── Domain-only companies ────────────────────────────────────────────────────

test('a company with no name and domain fernway.io goes by "Fernway", marked derived', () => {
  const fern = company('c-fern', null, { domain: 'fernway.io' });
  assert.equal(fern.name, 'Fernway');
  assert.equal(fern.nameDerived, true);
  assert.equal(fern.line, 'company · Fernway (name from domain) · fernway.io');
  // A real name wins and is not marked.
  assert.equal(company('c-x', 'Fernway Labs', { domain: 'fernway.io' }).nameDerived, false);
});

test('"Fernway" finds the domain-only record and links on tied evidence', async () => {
  const fern = company('c-fern', null, { domain: 'fernway.io' });
  const [c] = retrieveCandidates({ name: 'Fernway', kind: 'company' }, { profiles: [fern], aliases: [], scopeEntityIds: [] });
  assert.deepEqual([c.entityId, c.matchedOn], ['c-fern', 'name']);
  const source = 'Avery: Fernway sent the security questionnaire back on Monday.';
  const judge = judgePicking('Fernway', 'Fernway sent the security questionnaire');
  const [m] = (await resolve({ profiles: [fern], source, judge,
    mentions: [{ name: 'Fernway', kind: 'company', quote: 'Fernway sent the security questionnaire back', why: 'Prospect', share: 'main', speaker: 'Avery', standing: 'first_hand' }] })).mentions;
  assert.deepEqual([m.tier, m.entityId, m.failures], ['linked', 'c-fern', []]);
  assert.match(dataLines(judge.prompts[0]).find(x => x.mention).candidates[0].record, /name from domain/);
});

test('"Saltmere" finds saltmerecap.co.uk as a weak candidate: Probably unless scope and evidence tie it', async () => {
  const salt = company('c-salt', null, { domain: 'saltmerecap.co.uk' });
  const [c] = retrieveCandidates({ name: 'Saltmere', kind: 'company' }, { profiles: [salt], aliases: [], scopeEntityIds: [] });
  assert.deepEqual([c.entityId, c.matchedOn], ['c-salt', 'variant']);
  const source = 'Avery: Saltmere wants the pilot next quarter, the pilot next quarter is the plan.';
  const mention = { name: 'Saltmere', kind: 'company', quote: 'Saltmere wants the pilot next quarter', why: 'Investor', share: 'main', speaker: 'Avery', standing: 'first_hand' };
  // On a conversation about that account, but cited words that name nothing of the record: Probably.
  let [m] = (await resolve({ profiles: [salt], source, mentions: [mention], scopeEntityIds: ['c-salt'], judge: judgePicking('Saltmerecap', 'the pilot next quarter') })).mentions;
  assert.deepEqual([m.tier, m.entityId], ['probably', 'c-salt']);
  assert.ok(m.failures.includes('evidence_not_tied'));
  // Tied evidence, off the conversation: still a weak match, Probably.
  [m] = (await resolve({ profiles: [salt], source, mentions: [mention], judge: judgePicking('Saltmerecap', 'Saltmere wants the pilot') })).mentions;
  assert.equal(m.tier, 'probably');
  // Tied evidence on a conversation about that account: Linked.
  [m] = (await resolve({ profiles: [salt], source, mentions: [mention], scopeEntityIds: ['c-salt'], judge: judgePicking('Saltmerecap', 'Saltmere wants the pilot') })).mentions;
  assert.deepEqual([m.tier, m.entityId], ['linked', 'c-salt']);
});

// ── Spelling variants of people ──────────────────────────────────────────────

test('"Aleks" finds Alex Moor and "Kathryn" finds Katrin Vale, as weak matches', () => {
  const alex = person('p-alex', 'Alex Moor', { title: 'CFO', company: 'Harborline', companyId: 'c-harbor' });
  const katrin = person('p-kat', 'Katrin Vale', { company: 'Fernpoint', companyId: 'c-fern' });
  const ctx = { profiles: [alex, katrin], aliases: [], scopeEntityIds: [] };
  assert.deepEqual(retrieveCandidates({ name: 'Aleks', kind: 'person' }, ctx).map(c => [c.entityId, c.matchedOn]), [['p-alex', 'variant']]);
  assert.deepEqual(retrieveCandidates({ name: 'Kathryn', kind: 'person' }, ctx).map(c => [c.entityId, c.matchedOn]), [['p-kat', 'sound']]);
  assert.deepEqual(retrieveCandidates({ name: 'Aleks Moor', kind: 'person' }, ctx).map(c => c.entityId), ['p-alex']);
  // "the Harborline guy" is a description, never a name variant of anyone.
  assert.ok(retrieveCandidates({ name: 'the Harborline guy', kind: 'person' }, ctx).every(c => c.matchedOn === 'attribute'));
});

test('a friend with the client contact\'s sound key, at another company, on a client call: never Linked to the client', async () => {
  // The call is about Harborline; Katrin Vale is their contact, on it. The friend Kathryn works at Fernpoint.
  const client = person('p-kat', 'Katrin Vale', { title: 'CRO', company: 'Harborline', companyId: 'c-harbor' });
  const friend = person('p-kath', 'Kathryn Hale', { company: 'Fernpoint', companyId: 'c-fern' });
  const source = 'Avery: Before Harborline, my friend Kathryn at Fernpoint is moving to Lisbon in spring.';
  const mention = { name: 'Kathryn', kind: 'person', quote: 'my friend Kathryn at Fernpoint is moving to Lisbon', why: 'A friend, personal news', share: 'aside', speaker: 'Avery', standing: 'first_hand' };
  const run = (judge) => resolve({ profiles: [client, friend], scopeEntityIds: ['c-harbor'], source, mentions: [mention], judge });
  // Both are offered: the client on the call by sound, the friend by first name.
  const judge = judgePicking('Kathryn Hale', 'Kathryn at Fernpoint');
  let [m] = (await run(judge)).mentions;
  const offered = dataLines(judge.prompts[0]).find(x => x.mention).candidates.map(c => c.record.split(' · ')[1]);
  assert.deepEqual(offered.sort(), ['Katrin Vale', 'Kathryn Hale'].sort());
  // The judge reads the company in the quote and picks the friend: off the call, a first name is weak.
  assert.deepEqual([m.tier, m.entityId], ['probably', 'p-kath']);
  // A judge that cannot tell leaves it open; nothing is linked to the client.
  [m] = (await run(judgePicking('nobody', 'my friend Kathryn'))).mentions;
  assert.deepEqual([m.tier, m.entityId], ['unresolved', null]);
  // A judge that picks the client with words that tie nothing to her: Probably, never Linked.
  [m] = (await run(judgePicking('Katrin Vale', 'is moving to Lisbon in spring'))).mentions;
  assert.notEqual(m.tier, 'linked');
});

// ── Richer profiles ──────────────────────────────────────────────────────────

test('a contact the reader met carries "met:"; no company on file takes the email domain\'s label', () => {
  const p = person('p-alex', 'Alex Moor', { emailDomain: 'fernway.io', met: ['Renewal sync 2026-10-01', '2026-09-12', '2026-09-01', '2026-08-01'] });
  assert.equal(p.line, 'person · Alex Moor · Fernway (from email) · met: Renewal sync 2026-10-01; 2026-09-12; 2026-09-01');
  assert.equal(p.company, 'Fernway');
  assert.equal(p.companyDerived, true);
  // A company on file wins; a free mailbox says nothing.
  assert.equal(person('p-a', 'Alex Moor', { company: 'Harborline', emailDomain: 'fernway.io' }).line, 'person · Alex Moor · Harborline');
  assert.equal(person('p-b', 'Alex Moor', { emailDomain: 'gmail.com' }).line, 'person · Alex Moor');
  // A company never carries "met:".
  assert.ok(!company('c', 'Fernway', { met: ['x'] }).line.includes('met:'));
});

test('metLabel: a short title and the date; a bare "Meeting recorded" is the date alone', () => {
  assert.equal(metLabel({ description: 'Meeting: Renewal sync' }, '2026-10-01T10:00:00Z'), 'Renewal sync 2026-10-01');
  assert.equal(metLabel({ description: 'Meeting recorded' }, '2026-10-01T10:00:00Z'), '2026-10-01');
  assert.equal(metLabel({ title: 'A very long meeting title that keeps going and going on' }, null), 'A very long meeting title that keeps…');
  assert.equal(metLabel(null, null), null);
});

// ── A judge that cannot answer (GET-1152, found on real data) ────────────────
// The re-run after the lookup fix made its judge calls into a model account out of credit (HTTP 402).
// Every call failed, nothing was judged, no retry key was written, and the run reported its "judge
// calls" as if they had happened. Now a run stops after MAX_JUDGE_FAILURES failures, says so, and
// leaves every source open for the next run.

test('a judge that fails: the run stops asking, counts the failures, and the mentions stay open to retry', async () => {
  const { planPendingResolution, MAX_JUDGE_FAILURES } = await import('../dist/index.js');
  const fern = company('c-fern', null, { domain: 'fernway.io' });
  let n = 0;
  const row = (src) => ({
    id: `r${++n}`, workspace_id: 'ws', owner_user_id: 'owner-a', source_kind: 'meeting', source_id: `source://t/${src}`, document_id: null,
    channel: 'call', source_title: 'Weekly', spoken_name: 'Fernway', mention_kind: 'company', quote: `Fernway asked about the pilot ${src}`, why: null,
    share: 'main', speaker: 'Avery', speaker_uncertain: false, line_start: 1, line_end: 1, said_at: `2026-10-0${n}T10:00:00Z`, happened_at: null,
    standing: 'first_hand', visibility: 'personal', sensitive: false, resolved_entity_id: null, tier: 'unresolved', method: 'none',
    evidence: 'checks: no_candidates', confidence: null, rejected_entity_ids: [], retry_key: null, created_at: '2026-10-01T10:05:00Z',
  });
  const rows = ['a', 'b', 'c', 'd'].map(row);
  let asked = 0;
  const down = async () => { asked++; return null; };
  const res = await planPendingResolution({ rows, linked: [], profiles: [fern], aliases: [], judge: down });
  assert.equal(MAX_JUDGE_FAILURES, 2);
  assert.deepEqual([asked, res.judgeCalls, res.judgeFailed, res.capped], [2, 2, 2, 2]);
  assert.deepEqual(res.updates, [], 'no link and no retry key: the next run asks every one of them');
  // The model is back: the same rows link.
  const up = await planPendingResolution({ rows, linked: [], profiles: [fern], aliases: [], judge: judgePicking('Fernway', 'Fernway asked about the pilot') });
  assert.equal(up.judgeFailed, 0);
  assert.deepEqual(up.updates.map(u => [u.resolve, u.resolved_entity_id, u.tier]), rows.map(() => [true, 'c-fern', 'linked']));
});
