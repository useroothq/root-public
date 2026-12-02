// The memory layer's pieces (GET-1152): the sound-alike key, the profile, finding a quote's lines,
// retrieve, verify, tiers, the judge's answer, learning an alias, and the summary's mentions.
// Every name here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeName, soundKey, wordSoundKey, isOwnName, buildRecordProfile, locateMentionQuote, speakerMapUncertain, inSource,
  retrieveCandidates, verifyLink, baseTier, applyChecks, parseJudgeAnswer, buildJudgePrompt, mainAccountScope,
  confirmedAlias, memoryRows, parseSummaryMentions, parseInternalMeetingSummary,
  LINKED_MIN_CONFIDENCE, PROBABLY_MIN_CONFIDENCE,
} from '../dist/index.js';

const person = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'person', name, ...extra });
const company = (id, name, extra = {}) => buildRecordProfile({ id, kind: 'company', name, ...extra });

// ── Names ──────────────────────────────────────────────────────────────────────

test('normalizeName drops case, accents, punctuation and a company suffix', () => {
  assert.equal(normalizeName('Zoë  O’Hara'), 'zoe ohara');
  assert.equal(normalizeName('Fernpoint, Inc.', 'company'), 'fernpoint');
  assert.equal(normalizeName('the Fernpoint team', 'company'), 'fernpoint');
  assert.equal(normalizeName('Brackwater Holdings Ltd', 'company'), 'brackwater holdings');
});

test('soundKey hears transcription variants as one name', () => {
  assert.equal(soundKey('Alistair'), soundKey('Alastair'));
  assert.equal(soundKey('Catrin'), soundKey('Katrin'));
  assert.equal(soundKey('Thea'), soundKey('Tia'));
  assert.equal(soundKey('Philippa'), soundKey('Filipa'));
  assert.equal(soundKey('Nell Ward'), soundKey('Nel Warde'));
  assert.notEqual(soundKey('Rowan'), soundKey('Maeve'));
  assert.equal(wordSoundKey(''), '');
  assert.equal(soundKey('Alistair Moor').split(' ').length, 2);
});

test('our own name, misheard, is still our own name', () => {
  const own = ['Lumen'];
  assert.equal(isOwnName('Lumen', own), true);
  assert.equal(isOwnName('Loomen', own), true);
  assert.equal(isOwnName('Lumin', own), true);
  assert.equal(isOwnName('Lumen Inc.', own), true);
  assert.equal(isOwnName('Harborline', own), false);
  assert.equal(isOwnName('Lantern', own), false);
  assert.equal(isOwnName('Lux', ['Lu']), false);
  // Far-off mishearings are listed, not guessed.
  assert.equal(isOwnName('Openings', ['OpenLumen']), false);
  assert.equal(isOwnName('Openings', ['OpenLumen', 'Openings']), true);
});

// ── Profile ────────────────────────────────────────────────────────────────────

test('a profile is one deterministic line with what a speaker points at', () => {
  const p = buildRecordProfile({
    id: 'p1', kind: 'person', name: 'Thea Rask', aliases: ['Tia', 'thea rask', ''], title: 'CRO', company: 'Harborline',
    companyId: 'c1', city: 'Leeds', country: 'UK', topics: ['renewal', 'renewal', 'pricing', 'security review', 'pilot', 'extra'],
  });
  assert.deepEqual(p.names, ['Thea Rask', 'Tia']);
  assert.equal(p.place, 'Leeds, UK');
  assert.deepEqual(p.topics, ['renewal', 'pricing', 'security review', 'pilot']);
  assert.equal(p.line, 'person · Thea Rask (aka Tia) · CRO · Harborline · Leeds, UK · recent: renewal, pricing, security review, pilot');
  assert.deepEqual(buildRecordProfile({ id: 'p1', kind: 'person', name: 'Thea Rask' }).soundKeys, [soundKey('Thea Rask')]);
  const c = company('c2', 'Fernpoint', { location: 'London, UK', domain: 'fernpoint.example', industry: 'Logistics' });
  assert.equal(c.line, 'company · Fernpoint · Logistics · London, UK · fernpoint.example');
});

// ── Lines ──────────────────────────────────────────────────────────────────────

const TRANSCRIPT = [
  'Avery: Morning. Harborline first.',
  'Theo: Their pilot runs until the end of the month.',
  'Avery: And Fernpoint runs the same setup, ask them for a reference.',
  'Theo: Good idea, I will ask',
  'Rowan at Fernpoint tomorrow.',
  'Avery: Fernpoint runs the same setup again, noted.',
].join('\n');

test('locateMentionQuote finds the line and the speaker', () => {
  const l = locateMentionQuote('Their pilot runs until the end of the month', TRANSCRIPT);
  assert.deepEqual(l, { quote: 'Their pilot runs until the end of the month', lineStart: 2, lineEnd: 2, speaker: 'Theo', ambiguous: false });
});

test('locateMentionQuote spans a line break and keeps the turn\'s speaker', () => {
  const l = locateMentionQuote('I will ask Rowan at Fernpoint tomorrow', TRANSCRIPT);
  assert.equal(l.lineStart, 4);
  assert.equal(l.lineEnd, 5);
  assert.equal(l.speaker, 'Theo');
});

test('locateMentionQuote flags a quote said twice and refuses one never said', () => {
  const twice = locateMentionQuote('Fernpoint runs the same setup', TRANSCRIPT);
  assert.equal(twice.lineStart, 3);
  assert.equal(twice.ambiguous, true);
  assert.equal(locateMentionQuote('Fernpoint has the budget approved', TRANSCRIPT).quote, null);
  assert.equal(locateMentionQuote('short', TRANSCRIPT).quote, null);
  assert.equal(locateMentionQuote('“Their pilot runs until the end of the month”', TRANSCRIPT).lineStart, 2);
});

test('a collapsed speaker map is uncertain; a real one is not', () => {
  const collapsed = Array.from({ length: 10 }, (_, i) => `Speaker 1: line ${i}`).join('\n');
  assert.equal(speakerMapUncertain(collapsed, 2), true);
  assert.equal(speakerMapUncertain(TRANSCRIPT, 2), false);
  assert.equal(speakerMapUncertain('no labels at all', 2), true);
  assert.equal(inSource('same setup', TRANSCRIPT), true);
  assert.equal(inSource('different setup', TRANSCRIPT), false);
});

// ── Retrieve ───────────────────────────────────────────────────────────────────

const HARBOR = company('c-harbor', 'Harborline', { location: 'Leeds, UK' });
const FERN = company('c-fern', 'Fernpoint', { location: 'London, UK' });
const THEA = person('p-thea', 'Thea Rask', { title: 'CRO', company: 'Harborline', companyId: 'c-harbor' });
const ALI_H = person('p-ali-h', 'Alistair Moor', { title: 'Head of Ops', company: 'Harborline', companyId: 'c-harbor' });
const ALI_Q = person('p-ali-q', 'Alastair Quill', { company: 'Quillworks', companyId: 'c-quill' });
const POOL = [HARBOR, FERN, THEA, ALI_H, ALI_Q];

test('retrieve ranks by how it matched, in-scope first, kind only', () => {
  const cs = retrieveCandidates({ name: 'Alistair', kind: 'person' }, { profiles: POOL, aliases: [], scopeEntityIds: ['c-harbor'] });
  assert.deepEqual(cs.map(c => [c.entityId, c.matchedOn, c.inScope]), [['p-ali-h', 'first_name', true], ['p-ali-q', 'sound', false]]);
  // "the Harborline guy": a person described by their company is only ever a description match.
  const byCompany = retrieveCandidates({ name: 'the Harborline guy', kind: 'person' }, { profiles: POOL, aliases: [], scopeEntityIds: [] });
  assert.deepEqual(byCompany.map(c => c.matchedOn), ['attribute', 'attribute']);
  assert.equal(retrieveCandidates({ name: 'Harborline Ltd', kind: 'company' }, { profiles: POOL, aliases: [], scopeEntityIds: [] })[0].matchedOn, 'name');
});

test('retrieve reads a description against places when no name matched', () => {
  const cs = retrieveCandidates({ name: 'the London team', kind: 'company' }, { profiles: POOL, aliases: [], scopeEntityIds: [] });
  assert.deepEqual(cs.map(c => [c.entityId, c.matchedOn]), [['c-fern', 'attribute']]);
});

test('a scoped alias counts only while its scope is in the room', () => {
  const alias = { entityId: 'p-thea', spoken: 'T', normalized: 'tee', soundKey: soundKey('Tee'), scopeEntityId: 'c-harbor', source: 'confirmed' };
  const inRoom = retrieveCandidates({ name: 'Tee', kind: 'person' }, { profiles: POOL, aliases: [alias], scopeEntityIds: ['c-harbor'] });
  assert.equal(inRoom[0].matchedOn, 'alias');
  const elsewhere = retrieveCandidates({ name: 'Tee', kind: 'person' }, { profiles: POOL, aliases: [alias], scopeEntityIds: ['c-fern'] });
  assert.ok(!elsewhere.some(c => c.matchedOn === 'alias'));
});

test('retrieve keeps the top K', () => {
  const many = Array.from({ length: 9 }, (_, i) => person(`p${i}`, `Wren Number${i}`));
  assert.equal(retrieveCandidates({ name: 'Wren', kind: 'person' }, { profiles: many, aliases: [], scopeEntityIds: [] }, 3).length, 3);
});

test('main accounts widen the scope; asides and ambiguous names do not', () => {
  const twins = [...POOL, company('c-harbor-2', 'Harborline', { location: 'Perth' })];
  const ms = [
    { name: 'Fernpoint', kind: 'company', share: 'main', standing: 'first_hand' },
    { name: 'Harborline', kind: 'company', share: 'main', standing: 'first_hand' },
    { name: 'Brackwater', kind: 'company', share: 'aside', standing: 'first_hand' },
  ];
  assert.deepEqual(mainAccountScope(ms, twins), ['c-fern']);
});

// ── Verify and tier ────────────────────────────────────────────────────────────

const mention = { name: 'Tia', kind: 'person', quote: 'Tia, their CRO, wants the renewal draft', why: 'Renewal owner', share: 'main', speaker: 'Avery', standing: 'first_hand' };
const cand = (p, matchedOn = 'sound', inScope = true) => ({ entityId: p.id, kind: p.kind, matchedOn, score: 0, inScope, profile: p });

test('verify: evidence must be in the source, kind must fit, a private record is never linked', () => {
  const ok = verifyLink({ mention, candidate: cand(THEA), judged: true, evidence: 'Tia, their CRO', quoteGrounded: true, source: `Avery: ${mention.quote}`, visibility: 'personal' });
  assert.deepEqual([ok.soft, ok.hard, ok.visibility, ok.evidenceOk], [[], [], 'personal', true]);
  const made = verifyLink({ mention, candidate: cand(THEA), judged: true, evidence: 'the head of sales', quoteGrounded: true, source: `Avery: ${mention.quote}`, visibility: 'personal' });
  assert.deepEqual(made.soft, ['evidence_not_in_source']);
  assert.deepEqual(verifyLink({ mention, candidate: cand(HARBOR), evidence: null, quoteGrounded: true, source: '', visibility: 'personal' }).hard, ['kind_mismatch']);
  const priv = buildRecordProfile({ id: 'p-x', kind: 'person', name: 'Thea Rask', private: true });
  assert.deepEqual(verifyLink({ mention, candidate: cand(priv), evidence: null, quoteGrounded: true, source: '', visibility: 'personal' }).hard, ['private_record']);
  assert.deepEqual(verifyLink({ mention, candidate: null, evidence: null, quoteGrounded: false, source: '', visibility: 'personal' }).hard, ['not_offered']);
  // Personal never leaks into shared.
  assert.equal(verifyLink({ mention: { ...mention, sensitive: true }, candidate: cand(THEA), evidence: null, quoteGrounded: true, source: '', visibility: 'shared' }).visibility, 'personal');
});

test('tiers: Linked needs the bar and a strong or in-scope match; checks lower it', () => {
  assert.ok(LINKED_MIN_CONFIDENCE > PROBABLY_MIN_CONFIDENCE);
  assert.equal(baseTier(0.9, cand(THEA, 'sound', true)), 'linked');
  assert.equal(baseTier(0.9, cand(THEA, 'sound', false)), 'probably');
  assert.equal(baseTier(0.9, cand(THEA, 'name', false)), 'linked');
  assert.equal(baseTier(0.6, cand(THEA, 'name', true)), 'probably');
  assert.equal(baseTier(0.3, cand(THEA, 'name', true)), 'unresolved');
  assert.equal(applyChecks('linked', { soft: ['evidence_not_in_source'], hard: [] }), 'probably');
  assert.equal(applyChecks('linked', { soft: ['a', 'b'], hard: [] }), 'unresolved');
  assert.equal(applyChecks('linked', { soft: [], hard: ['kind_mismatch'] }), 'unresolved');
});

// ── Judge answer ───────────────────────────────────────────────────────────────

test('the judge prompt numbers mentions and candidates; the answer maps back to ids', () => {
  const { prompt, ids } = buildJudgePrompt({ title: 'Weekly', ownNames: ['Lumen'], items: [
    { key: 'm1', mention, candidates: [cand(THEA)] },
    { key: 'm2', mention: { ...mention, name: 'Alistair' }, candidates: [cand(ALI_H, 'first_name'), cand(THEA)] },
  ] });
  assert.match(prompt, /"mention":"m1","kind":"person","said_as":"Tia"/);
  assert.match(prompt, /"key":"c1","record":"person · Thea Rask/);
  assert.equal(ids.get('c1'), 'p-thea');
  assert.equal(ids.get('c2'), 'p-ali-h');
  assert.equal(ids.size, 2);
  const ans = parseJudgeAnswer('ok {"answers":[{"mention":"m1","pick":"c1","evidence":"their CRO","confidence":0.9},{"mention":"m2","pick":"cant_tell","confidence":2}]}', ids);
  assert.deepEqual(ans.get('m1'), { pick: 'p-thea', evidence: 'their CRO', confidence: 0.9 });
  assert.deepEqual(ans.get('m2'), { pick: 'cant_tell', evidence: null, confidence: 1 });
  assert.equal(parseJudgeAnswer('no json here', ids), null);
  assert.equal(parseJudgeAnswer('{"answers":[{"mention":"m1","pick":"c9","confidence":0.9}]}', ids).get('m1').pick, 'unknown:c9');
  const twice = parseJudgeAnswer('{"answers":[{"mention":"m1","pick":"c1","confidence":0.9},{"mention":"m1","pick":"c2","confidence":0.9}]}', ids);
  assert.equal(twice.get('m1'), 'conflict');
});

// ── Learn ──────────────────────────────────────────────────────────────────────

test('a confirmation becomes a scoped alias with both keys', () => {
  const a = confirmedAlias({ workspaceId: 'w', entityId: 'p-thea', kind: 'person', spoken: ' Tia ', scopeEntityId: 'c-harbor', userId: 'u1' });
  assert.deepEqual(a, { workspace_id: 'w', entity_id: 'p-thea', entity_kind: 'person', spoken: 'Tia', normalized: 'tia', sound_key: soundKey('Tia'),
    scope_entity_id: 'c-harbor', source: 'confirmed', created_by: 'u1', context_entity_ids: [] });
  assert.equal(confirmedAlias({ workspaceId: 'w', entityId: 'c1', kind: 'company', spoken: 'H', scopeEntityId: 'c1' }).scope_entity_id, null);
  assert.equal(confirmedAlias({ workspaceId: 'w', entityId: 'c1', kind: 'company', spoken: '  ' }), null);
});

// ── Rows ───────────────────────────────────────────────────────────────────────

test('rows are personal by default, and personal without an owner', () => {
  const m = { name: 'Fernpoint', kind: 'company', quote: null, why: 'Reference', share: 'aside', speaker: 'Avery', speakerUncertain: false,
    lineStart: 3, lineEnd: 3, standing: 'first_hand', sensitive: false, visibility: 'shared', entityId: 'c-fern', tier: 'linked',
    method: 'judge', evidence: 'Fernpoint runs', confidence: 0.9, failures: ['quote_not_grounded'] };
  const [owned] = memoryRows('w', { ownerUserId: 'u1', sourceKind: 'meeting', sourceId: 'source://wispr/1', channel: 'call', saidAt: '2026-11-02' }, [m]);
  assert.equal(owned.visibility, 'shared');
  assert.equal(owned.share, 'aside');
  assert.equal(owned.evidence, 'Fernpoint runs · checks: quote_not_grounded');
  const [orphan] = memoryRows('w', { ownerUserId: null, sourceKind: 'meeting', sourceId: 's', channel: 'call' }, [m]);
  assert.equal(orphan.visibility, 'personal');
});

// ── The summary's mentions ─────────────────────────────────────────────────────

test('the internal summary carries mentions; bad ones are dropped, defaults are safe', () => {
  const s = parseInternalMeetingSummary(JSON.stringify({
    summary: ['Harborline pilot on track'], accounts: [], insights: [], decisions: [], next_steps: [], open_issues: [],
    mentions: [
      { name: 'Fernpoint', kind: 'company', quote: '"Fernpoint runs the same setup"', why: 'Reference', share: 'aside', speaker: 'Avery', standing: 'first hand' },
      { name: 'Thea', kind: 'person', quote: 'Thea signs', why: 'Signer', share: 'whatever', standing: 'nonsense', sensitive: 'yes' },
      { name: '', kind: 'person' },
      { name: 'Somebody', kind: 'robot' },
    ],
  }));
  assert.equal(s.mentions.length, 2);
  assert.deepEqual(s.mentions[0], { name: 'Fernpoint', kind: 'company', quote: 'Fernpoint runs the same setup', why: 'Reference', share: 'aside', speaker: 'Avery', standing: 'first_hand', sensitive: false });
  assert.equal(s.mentions[1].share, 'main');
  assert.equal(s.mentions[1].standing, 'first_hand');
  assert.equal(s.mentions[1].sensitive, false);
  // A summary written before mentions existed reads as none.
  assert.deepEqual(parseInternalMeetingSummary('{"summary":["x"]}').mentions, []);
  assert.deepEqual(parseSummaryMentions(null), []);
});
