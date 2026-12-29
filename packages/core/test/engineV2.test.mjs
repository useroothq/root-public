// Conversation engine v2 (GET-1171): the transcript as cited lines, and the checks that keep only
// what holds up. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transcriptOf, rosterFor, toLines, renderLines, partsOf, callMetrics } from '../src/engineV2/lines.mjs';
import { parseAnswer, checkItems, checkReads, applySort, applyChanges } from '../src/engineV2/check.mjs';

const DOC = `Mara and Theo talked budget.

### Notes
- Budget: about 55k

Transcript ————

Theo Lind: Hi Mara, thanks for joining.
Mara Fenwick: Thanks. Quick one first.
Mara Fenwick: How long does onboarding usually take for a team of forty?
Theo Lind: Usually two weeks.
Speaker 3: And honestly the board approved the budget, so money isn't the blocker anymore.
Mara Fenwick: So like you said, setup is two weeks. We're at fifty-five, give or take.`;

const people = [
  { ref: 'p1', name: 'Mara Fenwick', side: 'them', company: 'Northwind' },
  { ref: 'u1', name: 'Theo Lind', side: 'us' },
];

test('the transcript is read, never the summary above it; one speaker\'s turns join', () => {
  const turns = transcriptOf(DOC);
  assert.equal(turns.length, 5);
  assert.equal(turns[1].speaker, 'Mara Fenwick');
  assert.match(turns[1].text, /Quick one first\. How long/);
  assert.ok(!turns.some(t => /Budget: about/.test(t.text)));
  assert.equal(transcriptOf('### Notes\n- Budget: about 55k\n- Next: demo'), null);
});

test('speakers map to the roster; an unidentified one gets its own ref, never a guess', () => {
  const turns = transcriptOf(DOC);
  const { roster, refOf } = rosterFor(turns, people);
  assert.equal(refOf.get('Mara Fenwick'), 'p1');
  assert.equal(refOf.get('Speaker 3'), 's1');
  assert.equal(roster.find(p => p.ref === 's1').side, 'unknown');
  const lines = toLines(turns, refOf);
  assert.match(renderLines(lines), /^L1 Theo Lind \(u1\): Hi Mara/);
  assert.equal(partsOf(lines, 80).length > 1, true);
  const m = callMetrics(lines, roster);
  assert.equal(m.questions.them, 1);
});

function setup() {
  const turns = transcriptOf(DOC);
  const { roster, refOf } = rosterFor(turns, people);
  return { lines: toLines(turns, refOf), roster };
}

test('a quote must be in its cited lines, and the line decides who said it', () => {
  const { lines, roster } = setup();
  const { kept, dropped } = checkItems([
    { id: 'i1', kind: 'question', about: 'p1', fact: 'Asked how long onboarding takes for 40', quote: 'how long does onboarding usually take', speaker: 'u1', lines: ['L2'] },
    { id: 'i2', kind: 'learned', about: 'p1', fact: 'Budget is $80k', quote: 'we have eighty thousand', speaker: 'p1', lines: ['L5'] },
    { id: 'i3', kind: 'learned', about: 'p9', fact: 'Someone else', quote: '', speaker: 'p1' },
  ], { lines, roster });
  assert.deepEqual(kept.map(i => [i.id, i.speaker]), [['i1', 'p1']]);
  assert.deepEqual(dropped.map(d => d.reason), ['quote not in the conversation', 'about p9 is not on the roster']);
});

test('our words filed as theirs become ours; a change must point at something open', () => {
  const { lines, roster } = setup();
  const { kept } = checkItems([
    { id: 'i1', kind: 'learned', about: 'c:Northwind', fact: 'Setup takes two weeks', quote: 'Usually two weeks', lines: ['L3'], certainty: 'committed' },
    { id: 'i2', kind: 'learned', about: 'c:Northwind', fact: 'Board approved the budget', quote: 'the board approved the budget', lines: ['L4'], change: { type: 'resolves', of: 'o1' } },
    { id: 'i3', kind: 'learned', about: 'p1', fact: 'Budget about $55k', quote: "We're at fifty-five, give or take", lines: ['L5'], change: { type: 'updates', of: 'o9' } },
  ], { lines, roster, openIds: ['o1'] });
  assert.equal(kept[0].kind, 'ours');
  assert.equal(kept[0].certainty, undefined);
  assert.deepEqual(kept[1].change, { type: 'resolves', of: 'o1' });
  assert.equal(kept[1].speaker, 's1');
  assert.equal(kept[2].change, undefined);
});

test('the answer after a scan is read; reads need evidence that exists', () => {
  assert.deepEqual(parseAnswer('<scan>L2 question</scan>\n{"items": []}'), { items: [] });
  assert.equal(parseAnswer('no json'), null);
  const { kept, dropped } = checkReads([
    { id: 'r1', type: 'risk', read: 'Single-threaded through Mara.', evidence: ['i1', 'L99'] },
    { id: 'r2', type: 'risk', read: 'Made up.', evidence: ['i7'] },
  ], { itemIds: ['i1'], lineCount: 5 });
  assert.deepEqual(kept[0].evidence, ['i1']);
  assert.equal(dropped[0].reason, 'no evidence that exists');
});

test('sort joins on, and changes resolve, replace or flag what is on file', () => {
  const sorted = applySort([{ id: 'i1', fact: 'x' }, { id: 'i2', fact: 'y' }], [{ id: 'i1', section: 'buying', signal: { type: 'budget' }, tag: 'Budget' }]);
  assert.equal(sorted[0].section, 'buying');
  assert.equal(sorted[1].section, 'notes');
  const { open, events } = applyChanges(
    [{ id: 'o1', fact: 'Budget concerns block stakeholders' }, { id: 'o2', fact: 'Budget about $40k' }, { id: 'o3', fact: 'Q1 start' }],
    [{ id: 'i1', fact: 'Budget no longer a blocker', change: { type: 'resolves', of: 'o1' } },
     { id: 'i2', fact: 'Budget about $55k', change: { type: 'updates', of: 'o2' } },
     { id: 'i3', fact: 'Next year start', change: { type: 'contradicts', of: 'o3' } }],
    { date: '2026-11-04' });
  assert.deepEqual(open.map(o => o.status ?? o.flag), ['resolved', 'replaced', 'contradicted']);
  assert.equal(events[1].was, 'Budget about $40k');
});

test('a member stored without a space is still us', () => {
  const turns = transcriptOf('Transcript —\nBennet Glinder: hi\nInes Calder: hello\nBennet Glinder: how are you?\nInes Calder: good');
  const { refOf } = rosterFor(turns, [{ ref: 'u1', name: 'bennetglinder', side: 'us' }, { ref: 'p1', name: 'Ines Calder', side: 'them' }]);
  assert.equal(refOf.get('Bennet Glinder'), 'u1');
});

test('a quote with the filler left out, or running over a turn, still holds; a paraphrase does not', async () => {
  const { findQuote } = await import('../src/engineV2/check.mjs');
  const lines = [
    { id: 'L1', ref: 'p1', text: "So, uh, if you've got that person, like, selling it back to our main contact." },
    { id: 'L2', ref: 'u1', text: 'Right.' },
    { id: 'L3', ref: 'p1', text: "Then it's a done deal, basically." },
  ];
  assert.equal(findQuote(lines, "If you've got that person selling it back to our main contact. Then it's a done deal")?.id, 'L1');
  assert.equal(findQuote(lines, 'They will buy it next week for sure'), null);
});

test('a quote that skips words with "..." holds when each part is there, in order (GET-1627)', async () => {
  const { findQuote } = await import('../src/engineV2/check.mjs');
  const long = 'Our average contract value is like $900 now, which is fine for the credit side, and honestly most of the '
    + 'big dealers are on that, they renew every year and we barely touch them, but then we have this like really cheap ID product '
    + "that's like a throwaway and it's a commodity.";
  const lines = [
    { id: 'L1', ref: 'u1', text: 'What does an account look like for you?' },
    { id: 'L2', ref: 'p1', text: long },
    { id: 'L3', ref: 'u1', text: 'Got it.' },
    { id: 'L4', ref: 'p1', text: 'And the ID product is where Ledgerline hurts us.' },
  ];
  assert.equal(findQuote(lines, "Our average contract value is like $900 now... then we have this like really cheap ID product that's like a throwaway")?.id, 'L2');
  assert.equal(findQuote(lines, "Our average contract value is like $900 now … it's a commodity")?.id, 'L2');
  // A part may run into the next lines, as a quote may.
  assert.equal(findQuote(lines, 'big dealers are on that... the ID product is where Ledgerline hurts us')?.id, 'L2');
  // Leading or trailing dots are not a skip.
  assert.equal(findQuote(lines, '...really cheap ID product...')?.id, 'L2');
  // Every part must hold, in order: a made-up part, or the parts swapped, is no quote.
  assert.equal(findQuote(lines, 'Our average contract value is like $900 now... and we will sign next week'), null);
  assert.equal(findQuote(lines, "really cheap ID product that's like a throwaway... Our average contract value is like $900 now"), null);
});

test('an item without kind is learned, without about is about its speaker; an empty one is not a drop', () => {
  const { lines, roster } = setup();
  const { kept, dropped } = checkItems([
    { id: 'i1', about: '', fact: 'Asked about onboarding time', quote: 'how long does onboarding usually take', lines: ['L2'], speaker: 'p1' },
    { id: 'i2', fact: '', quote: '' },
  ], { lines, roster });
  assert.deepEqual(kept.map(i => [i.kind, i.about]), [['learned', 'p1']]);
  assert.equal(dropped.length, 0);
});

test('the frame decides sides: a team own question is planning, a lead discussed is a mention, buying signals need the other side', async () => {
  const { checkFrame, gateSignals } = await import('../src/engineV2/check.mjs');
  const lines = [
    { id: 'L1', ref: 'p1', text: 'How many installations can we do at once?' },
    { id: 'L2', ref: 'p2', text: 'Felipe would love to do it, it is more about price for him.' },
  ];
  const roster = [{ ref: 'u1', name: 'Theo', side: 'us' }, { ref: 'p1', name: 'Tomas Reed', side: 'them' }, { ref: 'p2', name: 'Kari Holm', side: 'them' }];
  const frame = checkFrame({ type: 'partner_planning', same_side: ['u1', 'p1', 'p2', 'p9'], other_side: [], discussed: [{ name: 'Felipe', what: 'lead' }] }, roster);
  assert.deepEqual(frame.same_side, ['u1', 'p1', 'p2']);
  assert.equal(frame.venture, null);
  assert.equal(checkFrame({ type: 'partner_planning', venture: ' Harbor ' }, roster).venture, 'Harbor');
  assert.equal(checkFrame({ type: 'sale', venture: 'unclear' }, roster).venture, null);
  const { kept } = checkItems([
    { id: 'i1', kind: 'question', about: 'c:Team', fact: 'Asked how many installations at once', quote: 'How many installations can we do at once', lines: ['L1'] },
    { id: 'i2', kind: 'learned', about: 'x:Felipe', fact: 'Would like to buy; price is the concern', quote: 'it is more about price for him', lines: ['L2'] },
  ], { lines, roster, frame });
  assert.deepEqual(kept.map(i => i.kind), ['learned', 'mention']);   // a partner's own question is about them, never a buyer's
  const gated = gateSignals([
    { ...kept[0], signal: { type: 'buying_signal', strength: 'asked_implementation' } },
    { ...kept[1], signal: { type: 'objection', status: 'open' } },
  ], frame);
  assert.equal(gated[0].signal, null);
  assert.equal(gated[1].signal.type, 'objection');
});

test('one unnamed speaker and one silent person on the call are the same person', async () => {
  const { pairUnknownSpeaker } = await import('../src/engineV2/lines.mjs');
  const turns = transcriptOf('Transcript —\nTheo Lind: hi\nSpeaker 2: hello\nTheo Lind: how are you?\nSpeaker 2: good');
  const { roster, refOf } = rosterFor(turns, [{ ref: 'u1', name: 'Theo Lind', side: 'us' }, { ref: 'p1', name: 'Ines Calder', side: 'them' }]);
  assert.equal(pairUnknownSpeaker(roster, refOf), 'p1');
  assert.equal(refOf.get('Speaker 2'), 'p1');
  assert.ok(!roster.some(p => p.side === 'unknown'));
});

test('an unnamed voice is never paired to the buyer when it may be one of us (GET-1808)', async () => {
  const { pairUnknownSpeaker } = await import('../src/engineV2/lines.mjs');
  // Our recorder is labelled "Me": nobody of ours is heard by name, so "Me" may be us.
  let t = transcriptOf('Transcript —\nMe: hi Rhea\nRhea Voss: hello\nMe: so about the pilot\nRhea Voss: sounds good');
  let r = rosterFor(t, [{ ref: 'u1', name: 'Theo Lind', side: 'us' }, { ref: 'p1', name: 'Ines Calder', side: 'them' }, { ref: 'p2', name: 'Rhea Voss', side: 'them' }]);
  assert.equal(pairUnknownSpeaker(r.roster, r.refOf), null);
  // A co-founder on the invite never speaks by name while "Speaker 2" talks: that may be them.
  t = transcriptOf('Transcript —\nTheo Lind: hi\nSpeaker 2: our pilot price is fine\nTheo Lind: ok\nSpeaker 2: good');
  r = rosterFor(t, [{ ref: 'u1', name: 'Theo Lind', side: 'us', attended: true }, { ref: 'u2', name: 'Avery Castellan', side: 'us', attended: true, teammate: true },
    { ref: 'p1', name: 'Ines Calder', side: 'them' }]);
  assert.equal(pairUnknownSpeaker(r.roster, r.refOf), null);
  assert.notEqual(r.refOf.get('Speaker 2'), 'p1');
});

test('a contact marked internal is our side, not theirs (GET-1808)', async () => {
  const { peopleFor } = await import('../src/engineV2/run.mjs');
  const people = peopleFor([{ id: 'm1', name: 'Theo Lind', email: 'theo@fernpoint.example' }], [
    { id: 'c-cofounder', first_name: 'Avery', last_name: 'Castellan', email: 'avery@fernpoint.example' },
    { id: 'c-buyer', first_name: 'Ines', last_name: 'Calder', email: 'ines@harborline.example' },
  ], new Set(['c-cofounder']));
  assert.deepEqual(people.map(p => [p.name, p.side]), [['Theo Lind', 'us'], ['Avery Castellan', 'us'], ['Ines Calder', 'them']]);
  assert.equal(people.find(p => p.name === 'Avery Castellan').ref, 'u2');
});

test('a stand-in speaker label is no name worth a record (GET-1808)', async () => {
  const { isNameLike } = await import('../dist/engineV2/names.mjs');
  for (const l of ['Speaker 2', 'Speaker B', 'Them', 'Me', 'Unknown Speaker']) assert.equal(isNameLike(l), false, l);
  assert.equal(isNameLike('Ines Calder'), true);
});

test('a summary after the transcript is not read as speech', () => {
  const turns = transcriptOf('Transcript ———\nTheo Lind: hi there\nInes Calder: hello\nTheo Lind: how are you?\nInes Calder: good, thanks\n\n### Decisions\n- Goal: ship by Friday\n- Owner: Ines');
  assert.equal(turns.length, 4);
  assert.ok(!turns.some(t => /Goal|Owner/.test(t.speaker)));
});

test('a marker with dashes in front still starts the transcript', () => {
  const turns = transcriptOf('Notes\n- Goal: x\n\n———— Transcript ————\n\nTheo Lind: hi\nInes Calder: hello\nTheo Lind: how are you?\nInes Calder: good');
  assert.equal(turns?.length, 4);
});

// GET-1174: a partner passing on what their own prospect asked, and the answer worked out together.
test('relayed: kept with who first said it and the answer; never a signal on the account', async () => {
  const { gateSignals } = await import('../src/engineV2/check.mjs');
  const lines = [
    { id: 'L1', ref: 'p1', text: 'a guy yesterday asked why can\'t I just point my ChatGPT at the folder' },
    { id: 'L2', ref: 'u1', text: 'because you would rebuild the same prompt every single time' },
  ];
  const roster = [{ ref: 'u1', name: 'Theo', side: 'us' }, { ref: 'p1', name: 'Tomas Reed', side: 'them' }];
  const { kept } = checkItems([
    { id: 'i1', kind: 'relayed', about: 'p1', from: 'a prospect of theirs', answer: 'You would rebuild the same prompt every time',
      fact: 'A prospect asked why they cannot point ChatGPT at their files', quote: 'why can\'t I just point my ChatGPT at the folder', lines: ['L1'] },
    { id: 'i2', kind: 'learned', about: 'p1', from: 'nobody', fact: 'Runs on a shared drive', quote: '', speaker: 'p1' },
  ], { lines, roster });
  assert.deepEqual(kept.map(i => [i.kind, i.from ?? null, i.answer ?? null]), [
    ['relayed', 'a prospect of theirs', 'You would rebuild the same prompt every time'],
    ['learned', null, null],
  ]);
  const gated = gateSignals([{ ...kept[0], signal: { type: 'objection', status: 'open' } }], { other_side: ['p1'] });
  assert.equal(gated[0].signal, null);
});

test('a discussed lead\'s reaction to us is always relayed, so it reaches Insights', async () => {
  const { buildReadPrompt } = await import('../src/engineV2/prompts.mjs');
  const p = buildReadPrompt({ ourCompany: 'Lumen', whatWeSell: 'memory', sourceType: 'call', date: '2026-11-06', relationshipLine: '', roster: '', accountStory: '', stakeholders: '', openItems: '', lines: '' });
  const text = typeof p === 'string' ? p : `${p.system}\n${p.user ?? ''}`;
  assert.match(text, /reaction to US[\s\S]*ALWAYS "relayed"/);
  assert.match(text, /their reaction to us is never\s+only a mention/);
});

test('a member\'s own contact record is the member, so the notetaker\'s full name speaks for us', async () => {
  const { peopleFor } = await import('../src/engineV2/run.mjs');
  const people = peopleFor([{ id: 'm1', name: 'adarossi', email: 'adarossi@lumen.io' }], [
    { id: 'c1', first_name: 'Ada', last_name: 'Rossi', email: 'ada@other-mail.example' },
    { id: 'c2', first_name: 'Ben', last_name: 'Ito', email: 'ben@lumen.io' },
    { id: 'c3', first_name: 'Adarossi', last_name: null, email: 'adarossi@lumen.io' },
  ]);
  assert.deepEqual(people.map(p => [p.ref, p.name, p.side]), [['u1', 'adarossi', 'us'], ['p1', 'Ben Ito', 'them']]);
  assert.ok(people[0].aliases.includes('Ada Rossi'));
});

test('the reader calls a company a competitor only when it does what we do for our buyer', async () => {
  const { buildReadPrompt } = await import('../src/engineV2/prompts.mjs');
  const p = buildReadPrompt({ ourCompany: 'Lumen', whatWeSell: 'x', sourceType: 'call', date: '2026-10-01', relationshipLine: 'a call', roster: '', openItems: '', lines: '' });
  assert.match(p.system, /"competitor" only for a company that does what WE do/);
  assert.match(p.system, /their bank, lawyers or advisers/);
});

test('a person is never written as their ref in a fact', async () => {
  const { namesForRefs } = await import('../src/engineV2/check.mjs');
  const refs = new Map([['p1', { name: 'Tamsin Vale' }], ['s1', { name: 'Speaker 2' }]]);
  assert.equal(namesForRefs('Meet p1 next Wednesday; s1 too; keep p9 and step1', refs), 'Meet Tamsin Vale next Wednesday; s1 too; keep p9 and step1');
});

test('a Network contact gets plain categories even on a sale call (GET-1174)', async () => {
  const { plainOn } = await import('../dist/engineV2/file.mjs');
  assert.equal(plainOn({ type: 'sale' }, 'c1', new Set(['c1'])), true);
  assert.equal(plainOn({ type: 'sale' }, 'c2', new Set(['c1'])), false);
  assert.equal(plainOn({ type: 'personal' }, 'c2'), true);
});

test('no deal signal on anyone in the room when the call is no sale (GET-1174)', async () => {
  const { gateSignals } = await import('../src/engineV2/check.mjs');
  const items = [
    { id: 'i1', kind: 'question', speaker: 'p1', about: 'p1', signal: { type: 'buying_signal' } },
    { id: 'i2', kind: 'learned', speaker: 'p1', about: 'p1', signal: { type: 'timeline' } },
    { id: 'i3', kind: 'learned', speaker: 'p1', about: 'p1', signal: { type: 'pain' } },
    { id: 'i4', kind: 'mention', speaker: 'p1', about: 'x:Lead Co', signal: { type: 'budget' } },
  ];
  const off = gateSignals(items, { type: 'other', other_side: ['p1'] });
  assert.deepEqual(off.map(i => i.signal?.type ?? null), [null, null, 'pain', 'budget']);
  const on = gateSignals(items, { type: 'sale', other_side: ['p1'] });
  assert.deepEqual(on.map(i => i.signal?.type ?? null), ['buying_signal', 'timeline', 'pain', 'budget']);
});

// GET-1316: the reader knows who someone is before the first line: their summary rides on the roster,
// marked as what we knew before, never a source; a long one is cut at a sentence.
test('a known person carries what we knew before the conversation; nobody else does', async () => {
  const { peopleFor, knownLine } = await import('../src/engineV2/run.mjs');
  const { renderRoster } = await import('../src/engineV2/lines.mjs');
  const people = peopleFor([{ id: 'm1', name: 'Avery Castellan', email: 'avery@fernpoint.example' }], [
    { id: 'c1', first_name: 'Rowan', last_name: 'Pike', company: 'Harborline', job_title: 'Partner', memory_summary: 'Rowan Pike is a partner at Harborline who resells Fernpoint to small firms.' },
    { id: 'c2', first_name: 'Iva', last_name: 'Brindle', company: 'Harborline' },
  ]);
  const text = renderRoster(people);
  assert.match(text, /p1 Rowan Pike — Harborline, Partner \(outside our workspace\)\n    known before this conversation \(context, not a source\): Rowan Pike is a partner at Harborline/);
  assert.doesNotMatch(text.split('\n').filter(l => l.includes('Iva')).join(''), /known/);
  assert.doesNotMatch(text, /Avery Castellan[^\n]*\n\s+known/);
  const long = `${'One sentence that goes on. '.repeat(20)}`;
  const cut = knownLine(long, 120);
  assert.ok(cut.length <= 120 && cut.endsWith('.'));
  assert.equal(knownLine('  short   one '), 'short one');
});

test('what our own side says never carries the buyer\'s signals; competitors and timelines stand (GET-1626)', async () => {
  const { gateSignals } = await import('../src/engineV2/check.mjs');
  const frame = { type: 'sale', same_side: ['u1'], other_side: ['p1'] };
  const gated = gateSignals([
    { id: 'i1', kind: 'ours', speaker: 'u1', fact: '$310k of their pipeline had no follow-up', signal: { type: 'pain' } },
    { id: 'i2', kind: 'ours', speaker: 'u1', fact: 'Write-back is next on our roadmap', signal: { type: 'feature_request' } },
    { id: 'i3', kind: 'response', speaker: 'u1', fact: 'Answered that security docs are ready', signal: { type: 'objection', status: 'resolved' } },
    { id: 'i4', kind: 'ours', speaker: 'u1', fact: 'We beat Quillmark on price', signal: { type: 'competitor', name: 'Quillmark' } },
    { id: 'i5', kind: 'ours', speaker: 'u1', fact: 'Delivering the rollout by January', signal: { type: 'timeline' } },
    { id: 'i6', kind: 'todo', speaker: 'u1', fact: 'Send the security answers by Thursday', signal: { type: 'buying_signal' } },
    { id: 'i7', kind: 'todo', speaker: 'p1', fact: 'Send a proposal for twelve reps', signal: { type: 'buying_signal', strength: 'requested_proposal' } },
    { id: 'i8', kind: 'learned', speaker: 'p1', fact: 'Sixty a seat is too high', signal: { type: 'objection' } },
  ], frame);
  assert.deepEqual(gated.map(i => i.signal?.type ?? null), [null, null, null, 'competitor', 'timeline', null, 'buying_signal', 'objection']);
  assert.deepEqual(gated.filter(i => i.signal_gated).map(i => i.signal_gated), ['pain', 'feature_request', 'objection', 'buying_signal']);
});

test('a near-verbatim quote that starts deep in a long turn holds; the first word may repeat earlier (GET-1634)', async () => {
  const { findQuote } = await import('../src/engineV2/check.mjs');
  const long = 'We looked at three options last quarter and we honestly could not decide, the board kept asking for more numbers and we kept '
    + 'going back and forth on it for weeks, but where we landed in the end is that we would rather pay a bit more for something the team '
    + 'will actually use every single day than save money on a tool nobody opens after the first month.';
  const lines = [
    { id: 'L1', ref: 'u1', text: 'So where did you land?' },
    { id: 'L2', ref: 'p1', text: long },
    { id: 'L3', ref: 'u1', text: 'Right.' },
  ];
  // Starts about 45 words in; "we" appears many times before it; one word tidied ("rather" kept, "actually" dropped).
  assert.equal(findQuote(lines, 'we would rather pay a bit more for something the team will use every single day than save money on a tool nobody opens')?.id, 'L2');
  // Interrupted by one-word replies: the quote may run over the next lines.
  const chopped = [
    { id: 'L1', ref: 'p1', text: 'The renewal is the thing, honestly, the renewal' },
    { id: 'L2', ref: 'u1', text: 'Mm.' }, { id: 'L3', ref: 'p1', text: 'is in March and' }, { id: 'L4', ref: 'u1', text: 'Yeah.' },
    { id: 'L5', ref: 'p1', text: 'if we do not decide by then' }, { id: 'L6', ref: 'u1', text: 'Sure.' },
    { id: 'L7', ref: 'p1', text: 'we roll over for another two years.' },
  ];
  assert.equal(findQuote(chopped, 'the renewal is in March and if we do not decide by then we roll over for another two years')?.id, 'L1');
  // A paraphrase still fails.
  assert.equal(findQuote(lines, 'they prefer the cheapest tool on the market and will decide next week'), null);
});

test('parseAnswer repairs a quote mark left unescaped inside a string, and raw line breaks (GET-1633)', async () => {
  const { parseAnswer } = await import('../src/engineV2/check.mjs');
  // The shape of every failed Interpret answer kept from real long calls: a quoted phrase in the memo.
  const broken = '{"memo": "Ines called it "the cheap option" and moved on.", "reads": [{"type": "risk", "read": "Price "matters"", "evidence": ["i1"]}], "call": {"tone": "brisk"}}';
  assert.deepEqual(parseAnswer(broken), { memo: 'Ines called it "the cheap option" and moved on.', reads: [{ type: 'risk', read: 'Price "matters"', evidence: ['i1'] }], call: { tone: 'brisk' } });
  assert.deepEqual(parseAnswer('<scan>L1 x</scan>\n{"memo": "line one\nline two"}'), { memo: 'line one\nline two' });
  // What parsed before parses the same.
  const fine = '{"a": "He said \\"no\\"", "b": [1, 2], "c": {"d": "x: y, z"}}';
  assert.deepEqual(parseAnswer(fine), JSON.parse(fine));
  assert.equal(parseAnswer('no json here'), null);
});

// Cause and effect (GET-1802): engine v2 files the links extraction v1 did (GET-1053).
import { itemCauseLinks } from '../dist/engineV2/file.mjs';

test('because keeps only earlier kept items, at most 2; a later or unknown id is dropped', () => {
  const { lines, roster } = setup();
  const { kept } = checkItems([
    { id: 'i1', kind: 'question', about: 'p1', fact: 'Asked how long onboarding takes for 40', quote: 'how long does onboarding usually take', speaker: 'u1', lines: ['L2'] },
    { id: 'i2', kind: 'learned', about: 'p1', fact: 'Onboarding time matters', quote: '', speaker: 'p1', because: ['i1', 'i9', 'i2'] },
    { id: 'i3', kind: 'learned', about: 'p1', fact: 'Another', quote: '', speaker: 'p1', because: 'i4' },
  ], { lines, roster });
  const byId = new Map(kept.map(i => [i.id, i]));
  if (byId.has('i2')) assert.deepEqual(byId.get('i2').because, ['i1']);
  if (byId.has('i3')) assert.equal(byId.get('i3').because, undefined);
});

test('itemCauseLinks maps because and answers to claim ids, only when both ends were filed', () => {
  const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
  const claimOf = new Map([['i1', A], ['i2', B], ['i4', C]]);
  const links = itemCauseLinks([
    { id: 'i2', kind: 'learned', because: ['i1', 'i3'] },      // i3 was never filed
    { id: 'i4', kind: 'response', answers: 'i1' },              // our reply, because of their question
    { id: 'i5', kind: 'learned', because: ['i1'] },             // i5 itself was never filed
    { id: 'i2', kind: 'learned', because: ['i1'] },             // a repeat
  ], claimOf);
  assert.deepEqual(links, [
    { fromClaimId: B, toClaimId: A, kind: 'caused_by' },
    { fromClaimId: C, toClaimId: A, kind: 'caused_by' },
  ]);
  assert.deepEqual(itemCauseLinks([], claimOf), []);
});

// GET-1856: a promise is ours to keep, with what and by when; one their side makes is a to-do of theirs.
test('a promise is ours: deliverable and deadline kept, one said by them becomes a to-do', async () => {
  const { lines, roster } = setup();
  const { kept } = checkItems([
    { id: 'i1', kind: 'promise', about: 'p1', fact: 'Promised setup in two weeks', quote: 'Usually two weeks', lines: ['L3'], deliverable: '  Setup   in two weeks ', by: 'two weeks', when: '2026-09-15' },
    { id: 'i2', kind: 'promise', about: 'p1', fact: 'Will confirm budget of $55k', quote: "We're at fifty-five, give or take", lines: ['L5'], deliverable: 'Budget' },
    { id: 'i3', kind: 'learned', about: 'p1', fact: 'Asked about onboarding', quote: 'How long does onboarding usually take', lines: ['L2'], deliverable: 'x', by: 'y' },
  ], { lines, roster });
  assert.deepEqual(kept.map(i => [i.id, i.kind]), [['i1', 'promise'], ['i2', 'todo'], ['i3', 'learned']]);
  assert.equal(kept[1].about, 'p1');   // their to-do sits on them, who must do it
  assert.equal(kept[0].deliverable, 'Setup in two weeks');
  assert.equal(kept[0].by, 'two weeks');
  assert.equal(kept[0].when, '2026-09-15');
  assert.equal(kept[1].deliverable, undefined);
  assert.equal(kept[2].by, undefined);
  const { promiseOf, PROMISE_CATEGORY } = await import('../dist/engineV2/file.mjs');
  assert.equal(PROMISE_CATEGORY, 'our_commitment');
  assert.deepEqual(promiseOf(kept[0], { promisedBy: 'Theo Lind', to: { id: 'c-1', first_name: 'Mara', last_name: 'Fenwick' } }), {
    deliverable: 'Setup in two weeks', due_at: '2026-09-15', due_phrase: 'two weeks', promised_by: 'Theo Lind', promised_to: 'Mara Fenwick', promised_to_contact_id: 'c-1',
  });
});

test('a promise from a voice we cannot place is a statement of ours, never a promise or a to-do on the buyer', () => {
  const { lines, roster } = setup();
  const { kept } = checkItems([
    { id: 'i1', kind: 'promise', about: 'p1', fact: 'Board approved the budget', quote: 'the board approved the budget', lines: ['L4'], deliverable: 'x' },
    { id: 'i2', kind: 'promise', about: 'p1', fact: 'Promised a sync', deliverable: 'Sync' },
  ], { lines, roster });
  assert.deepEqual(kept.map(i => [i.kind, i.about]), [['ours', 'p1'], ['ours', 'p1']]);
  assert.equal(kept[0].deliverable, undefined);
});

test('a to-do of ours the reader wrote as "Promised …" is a promise; theirs stays a to-do', () => {
  const { lines, roster } = setup();
  const { kept } = checkItems([
    { id: 'i1', kind: 'todo', about: 'u1', fact: 'Promised setup in two weeks', quote: 'Usually two weeks', lines: ['L3'] },
    { id: 'i2', kind: 'todo', about: 'p1', fact: 'Promised to confirm the budget', quote: "We're at fifty-five, give or take", lines: ['L5'] },
  ], { lines, roster });
  assert.deepEqual(kept.map(i => i.kind), ['promise', 'todo']);
  assert.equal(kept[0].deliverable, 'Promised setup in two weeks');
});

test('a source stays on a company item with a known channel, and is dropped anywhere else (GET-1857)', () => {
  const { lines, roster } = setup();
  const { kept } = checkItems([
    { id: 'i1', kind: 'learned', about: 'c:Northwind', fact: 'Came in through a partner', lines: ['L4'], source: { channel: 'partner', via: 'Fernpoint' } },
    { id: 'i2', kind: 'learned', about: 'p1', fact: 'Budget about $55k', lines: ['L5'], source: { channel: 'partner' } },
    { id: 'i3', kind: 'learned', about: 'c:Northwind', fact: 'Board approved the budget', lines: ['L4'], source: { channel: 'telepathy' } },
  ], { lines, roster });
  const by = Object.fromEntries(kept.map(i => [i.id, i]));
  assert.deepEqual(by.i1.source, { channel: 'partner', via: 'Fernpoint' });
  assert.equal(by.i2.source, undefined);
  assert.equal(by.i3.source, undefined);
});

test('question about us and response about them normalize to the speaker (#642)', () => {
  const { lines, roster } = setup();
  const { kept } = checkItems([
    { id: 'i1', kind: 'question', about: 'u1', fact: 'Asked how long onboarding takes', quote: 'How long does onboarding take', lines: ['L2'] },
    { id: 'i2', kind: 'response', about: 'p1', fact: 'Said onboarding usually takes two weeks', quote: 'Usually two weeks', lines: ['L3'] },
  ], { lines, roster });
  const by = Object.fromEntries(kept.map(i => [i.id, i]));
  assert.equal(by.i1.about, 'p1');
  assert.equal(by.i2.about, 'u1');
});
