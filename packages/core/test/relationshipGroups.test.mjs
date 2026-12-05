// Who a call is with decides what is read from it (GET-1147): the default groups, a workspace's own
// items and groups over them, the read's answer as a verdict, and the facts held to the group.
//
// Run: node --test packages/core/test/relationshipGroups.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EXTRACTION_GROUPS, FALLBACK_GROUP, mergeGroups, normalizeCustomGroup, buildRelationshipPrompt,
  parseRelationship, groupCriteria, factsForGroup, readsFacts, sampleCall, loadExtractionGroups,
  roomPlan, roomCriteria, factsForPeople, relationshipFromVerdicts, isSalesGroup,
  callGroupOf, applySetRelationships, isNotRead, isThinReason, canRereadCall, loadRelationship, claimsOffGroup, retireOffGroupClaims,
} from '../dist/extraction/relationshipGroups.mjs';
import { CLAIM_CATEGORY_KEYS } from '../dist/db/claimCategories.js';

const byKey = (groups, key) => groups.find(g => g.key === key);

test('the defaults: prospects and customers file everything, a network contact its intros and asks, a friend and a candidate their personal facts', () => {
  const groups = mergeGroups([]);
  assert.deepEqual(groups.map(g => g.key), ['prospect', 'customer', 'partner', 'vendor', 'investor', 'network', 'friend', 'candidate', 'other_business', 'teammate']);
  for (const key of ['prospect', 'customer']) assert.deepEqual(byKey(groups, key).categories.sort(), [...CLAIM_CATEGORY_KEYS].sort());
  assert.deepEqual(byKey(groups, 'network').categories, ['relationship']);
  // Personal memory is complete: a friend's news is kept (private to the owner), never as a sale.
  for (const key of ['friend', 'candidate']) {
    assert.equal(readsFacts(byKey(groups, key)), true, key);
    assert.equal(byKey(groups, key).insights, false, key);
    for (const c of ['buying_signal', 'budget', 'objection']) assert.ok(!byKey(groups, key).categories.includes(c), `${key} ${c}`);
  }
  assert.match(groupCriteria(byKey(groups, 'friend')), /Keep: Their news, plans/);
  assert.equal(byKey(groups, 'teammate').team, true);
  assert.equal(readsFacts(byKey(groups, 'teammate')), false);
  for (const key of ['partner', 'vendor', 'investor', 'network']) {
    const g = byKey(groups, key);
    for (const c of ['buying_signal', 'budget', 'objection', 'authority']) assert.ok(!g.categories.includes(c), `${key} ${c}`);
  }
});

test('a workspace adds items to a default, and a group of its own; archived ones are left out', () => {
  const groups = mergeGroups([
    { key: 'investor', items: [{ text: "Their fund's check size" }, { text: "their fund's  check size" }] },
    { key: 'advisor_board', label: 'Advisory board', description: 'Our advisors on the monthly board call.', categories: ['preference', 'bogus'], items: ['Introductions offered'] },
    { key: 'old_group', label: 'Old', description: 'Gone.', archived_at: '2026-11-01T00:00:00Z' },
  ]);
  assert.deepEqual(byKey(groups, 'investor').items.map(i => i.text), ["Their fund's check size"]);
  const own = byKey(groups, 'advisor_board');
  assert.deepEqual(own.categories, ['preference']);
  assert.equal(own.builtin, false);
  assert.equal(byKey(groups, 'old_group'), undefined);
  // The defaults themselves never change.
  assert.equal(DEFAULT_EXTRACTION_GROUPS.find(g => g.key === 'investor').items.length, 0);
});

test("a group of its own can't take a default's key or go without a description", () => {
  assert.equal(normalizeCustomGroup({ key: 'prospect', label: 'Mine', description: 'x' }), null);
  assert.equal(normalizeCustomGroup({ key: 'press', label: 'Press' }), null);
  assert.equal(normalizeCustomGroup({ key: 'Bad Key', label: 'x', description: 'y' }), null);
  assert.ok(normalizeCustomGroup({ key: 'press', label: 'Press', description: 'Journalists and podcasts.' }));
});

test('the read: a clear answer is kept; an unsure one stands, marked; only no answer falls back to a prospect read', () => {
  assert.deepEqual(parseRelationship('{"group":"network","confidence":0.9,"why":"Two old friends catching up."}'),
    { group: 'network', read: 'network', confidence: 0.9, why: 'Two old friends catching up.', unsure: false, people: [], speaks_for: null, thin: false, conflict: null });
  const unsure = parseRelationship('Sure! {"group":"investor","confidence":0.4,"why":"Maybe."}');
  assert.equal(unsure.group, 'investor', 'an unsure read stands, never rerouted to a prospect read');
  assert.equal(unsure.read, 'investor');
  assert.equal(unsure.unsure, true);
  assert.equal(parseRelationship('{"group":"aliens","confidence":1}').group, FALLBACK_GROUP);
  assert.equal(parseRelationship('no json').unsure, true);
  assert.equal(parseRelationship(null).group, FALLBACK_GROUP);
});

test("a workspace's own group is one the read can answer", () => {
  const groups = mergeGroups([{ key: 'press', label: 'Press', description: 'Journalists and podcasts.' }]);
  assert.equal(parseRelationship('{"group":"press","confidence":0.8}', groups).group, 'press');
  const prompt = buildRelationshipPrompt({ title: 'Catch up', roster: [{ name: 'Mira Holt', email: 'mira@gmail.example' }], transcript: 'Hey!', groups });
  assert.match(prompt, /press: Press\. Journalists and podcasts\./);
  assert.match(prompt, /Mira Holt <mira@gmail\.example>/);
});

test('a long call is sampled at its opening and its middle', () => {
  const text = 'a'.repeat(3000) + 'MIDDLE' + 'b'.repeat(3000);
  const s = sampleCall(text);
  assert.ok(s.length < text.length);
  assert.ok(s.startsWith('a'.repeat(100)));
  assert.match(s, /MIDDLE/);
  assert.equal(sampleCall('short'), 'short');
});

test('the prompt: a prospect call with nothing added reads exactly as before; others are held to their categories', () => {
  const groups = mergeGroups([{ key: 'network', items: [{ text: 'Introductions they offer' }] }]);
  assert.equal(groupCriteria(byKey(groups, 'prospect')), '');
  assert.equal(groupCriteria(byKey(groups, 'customer')), '');
  assert.match(groupCriteria(byKey(groups, 'investor')), /only in these categories: relationship, preference, general/);
  const network = groupCriteria(byKey(groups, 'network'));
  assert.match(network, /Introductions they offer/);
  assert.match(network, /only in these categories: relationship, general/);
});

test('facts are held to the group: no buying signal from an investor, nothing about us from a friend', () => {
  const groups = mergeGroups([]);
  const read = {
    claims: [{ category: 'buying_signal', content: 'x' }, { category: 'relationship', content: 'y' }],
    aboutUs: [{ content: 'They like the product' }],
    ours: [{ content: 'We send the deck' }],
  };
  const investor = factsForGroup(read, byKey(groups, 'investor'));
  assert.deepEqual(investor.claims.map(c => c.category), ['relationship']);
  assert.equal(investor.aboutUs.length, 1);
  const network = factsForGroup(read, byKey(groups, 'network'));
  assert.deepEqual(network.claims.map(c => c.category), ['relationship']);
  assert.equal(network.aboutUs.length, 0);
  assert.deepEqual(factsForGroup(read, byKey(groups, 'prospect')), read);
});

test('a workspace with no table yet gets the defaults', async () => {
  const db = { from: () => ({ select: () => ({ eq: async () => ({ data: null, error: { code: 'PGRST205' } }) }) }) };
  assert.equal((await loadExtractionGroups(db, 'ws')).length, DEFAULT_EXTRACTION_GROUPS.length);
});

test("a prospect call keeps a fact the model filed under an alias or another casing, as before", () => {
  const prospect = byKey(mergeGroups([]), 'prospect');
  const read = { claims: [{ category: 'pain point', content: 'a' }, { category: 'Budget ', content: 'b' }] };
  assert.equal(factsForGroup(read, prospect).claims.length, 2);
  const investor = byKey(mergeGroups([]), 'investor');
  assert.deepEqual(factsForGroup({ claims: [{ category: 'Relationship', content: 'c' }, { category: 'Budget ', content: 'd' }] }, investor).claims.map(c => c.content), ['c']);
});

test('one group per person: a co-founder on a personal address joins our side, a candidate is read for themselves', () => {
  const groups = mergeGroups([]);
  const verdict = parseRelationship('{"call":"prospect","people":[{"n":1,"group":"prospect"},{"n":2,"group":"teammate"},{"n":3,"group":"candidate"}],"confidence":0.85}', groups, 3);
  assert.deepEqual(verdict.people, ['prospect', 'teammate', 'candidate']);
  const plan = roomPlan({
    participants: [{ name: 'Dana Whitfield' }, { name: 'Theo Marsh' }, { name: 'Rita Roster' }],
    verdict, groups, ourNames: ['Ren'],
  });
  assert.deepEqual(plan.readers.map(r => r.name), ['Dana Whitfield', 'Rita Roster']);
  assert.equal(plan.readers[1].group.key, 'candidate');
  assert.deepEqual(plan.ourNames, ['Ren', 'Theo Marsh']);
  assert.equal(plan.decisions, true);
  assert.equal(plan.insights, true);
});

test('a call the model calls ours takes its outsiders\' group; an unsure read keeps each person\'s group', () => {
  const groups = mergeGroups([]);
  const v = parseRelationship('{"call":"teammate","people":[{"n":1,"group":"teammate"},{"n":2,"group":"investor"}],"confidence":0.9}', groups, 2);
  assert.equal(v.group, 'investor');
  // Unsure of the call, sure of a colleague: the colleague stays ours.
  const unsure = parseRelationship('{"call":"investor","people":[{"n":1,"group":"teammate"},{"n":2,"group":"investor"}],"confidence":0.3}', groups, 2);
  assert.deepEqual(unsure.people, ['teammate', 'investor']);
  assert.equal(unsure.unsure, true);
  // A person the model didn't name takes the call's group.
  assert.deepEqual(parseRelationship('{"call":"partner","people":[],"confidence":0.9}', groups, 2).people, ['partner', 'partner']);
});

test('a mixed room: the prompt says who each person is, and each fact is held to its person', () => {
  const groups = mergeGroups([]);
  const readers = [{ name: 'Dana Whitfield', group: byKey(groups, 'prospect') }, { name: 'Mira Holt', group: byKey(groups, 'investor') }];
  const text = roomCriteria(readers, { decisions: true });
  assert.match(text, /1\. Dana Whitfield: Prospect, every category/);
  assert.match(text, /2\. Mira Holt: Investor, only relationship, preference, general/);
  assert.match(text, /our_decision/);
  const kept = factsForPeople({
    claims: [{ person: 1, category: 'budget', content: 'x' }, { person: 2, category: 'budget', content: 'y' }, { person: 2, category: 'preference', content: 'z' }],
    aboutUs: [], ours: [{ category: 'our_decision', content: 'd' }],
  }, readers, { decisions: true });
  assert.deepEqual(kept.claims.map(c => c.content), ['x', 'z']);
  assert.equal(kept.ours.length, 1);
});

test('a room of prospects with no team decisions reads exactly as before', () => {
  const p = byKey(mergeGroups([]), 'prospect');
  assert.equal(roomCriteria([{ name: 'A', group: p }, { name: 'B', group: p }]), '');
  assert.match(roomCriteria([{ name: 'A', group: p }], { decisions: true }), /our_decision/);
});

test('a workspace switches a default: what it keeps, insights, about us; null keeps the default; a teammate has nothing to switch', () => {
  const groups = mergeGroups([
    { key: 'prospect', categories: ['pain', 'budget', 'bogus'], insights: false, about_us: null },
    { key: 'teammate', categories: ['pain'], insights: true, items: ['x'] },
  ]);
  const p = byKey(groups, 'prospect');
  assert.deepEqual(p.categories, ['pain', 'budget']);
  assert.equal(p.insights, false);
  assert.equal(p.about_us, true);
  assert.equal(p.changed, true);
  assert.equal(byKey(groups, 'customer').changed, false);
  const t = byKey(groups, 'teammate');
  assert.deepEqual(t.categories, []);
  assert.deepEqual(t.items, []);
  assert.equal(t.changed, false);
  // A prospect group that no longer keeps everything says so in the prompt.
  assert.match(groupCriteria(p), /only in these categories: pain, budget/);
});

test("an account's relationship is its people's group on the latest call with them; a teammate's place never counts", () => {
  const rows = [
    { group_key: 'prospect', people: ['teammate', 'investor'], contact_ids: ['ann', 'mira'], title: 'Fund update', occurred_at: '2026-11-02T10:00:00Z' },
    { group_key: 'prospect', people: ['prospect'], contact_ids: ['mira'], title: 'Old intro', occurred_at: '2026-10-01T10:00:00Z' },
  ];
  assert.deepEqual(relationshipFromVerdicts(rows, ['mira']),
    { group: 'investor', label: 'Investor', at: '2026-11-02T10:00:00Z', title: 'Fund update', unsure: false });
  assert.equal(relationshipFromVerdicts(rows, ['ann']), null);
  assert.equal(relationshipFromVerdicts(rows, ['nobody']), null);
  // A person with no group of their own takes the call's.
  assert.equal(relationshipFromVerdicts([{ group_key: 'partner', people: [], contact_ids: ['p1'] }], ['p1']).group, 'partner');
  assert.equal(isSalesGroup('prospect'), true);
  assert.equal(isSalesGroup('investor'), false);
});

test('everyone on the call is ours: nobody is read as a buyer, and it never falls back to a prospect read', () => {
  const groups = mergeGroups([]);
  const v = parseRelationship('{"call":"teammate","people":[{"n":1,"group":"teammate"},{"n":2,"group":"teammate"}],"confidence":0.9}', groups, 2);
  assert.equal(v.group, 'teammate');
  assert.equal(v.unsure, false);
  const plan = roomPlan({ participants: [{ name: 'Ilan' }, { name: 'Theo' }], verdict: v, groups, ourNames: ['Ren'] });
  assert.equal(plan.readers.length, 0);
  assert.equal(plan.insights, false);
  assert.deepEqual(plan.ourNames, ['Ren', 'Ilan', 'Theo']);
  assert.equal(plan.teamOnly, true, 'memory (GET-1152): our own call, so it gets the internal record');
  const mixed = roomPlan({ participants: [{ name: 'Ilan' }, { name: 'Odile' }], verdict: { ...v, people: ['teammate', 'prospect'] }, groups, ourNames: ['Ren'] });
  assert.equal(mixed.teamOnly, false, 'anyone else on it, and it is read as before');
});

test("other business: never a sale, never in insights, and the read sees the companies the workspace named on it", () => {
  const groups = mergeGroups([{ key: 'other_business', items: ['Lumen Labs', 'Cobalt Fen'] }]);
  const g = byKey(groups, 'other_business');
  assert.equal(g.insights, false);
  for (const c of ['buying_signal', 'budget', 'objection']) assert.ok(!g.categories.includes(c), c);
  const prompt = buildRelationshipPrompt({ roster: [{ name: 'Eyvind' }], transcript: 'our pipeline at Cobalt Fen', groups });
  assert.match(prompt, /other_business: Other business\..*Includes: Lumen Labs; Cobalt Fen\./);
  assert.equal(isSalesGroup('other_business'), false);
});

test("between ourselves on a mixed call: our decisions and promises to each other go on the team's record, what we promised them stays", async () => {
  const { teamSideFacts } = await import('../dist/extraction/relationshipGroups.mjs');
  const ours = [
    { category: 'our_decision', content: 'Offer the pilot free for a month', contactId: 'rowan', companyId: 'acme' },
    { category: 'our_commitment', to: 'us', content: 'Ren updates the deck tonight', contactId: 'rowan', companyId: 'acme' },
    { category: 'our_commitment', content: 'Send Rowan the security doc', contactId: 'rowan', companyId: 'acme' },
  ];
  const out = teamSideFacts(ours, { decisions: true, teamEntityId: 'team' });
  assert.deepEqual(out.map(f => [f.contactId, f.companyId, !!f.betweenUs]), [['team', null, true], ['team', null, true], ['rowan', 'acme', false]]);
  assert.equal(out[0].onAccountId, 'acme');
  // One of us on the call, or no team record: nothing moves.
  assert.deepEqual(teamSideFacts(ours, { decisions: false, teamEntityId: 'team' }), ours);
  assert.deepEqual(teamSideFacts(ours, { decisions: true, teamEntityId: null }), ours);
  assert.match(roomCriteria([{ name: 'A', group: byKey(mergeGroups([]), 'prospect') }], { decisions: true }), /"to": "us"/);
});

test("speaking for another company: named with its quote, kept only when the quote is really in the call", () => {
  const groups = mergeGroups([]);
  const call = 'Ren: Our pipeline at Cobalt Fen has two London funds.\nEyvind: Great, I will send the deck.';
  const yes = parseRelationship('{"call":"other_business","people":[{"n":1,"group":"other_business"}],"confidence":0.9,"speaks_for":{"company":"Cobalt Fen","quote":"our pipeline at Cobalt Fen"}}', groups, 1, call);
  assert.deepEqual(yes.speaks_for, { company: 'Cobalt Fen', quote: 'our pipeline at Cobalt Fen' });
  const invented = parseRelationship('{"call":"other_business","confidence":0.9,"speaks_for":{"company":"Cobalt Fen","quote":"we run Cobalt Fen together"}}', groups, 0, call);
  assert.equal(invented.speaks_for, null);
  assert.equal(parseRelationship('{"call":"prospect","confidence":0.9,"speaks_for":null}', groups, 0, call).speaks_for, null);
  const prompt = buildRelationshipPrompt({ roster: [], transcript: call, groups, ourCompany: 'Root', context: 'Ren also runs Cobalt Fen.' });
  assert.match(prompt, /company that is not "Root"/);
  assert.match(prompt, /WHAT WE KNOW ABOUT US:\nRen also runs Cobalt Fen\./);
});

test('the context pack reads as short lines: confirmed as fact, the rest marked, capped', async () => {
  const { renderContextPack } = await import('../dist/extraction/relationshipGroups.mjs');
  const pack = {
    owner: {
      name: 'Ren', aliases: ['Renn'],
      businesses: [{ company: 'Root', domains: ['root.example'], role: 'founder', confirmed: true }, { company: 'Cobalt Fen', role: 'advisor', colleagues: ['Eyvind'], confirmed: false }],
      teammates: [{ name: 'Ilan', emails: ['ilan.personal@gmail.example'], aliases: ['Elan'], confirmed: true }],
      ourNames: ['Rout', 'Ruut'],
    },
    people: [{ contactId: 'c1', line: 'Mira Holt, partner at Fernpoint Ventures, Berlin. Investor.' }],
  };
  const text = renderContextPack(pack);
  assert.match(text, /^Us: Ren, also heard as Renn\./);
  assert.match(text, /Business: Root \(root\.example\), role founder\./);
  assert.match(text, /Business: Cobalt Fen, role advisor, with Eyvind \(unconfirmed\)\./);
  assert.match(text, /Teammate: Ilan <ilan\.personal@gmail\.example>, also heard as Elan\./);
  assert.match(text, /Our company is also heard as: Rout, Ruut\./);
  assert.match(text, /On this call: Mira Holt, partner at Fernpoint Ventures/);
  assert.ok(renderContextPack(pack, { max: 60 }).length <= 60);
  assert.equal(renderContextPack(null), '');
});

test("speaking for another company holds only with the company named, a we/our, and never one of our own names", async () => {
  const { speaksForCheck } = await import('../dist/extraction/relationshipGroups.mjs');
  const call = 'Ren: our pipeline at Cobalt Fen is full. Rout is our plan A. The Pellmoor contract is late. Bitte einmal checken. Unser Team bei Cobalt Fen wächst.';
  assert.deepEqual(speaksForCheck({ company: 'Cobalt Fen', quote: 'our pipeline at Cobalt Fen' }, { transcript: call, ourNames: ['Root'] }), { company: 'Cobalt Fen', quote: 'our pipeline at Cobalt Fen' });
  assert.ok(speaksForCheck({ company: 'Cobalt Fen', quote: 'Unser Team bei Cobalt Fen' }, { transcript: call }), 'German counts');
  assert.equal(speaksForCheck({ company: 'Rout', quote: 'Rout is our plan A' }, { transcript: call, ourNames: ['Root'] }), null, 'a mishearing of us is us');
  assert.equal(speaksForCheck({ company: 'Pellmoor', quote: 'Pellmoor contract' }, { transcript: call }), null, 'naming it is not speaking for it');
  assert.equal(speaksForCheck({ company: 'Ostfeld', quote: 'Bitte einmal checken' }, { transcript: call }), null, 'the quote must name the company');
  assert.equal(speaksForCheck({ company: 'Cobalt Fen', quote: 'our pipeline at Cobalt Fen is empty' }, { transcript: call }), null, 'the quote must be in the call');
});

// ── A person's relationship, set by hand (GET-1157) ──────────────────────────────────────────────

test('a set relationship is laid over the verdict; everyone set decides the call', () => {
  const groups = mergeGroups([]);
  const set = new Map([['c1', { group: 'teammate' }], ['c2', { group: 'partner' }], ['c9', { group: 'archived_one' }]]);
  const some = applySetRelationships({ group: 'prospect', people: ['prospect', 'prospect', 'prospect'] }, ['c1', 'c3', 'c9'], set, groups);
  assert.deepEqual(some.people, ['teammate', 'prospect', 'prospect'], 'a group that no longer exists is ignored');
  assert.equal(some.all, false);
  const all = applySetRelationships({ group: 'prospect', people: ['prospect', 'prospect'] }, ['c1', 'c2'], set, groups);
  assert.deepEqual([all.people, all.group, all.all], [['teammate', 'partner'], 'partner', true]);
  const none = applySetRelationships({ group: 'network', people: ['network'] }, ['c3'], set, groups);
  assert.deepEqual(none.people, ['network']);
  assert.equal(callGroupOf(['teammate', 'teammate'], groups), 'teammate');
});

test('a failed read is told apart, and boilerplate is not a reason', () => {
  assert.equal(isNotRead({ read_failed: true, read_key: 'prospect' }), true);
  assert.equal(isNotRead({ decided_by: 'agent', read_key: null }), true, 'rows from before read_failed existed');
  assert.equal(isNotRead({ decided_by: 'person', read_key: null }), false);
  assert.equal(isNotRead({ decided_by: 'agent', read_key: 'network' }), false);
  assert.equal(isThinReason('Only a calendar invite, no conversation.'), true);
  assert.equal(isThinReason('Just the meeting title to go on.'), true);
  assert.equal(isThinReason('They asked about pricing for their team.'), false);
  const thin = parseRelationship('{"call":"prospect","people":[],"confidence":0.2,"why":"Only a calendar invite.","thin":true}');
  assert.deepEqual([thin.thin, thin.why], [true, null]);
  assert.equal(parseRelationship('{"call":"friend","confidence":0.9,"conflict":"A sales call."}').conflict, 'A sales call.');
  assert.equal(canRereadCall('source://granola/x'), true);
  assert.equal(canRereadCall('source://gmail/x'), true);
  assert.equal(canRereadCall('source://fathom/x'), false);
});

test('the prompt names who is already set, as fixed', () => {
  const p = buildRelationshipPrompt({ roster: [{ name: 'Ivy Calder' }], given: [{ name: 'Nell Ortiz', group: 'investor' }], transcript: 'x' });
  assert.match(p, /ALREADY SET BY US \(fixed, do not place them again\):\n- Nell Ortiz: Investor/);
  assert.match(p, /"conflict":null/);
  assert.doesNotMatch(buildRelationshipPrompt({ roster: [{ name: 'Ivy' }], transcript: 'x' }), /ALREADY SET/);
});

test("an account's relationship: one set on its people comes first, teammates aside", async () => {
  const tables = {
    contact_relationships: [{ contact_id: 'c1', group_key: 'teammate', set_at: '2026-11-04T10:00:00Z' }, { contact_id: 'c2', group_key: 'investor', set_at: '2026-11-03T10:00:00Z' }],
    call_relationships: [{ group_key: 'prospect', people: ['prospect'], contact_ids: ['c2'], occurred_at: '2026-11-04T09:00:00Z' }],
    extraction_groups: [],
  };
  const db = { from: (t) => { const q = { select: () => q, eq: () => q, in: () => q, overlaps: () => q, order: () => q, limit: () => q, then: (r) => r({ data: tables[t], error: null }) }; return q; } };
  const rel = await loadRelationship(db, 'ws', ['acct', 'c1', 'c2']);
  assert.deepEqual([rel.group, rel.set, rel.unsure], ['investor', true, false]);
  tables.contact_relationships = [];
  assert.equal((await loadRelationship(db, 'ws', ['c2'])).group, 'prospect', 'nothing set: the latest call');
});

test('facts a call filed that its groups no longer allow are picked out; ours never', () => {
  const groups = mergeGroups([]);
  const claims = [
    { id: 'buy', entity_id: 'c1', value: { category: 'buying_signal', metadata: {} } },
    { id: 'rel', entity_id: 'c2', value: { category: 'relationship', metadata: {} } },
    { id: 'budget2', entity_id: 'c2', value: { category: 'budget', metadata: {} } },
    { id: 'voiced', entity_id: 'acct', value: { category: 'budget', metadata: { voiced_by_contact_id: 'c1' } } },
    { id: 'acctRel', entity_id: 'acct', value: { category: 'relationship', metadata: {} } },
    { id: 'acctBudget', entity_id: 'acct', value: { category: 'budget', metadata: {} } },
    { id: 'ours', entity_id: 'c1', value: { category: 'our_commitment', metadata: { side: 'ours' } } },
  ];
  // c1 is now a teammate, c2 a network contact.
  const off = claimsOffGroup(claims, { contactIds: ['c1', 'c2'], people: ['teammate', 'network'], groups });
  assert.deepEqual(off.sort(), ['acctBudget', 'budget2', 'buy', 'voiced']);
  // A prospect keeps everything.
  assert.deepEqual(claimsOffGroup(claims, { contactIds: ['c1', 'c2'], people: ['prospect', 'prospect'], groups }), []);
});

test('retiring sets invalid_at with the call named, never deletes, and retires what was said about us when nobody keeps it', async () => {
  const updates = [];
  const aboutUs = [];
  const rows = [
    { id: 'buy', entity_id: 'c1', value: { category: 'buying_signal', metadata: { source_ref: 'source://fathom/f1' } } },
    { id: 'keep', entity_id: 'c1', value: { category: 'our_decision', metadata: { side: 'ours', source_ref: 'source://fathom/f1' } } },
  ];
  const db = { from: (t) => {
    if (t === 'about_us_claims') return { update: (patch) => { const q = { eq: () => q, is: () => q, select: async () => { aboutUs.push(patch); return { data: [{ id: 'a1' }], error: null }; } }; return q; } };
    const q = { select: () => q, eq: () => q, gte: () => q, lt: () => q, like: () => q, is: () => q, limit: async () => ({ data: rows, error: null }),
      update: (patch) => { updates.push(patch); const u = { eq: () => u, is: async () => ({ error: null }) }; return u; } };
    return q;
  } };
  const r = await retireOffGroupClaims(db, 'ws', 'source://fathom/f1', { contactIds: ['c1'], people: ['teammate'], groups: mergeGroups([]) });
  assert.deepEqual(r, { claims: 1, about_us: 1 });
  assert.ok(updates[0].invalid_at);
  assert.equal(updates[0].value.metadata.retired_for_relationship.source_ref, 'source://fathom/f1');
  assert.equal(updates[0].value.metadata.source_ref, 'source://fathom/f1', 'the rest of the claim is kept');
  assert.ok(aboutUs[0].retired_at);
});
