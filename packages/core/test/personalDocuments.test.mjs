// Personal documents (GET-1941): personal documents stay strictly private to their author
// (never leaked to other workspace members or admins, and excluded from shared account previews).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canReadDocument, filterReadableDocuments, getDocument, writeDocument } from '../dist/db/documents.js';

function fakeDocDb(initialDocs = []) {
  const tables = {
    documents: [...initialDocs],
    document_sources: [],
    document_links: [],
    document_chunks: [],
  };
  let seq = 1;
  function makeQuery(table) {
    const state = { filters: [], op: 'select', payload: null, lim: null };
    const exec = () => {
      let rows = tables[table] ?? [];
      for (const fn of state.filters) rows = rows.filter(fn);
      if (state.op === 'insert') {
        const items = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = items.map((x) => ({ id: x.id ?? `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`, ...x }));
        tables[table].push(...inserted);
        return { data: inserted, error: null, count: inserted.length };
      }
      if (state.op === 'update') {
        for (const r of rows) Object.assign(r, state.payload);
        return { data: rows, error: null, count: rows.length };
      }
      if (state.lim != null) rows = rows.slice(0, state.lim);
      return { data: rows, error: null, count: rows.length };
    };
    const q = {
      select: () => q,
      insert: (p) => { state.op = 'insert'; state.payload = p; return q; },
      update: (p) => { state.op = 'update'; state.payload = p; return q; },
      eq: (k, v) => { state.filters.push((r) => r[k] === v); return q; },
      neq: (k, v) => { state.filters.push((r) => r[k] !== v); return q; },
      in: (k, arr) => { state.filters.push((r) => arr.includes(r[k])); return q; },
      is: (k, v) => { state.filters.push((r) => (v === null ? r[k] == null : r[k] === v)); return q; },
      or: (expr) => {
        if (expr === 'visibility.is.null,visibility.eq.workspace') {
          state.filters.push((r) => r.visibility == null || r.visibility === 'workspace');
        }
        return q;
      },
      order: () => q,
      limit: (n) => { state.lim = n; return q; },
      maybeSingle: async () => { const r = exec(); return { data: r.data[0] ?? null, error: null }; },
      single: async () => { const r = exec(); return { data: r.data[0] ?? null, error: null }; },
      then: (res, rej) => Promise.resolve(exec()).then(res, rej),
    };
    return q;
  }
  return { tables, from: (t) => makeQuery(t) };
}

test('getDocument is fail-closed for personal documents and filters related/backlinks (GET-1941)', async () => {
  const ws = '11111111-1111-4111-8111-111111111111';
  const acc = '22222222-2222-4222-8222-222222222222';
  const db = fakeDocDb([
    { id: 'd-ws', workspace_id: ws, kind: 'brief', visibility: 'workspace', author_user_id: 'u1', subject_entity_id: acc, title: 'Workspace brief', status: 'live', sections: [], body_md: 'shared', version: 1, created_at: '2026-12-16T00:00:00Z', updated_at: '2026-12-16T00:00:00Z' },
    { id: 'd-p1', workspace_id: ws, kind: 'meeting_brief', visibility: 'personal', author_user_id: 'u1', subject_entity_id: acc, title: 'U1 private brief', status: 'live', sections: [], body_md: 'secret-u1', version: 1, created_at: '2026-12-16T00:00:00Z', updated_at: '2026-12-16T00:00:00Z' },
  ]);

  assert.equal(await getDocument(db, ws, 'd-p1'), null, 'omitted viewer cannot read personal doc');
  assert.equal(await getDocument(db, ws, 'd-p1', { viewerUserId: 'u2' }), null, 'other member cannot read personal doc');
  const own = await getDocument(db, ws, 'd-p1', { viewerUserId: 'u1' });
  assert.equal(own?.document.title, 'U1 private brief');

  const wsForU2 = await getDocument(db, ws, 'd-ws', { viewerUserId: 'u2' });
  assert.deepEqual(wsForU2?.related.map((d) => d.id), [], 'related omits other member personal doc');
  const wsForU1 = await getDocument(db, ws, 'd-ws', { viewerUserId: 'u1' });
  assert.deepEqual(wsForU1?.related.map((d) => d.id), ['d-p1'], 'author sees own related personal doc');
});

test('writeDocument with pageKey never crosses visibility or author boundaries (GET-1941)', async () => {
  const ws = '11111111-1111-4111-8111-111111111111';
  const db = fakeDocDb();

  await assert.rejects(
    () => writeDocument(db, ws, { kind: 'brief', title: 'No author', visibility: 'personal', pageKey: 'weekly-brief', sections: [{ label: 'Summary', body: 'x' }] }),
    /personal document requires authorUserId/,
  );

  const wsPage = await writeDocument(db, ws, {
    kind: 'report', title: 'Weekly brief', visibility: 'workspace', authorUserId: 'u1', pageKey: 'weekly-brief',
    sections: [{ label: 'Summary', body: 'workspace text' }],
  });
  const u1Personal = await writeDocument(db, ws, {
    kind: 'report', title: 'Weekly brief', visibility: 'personal', authorUserId: 'u1', pageKey: 'weekly-brief',
    sections: [{ label: 'Summary', body: 'u1 private text' }],
  });
  const u2Personal = await writeDocument(db, ws, {
    kind: 'report', title: 'Weekly brief', visibility: 'personal', authorUserId: 'u2', pageKey: 'weekly-brief',
    sections: [{ label: 'Summary', body: 'u2 private text' }],
  });

  assert.notEqual(u1Personal.id, wsPage.id, 'personal pageKey must not overwrite workspace page');
  assert.notEqual(u2Personal.id, u1Personal.id, 'u2 pageKey must not overwrite u1 personal page');
  assert.equal(db.tables.documents.find((d) => d.id === wsPage.id)?.body_md.includes('workspace text'), true);
});

test('canReadDocument allows workspace documents for everyone and restricts personal documents to author_user_id', () => {
  const workspaceDoc = { id: 'd1', visibility: 'workspace', author_user_id: 'u1' };
  const legacyDoc = { id: 'd2', author_user_id: 'u1' };
  const personalDoc = { id: 'd3', visibility: 'personal', author_user_id: 'u1' };
  const unownedPersonal = { id: 'd4', visibility: 'personal', author_user_id: null };

  assert.equal(canReadDocument(workspaceDoc, 'u2'), true);
  assert.equal(canReadDocument(workspaceDoc, null), true);
  assert.equal(canReadDocument(legacyDoc, 'u2'), true);

  assert.equal(canReadDocument(personalDoc, 'u1'), true);
  assert.equal(canReadDocument(personalDoc, 'u2'), false);
  assert.equal(canReadDocument(personalDoc, null), false);
  assert.equal(canReadDocument(unownedPersonal, 'u1'), false);
});

test('filterReadableDocuments filters by viewer and requested visibility mode', () => {
  const docs = [
    { id: 'w1', visibility: 'workspace', author_user_id: 'u1' },
    { id: 'p1', visibility: 'personal', author_user_id: 'u1' },
    { id: 'p2', visibility: 'personal', author_user_id: 'u2' },
  ];

  assert.deepEqual(filterReadableDocuments(docs, { viewerUserId: 'u1', visibility: 'all' }).map(d => d.id), ['w1', 'p1']);
  assert.deepEqual(filterReadableDocuments(docs, { viewerUserId: 'u1', visibility: 'personal' }).map(d => d.id), ['p1']);
  assert.deepEqual(filterReadableDocuments(docs, { viewerUserId: 'u1', visibility: 'workspace' }).map(d => d.id), ['w1']);
  assert.deepEqual(filterReadableDocuments(docs, { viewerUserId: 'u2', visibility: 'all' }).map(d => d.id), ['w1', 'p2']);
  assert.deepEqual(filterReadableDocuments(docs, { viewerUserId: null, visibility: 'all' }).map(d => d.id), ['w1']);
  assert.deepEqual(filterReadableDocuments(docs, { viewerUserId: null, visibility: 'personal' }).map(d => d.id), []);
});
