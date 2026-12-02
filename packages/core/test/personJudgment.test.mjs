// Who a person is, judged once per person (GET-1159): evidence in code, a prior that can decide
// alone, one model call otherwise, asking only where it matters, and learning from confirmations.
//
// Run: node --test packages/core/test/personJudgment.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  domainClass, buildPersonEvidence, priorFromEvidence, condenseEvidence, buildPersonJudgmentPrompt, parsePersonJudgment,
  judgePerson, askPriority, worthAsking, domainRulesFrom, examplesFrom,
} from '../dist/extraction/personJudgment.mjs';

const owner = { name: 'Ren Ashby', ownDomains: ['fernpoint.example'] };

test('addresses: ours, personal, a fund, an agency, a company', () => {
  assert.equal(domainClass('ida@fernpoint.example', owner), 'ours');
  assert.equal(domainClass('ida@eu.fernpoint.example', owner), 'ours');
  assert.equal(domainClass('mira@gmail.com', owner), 'freemail');
  assert.equal(domainClass('bram@northgate-capital.example', owner), 'investor');
  assert.equal(domainClass('nell@brightloom-agency.example', owner), 'agency');
  assert.equal(domainClass('ivy@fernhill.example', owner), 'company');
});

test('evidence: counts and directions, a series, phrases, paperwork, family, tone', () => {
  const e = buildPersonEvidence({
    person: { contactId: 'c1', name: 'Lena Ashby', email: 'lena@brightwake.example' }, owner,
    conversations: [
      { kind: 'call', title: 'Weekly sync', at: '2026-05-01' }, { kind: 'call', title: 'Weekly sync', at: '2026-05-08' }, { kind: 'call', title: 'weekly  sync', at: '2026-05-15' },
      { kind: 'email', direction: 'in', title: 'Invoice #12', text: 'payment due, cheers', at: '2026-06-01' },
      { kind: 'email', direction: 'out', title: 'Proposal', text: 'our pricing and a demo', at: '2026-06-02' },
    ],
  });
  assert.deepEqual([e.calls, e.emails, e.inbound, e.outbound, e.both, e.series, e.family], [3, 2, 1, 1, true, true, true]);
  assert.deepEqual([e.first, e.last], ['2026-05-01', '2026-06-02']);
  assert.ok(e.phrases.prospect >= 2 && e.phrases.vendor >= 1);
  assert.deepEqual(e.mechanics, ['they send invoices', 'we send proposals or contracts']);
  assert.equal(e.tone, 'informal');
  assert.equal(e.volume, 11);
  const lines = condenseEvidence(e);
  assert.match(lines, /Same last name as you/);
  assert.match(lines, /Calls: 3, recurring series\. Emails: 2 \(1 from them, 1 from us\)/);
  assert.match(lines, /Paperwork: they send invoices/);
});

test('the prior decides alone where code is sure: ours, a rule, a bulk sender, one of our addresses', () => {
  const ev = (p, x = {}) => buildPersonEvidence({ person: p, owner: { ...owner, rules: x.rules ?? [] }, conversations: x.conv ?? [], colleagues: x.colleagues ?? [], ownSide: x.ownSide });
  assert.equal(priorFromEvidence(ev({ email: 'ida@fernpoint.example' })).group, 'teammate');
  assert.equal(priorFromEvidence(ev({ email: 'no-reply@news.example' }, { conv: [{ kind: 'email', direction: 'in' }] })).ignore, true);
  assert.equal(priorFromEvidence(ev({ email: 'rhea@quarrylane.example' }, { rules: [{ domain: 'quarrylane.example', group: 'partner' }] })).confidence, 0.92);
  assert.equal(priorFromEvidence(ev({ email: 'x@gmail.com' }, { ownSide: true })).confidence, 0.99);
  assert.equal(priorFromEvidence(ev({ email: 'kai@lane.example' }, { colleagues: [{ group: 'partner', count: 2 }] })).group, 'partner');
  assert.equal(priorFromEvidence(ev({ email: 'kai@gmail.com' }, { colleagues: [{ group: 'partner', count: 2 }] })), null, 'colleagues only at a company domain');
});

test('one judgment: no model call when the prior is decisive; one call otherwise; a failed call keeps the prior', async () => {
  let asked = 0;
  const ask = async (p) => { asked++; assert.match(p, /EVIDENCE:/); return '{"group":"investor","secondary":"friend","confidence":0.8,"reason":"Talks term sheets"}'; };
  const ours = buildPersonEvidence({ person: { email: 'ida@fernpoint.example' }, owner });
  assert.equal((await judgePerson(ours, { ask })).asked, false);
  assert.equal(asked, 0);
  const vc = buildPersonEvidence({ person: { email: 'bram@northgate-capital.example' }, owner, conversations: [{ kind: 'call', title: 'Round' }] });
  const j = await judgePerson(vc, { ask });
  assert.deepEqual([j.group, j.secondary, j.confidence, j.asked], ['investor', 'friend', 0.8, true]);
  const failed = await judgePerson(vc, { ask: async () => 'no idea' });
  assert.deepEqual([failed.group, failed.failed], ['investor', true], "the fund's domain still says investor");
  const nothing = await judgePerson(buildPersonEvidence({ person: { email: 'a@b.example' }, owner }), { ask: async () => { throw new Error('credits out'); } });
  assert.equal(nothing.group, null);
});

test('the prompt carries examples and the context; the answer is held to known groups', () => {
  const e = buildPersonEvidence({ person: { name: 'Ivy Calder', email: 'ivy@fernhill.example' }, owner, conversations: [{ kind: 'call', title: 'Demo', text: 'pricing' }] });
  const p = buildPersonJudgmentPrompt({ evidence: e, context: 'Us: Ren.', examples: ['Partner agency, referrals → partner'] });
  assert.match(p, /WHAT WE KNOW ABOUT US:\nUs: Ren\./);
  assert.match(p, /PEOPLE WE CONFIRMED BEFORE[\s\S]*→ partner/);
  assert.equal(parsePersonJudgment('{"group":"aliens"}'), null);
  assert.deepEqual(parsePersonJudgment('ok {"group":"friend","secondary":"friend","confidence":2}'), { group: 'friend', secondary: null, confidence: 1, reason: null });
});

test('asked only where it matters: one-offs and bulk never; low confidence and volume first', () => {
  assert.equal(askPriority({ confidence: 0.2, volume: 1 }), 0);
  assert.equal(askPriority({ confidence: 0.2, volume: 30, ignore: true }), 0);
  assert.ok(askPriority({ confidence: 0.3, volume: 30 }) > askPriority({ confidence: 0.3, volume: 4 }));
  assert.ok(askPriority({ confidence: 0.3, volume: 10 }) > askPriority({ confidence: 0.8, volume: 10 }));
  assert.equal(worthAsking({ confidence: 0.9, volume: 40 }), false);
});

test('learning: two confirmed the same at a domain propose a rule; a disagreement proposes none; examples', () => {
  const rules = domainRulesFrom([
    { email: 'a@lane.example', group: 'partner' }, { email: 'b@lane.example', group: 'partner' },
    { email: 'c@split.example', group: 'partner' }, { email: 'd@split.example', group: 'vendor' },
    { email: 'e@gmail.com', group: 'friend' }, { email: 'f@gmail.com', group: 'friend' },
    { email: 'g@one.example', group: 'investor' },
  ], { ownDomains: ['fernpoint.example'] });
  assert.deepEqual(rules, [{ domain: 'lane.example', group: 'partner', people: 2 }]);
  assert.deepEqual(examplesFrom([{ evidence: 'Sends referrals', group_key: 'partner' }, { evidence: null, group_key: 'x' }]), ['Sends referrals → partner']);
});
