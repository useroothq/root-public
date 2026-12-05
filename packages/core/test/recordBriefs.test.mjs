// Written briefs (GET-1800): what briefs a record gets, what the writer is shown, and how its
// answer becomes a body whose markers point only at facts and records it was given.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/recordBriefs.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  briefSpecs, briefKey, briefFactHash, buildBriefPrompt, parseBrief, briefMarkers, staleBriefs,
  linksWithin, happenedOf, WHERE_IT_STANDS,
} from '../dist/db/recordBriefs.js';

const fact = (id, content, extra = {}) => ({ id, content, category: 'pain', intel: true, created_at: '2026-11-20T10:00:00Z', metadata: {}, ...extra });
const facts = [
  fact('f-a', 'Infosec has to clear any tool that touches customer email', { category: 'blocker' }),
  fact('f-b', 'Security questionnaire usually takes two weeks', { category: 'timeline' }),
  fact('f-c', 'Per-seat price is hard to justify next to Gong', { category: 'objection' }),
  fact('f-d', 'Wants one forecast number the CFO trusts', { category: 'goal' }),
];
const topics = [
  { label: 'Security Review', kind: 'blocker', summary: 'Infosec must clear it first.', facts: [['f-a'], ['f-b']] },
  { label: 'Price Versus Gong', kind: 'objection', summary: '', facts: [['f-c']] },
  { label: 'Background', kind: 'general', summary: '', facts: [['f-d']] },
];
const entities = [
  { id: '11111111-1111-1111-1111-111111111111', kind: 'person', name: 'Dana Whitfield', detail: 'VP Revenue Operations' },
  { id: '22222222-2222-2222-2222-222222222222', kind: 'company', name: 'Harborline', detail: 'harborline.example' },
  { id: '33333333-3333-3333-3333-333333333333', kind: 'deal', name: 'Platform', detail: 'Evaluation' },
];

test('a record gets Where it stands first, then one brief per topic, Background left out', () => {
  const specs = briefSpecs({ object: 'company', name: 'Harborline', facts, topics });
  assert.deepEqual(specs.map(s => s.key), [WHERE_IT_STANDS, 'security-review', 'price-versus-gong']);
  assert.equal(specs[0].title, 'Where it stands');
  assert.match(specs[0].question, /current state/i);
  assert.deepEqual(specs[0].factIds.sort(), ['f-a', 'f-b', 'f-c', 'f-d']);
  assert.deepEqual(specs[1].factIds, ['f-a', 'f-b']);
  assert.match(specs[1].question, /Security Review/);
  assert.match(specs[1].question, /Harborline/);
});

test('a record with no topics yet gets Where it stands alone; one with no facts gets nothing', () => {
  assert.deepEqual(briefSpecs({ object: 'person', name: 'Dana', facts: facts.slice(0, 2), topics: null }).map(s => s.key), [WHERE_IT_STANDS]);
  assert.deepEqual(briefSpecs({ object: 'person', name: 'Dana', facts: [], topics: null }), []);
});

test('a person is asked about themselves, not an account', () => {
  const [spec] = briefSpecs({ object: 'person', name: 'Dana Whitfield', facts, topics: null });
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
  const [spec] = briefSpecs({ object: 'company', name: 'Harborline', facts, topics });
  const p = buildBriefPrompt({ spec, subject: { object: 'company', name: 'Harborline' }, facts, entities, today: '2026-12-05' });
  assert.match(p, /\[F1\]/);
  assert.match(p, /\[P1\] Dana Whitfield/);
  assert.match(p, /\[C1\] Harborline/);
  assert.match(p, /\[D1\] Platform/);
  assert.doesNotMatch(p, /f-a|1111-1111/);
});

test('parse turns tags into markers with real ids and drops the ones it was never given', () => {
  const [spec] = briefSpecs({ object: 'company', name: 'Harborline', facts, topics });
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

test('stale briefs: new, changed facts, or a failure an hour old; a fresh or just-failed one waits', () => {
  const specs = briefSpecs({ object: 'company', name: 'Harborline', facts, topics });
  const now = Date.parse('2026-12-05T12:00:00Z');
  const rows = [
    { key: WHERE_IT_STANDS, fact_hash: briefFactHash(specs[0].factIds), status: 'ok', refreshed_at: '2026-12-05T11:00:00Z' },
    { key: 'security-review', fact_hash: 'old', status: 'ok', refreshed_at: '2026-12-01T00:00:00Z' },
    { key: 'price-versus-gong', fact_hash: briefFactHash(specs[2].factIds), status: 'failed', refreshed_at: '2026-12-05T11:30:00Z' },
  ];
  assert.deepEqual(staleBriefs(specs, rows, now).map(s => s.key), ['security-review']);
  rows[2].refreshed_at = '2026-12-05T10:00:00Z';
  assert.deepEqual(staleBriefs(specs, rows, now).map(s => s.key), ['security-review', 'price-versus-gong']);
  assert.deepEqual(staleBriefs(specs, [], now).map(s => s.key), specs.map(s => s.key));
});

// Cause links and event dates (GET-1801).

test('each brief keeps only the cause links between its own facts', () => {
  const links = [{ from: 'f-b', to: 'f-a' }, { from: 'f-c', to: 'f-a' }, { from: 'f-b', to: 'f-a' }, { from: 'f-x', to: 'f-a' }];
  const specs = briefSpecs({ object: 'company', name: 'Harborline', facts, topics, links });
  assert.deepEqual(specs[0].links, [{ from: 'f-b', to: 'f-a' }, { from: 'f-c', to: 'f-a' }]);
  assert.deepEqual(specs[1].links, [{ from: 'f-b', to: 'f-a' }]);
  assert.deepEqual(specs[2].links, []);
  assert.deepEqual(linksWithin(['a'], [{ from: 'a', to: 'a' }]), []);
});

test('no links hash as before; a new link makes the brief stale', () => {
  assert.equal(briefFactHash(['a', 'b'], []), briefFactHash(['a', 'b']));
  assert.notEqual(briefFactHash(['a', 'b'], [{ from: 'b', to: 'a' }]), briefFactHash(['a', 'b']));
  const plain = briefSpecs({ object: 'company', name: 'Harborline', facts, topics });
  const linked = briefSpecs({ object: 'company', name: 'Harborline', facts, topics, links: [{ from: 'f-b', to: 'f-a' }] });
  const rows = plain.map(s => ({ key: s.key, fact_hash: briefFactHash(s.factIds, s.links), status: 'ok', refreshed_at: '2026-12-05T11:00:00Z' }));
  assert.deepEqual(staleBriefs(plain, rows).map(s => s.key), []);
  assert.deepEqual(staleBriefs(linked, rows).map(s => s.key), [WHERE_IT_STANDS, 'security-review']);
});

test('the prompt lists the causes by tag and dates an event by when it happened', () => {
  const dated = facts.map(f => f.id === 'f-b' ? { ...f, created_at: '2026-11-21T10:00:00Z', metadata: { occurred_start: '2026-10-01', occurred_end: '2026-10-14' } } : f);
  const [spec] = briefSpecs({ object: 'company', name: 'Harborline', facts: dated, topics, links: [{ from: 'f-b', to: 'f-a' }] });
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
