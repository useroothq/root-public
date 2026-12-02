// Mentions from external conversations (GET-1152, slice 2): the pure half. The extractor's extra
// `mentions` element is read off its answer, examples never count as memory, email quoted history
// counts once, identifiers in body text are flagged, and every source gets the right channel.
// Invented names only.
//
// Run: node --test packages/core/test/extractMentions.test.mjs   (after `tsc`)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MENTIONS_PROMPT, splitMentionElements, mentionsFromAnswer, parseExternalMentions, looksHypothetical,
  isIdentifierName, channelForSource, splitEmailBody, placeEmailMentions,
} from '../dist/index.js';

const raw = (name, kind, quote, extra = {}) => ({ name, kind, quote, why: 'came up', share: 'main', speaker: '', standing: 'first_hand', ...extra });

test('the prompt asks for one extra element at the end of the same array, third parties only', () => {
  assert.match(MENTIONS_PROMPT, /ONE extra element at the END of the same JSON array/);
  assert.match(MENTIONS_PROMPT, /NOT on it/);
  assert.match(MENTIONS_PROMPT, /hypothetical/);
  assert.match(MENTIONS_PROMPT, /An email address is never a name/);
});

test('the mentions element comes off the array; facts keep their order', () => {
  const fact = { content: 'Odile Varga is moving support to Tallyhook.', category: 'tech_stack' };
  const { facts, mentions } = splitMentionElements([fact, { mentions: [raw('Corwin Hale', 'person', 'Corwin Hale at Fernway')] }]);
  assert.deepEqual(facts, [fact]);
  assert.equal(mentions.length, 1);
  // A fact that happens to carry a "mentions" list is still a fact.
  assert.equal(splitMentionElements([{ content: 'x', mentions: [] }]).facts.length, 1);
});

test('mentionsFromAnswer reads the array form and the object form, and null when unreadable', () => {
  assert.equal(mentionsFromAnswer(JSON.stringify([{ content: 'a', category: 'pain' }, { mentions: [raw('Fernway', 'company', 'q')] }])).length, 1);
  assert.equal(mentionsFromAnswer(JSON.stringify({ facts: [], mentions: [raw('Fernway', 'company', 'q')] })).length, 1);
  assert.deepEqual(mentionsFromAnswer('[]'), []);
  assert.equal(mentionsFromAnswer('no json at all'), null);
});

test('"let\'s say" is a hypothetical whatever the model called it; "for example" is not', () => {
  const ms = parseExternalMentions([
    raw('Corwin Hale', 'person', "let's say Corwin Hale signs next week"),
    raw('Pellbrook', 'company', 'Pellbrook, for example, moved to Tallyhook'),
    raw('Pellbrook', 'company', 'Pellbrook, for example, moved to Tallyhook'),
  ]);
  assert.deepEqual(ms.map(m => [m.name, m.standing]), [['Corwin Hale', 'hypothetical'], ['Pellbrook', 'first_hand']], 'and the duplicate collapses');
  assert.equal(looksHypothetical('Suppose Fernway walks away'), true);
  assert.equal(looksHypothetical('Fernway walked away'), false);
});

test('an email address or a bare domain is an identifier, never a name to resolve', () => {
  assert.equal(isIdentifierName('corwin@fernway.example'), true);
  assert.equal(isIdentifierName('fernway.example'), true);
  assert.equal(isIdentifierName('Corwin Hale'), false);
  assert.equal(isIdentifierName('Fernway'), false);
});

test('each source gets its channel; our own research is not a conversation', () => {
  assert.equal(channelForSource('meeting_held', 'fireflies'), 'call');
  assert.equal(channelForSource('email_thread', 'gmail'), 'email');
  assert.equal(channelForSource('email_received', 'hubspot'), 'email');
  assert.equal(channelForSource('slack_dm', 'slack'), 'slack');
  assert.equal(channelForSource('slack_message', 'slack'), 'slack');
  assert.equal(channelForSource('linkedin_message', 'linkedin'), 'dm');
  assert.equal(channelForSource('conversation_thread', 'conversation_rollup'), 'dm');
  assert.equal(channelForSource('reply', 'heyreach'), 'dm');
  assert.equal(channelForSource('reply', 'smartlead'), 'email');
  assert.equal(channelForSource('research_brief', 'agent'), null);
});

test('an email body splits into what its author wrote, the history it quotes, and what it forwards', () => {
  const body = [
    'Thanks Odile, Corwin Hale at Fernway will join us on Friday.',
    '',
    'On Tue, 3 Nov 2026 at 10:02, Odile Varga <odile@tessmoor.example>',
    'wrote:',
    '> Can Corwin Hale at Fernway join us?',
  ].join('\n');
  const p = splitEmailBody(body);
  assert.match(p.own, /will join us on Friday/);
  assert.doesNotMatch(p.own, /Can Corwin/);
  assert.match(p.quoted, /Can Corwin Hale at Fernway join us/);
  const f = splitEmailBody('FYI\n\n---------- Forwarded message ---------\nFrom: someone\nPellbrook wants a call.');
  assert.match(f.forwarded, /Pellbrook wants a call/);
  assert.doesNotMatch(f.own, /Pellbrook/);
});

test('quoted history repeating one sentence three times counts once, at the message that wrote it', () => {
  const said = 'Corwin Hale at Fernway owns the renewal now.';
  const messages = [
    { id: 'm1', body: `Hello Odile,\n${said}` },
    { id: 'm2', body: `Noted.\n\nOn Mon, Odile Varga wrote:\n> ${said}` },
    { id: 'm3', body: `Great.\n> Noted.\n> > ${said}` },
  ];
  const m = parseExternalMentions([raw('Corwin Hale', 'person', said), raw('Corwin Hale', 'person', said), raw('Corwin Hale', 'person', `> ${said}`)]);
  const placed = placeEmailMentions(m, messages);
  assert.equal(placed.length, 1);
  assert.deepEqual([placed[0].messageId, placed[0].where], ['m1', 'own']);
});

test('a single message read on its own: its reply history was read with the message it quotes; a forward is new', () => {
  const body = 'Sounds good.\n\nOn Mon, Odile Varga wrote:\n> Corwin Hale at Fernway owns the renewal now.\n\n---------- Forwarded message ---------\nPellbrook asked for a demo next month.';
  const m = parseExternalMentions([
    raw('Corwin Hale', 'person', 'Corwin Hale at Fernway owns the renewal now.'),
    raw('Pellbrook', 'company', 'Pellbrook asked for a demo next month.'),
  ]);
  const placed = placeEmailMentions(m, [{ id: 'a1', body }], { historyCovered: true });
  assert.deepEqual(placed.map(p => [p.mention.name, p.where]), [['Pellbrook', 'forwarded']]);
  // In a thread where no message wrote it, the quoted line is the only copy we have: kept.
  assert.equal(placeEmailMentions(m, [{ id: 'a1', body }]).length, 2);
});
