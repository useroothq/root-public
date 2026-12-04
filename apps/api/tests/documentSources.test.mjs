// A document's evidence must not depend on which runner wrote it (GET-197).
//
// Every agent document in production had been filed with `sources: []`: the snapshot read
// `call.sources`, which only the streaming runner attaches. The non-streaming runner (routines,
// Slack) and the open-model harness wrote documents whose [ct7k2] markers opened nothing.
//
// Run: node --test apps/api/tests/documentSources.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { turnSources, extractSources, groundDocuments } from '../src/lib/playgroundAgent.mjs';

const ACCOUNT = 'aaaaaaaa-0000-4000-8000-000000000001';
const DOC = 'dddddddd-0000-4000-8000-000000000002';

const accountRead = {
  entity_id: ACCOUNT,
  name: 'Quillstead',
  type: 'company',
  claims: { name: { value: 'Quillstead' } },
  key_activity: [{ what: 'Meeting', detail: 'Pricing review with Odile', when: '2026-09-01T10:00:00Z', source: 'fireflies', source_ref: 'source://fireflies/01TEST7' }],
};

test('a runner that attaches no sources still snapshots them from the outputs', () => {
  const calls = [{ name: 'get_account', input: {}, output: accountRead, status: 'ok' }];   // no `sources`
  const refs = turnSources(calls).map(s => s.ref);
  assert.ok(refs.includes('source://fireflies/01TEST7'));
  assert.ok(refs.includes(`root://account/${ACCOUNT}`));
});

test('attached sources are used as-is, deduped by ref across calls, and errors are skipped', () => {
  const src = { system: 'Fireflies', detail: 'Pricing review', ref: 'source://fireflies/01TEST7' };
  const calls = [
    { name: 'get_account', output: accountRead, status: 'ok', sources: [src] },
    { name: 'search', output: {}, status: 'ok', sources: [src] },
    { name: 'get_account', output: { error: 'no_access' }, status: 'error' },
  ];
  assert.deepEqual(turnSources(calls), [src]);
});

test('a document the agent listed or found is citable, at the section a search hit named', () => {
  const listed = extractSources('list_documents', {
    documents: [{ document_id: DOC, source_ref: `root://doc/${DOC}`, kind: 'report', title: 'Market read — last 30 days', written: '2026-09-12T23:24:09Z' }],
  });
  assert.equal(listed[0].ref, `root://doc/${DOC}`);
  assert.equal(listed[0].system, 'Docs');

  const found = extractSources('search', {
    results: [],
    document_hits: [{ document_id: DOC, section: 2, source_ref: `root://doc/${DOC}#s2`, kind: 'report', title: 'Market read', heading: 'Pricing', passage: 'Three buyers called the price steep.' }],
  });
  assert.equal(found[0].ref, `root://doc/${DOC}#s2`);
  assert.match(found[0].detail, /Market read — Pricing/);
});

test("reading a document hands back what IT cited, so a repeated finding cites the call", () => {
  const out = extractSources('read_document', {
    document_id: DOC, source_ref: `root://doc/${DOC}`, source: 'docs', title: 'Market read', content: '…',
    evidence: [{ source_ref: 'source://fireflies/01TEST7', system: 'fireflies', detail: 'Pricing review', quote: 'the price is steep', speaker: 'Odile' }],
  });
  const refs = out.map(s => s.ref);
  assert.ok(refs.includes(`root://doc/${DOC}`));
  assert.ok(refs.includes('source://fireflies/01TEST7'));
});

// ── GET-428: a document we wrote cites what it was written FROM ──────────────
//
// Observed on a real thread: a call summary came back from search ranked above the call and
// was cited as "Docs", which opened "We have the pointer to this source but not its contents".

const CALL = 'source://fireflies/01ZZTESTCALL0000000000000A';
const EMAIL = 'source://gmail/18c0ffee';
const raw = (ref, extra = {}) => ({ ref, system: 'Fireflies', detail: 'Harborline x Root', occurred_at: '2026-09-17T15:00:00Z', cited: false, ...extra });

test('a call summary found by search is cited as the CALL, not as our summary', () => {
  const grounded = groundDocuments({
    results: [],
    document_hits: [{ document_id: DOC, section: 4, source_ref: `root://doc/${DOC}#s4`, title: 'Business review — Harborline x Root', heading: 'Expansion', passage: 'He raised a managed service model.' }],
  }, new Map([[DOC, [raw(CALL)]]]));
  assert.equal(grounded.document_hits[0].source_ref, CALL);
  assert.equal(grounded.document_hits[0].document_id, DOC);     // still openable as the document

  const cited = extractSources('search', grounded);
  assert.deepEqual(cited.map(s => s.ref), [CALL]);
  assert.equal(cited[0].system, 'Fireflies');
  assert.equal(cited[0].when, '2026-09-17T15:00:00Z');           // dated when it was said, not when we wrote it up
  assert.equal(cited[0].quote, undefined);                       // our passage is not a line anyone spoke
});

test('a brief with several sources cites them, and its own token is withheld from the model', () => {
  const grounded = groundDocuments({
    documents: [{ document_id: DOC, source_ref: `root://doc/${DOC}`, title: 'Brief — Theo Bramwell' }],
  }, new Map([[DOC, [raw(CALL, { cited: true, quote: 'this needs to work', speaker: 'Theo' }), raw(EMAIL, { system: 'Gmail' })]]]));
  assert.equal(grounded.documents[0].source_ref, undefined);
  assert.equal(grounded.documents[0].evidence.length, 2);

  const cited = extractSources('get_account', grounded);
  assert.deepEqual(cited.map(s => s.ref).sort(), [CALL, EMAIL].sort());
  assert.ok(!cited.some(s => s.system === 'Docs'));
  assert.equal(cited.find(s => s.ref === CALL).quote, 'this needs to work');
});

test('a report with nothing under it is still cited as itself', () => {
  const out = { documents: [{ document_id: DOC, source_ref: `root://doc/${DOC}`, title: 'Market read' }] };
  const grounded = groundDocuments(out, new Map());
  assert.deepEqual(grounded, out);
  assert.equal(extractSources('list_documents', grounded)[0].ref, `root://doc/${DOC}`);
});

test('reading a call summary cites the call it summarises', () => {
  const grounded = groundDocuments({
    document_id: DOC, source_ref: `root://doc/${DOC}`, source: 'docs', title: 'Call summary — Theo and Lena Quist', content: '…', evidence: [],
  }, new Map([[DOC, [raw(CALL)]]]));
  const cited = extractSources('read_document', grounded);
  assert.deepEqual(cited.map(s => s.ref), [CALL]);
  assert.equal(cited[0].system, 'Fireflies');
});
