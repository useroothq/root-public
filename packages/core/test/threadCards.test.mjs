// Email threads and Slack conversations get a card summary and tags, like calls (GET-1813).
//
// A thread is read once it has settled (10 minutes after its last message), the card says where it
// stands (who owes the next reply), bulk mail is listed without a model read, and a Slack DM's card
// stays its owner's.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/threadCards.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  threadText, threadCardPrompt, parseThreadCard, threadFacets, threadCardFrom, slackCardBase, slackThreadText,
  emailThreadText, writeThreadCard, readSettledThreadCards, THREAD_SETTLE_MS,
} from '../dist/services/threadCards.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws-1';
const NOW = Date.parse('2026-12-05T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60_000).toISOString();

const ANSWER = JSON.stringify({
  summary: 'Mia Lane asked for the SOC 2 report before their security review on 9 Dec. We sent the report; she still wants the pen test summary.',
  next_step: 'We send the pen test summary by Friday.',
  waiting_on: 'us', intent: 'Security review', topics: ['Security review', 'SOC 2', 'Pen test', 'Legal', 'Too many'],
  discussed: [{ name: 'Vanta', what: 'tool' }, { name: 'Somebody', what: 'person' }],
});

test('a thread is shown newest first when it does not fit, each message whole', () => {
  const msgs = [1, 2, 3].map((i) => ({ at: `2026-12-0${i}T09:00:00Z`, who: `P${i}`, side: i === 2 ? 'us' : 'them', text: 'x'.repeat(60) }));
  const all = threadText(msgs, 10_000);
  assert.match(all, /^\[2026-12-01 09:00\] P1 \(them\):/);
  assert.match(all, /P2 \(us\)/);
  const tail = threadText(msgs, 200);
  assert.match(tail, /^\(1 earlier message not shown\)/);
  assert.doesNotMatch(tail, /P1/);
  assert.match(tail, /P3 \(them\)/);
});

test('the answer becomes card fields: summary, next step, who owes the reply, intent, at most four topics', () => {
  const p = parseThreadCard(`Here you go:\n${ANSWER}`);
  assert.match(p.summary, /^Mia Lane asked/);
  assert.equal(p.next_step, 'We send the pen test summary by Friday.');
  assert.equal(p.waiting_on, 'us');
  assert.equal(p.intent, 'other', 'an intent off the list is other');
  assert.deepEqual(p.topics, ['legal', 'pen-test', 'security-review', 'soc-2']);
  assert.deepEqual(p.mentions.map((m) => m.name), ['Vanta'], 'only companies, competitors, products and tools');
  assert.equal(parseThreadCard('no json'), null);
  assert.equal(parseThreadCard('{"summary": ""}'), null);
  const q = parseThreadCard('{"summary":"Short.","next_step":"null","waiting_on":"maybe","intent":"pricing"}');
  assert.equal(q.next_step, null);
  assert.equal(q.waiting_on, 'nobody');
  assert.equal(q.intent, 'pricing');
});

test('facets say where a thread stands, by its kind', () => {
  const p = parseThreadCard(ANSWER);
  assert.deepEqual(threadFacets('email_thread', p), ['email:awaiting-us', 'email:next-step', 'intent:other']);
  assert.deepEqual(threadFacets('slack', { ...p, waiting_on: 'them', next_step: null, intent: 'pricing' }), ['intent:pricing', 'slack:awaiting-them']);
  const card = threadCardFrom({ ref: 'source://gmail/t1', tool: 'gmail', kind: 'email_thread', title: 'SOC 2' }, p);
  assert.equal(card.read_status, 'read');
  assert.equal(card.title, 'SOC 2');
});

test('the prompt names the kind, the subject and asks for JSON', () => {
  const s = threadCardPrompt({ kind: 'email_thread', title: 'SOC 2', company: 'Lumen', text: 'hello' });
  assert.match(s, /an email thread that Lumen \(us\)/);
  assert.match(s, /Subject: SOC 2/);
  assert.match(s, /"waiting_on"/);
  assert.match(threadCardPrompt({ kind: 'slack', text: 'hi' }), /a Slack conversation/);
});

test('a Slack card: a DM stays its owner\'s, a channel with a customer is the team\'s, an internal one stays private', () => {
  const evidence = [
    { speaker: 'Ada Rep', side: 'internal', text: 'Hi <@U123|mia>, the pilot starts Monday', occurredAt: '2026-12-04T10:00:00Z' },
    { speaker: 'Mia Lane', side: 'external', contactId: 'mia', companyId: 'harborline', text: 'Great, thanks', occurredAt: '2026-12-04T10:05:00Z' },
    { speaker: 'Bot', side: 'unknown', text: 'ignored', occurredAt: '2026-12-04T11:00:00Z' },
  ];
  const channel = slackCardBase({ ref: 'source://slack/T1/C1/c1', evidence });
  assert.equal(channel.kind, 'slack');
  assert.equal(channel.title, 'Hi @someone, the pilot starts Monday');
  assert.equal(channel.occurred_at, '2026-12-04T10:05:00Z');
  assert.equal(channel.account_id, 'harborline');
  assert.deepEqual(channel.participants.map((p) => p.side), ['us', 'them']);
  assert.equal(channel.memory_visibility, 'shared');
  assert.equal(slackCardBase({ ref: 'source://slack/T1/D1/c1', evidence, ownerUserId: 'u1' }).memory_visibility, 'private');
  assert.equal(slackCardBase({ ref: 'source://slack/T1/C2/c1', evidence: evidence.slice(0, 1) }).memory_visibility, 'auto');
  assert.equal(slackCardBase({ ref: 'source://slack/T1/C2/c1', evidence: evidence.slice(2) }), null);
  assert.doesNotMatch(slackThreadText(evidence), /ignored/);
});

function seed() {
  return memDb({
    observations: [
      { id: 'o1', workspace_id: WS, entity_id: 'mia', property: 'interaction.email_received', observed_at: ago(40), raw: { thread_id: 't1', message_id: 'm1', from: 'Mia Lane <mia@harborline.example>', text: 'Can you send the SOC 2 report?' } },
      // The same message filed again on a second person: read once.
      { id: 'o1b', workspace_id: WS, entity_id: 'tom', property: 'interaction.email_received', observed_at: ago(40), raw: { thread_id: 't1', message_id: 'm1', from: 'Mia Lane <mia@harborline.example>', text: 'Can you send the SOC 2 report?' } },
      { id: 'o2', workspace_id: WS, entity_id: 'mia', property: 'interaction.email_sent', observed_at: ago(30), raw: { thread_id: 't1', message_id: 'm2', from: 'Ada Rep', is_outbound: true, text: 'Attached.' } },
      { id: 'o3', workspace_id: WS, entity_id: 'mia', property: 'interaction.email_received', observed_at: ago(3), raw: { thread_id: 't2', message_id: 'm3', from: 'Mia', text: 'One more thing' } },
      { id: 'o4', workspace_id: WS, entity_id: 'mia', property: 'interaction.email_received', observed_at: ago(60), raw: { thread_id: 't3', message_id: 'm4', from: 'news@tool.example', bulk: true, text: 'Our December release' } },
    ],
    conversations: [
      { workspace_id: WS, ref: 'source://gmail/t1', tool: 'gmail', kind: 'email_thread', title: 'SOC 2', occurred_at: ago(30), read_status: 'unread', topics: [] },
      { workspace_id: WS, ref: 'source://gmail/t2', tool: 'gmail', kind: 'email_thread', title: 'Follow-up', occurred_at: ago(3), read_status: 'unread', topics: [] },
      { workspace_id: WS, ref: 'source://gmail/t3', tool: 'gmail', kind: 'email_thread', title: 'December release', occurred_at: ago(60), read_status: 'unread', topics: [] },
      { workspace_id: WS, ref: 'source://fireflies/m1', tool: 'fireflies', kind: 'call', title: 'Demo', occurred_at: ago(90), read_status: 'unread', topics: [] },
    ],
    conversation_tags: [],
  });
}

test('a thread\'s words: each message once, ours and theirs marked; bulk mail flagged', async () => {
  const db = seed();
  const { text, bulk } = await emailThreadText(db, WS, 'source://gmail/t1');
  assert.equal(bulk, false);
  assert.equal(text.match(/SOC 2 report/g).length, 1);
  assert.match(text, /Mia Lane <mia@harborline\.example> \(them\)/);
  assert.match(text, /Ada Rep \(us\):\nAttached\./);
  assert.equal((await emailThreadText(db, WS, 'source://gmail/t3')).bulk, true);
  assert.deepEqual(await emailThreadText(db, WS, 'source://gmail/subj-abc'), { text: '', bulk: false });
});

test('the sweep reads settled email threads only: not one still arriving, not a call; bulk mail without a model', async () => {
  const db = seed();
  const prompts = [];
  const out = await readSettledThreadCards(db, { now: NOW, ask: async (p) => { prompts.push(p); return ANSWER; }, companyOf: async () => 'Lumen' });
  assert.deepEqual(out, { read: 1, failed: 0, empty: 0, bulk: 1, skipped: 0 });
  assert.equal(prompts.length, 1, 'one model read: the settled, non-bulk thread');
  assert.match(prompts[0], /Lumen \(us\)/);
  const byRef = Object.fromEntries(db.tables.conversations.map((c) => [c.ref, c]));
  assert.equal(byRef['source://gmail/t1'].read_status, 'read');
  assert.match(byRef['source://gmail/t1'].summary, /SOC 2 report/);
  assert.deepEqual(byRef['source://gmail/t1'].facets, ['email:awaiting-us', 'email:next-step', 'intent:other']);
  assert.equal(byRef['source://gmail/t2'].read_status, 'unread', `still inside the ${THREAD_SETTLE_MS / 60000} minutes`);
  assert.deepEqual(byRef['source://gmail/t3'].facets, ['intent:automated']);
  assert.equal(byRef['source://gmail/t3'].read_status, 'read');
  assert.equal(byRef['source://fireflies/m1'].read_status, 'unread', 'calls are the call read\'s');
  assert.equal(db.tables.conversation_tags.length, 4, 'the topics land in the vocabulary as candidates');
});

test('a workspace that may not read is skipped; a bad answer marks the card failed', async () => {
  const db = seed();
  const out = await readSettledThreadCards(db, { now: NOW, ask: async () => ANSWER, mayRead: async () => false });
  assert.equal(out.skipped, 2);
  assert.equal(db.tables.conversations.find((c) => c.ref === 'source://gmail/t1').read_status, 'unread');

  const r = await writeThreadCard(db, WS, { ref: 'source://gmail/t1', tool: 'gmail', kind: 'email_thread', title: 'SOC 2' }, { text: 'hi', ask: async () => 'no json' });
  assert.equal(r, 'failed');
  assert.equal(db.tables.conversations.find((c) => c.ref === 'source://gmail/t1').read_status, 'failed');
  assert.equal(await writeThreadCard(db, WS, { ref: 'x' }, { text: '  ', ask: async () => ANSWER }), 'empty');
});
