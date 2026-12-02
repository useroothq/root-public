// GET-1275: topics and consolidated memory, the pure parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normTopic, jsonObjectIn, parseAssign, parseConsolidate, newerThanInput, beliefVisible, buildConsolidatePrompt, buildAssignPrompt, normTags, buildTagPrompt, parseTagReply, parseTopicSummary,
  whoSaid, personKeys, pointSources,
} from '../../../packages/core/src/memory/topics.mjs';

const F = (id, said_at, content = 'x') => ({ id, said_at, content });

test('topic names are tidied, never invented from punctuation', () => {
  assert.equal(normTopic('  pitch   feedback. '), 'Pitch feedback');
  assert.equal(normTopic('"#Website"'), 'Website');
  assert.equal(normTopic(''), '');
});

test('a JSON object is found inside a chatty reply, braces in strings included', () => {
  assert.deepEqual(jsonObjectIn('Sure! {"a":"x { y }","b":[1]} done'), { a: 'x { y }', b: [1] });
  assert.equal(jsonObjectIn('no json here'), null);
});

test('assign: an existing topic is reused by name or alias; a declared new one is created; a stray label is dropped', () => {
  const facts = [F('f1', '2026-10-01'), F('f2', '2026-10-02'), F('f3', '2026-10-03')];
  const topics = [{ name: 'Pitches', aliases: ['Sales pitch'] }];
  const reply = JSON.stringify({
    facts: [
      { n: 1, topics: ['sales pitch'] },
      { n: 2, topics: ['Website', 'Pitches', 'Third one'] },
      { n: 3, topics: ['Made up'] },
    ],
    new_topics: [{ name: 'website', description: 'The site' }, { name: 'Unused', description: '' }],
  });
  const out = parseAssign(reply, facts, topics);
  assert.deepEqual(out.assignments, [{ id: 'f1', names: ['Pitches'], about: 'self', who: null }, { id: 'f2', names: ['Website', 'Pitches'], about: 'self', who: null }]);
  assert.deepEqual(out.newTopics, [{ name: 'Website', description: 'The site', kind: 'shared', grp: null }]);
});

test('newer_than_input_facts is computed from dates, not the model', () => {
  const facts = [F('f1', '2026-09-01'), F('f2', '2026-09-10')];
  assert.equal(newerThanInput({ last_said_at: '2026-11-01' }, facts), true);
  assert.equal(newerThanInput({ last_said_at: '2026-09-05' }, facts), false);
  const prompt = buildConsolidatePrompt({ topic: 'Positioning', subject: 'Rhea', facts, beliefs: [{ id: 'b1', text: 'x', last_said_at: '2026-11-01' }] });
  assert.match(prompt, /"newer_than_input_facts": true/);
});

test('consolidate: unknown ids are dropped, one update per belief, no merge into a merged belief', () => {
  const facts = [F('f1', '2026-10-01'), F('f2', '2026-10-02')];
  const beliefs = [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }];
  const reply = JSON.stringify({
    creates: [{ text: 'New point', source_fact_ids: ['f1', 'nope'] }, { text: 'No evidence', source_fact_ids: ['nope'] }],
    updates: [
      { belief_id: 'b1', text: 'First wording', source_fact_ids: ['f1'] },
      { belief_id: 'b1', text: 'Second wording', source_fact_ids: ['f2'] },
      { belief_id: 'zz', text: 'Unknown', source_fact_ids: ['f1'] },
      { belief_id: 'b2', text: 'Will be merged away', source_fact_ids: ['f2'] },
    ],
    merges: [{ belief_id: 'b2', merged_into: 'b3' }, { belief_id: 'b3', merged_into: 'b2' }, { belief_id: 'b1', merged_into: 'b1' }],
  });
  const out = parseConsolidate(reply, facts, beliefs);
  assert.deepEqual(out.creates.map(c => c.source_fact_ids), [['f1']]);
  assert.deepEqual(out.updates, [{ belief_id: 'b1', text: 'First wording', source_fact_ids: ['f1', 'f2'], tags: null, reason: null }]);
  assert.deepEqual(out.merges.map(m => [m.belief_id, m.merged_into]), [['b2', 'b3']]);
});

test('a belief shows only when a fact behind it is visible and none behind it is hidden', () => {
  const visible = new Set(['a']);
  const current = new Set(['a', 'p']);
  assert.equal(beliefVisible({ source_claim_ids: ['a'] }, visible, current), true);
  assert.equal(beliefVisible({ source_claim_ids: ['a', 'p'] }, visible, current), false);   // p is someone's private fact
  assert.equal(beliefVisible({ source_claim_ids: ['a', 'gone'] }, visible, current), true); // gone was re-read away
  assert.equal(beliefVisible({ source_claim_ids: ['gone'] }, visible, current), false);
});

test('the assign prompt shows existing topics and allows new ones when there are none', () => {
  assert.match(buildAssignPrompt({ subject: 'K', facts: [F('f1', '2026-10-01', 'Pitched to an investor')], topics: [], company: 'Root' }), /named exactly "Root" in the group Company[\s\S]*none yet/);
  assert.match(buildAssignPrompt({ subject: 'K', facts: [F('f1', '2026-10-01')], topics: [{ name: 'Pitches', description: 'How pitches go' }] }), /- Pitches \[shared\]: How pitches go/);
});

test('topic page: a summary needs "now"; lists are trimmed to five', async () => {
  const { parseTopicSummary, buildTopicSummaryPrompt } = await import('../../../packages/core/src/memory/topics.mjs');
  assert.equal(parseTopicSummary('{"changes":["x"]}'), null);
  const s = parseTopicSummary(JSON.stringify({ now: 'Positions as memory for agents.', changes: ['1', '2', '3', '4', '5', '6'], open: [] }));
  assert.equal(s.changes.length, 5);
  assert.match(buildTopicSummaryPrompt({ topic: 'Positioning', beliefs: [{ record: 'Rhea', text: 'Pivoted', last_said_at: '2026-11-12', history: [{ text: 'Revenue record', last_said_at: '2026-10-01' }] }] }),
    /Rhea: Pivoted \(before: 2026-10-01 Revenue record\)/);
});

test('kinds: a new topic is shared unless the reply says record; a record topic has no group', () => {
  const facts = [F('f1', '2026-10-01'), F('f2', '2026-10-02'), F('f3', '2026-10-03')];
  const reply = JSON.stringify({
    facts: [{ n: 1, topics: ['Day AI'] }, { n: 2, topics: ['Work status'] }, { n: 3, topics: ['Website'] }],
    new_topics: [
      { name: 'Day AI', description: 'A competitor', kind: 'shared', group: 'competitors' },
      { name: 'Work status', description: 'Their visa', kind: 'record', group: 'Team' },
      { name: 'Website', description: 'Our site' },
    ],
  });
  const out = parseAssign(reply, facts, []);
  assert.deepEqual(out.newTopics.map(t => [t.name, t.kind, t.grp]), [['Day AI', 'shared', 'Competitors'], ['Work status', 'record', null], ['Website', 'shared', null]]);
});

test('routing: self stays on the record, shared goes to the workspace, other goes to the record it names', async () => {
  const { routeFact } = await import('../../../packages/core/src/memory/topics.mjs');
  const names = new Map([['dom', 'Soren Vale'], ['col', 'Devin Hale']]);
  assert.equal(routeFact({ about: 'self' }, 'rhea', [], names), 'rhea');
  assert.equal(routeFact({ about: 'shared' }, 'rhea', ['dom'], names), null);
  assert.equal(routeFact({ about: 'other', who: "Bennet's friend" }, 'rhea', ['dom'], names), 'dom');            // the one record it names
  assert.equal(routeFact({ about: 'other', who: 'Soren' }, 'rhea', ['col', 'dom'], names), 'dom');             // several: the one called that
  assert.equal(routeFact({ about: 'other', who: 'an investor' }, 'rhea', [], names), null);                     // names nobody: the workspace, the text says who
  assert.equal(routeFact({ about: 'other', who: 'Rhea' }, 'rhea', ['rhea'], names), null);
  assert.equal(routeFact({ about: 'other', who: 'Devin Hale' }, 'rhea', [], names), 'col');                   // named, not linked: the full name
  assert.equal(routeFact({ about: 'other', who: 'Soren, Bennet\'s friend' }, 'rhea', [], names), 'dom');     // one record with that first name
  assert.equal(routeFact({ about: 'other', who: 'a friend' }, 'rhea', [], names), null);
});

test('topic page: the headline is cut to twelve words, without a full stop', async () => {
  const { parseTopicSummary } = await import('../../../packages/core/src/memory/topics.mjs');
  const s = parseTopicSummary(JSON.stringify({ headline: 'one two three four five six seven eight nine ten eleven twelve thirteen.', now: 'x' }));
  assert.equal(s.headline, 'one two three four five six seven eight nine ten eleven twelve');
});

test('topic page: outdated lines are numbers, deduped; "now" is told to hold only the current state', async () => {
  const { parseTopicSummary, buildTopicSummaryPrompt } = await import('../../../packages/core/src/memory/topics.mjs');
  const s = parseTopicSummary(JSON.stringify({ now: 'x', outdated: [2, '3', 2, -1, 'a'] }));
  assert.deepEqual(s.outdated, [2, 3]);
  const p = buildTopicSummaryPrompt({ topic: 'Pricing', beliefs: [{ text: '$199 plan', last_said_at: '2026-08-29' }, { text: '$29 floor', last_said_at: '2026-11-03' }] });
  assert.match(p, /1\. \[2026-08-29\] \$199 plan/);
  assert.match(p, /only the current state/);
});

// GET-1282: Rhea's advice to Soren became "Soren's approach to skills".
const people = {
  ours: [{ name: 'Rhea Dalton', keys: personKeys({ name: 'Rhea Dalton', email: 'rhea.dalton@example.com' }) }],
  records: new Map([['dom', 'Soren Vale'], ['abe', 'Abraham']]),
};

test('who said it: a teammate\'s handle or first name becomes their full name, marked as ours', () => {
  assert.equal(whoSaid({ metadata: { speaker: 'rhea.dalton', side: 'ours' } }, people, 'Root'), 'Rhea Dalton (Root)');
  assert.equal(whoSaid({ metadata: { speaker: 'Rhea' } }, people, 'Root'), 'Rhea Dalton (Root)');
  assert.equal(whoSaid({ metadata: { speaker: 'Soren Vale', voiced_by_contact_id: 'dom' } }, people, 'Root'), 'Soren Vale');
  assert.equal(whoSaid({ metadata: { voiced_by_contact_id: 'dom' } }, people, 'Root'), 'Soren Vale');
  assert.equal(whoSaid({ metadata: { side: 'ours' } }, people, 'Root'), 'someone at Root');
  assert.equal(whoSaid({ metadata: {} }, people, 'Root'), 'not recorded');
  // A named person on file is not made ours by a stray side flag.
  assert.equal(whoSaid({ metadata: { speaker: 'Abraham', side: 'ours' } }, people, 'Root'), 'Abraham');
});

test('both prompts name the speaker on every fact, and say our side\'s words are never the record\'s', () => {
  const fact = { id: 'f1', said_at: '2026-11-05', content: 'Put exact formatting rules in the skill', by: 'Rhea Dalton (Root)' };
  const assign = buildAssignPrompt({ subject: 'Soren Vale', facts: [fact], topics: [], company: 'Root' });
  assert.match(assign, /\(said by Rhea Dalton \(Root\)\) Put exact/);
  assert.match(assign, /never "self"/);
  const cons = buildConsolidatePrompt({ topic: 'Agent skills', subject: 'Soren Vale', facts: [fact], beliefs: [] });
  assert.match(cons, /said by Rhea Dalton \(Root\); said_at=2026-11-05/);
  assert.match(cons, /never Soren Vale's view, approach or plan/);
});

test('a topic page carries a two-sentence "about" line (GET-1283)', () => {
  const p = parseTopicSummary('{"about":"Signing our first clients. Who is close and how rollouts are staged.","headline":"Two firms close first","now":"x","changes":[],"open":[]}');
  assert.equal(p.about, 'Signing our first clients. Who is close and how rollouts are staged.');
  assert.equal(parseTopicSummary('{"now":"x"}').about, null);
});

// GET-1285: the system's own speaker-link notes became a Pulse topic.
test('the system\'s own notes are not facts for Pulse', async () => {
  const { isBookkeeping } = await import('../../../packages/core/src/memory/topics.mjs');
  assert.equal(isBookkeeping({ source: 'identity_resolution', metadata: { flag: 'speaker_name_link' } }), true);
  assert.equal(isBookkeeping({ metadata: { category_raw: 'Data Quality' } }), true);
  assert.equal(isBookkeeping({ source: 'signal_extraction', metadata: { speaker: 'Jack Cane' } }), false);
});

// GET-1297: a friend's joint-project plan became the company's plan.
test('the company topic holds only our own team\'s plans', () => {
  const p = buildAssignPrompt({ subject: 'Soren Vale', facts: [{ id: 'f', said_at: '2026-11-11', content: 'Proposes locking the joint idea over six months', by: 'Soren Vale' }], topics: [], company: 'Root' });
  assert.match(p, /holds only what Root's OWN team decides/);
  assert.match(p, /Never file it under "Root"/);
});

// GET-1298: tags say what kind of statement a point is.
test('tags: known kinds only, at most two, any spelling', () => {
  assert.deepEqual(normTags(['Objection', 'feature ask', 'nonsense', 'bug']), ['objection', 'feature_ask']);
  assert.deepEqual(normTags('objection'), []);
  assert.deepEqual(normTags(['Buying-Signal']), ['buying_signal']);
});

test('consolidation asks for tags and keeps only known ones', () => {
  const facts = [{ id: 'f1', said_at: '2026-11-01', content: 'Says the product is not compliant' }];
  const p = buildConsolidatePrompt({ topic: 'Security', subject: 'Acme', facts, beliefs: [] });
  assert.match(p, /TAG every created or updated belief/);
  assert.match(p, /referral: someone offers an introduction/);
  const r = parseConsolidate('{"creates":[{"text":"Not compliant, wants badges","source_fact_ids":["f1"],"tags":["objection","made_up"]}],"updates":[],"merges":[]}', facts, []);
  assert.deepEqual(r.creates[0].tags, ['objection']);
});

test('the tagging pass maps replies back by position', () => {
  const bs = [{ id: 'a', text: 'We decided custom only' }, { id: 'b', text: 'Wants HubSpot write-back' }];
  assert.match(buildTagPrompt(bs, { company: 'Root' }), /2\. \[topic\] Wants HubSpot write-back/);
  const m = parseTagReply('{"tags":[{"n":1,"tags":["decision"]},{"n":2,"tags":["feature_ask"]}]}', bs);
  assert.deepEqual([...m], [['a', ['decision']], ['b', ['feature_ask']]]);
});

// GET-1304: "Root" held 38 points; a big topic splits into sub-topics.
test('a split puts every point in one sub-topic, and leftovers stay with the topic that keeps its name', async () => {
  const { buildSplitPrompt, parseSplit } = await import('../../../packages/core/src/memory/topics.mjs');
  const pts = [1, 2, 3, 4, 5, 6, 7].map(i => ({ id: `b${i}`, text: `point ${i}`, last_said_at: '2026-11-01' }));
  const p = buildSplitPrompt({ topic: 'Root', group: 'Company', points: pts, keepName: true });
  assert.match(p, /keeps the exact name "Root"/);
  assert.match(p, /never a person's name/);
  const out = parseSplit('{"subtopics":[{"name":"Equity","description":"Ownership","points":[1,2,3]},{"name":"Root","points":[4,5]},{"name":"Bad","points":[1,99]}]}', pts, { topic: 'Root', keepName: true });
  assert.deepEqual(out.map(s => [s.name, s.ids]), [['Equity', ['b1', 'b2', 'b3']], ['Root', ['b4', 'b5', 'b6', 'b7']]]);
  assert.equal(parseSplit('{"subtopics":[{"name":"Only one","points":[1]}]}', pts), null);
});

test('the hover card shows only facts the viewer may read, newest first, and never names a hidden record (GET-1312)', () => {
  const facts = new Map([
    ['f1', { id: 'f1', entity_id: 'p1', content: 'Old', quote: 'q1', said_at: '2026-08-01', source_title: 'Call A', metadata: { frame_type: 'sale', conversation_class: 'business', visibility: 'shared' } }],
    ['f2', { id: 'f2', entity_id: 'p2', content: 'New', quote: null, said_at: '2026-08-18', source_title: 'Call B' }],
    ['f3', { id: 'f3', entity_id: 'p1', content: 'Private', quote: 'secret', said_at: '2026-09-01', source_title: 'DM' }],
  ]);
  const scope = { visibleFacts: new Set(['f1', 'f2']), hidden: new Set(['p2']), names: new Map([['p1', 'Phillip Gerrelts'], ['p2', 'Hidden Person']]) };
  const out = pointSources(facts, scope);
  assert.deepEqual(out.map(s => s.id), ['f2', 'f1']);
  assert.equal(out[0].who, null);
  assert.equal(out[1].who, 'Phillip Gerrelts');
  assert.equal(out[1].quote, 'q1', 'a business call keeps its short quote (the quote rule, 2026-11-17)');
  assert.equal(pointSources(facts, scope, 1).length, 1);
});
