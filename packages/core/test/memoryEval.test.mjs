// The mention eval, invented edition (GET-1152): the resolution loop end to end on small made-up
// calls modelled on the failures a paper mapping of real meetings found. A fake judge answers from a
// script, so this runs no model and costs nothing; what it pins is everything around the judge:
// what is retrieved, what is asked, what the checks do with the answer, and which tier comes out.
//
// Every name, company and line here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRecordProfile, resolveMentions } from '../dist/index.js';

const person = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'person', name, ...extra });
const company = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'company', name, ...extra });

// The world: our company is Lumen. Harborline is a client, Fernpoint a reference account in London,
// Quillworks a friend's company.
const HARBOR = company('c-harbor', 'Harborline', { location: 'Leeds, UK', industry: 'Freight' });
const FERN = company('c-fern', 'Fernpoint', { location: 'London, UK', industry: 'Logistics' });
const QUILL = company('c-quill', 'Quillworks', { location: 'Bristol, UK' });
const BRACK = company('c-brack', 'Brackwater', { location: 'Austin, US' });
const THEA = person('p-thea', 'Thea Rask', { title: 'Chief Revenue Officer', company: 'Harborline', companyId: 'c-harbor' });
const ALI_H = person('p-ali-h', 'Alistair Moor', { title: 'Head of Operations', company: 'Harborline', companyId: 'c-harbor' });
const ALI_Q = person('p-ali-q', 'Alastair Quill', { title: 'Founder', company: 'Quillworks', companyId: 'c-quill' });
const ROWAN = person('p-rowan', 'Rowan Pike', { title: 'RevOps lead', company: 'Fernpoint', companyId: 'c-fern' });
const OTTO = person('p-otto', 'Ottoline Brisk', { title: 'CEO', company: 'Brackwater', companyId: 'c-brack' });
const WORLD = [HARBOR, FERN, QUILL, BRACK, THEA, ALI_H, ALI_Q, ROWAN, OTTO];
const OWN = ['Lumen'];

/**
 * A judge that reads the prompt it is given and answers from a script keyed by the spoken name:
 * { pick: <record name> | 'new' | 'cant_tell', evidence, confidence }. It records every prompt.
 */
function scriptedJudge(script) {
  const prompts = [];
  const fn = async (prompt) => {
    prompts.push(prompt);
    const answers = [];
    for (const it of dataLines(prompt)) {
      if (!it.mention) continue;
      const s = script[it.said_as];
      if (!s) continue;
      const hit = it.candidates.find(c => recordName(c.record) === s.pick);
      const pick = s.pick === 'new' || s.pick === 'cant_tell' ? s.pick : hit?.key ?? 'c999';
      answers.push({ mention: it.mention, pick, evidence: s.evidence ?? null, confidence: s.confidence ?? 0.9 });
    }
    return JSON.stringify({ answers });
  };
  fn.prompts = prompts;
  return fn;
}
/** The JSON lines between the DATA fences, as a model would read them. */
function dataLines(prompt) {
  const lines = prompt.split('\n');
  const a = lines.indexOf('<<<DATA'), b = lines.indexOf('DATA>>>');
  return lines.slice(a + 1, b).map(l => JSON.parse(l));
}
const recordName = (record) => record.split(' · ')[1].replace(/ \(aka .*$/, '');

const turnLines = (pairs) => pairs.map(([who, text]) => `${who}: ${text}`).join('\n');
const run = (over) => resolveMentions({ profiles: WORLD, aliases: [], scopeEntityIds: [], ownNames: OWN, peopleOnCall: 2, visibility: 'personal', ...over });
const byName = (out, name) => out.mentions.find(m => m.name === name);

test('two people whose names sound alike, at different companies, each resolve by scope', async () => {
  const transcript = turnLines([
    ['Avery', 'Harborline wants the pilot extended.'],
    ['Theo', 'Alistair from Harborline asked for the ops report by Friday.'],
  ]);
  const judge = scriptedJudge({ Alistair: { pick: 'Alistair Moor', evidence: 'Alistair from Harborline', confidence: 0.93 } });
  const out = await run({ source: transcript, scopeEntityIds: ['c-harbor'], judge, mentions: [
    { name: 'Alistair', kind: 'person', quote: 'Alistair from Harborline asked for the ops report by Friday', why: 'Asked for the ops report', share: 'main', speaker: 'Theo', standing: 'first_hand' },
  ] });
  const m = byName(out, 'Alistair');
  assert.equal(m.entityId, 'p-ali-h');
  assert.equal(m.tier, 'linked');
  // Both were offered: the judge saw the friend too, and had to choose.
  assert.match(judge.prompts[0], /Alastair Quill/);
  assert.match(judge.prompts[0], /Alistair Moor[^"]*","on_this_conversation":true/);

  // A call with the friend's company in the room: the other one.
  const friendCall = turnLines([['Avery', 'Alastair says Quillworks is hiring two engineers.']]);
  const out2 = await run({ source: friendCall, scopeEntityIds: ['c-quill'],
    judge: scriptedJudge({ Alastair: { pick: 'Alastair Quill', evidence: 'Quillworks is hiring', confidence: 0.9 } }),
    mentions: [{ name: 'Alastair', kind: 'person', quote: 'Alastair says Quillworks is hiring two engineers', why: 'Hiring news', share: 'main', speaker: 'Avery', standing: 'hearsay' }] });
  assert.equal(byName(out2, 'Alastair').entityId, 'p-ali-q');
  assert.equal(byName(out2, 'Alastair').tier, 'linked');
});

test('same-sounding names with nothing to tell them apart go unresolved, not to the wrong person', async () => {
  const transcript = turnLines([['Avery', 'I bumped into Alistair at the conference yesterday.']]);
  const out = await run({ source: transcript,
    judge: scriptedJudge({ Alistair: { pick: 'cant_tell', evidence: 'bumped into Alistair', confidence: 0.4 } }),
    mentions: [{ name: 'Alistair', kind: 'person', quote: 'I bumped into Alistair at the conference yesterday', why: 'Met at a conference', share: 'aside', speaker: 'Avery', standing: 'first_hand' }] });
  const m = byName(out, 'Alistair');
  assert.equal(m.tier, 'unresolved');
  assert.equal(m.entityId, null);
  assert.deepEqual(m.failures, ['cant_tell']);

  // Even a confident pick of the one outside the room stops at Probably: a first name is a weak match.
  const out2 = await run({ source: transcript,
    judge: scriptedJudge({ Alistair: { pick: 'Alastair Quill', evidence: 'bumped into Alistair', confidence: 0.95 } }),
    mentions: [{ name: 'Alistair', kind: 'person', quote: 'I bumped into Alistair at the conference yesterday', why: 'Met', share: 'aside', speaker: 'Avery', standing: 'first_hand' }] });
  assert.equal(byName(out2, 'Alistair').tier, 'probably');
});

test('a misheard name for a known CRO in scope links; out of scope it is only Probably', async () => {
  const transcript = turnLines([
    ['Avery', 'On Harborline: Tia, their CRO, wants the renewal draft before the board meets.'],
    ['Theo', 'I will send it Monday.'],
  ]);
  const mention = { name: 'Tia', kind: 'person', quote: 'Tia, their CRO, wants the renewal draft', why: 'Owns the renewal', share: 'main', speaker: 'Avery', standing: 'first_hand' };
  const script = { Tia: { pick: 'Thea Rask', evidence: 'Tia, their CRO', confidence: 0.9 } };
  const inScope = await run({ source: transcript, scopeEntityIds: ['c-harbor'], judge: scriptedJudge(script), mentions: [mention] });
  assert.equal(byName(inScope, 'Tia').entityId, 'p-thea');
  assert.equal(byName(inScope, 'Tia').tier, 'linked');
  assert.equal(byName(inScope, 'Tia').lineStart, 1);
  const outOfScope = await run({ source: transcript, judge: scriptedJudge(script), mentions: [mention] });
  assert.equal(byName(outOfScope, 'Tia').tier, 'probably');
});

test('a judge citing words that are not in the source loses a tier', async () => {
  const transcript = turnLines([['Avery', 'On Harborline: Tia, their CRO, wants the renewal draft before the board meets.']]);
  const out = await run({ source: transcript, scopeEntityIds: ['c-harbor'],
    judge: scriptedJudge({ Tia: { pick: 'Thea Rask', evidence: 'the revenue chief signed off', confidence: 0.95 } }),
    mentions: [{ name: 'Tia', kind: 'person', quote: 'Tia, their CRO, wants the renewal draft', why: 'Renewal', share: 'main', speaker: 'Avery', standing: 'first_hand' }] });
  assert.equal(byName(out, 'Tia').tier, 'probably');
  assert.deepEqual(byName(out, 'Tia').failures, ['evidence_not_in_source']);
});

test('a description with no name matches a company by its city, as Probably', async () => {
  const transcript = turnLines([['Theo', 'The London team runs the same routing setup we pitched to Harborline.']]);
  const judge = scriptedJudge({ 'the London team': { pick: 'Fernpoint', evidence: 'The London team', confidence: 0.75 } });
  const out = await run({ source: transcript, judge, mentions: [
    { name: 'the London team', kind: 'company', quote: 'The London team runs the same routing setup', why: 'Runs the same setup', share: 'aside', speaker: 'Theo', standing: 'first_hand' },
  ] });
  const m = byName(out, 'the London team');
  assert.equal(m.entityId, 'c-fern');
  assert.equal(m.tier, 'probably');
  assert.match(judge.prompts[0], /"key":"c1","record":"company · Fernpoint · Logistics · London, UK"/);
});

test('an aside about a second account lands on it as an aside, beside the main account', async () => {
  const transcript = turnLines([
    ['Avery', 'Harborline asked for a reference customer before they sign.'],
    ['Theo', 'Fernpoint runs the same setup, ask them.'],
    ['Avery', 'Right. Back to the Harborline rollout plan.'],
  ]);
  const judge = scriptedJudge({
    Harborline: { pick: 'Harborline', evidence: 'Harborline asked for a reference', confidence: 0.97 },
    Fernpoint: { pick: 'Fernpoint', evidence: 'Fernpoint runs the same setup', confidence: 0.95 },
  });
  const out = await run({ source: transcript, judge, mentions: [
    { name: 'Harborline', kind: 'company', quote: 'Harborline asked for a reference customer before they sign', why: 'Wants a reference before signing', share: 'main', speaker: 'Avery', standing: 'first_hand' },
    { name: 'Fernpoint', kind: 'company', quote: 'Fernpoint runs the same setup, ask them', why: 'Suggested as the reference customer', share: 'aside', speaker: 'Theo', standing: 'first_hand' },
  ] });
  const fern = byName(out, 'Fernpoint');
  assert.deepEqual([fern.entityId, fern.tier, fern.share, fern.lineStart, fern.lineEnd, fern.speaker], ['c-fern', 'linked', 'aside', 2, 2, 'Theo']);
  const harbor = byName(out, 'Harborline');
  assert.deepEqual([harbor.entityId, harbor.share], ['c-harbor', 'main']);
  // One judge call for the whole conversation.
  assert.equal(judge.prompts.length, 1);
});

test('"let\'s say" a real name: stored for audit, never linked, never sent to the judge', async () => {
  const transcript = turnLines([['Avery', "Let's say Ottoline Brisk wanted twenty seats, what would we charge?"]]);
  const judge = scriptedJudge({ 'Ottoline Brisk': { pick: 'Ottoline Brisk', evidence: 'Ottoline Brisk', confidence: 0.99 } });
  const out = await run({ source: transcript, judge, mentions: [
    { name: 'Ottoline Brisk', kind: 'person', quote: "Let's say Ottoline Brisk wanted twenty seats", why: 'A pricing example', share: 'aside', speaker: 'Avery', standing: 'hypothetical' },
  ] });
  const m = byName(out, 'Ottoline Brisk');
  assert.deepEqual([m.tier, m.entityId, m.method, m.standing], ['unresolved', null, 'not_linkable', 'hypothetical']);
  assert.equal(judge.prompts.length, 0);
  assert.equal(out.judged, 'skipped');
});

test('a joke is stored and never linked either', async () => {
  const out = await run({ source: 'Avery: Rowan Pike will buy us all lunch forever, sure.', judge: scriptedJudge({}), mentions: [
    { name: 'Rowan Pike', kind: 'person', quote: 'Rowan Pike will buy us all lunch forever', why: 'A joke', share: 'aside', speaker: 'Avery', standing: 'joke' },
  ] });
  assert.deepEqual([byName(out, 'Rowan Pike').tier, byName(out, 'Rowan Pike').entityId], ['unresolved', null]);
});

test('our own product name, misheard, never becomes an account or a mention', async () => {
  const transcript = turnLines([['Theo', 'Loomen is the only tool that keeps the context per account.'], ['Avery', 'Harborline agrees.']]);
  const judge = scriptedJudge({ Harborline: { pick: 'Harborline', evidence: 'Harborline agrees', confidence: 0.95 } });
  const out = await run({ source: transcript, judge, mentions: [
    { name: 'Loomen', kind: 'company', quote: 'Loomen is the only tool that keeps the context per account', why: 'Our product', share: 'main', speaker: 'Theo', standing: 'first_hand' },
    { name: 'Harborline', kind: 'company', quote: null, why: 'Agrees', share: 'main', speaker: 'Avery', standing: 'first_hand' },
  ] });
  assert.deepEqual(out.ownNameDropped, ['Loomen']);
  assert.equal(byName(out, 'Loomen'), undefined);
  assert.doesNotMatch(judge.prompts[0], /Loomen/);
});

test('collapsed speaker labels mark every mention speaker-uncertain', async () => {
  const transcript = Array.from({ length: 8 }, (_, i) => `Speaker 1: ${i === 3 ? 'Rowan at Fernpoint wants the routing export next week.' : `filler line number ${i}`}`).join('\n');
  const out = await run({ source: transcript, peopleOnCall: 2, scopeEntityIds: ['c-fern'],
    judge: scriptedJudge({ Rowan: { pick: 'Rowan Pike', evidence: 'Rowan at Fernpoint', confidence: 0.92 } }),
    mentions: [{ name: 'Rowan', kind: 'person', quote: 'Rowan at Fernpoint wants the routing export', why: 'Asked for the export', share: 'main', speaker: 'Speaker 1', standing: 'first_hand' }] });
  const m = byName(out, 'Rowan');
  assert.equal(m.speakerUncertain, true);
  assert.equal(m.lineStart, 4);
  // The link itself does not depend on who spoke.
  assert.equal(m.tier, 'linked');
});

test('a confirmed alias, scoped to the account, links with no judge call', async () => {
  const transcript = turnLines([['Avery', 'Tia on Harborline approved the pilot budget this morning.']]);
  const alias = { entityId: 'p-thea', spoken: 'Tia', normalized: 'tia', soundKey: 't', scopeEntityId: 'c-harbor', source: 'confirmed' };
  const judge = scriptedJudge({});
  const mention = { name: 'Tia', kind: 'person', quote: 'Tia on Harborline approved the pilot budget', why: 'Approved budget', share: 'main', speaker: 'Avery', standing: 'first_hand' };
  const out = await run({ source: transcript, aliases: [alias], scopeEntityIds: ['c-harbor'], judge, mentions: [mention] });
  assert.deepEqual([byName(out, 'Tia').entityId, byName(out, 'Tia').tier, byName(out, 'Tia').method], ['p-thea', 'linked', 'alias']);
  assert.equal(judge.prompts.length, 0);
  // On a call about someone else the alias does not apply, and the judge is asked.
  const judge2 = scriptedJudge({ Tia: { pick: 'cant_tell', confidence: 0.3 } });
  const out2 = await run({ source: transcript, aliases: [alias], scopeEntityIds: ['c-quill'], judge: judge2, mentions: [mention] });
  assert.equal(byName(out2, 'Tia').tier, 'unresolved');
  assert.equal(judge2.prompts.length, 1);
});

test('someone else\'s personal record is never linked, and never shown to the judge', async () => {
  const hidden = buildRecordProfile({ id: 'p-hidden', kind: 'person', name: 'Marlo Vance', private: true });
  const out = await run({ profiles: [...WORLD, hidden], source: 'Avery: Marlo Vance called about the contract renewal.',
    judge: scriptedJudge({ 'Marlo Vance': { pick: 'Marlo Vance', evidence: 'Marlo Vance called', confidence: 0.99 } }),
    mentions: [{ name: 'Marlo Vance', kind: 'person', quote: 'Marlo Vance called about the contract renewal', why: 'Renewal call', share: 'main', speaker: 'Avery', standing: 'first_hand' }] });
  assert.deepEqual([byName(out, 'Marlo Vance').tier, byName(out, 'Marlo Vance').entityId], ['unresolved', null]);
  // Not even offered: its profile never reaches the judge.
  assert.deepEqual(byName(out, 'Marlo Vance').failures, ['no_candidates']);
});

test('a name nobody on file has stays unresolved with no stub and no judge call', async () => {
  const judge = scriptedJudge({});
  const out = await run({ source: 'Avery: Perpetua Okafor from a bank emailed us.', judge, mentions: [
    { name: 'Perpetua Okafor', kind: 'person', quote: 'Perpetua Okafor from a bank emailed us', why: 'Inbound', share: 'main', speaker: 'Avery', standing: 'first_hand' },
  ] });
  assert.deepEqual([byName(out, 'Perpetua Okafor').tier, byName(out, 'Perpetua Okafor').method], ['unresolved', 'none']);
  assert.equal(judge.prompts.length, 0);
});

test('a judge that fails leaves every open mention unresolved', async () => {
  const out = await run({ source: 'Avery: Rowan Pike wants the export.', judge: async () => 'not json',
    mentions: [{ name: 'Rowan Pike', kind: 'person', quote: 'Rowan Pike wants the export', why: 'Export', share: 'main', speaker: 'Avery', standing: 'first_hand' }] });
  assert.equal(out.judged, 'failed');
  assert.deepEqual(byName(out, 'Rowan Pike').failures, ['judge_failed']);
});
