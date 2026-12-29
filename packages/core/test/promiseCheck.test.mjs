// The promise check (GET-1856): from what is on file, whether a promise is logged in the CRM, known to whoever
// delivers it, on the roadmap and delivered. Every answer names the record it rests on. Invented names only.
// Run: node --test packages/core/test/promiseCheck.test.mjs (after npx tsc in packages/core)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deliverableTerms, brainExcerpts, promiseCheckInputs, buildPromiseCheckPrompt, checkPromiseCheck, majorityCheck,
  checkPromise, promiseCheckValue, promiseCheckCurrent, PROMISE_CHECK_VERSION,
} from '../dist/engineV2/promiseCheck.mjs';
import { promiseView } from '../dist/services/promises.mjs';

const promise = { claim_id: 'p-1', deliverable: 'Jira sync: tickets and status, both ways', fact: 'Promised a two-way Jira sync before their March renewal',
  due_phrase: 'before your renewal in March', due_at: '2027-03-31', promised_by: 'Theo Lind', promised_to: 'Mara Fenwick', said_at: '2026-08-20T10:00:00Z',
  source_title: 'Pricing call | Harborline <> Lumen', quote: 'the Jira sync will be live before your renewal' };
const facts = [
  { id: 'f-old', at: '2026-08-01T10:00:00Z', side: 'theirs', text: 'Runs support in Jira' },
  { id: 'p-1', at: '2026-08-20T10:00:00Z', side: 'ours', text: 'Promised a two-way Jira sync' },
  { id: 'f-1', at: '2026-10-02T10:00:00Z', side: 'theirs', speaker: 'Mara Fenwick', text: 'Asked how the Jira sync is coming along', quote: "How's the Jira piece coming along?" },
  { id: 'f-2', at: '2026-10-02T10:05:00Z', side: 'ours', speaker: 'Maren Holt', text: 'Said she knew of no Jira sync', quote: "I'm not sure I know about a sync." },
  { id: 'f-3', at: '2026-10-02T10:10:00Z', side: 'theirs', text: 'Portal logo is too small on mobile' },
  { id: 'f-doc', at: '2026-10-02T10:00:00Z', side: 'theirs', text: '———— Transcript ———— Mara: hi' },
];
const crm = [{ id: 'n-1', at: '2026-08-21T09:00:00Z', kind: 'note added', text: 'Harborline: order form sent, 26k annual' }];
const files = [
  { path: 'brain/objections/integrations.md', body: '---\nstatus: confirmed\n---\n# Integrations\n## What we have today\n- HubSpot: plan starts on Closed Won.\n## What we don\'t have\n- Native Jira or Zendesk integrations. People use the webhook API.\n- Nothing else here.\n' },
  { path: 'brain/VOICE.md', body: '# Voice\nShort sentences.\n' },
];

test('the words that find a deliverable leave out filler and words every record carries', () => {
  assert.deepEqual(deliverableTerms('Jira sync: tickets and status, both ways'), ['jira', 'sync', 'tickets', 'both', 'ways']);
});

test('the Brain lines that bear on it: under their heading, plans and gaps included, unrelated files left out', () => {
  const ex = brainExcerpts(files, promise.deliverable);
  assert.equal(ex.length, 1);
  assert.equal(ex[0].path, 'brain/objections/integrations.md');
  assert.match(ex[0].text, /\[What we don't have\] - Native Jira or Zendesk integrations/);
  assert.doesNotMatch(ex[0].text, /HubSpot/);
  const roadmap = brainExcerpts([...files, { path: 'brain/product/roadmap.md', body: '# Roadmap\n- Report filters (Q1)\n' }], promise.deliverable);
  assert.equal(roadmap[0].path, 'brain/product/roadmap.md');
  assert.match(roadmap[0].text, /Report filters/);
});

test('inputs: facts said since the promise, never itself or a transcript, numbered oldest first; the hash follows them', () => {
  const inputs = promiseCheckInputs({ promise, facts, crm, brain: brainExcerpts(files, promise.deliverable) });
  assert.deepEqual(inputs.facts.map(f => [f.ref, f.claim_id, f.side]), [['F1', 'f-1', 'them'], ['F2', 'f-2', 'us'], ['F3', 'f-3', 'them']]);
  // Our side's earlier word on what we plan is read for the roadmap, marked before; their earlier facts are not.
  const withPlan = promiseCheckInputs({ promise, facts: [...facts, { id: 'f-plan', at: '2026-07-01T10:00:00Z', side: 'ours', text: 'Roadmap this half: report filters and custom fields' }] });
  assert.deepEqual(withPlan.facts.filter(f => f.before).map(f => f.claim_id), ['f-plan']);
  assert.match(buildPromiseCheckPrompt({ promise, inputs: withPlan }).user, /F1 2026-07-01 us \(before\): Roadmap this half/);
  assert.deepEqual(inputs.crm.map(c => c.ref), ['C1']);
  assert.deepEqual(inputs.brain.map(b => b.ref), ['B1']);
  const again = promiseCheckInputs({ promise, facts, crm, brain: brainExcerpts(files, promise.deliverable) });
  assert.equal(again.hash, inputs.hash);
  const more = promiseCheckInputs({ promise, facts: [...facts, { id: 'f-4', at: '2026-11-01T00:00:00Z', side: 'ours', text: 'Jira sync shipped' }], crm, brain: [] });
  assert.notEqual(more.hash, inputs.hash);
  const p = buildPromiseCheckPrompt({ ourCompany: 'Lumen', whatWeSell: 'onboarding software', account: 'Harborline', promise, inputs });
  assert.match(p.user, /THE PROMISE \(to Harborline\): Jira sync/);
  assert.match(p.user, /F2 2026-10-02 us Maren Holt: Said she knew of no Jira sync/);
  assert.match(p.user, /B1 brain\/objections\/integrations.md/);
  assert.match(p.system, /known_to_delivery/);
});

test('what code keeps: refs that exist; a yes without one, or a no without one (logged aside), is unknown', () => {
  const inputs = promiseCheckInputs({ promise, facts, crm, brain: brainExcerpts(files, promise.deliverable) });
  const c = checkPromiseCheck({ promise_check: {
    logged: { answer: 'no', refs: [] }, known_to_delivery: { answer: 'No', refs: ['F2', 'F99'] },
    on_roadmap: { answer: 'no', refs: [] }, delivered: { answer: 'yes', refs: ['F9'] }, why: 'CS had not heard of it.' } }, inputs);
  assert.deepEqual(c.logged, { answer: 'no', refs: [] });
  assert.deepEqual(c.known_to_delivery, { answer: 'no', refs: ['F2'] });
  assert.deepEqual(c.on_roadmap, { answer: 'unknown', refs: [] });
  assert.deepEqual(c.delivered, { answer: 'unknown', refs: [] });
  assert.equal(checkPromiseCheck({ nothing: true }, inputs), null);
});

test('the majority per question wins; a tie is unknown', () => {
  const a = (k, r) => ({ logged: { answer: 'no', refs: [] }, known_to_delivery: { answer: k, refs: r }, on_roadmap: { answer: 'unknown', refs: [] }, delivered: { answer: 'unknown', refs: [] }, why: k });
  const m = majorityCheck([a('no', ['F2']), a('no', ['F2']), a('yes', ['F1']), null]);
  assert.equal(m.known_to_delivery.answer, 'no');
  assert.deepEqual(m.known_to_delivery.refs, ['F2']);
  assert.equal(m.votes, 3);
  assert.equal(majorityCheck([a('no', ['F2']), a('yes', ['F1'])]).known_to_delivery.answer, 'unknown');
  assert.equal(majorityCheck([null]), null);
});

test('one check: asked n times, kept with its evidence, current until its inputs change', async () => {
  const inputs = promiseCheckInputs({ promise, facts, crm, brain: brainExcerpts(files, promise.deliverable) });
  let asks = 0;
  const ask = async (pass, model, system, user) => {
    asks++;
    assert.equal(pass, 'promise_check');
    assert.match(user, /Jira sync/);
    return { parsed: { promise_check: { logged: { answer: 'no' }, known_to_delivery: { answer: 'no', refs: ['F2'] },
      on_roadmap: { answer: 'no', refs: ['B1'] }, delivered: { answer: 'no', refs: ['F1'] }, why: 'Nobody on our side knew; the Brain lists Jira as not built.' } } };
  };
  const { verdict } = await checkPromise({ ask, model: 'm', ourCompany: 'Lumen', account: 'Harborline', promise, inputs, votes: 3 });
  assert.equal(asks, 3);
  const v = promiseCheckValue(verdict, inputs, { model: 'm', now: new Date('2026-12-08T00:00:00Z') });
  assert.equal(v.version, PROMISE_CHECK_VERSION);
  assert.equal(v.logged, 'no');
  assert.equal(v.known_to_delivery, 'no');
  assert.deepEqual(v.known_to_delivery_evidence, [{ fact_id: 'f-2', at: '2026-10-02T10:05:00Z', text: 'Said she knew of no Jira sync', source_title: null }]);
  assert.deepEqual(v.on_roadmap_evidence, [{ brain_path: 'brain/objections/integrations.md' }]);
  assert.equal(promiseCheckCurrent(v, inputs.hash), true);
  assert.equal(promiseCheckCurrent(v, 'other'), false);
  assert.equal(promiseCheckCurrent({ ...v, version: PROMISE_CHECK_VERSION - 1 }, inputs.hash), false);
  const none = promiseCheckValue(null, inputs);
  assert.equal(none.on_roadmap, 'unknown');
  assert.deepEqual(none.on_roadmap_evidence, []);
});

test('a promise fact as agents read it', () => {
  const view = promiseView({ id: 'c1', entity_id: 'co-1', valid_from: '2026-08-20T10:00:00Z', value: { content: 'Promised a two-way Jira sync',
    metadata: { side: 'ours', speaker: 'Theo Lind', source_title: 'Pricing call', quote: 'live before your renewal', visibility: 'shared',
      promise: { deliverable: 'Jira sync', due_at: '2027-03-31', due_phrase: 'before your renewal', promised_by: 'Theo Lind', promised_to: 'Mara Fenwick' },
      promise_check: { logged: 'no', known_to_delivery: 'no', on_roadmap: 'no', delivered: 'unknown', known_to_delivery_evidence: [{ fact_id: 'f-2' }] } } } });
  assert.equal(view.deliverable, 'Jira sync');
  assert.equal(view.said_at, '2026-08-20T10:00:00Z');
  assert.equal(view.check.known_to_delivery, 'no');
  assert.deepEqual(view.check.evidence.known_to_delivery, [{ fact_id: 'f-2' }]);
  assert.equal(promiseView({ id: 'c2', value: { content: 'x', metadata: { promise: {} } } }).check, null);
});

test('the same facts number the same whatever order they come in; a competitor launch moves no check', () => {
  const tied = [
    { id: 'b', at: '2026-10-02T10:00:00Z', side: 'theirs', text: 'Asked about the Jira sync' },
    { id: 'a', at: '2026-10-02T10:00:00Z', side: 'ours', text: 'Knew of no Jira sync' },
  ];
  const one = promiseCheckInputs({ promise, facts: tied });
  const two = promiseCheckInputs({ promise, facts: [...tied].reverse() });
  assert.equal(one.hash, two.hash);
  assert.deepEqual(one.facts.map(f => f.claim_id), ['a', 'b']);
  const withRival = [...files, { path: 'brain/competitors/fernpoint.md', body: '# Fernpoint\n- Launched a Slack digest in November.\n' }];
  assert.deepEqual(brainExcerpts(withRival, promise.deliverable), brainExcerpts(files, promise.deliverable));
  const product = brainExcerpts([{ path: 'brain/COMPANY.md', body: '# Product\n- Report filters are being worked on.\n' }], promise.deliverable);
  assert.match(product[0].text, /being worked on/);
});
