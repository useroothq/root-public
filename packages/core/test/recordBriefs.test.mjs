// Written briefs (GET-1800): what briefs a record gets, what the writer is shown, and how its
// answer becomes a body whose markers point only at facts and records it was given.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/recordBriefs.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  briefSpecs, allBriefSpecs, workingStyleSpec, briefKey, briefFactHash, buildBriefPrompt, parseBrief, briefMarkers, staleBriefs,
  linksWithin, happenedOf, WHERE_IT_STANDS, WORKING_STYLE,
} from '../dist/db/recordBriefs.js';

const fact = (id, content, extra = {}) => ({ id, content, category: 'pain', intel: true, created_at: '2026-11-20T10:00:00Z', metadata: {}, ...extra });
const facts = [
  fact('f-a', 'Infosec has to clear any tool that touches customer email', { category: 'blocker' }),
  fact('f-b', 'Security questionnaire usually takes two weeks', { category: 'timeline' }),
  fact('f-c', 'Per-seat price is hard to justify next to Gong', { category: 'objection' }),
  fact('f-d', 'Wants one forecast number the CFO trusts', { category: 'goal' }),
];
const entities = [
  { id: '11111111-1111-1111-1111-111111111111', kind: 'person', name: 'Dana Whitfield', detail: 'VP Revenue Operations' },
  { id: '22222222-2222-2222-2222-222222222222', kind: 'company', name: 'Harborline', detail: 'harborline.example' },
  { id: '33333333-3333-3333-3333-333333333333', kind: 'deal', name: 'Platform', detail: 'Evaluation' },
];

test('a record gets one brief, Current state, over every fact (GET-1811)', () => {
  const specs = briefSpecs({ object: 'company', name: 'Harborline', facts });
  assert.deepEqual(specs.map(s => s.key), [WHERE_IT_STANDS]);
  assert.equal(specs[0].title, 'Current state');
  assert.ok(specs[0].title.split(/\s+/).length <= 2, 'a title is one or two words');
  assert.match(specs[0].question, /current state/i);
  assert.deepEqual(specs[0].factIds.sort(), ['f-a', 'f-b', 'f-c', 'f-d']);
  assert.deepEqual(briefSpecs({ object: 'person', name: 'Dana', facts: [] }), []);
});

test('workingStyleSpec builds a companion guide once >= 3 direct facts exist and tailors prompt for person vs company', () => {
  assert.equal(workingStyleSpec({ object: 'person', name: 'Dana', facts: facts.slice(0, 2) }), null);
  const personSpec = workingStyleSpec({ object: 'person', name: 'Dana Whitfield', facts });
  assert.equal(personSpec?.key, WORKING_STYLE);
  assert.equal(personSpec?.title, 'How they communicate');
  const personPrompt = buildBriefPrompt({ spec: personSpec, subject: { object: 'person', name: 'Dana Whitfield' }, facts, entities, today: '2026-12-05' });
  assert.match(personPrompt, /## Communication style/);
  assert.match(personPrompt, /observable patterns only/i);

  const companySpec = workingStyleSpec({ object: 'company', name: 'Harborline', facts });
  assert.equal(companySpec?.key, WORKING_STYLE);
  assert.equal(companySpec?.title, 'How they work');
  const companyPrompt = buildBriefPrompt({ spec: companySpec, subject: { object: 'company', name: 'Harborline' }, facts, entities, today: '2026-12-05' });
  assert.match(companyPrompt, /## How they decide/);

  const all = allBriefSpecs({ object: 'company', name: 'Harborline', facts });
  assert.deepEqual(all.map(s => s.key), [WHERE_IT_STANDS, WORKING_STYLE]);
});

test('the writer forms paragraphs in context, under one-or-two-word headings', () => {
  const [spec] = briefSpecs({ object: 'company', name: 'Harborline', facts });
  const p = buildBriefPrompt({ spec, subject: { object: 'company', name: 'Harborline' }, facts, entities, today: '2026-12-05' });
  assert.match(p, /heading of one or two words/);
  assert.match(p, /Never set facts down one after another/);
  assert.match(p, /no fixed set/);
});

test('a person is asked about themselves, not an account', () => {
  const [spec] = briefSpecs({ object: 'person', name: 'Dana Whitfield', facts });
  assert.match(spec.question, /Dana Whitfield/);
  assert.doesNotMatch(spec.question, /account/i);
});

test('brief keys are stable slugs of the topic label', () => {
  assert.equal(briefKey('Security Review'), 'security-review');
  assert.equal(briefKey('  HubSpot / Salesforce Sync! '), 'hubspot-salesforce-sync');
});

test('the fact hash ignores order and changes when a fact joins', () => {
  assert.equal(briefFactHash(['b', 'a']), briefFactHash(['a', 'b']));
  assert.notEqual(briefFactHash(['a', 'b']), briefFactHash(['a', 'b', 'c']));
});

test('the prompt numbers the facts and tags the records, and never shows an id', () => {
  const [spec] = briefSpecs({ object: 'company', name: 'Harborline', facts });
  const p = buildBriefPrompt({ spec, subject: { object: 'company', name: 'Harborline' }, facts, entities, today: '2026-12-05' });
  assert.match(p, /\[F1\]/);
  assert.match(p, /\[P1\] Dana Whitfield/);
  assert.match(p, /\[C1\] Harborline/);
  assert.match(p, /\[D1\] Platform/);
  assert.doesNotMatch(p, /f-a|1111-1111/);
});

test('parse turns tags into markers with real ids and drops the ones it was never given', () => {
  const [spec] = briefSpecs({ object: 'company', name: 'Harborline', facts });
  const ctx = { facts: facts.filter(f => spec.factIds.includes(f.id)).sort((a, b) => b.created_at.localeCompare(a.created_at)), entities };
  const text = [
    '## Where it stands',
    '[P1] is running the evaluation for [D1] [F1]. Infosec has to clear it first [F1, F2][F9].',
    '',
    '## Next steps',
    '- Send the security pack to [P7] and [C1] [F2]',
  ].join('\n');
  const body = parseBrief(text, ctx);
  const ids = ctx.facts.map(f => f.id);
  assert.ok(body.includes(`[[p:${entities[0].id}]]`));
  assert.ok(body.includes(`[[d:${entities[2].id}]]`));
  assert.ok(body.includes(`[[c:${entities[1].id}]]`));
  assert.ok(body.includes(`[[f:${ids[0]}]]`));
  assert.ok(body.includes(`[[f:${ids[1]}]]`));
  assert.doesNotMatch(body, /\[F9\]|\[P7\]|\[\[p:undefined/);
  assert.match(body, /^## Where it stands/m);
});

test('parse refuses an empty or tag-free answer and takes out em dashes', () => {
  const ctx = { facts, entities };
  assert.equal(parseBrief('', ctx), null);
  assert.equal(parseBrief('   ', ctx), null);
  assert.doesNotMatch(parseBrief('They want one number — the CFO decides [F1].', ctx), /—/);
});

test('briefMarkers lists the facts and records a body points at', () => {
  const body = 'A [[p:p1]] and [[c:c1]] said so [[f:x]][[f:y]]. [[d:d1]] [[f:x]]';
  assert.deepEqual(briefMarkers(body), { facts: ['x', 'y'], people: ['p1'], companies: ['c1'], deals: ['d1'] });
});

test('stale brief: new, changed facts, a new writing style, or a failure an hour old; a fresh or just-failed one waits', () => {
  const specs = briefSpecs({ object: 'company', name: 'Harborline', facts });
  const now = Date.parse('2026-12-05T12:00:00Z');
  const row = (extra) => ({ key: WHERE_IT_STANDS, fact_hash: briefFactHash(specs[0].factIds), status: 'ok', refreshed_at: '2026-12-05T11:00:00Z', ...extra });
  assert.deepEqual(staleBriefs(specs, [row()], now), []);
  assert.deepEqual(staleBriefs(specs, [row({ fact_hash: 'old' })], now).map(s => s.key), [WHERE_IT_STANDS]);
  assert.deepEqual(staleBriefs(specs, [row({ status: 'failed', refreshed_at: '2026-12-05T11:30:00Z' })], now), []);
  assert.deepEqual(staleBriefs(specs, [row({ status: 'failed', refreshed_at: '2026-12-05T10:00:00Z' })], now).map(s => s.key), [WHERE_IT_STANDS]);
  assert.deepEqual(staleBriefs(specs, [], now).map(s => s.key), [WHERE_IT_STANDS]);
});

// Cause links and event dates (GET-1801).

test('the brief keeps only the cause links between its own facts', () => {
  const links = [{ from: 'f-b', to: 'f-a' }, { from: 'f-c', to: 'f-a' }, { from: 'f-b', to: 'f-a' }, { from: 'f-x', to: 'f-a' }];
  const [spec] = briefSpecs({ object: 'company', name: 'Harborline', facts, links });
  assert.deepEqual(spec.links, [{ from: 'f-b', to: 'f-a' }, { from: 'f-c', to: 'f-a' }]);
  assert.deepEqual(linksWithin(['a'], [{ from: 'a', to: 'a' }]), []);
});

test('no links hash as before; a new link makes the brief stale', () => {
  assert.equal(briefFactHash(['a', 'b'], []), briefFactHash(['a', 'b']));
  assert.notEqual(briefFactHash(['a', 'b'], [{ from: 'b', to: 'a' }]), briefFactHash(['a', 'b']));
  const plain = briefSpecs({ object: 'company', name: 'Harborline', facts });
  const linked = briefSpecs({ object: 'company', name: 'Harborline', facts, links: [{ from: 'f-b', to: 'f-a' }] });
  const rows = plain.map(s => ({ key: s.key, fact_hash: briefFactHash(s.factIds, s.links), status: 'ok', refreshed_at: '2026-12-05T11:00:00Z' }));
  assert.deepEqual(staleBriefs(plain, rows).map(s => s.key), []);
  assert.deepEqual(staleBriefs(linked, rows).map(s => s.key), [WHERE_IT_STANDS]);
});

test('the prompt lists the causes by tag and dates an event by when it happened', () => {
  const dated = facts.map(f => f.id === 'f-b' ? { ...f, created_at: '2026-11-21T10:00:00Z', metadata: { occurred_start: '2026-10-01', occurred_end: '2026-10-14' } } : f);
  const [spec] = briefSpecs({ object: 'company', name: 'Harborline', facts: dated, links: [{ from: 'f-b', to: 'f-a' }] });
  const p = buildBriefPrompt({ spec, subject: { object: 'company', name: 'Harborline' }, facts: dated, entities, today: '2026-12-05' });
  // f-b is the newest, so F1; f-a is F2.
  assert.match(p, /\[F1\] because of \[F2\]/);
  assert.match(p, /happened 2026-10-01 to 2026-10-14/);
  assert.match(p, /ONLY when it is listed under Causes/);
  const none = buildBriefPrompt({ spec: { ...spec, links: [] }, subject: { object: 'company', name: 'Harborline' }, facts, entities, today: '2026-12-05' });
  assert.match(none, /Causes the record states[^\n]*\n\(none\)/);
});

test('happenedOf reads only real dates', () => {
  assert.equal(happenedOf({ metadata: { occurred_start: '2026-03-01' } }), '2026-03-01');
  assert.equal(happenedOf({ metadata: { occurred_start: '2026-03-01', occurred_end: '2026-03-01' } }), '2026-03-01');
  assert.equal(happenedOf({ metadata: { occurred_start: 'March' } }), null);
  assert.equal(happenedOf({ metadata: {} }), null);
});

test('relationship changes the brief hash, triggers staleness, and adapts the brief prompt framing', () => {
  assert.notEqual(briefFactHash(['f-a'], [], 'prospect'), briefFactHash(['f-a'], [], 'network'));
  assert.notEqual(briefFactHash(['f-a'], [], 'client'), briefFactHash(['f-a'], [], 'investor'));

  const [netSpec] = briefSpecs({ object: 'person', name: 'Aron Gunarsson', facts, relationship: 'network' });
  assert.match(netSpec.question, /network/i);
  const netPrompt = buildBriefPrompt({ spec: netSpec, subject: { object: 'person', name: 'Aron Gunarsson' }, facts, entities, today: '2026-12-28', relationship: 'network' });
  assert.match(netPrompt, /NOT a sales prospect/i);

  const [invSpec] = briefSpecs({ object: 'company', name: 'Alpine Ridge Capital', facts, relationship: 'investor' });
  const invPrompt = buildBriefPrompt({ spec: invSpec, subject: { object: 'company', name: 'Alpine Ridge Capital' }, facts, entities, today: '2026-12-28', relationship: 'investor' });
  assert.match(invPrompt, /Investor/i);
  assert.match(invPrompt, /fundraising/i);

  const prospectRows = [{ key: WHERE_IT_STANDS, fact_hash: briefFactHash(netSpec.factIds, netSpec.links, 'prospect'), status: 'ok', refreshed_at: '2026-12-28T10:00:00Z' }];
  assert.deepEqual(staleBriefs([netSpec], prospectRows, Date.parse('2026-12-28T10:05:00Z'), 'network').map(s => s.key), [WHERE_IT_STANDS]);
});
