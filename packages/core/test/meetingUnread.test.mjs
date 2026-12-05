// A call whose read failed stays unread (GET-1267). Invented world only.
//
// Run: node --test packages/core/test/meetingUnread.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markMeetingUnread, readRefsFrom } from '../dist/index.js';

const REF = 'source://wispr/call-1';
function fakeDb(seed) {
  const t = { claims: [...seed.claims], observations: [...seed.observations] };
  const path = (row, col) => col.split(/->>?/).reduce((o, k) => o?.[k], row);
  return {
    t,
    from(table) {
      const f = [];
      let op = 'select', patch = null;
      const q = {
        select() { return q; }, eq(c, v) { f.push((r) => path(r, c) === v); return q; },
        gte(c, v) { f.push((r) => path(r, c) >= v); return q; }, lt(c, v) { f.push((r) => path(r, c) < v); return q; },
        like(c, v) { const re = new RegExp(`^${String(v).split('%').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`); f.push((r) => re.test(String(path(r, c) ?? ''))); return q; },
        is(c, v) { f.push((r) => (path(r, c) ?? null) === v); return q; }, limit() { return q; },
        update(p) { op = 'update'; patch = p; return q; }, delete() { op = 'delete'; return q; },
        then(res, rej) {
          const rows = t[table].filter((r) => f.every((fn) => fn(r)));
          if (op === 'update') rows.forEach((r) => Object.assign(r, patch));
          if (op === 'delete') t[table] = t[table].filter((r) => !rows.includes(r));
          return Promise.resolve({ data: op === 'select' ? rows : null, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}
const doc = (id, type = 'meeting_notes', extra = {}) => ({ id, workspace_id: 'ws', property: `note.${id}`, invalid_at: null,
  value: { content: 'notes', metadata: { source_ref: REF, doc_type: type, ...extra } } });
const stamp = { id: 's1', workspace_id: 'ws', property: 'noema.read', external_id: `read_${REF}` };

test('a failed read: its notes wait for a read, and a stamp backed only by them goes', async () => {
  const db = fakeDb({ claims: [doc('d1'), doc('d2', 'transcript')], observations: [stamp] });
  const r = await markMeetingUnread(db, 'ws', REF);
  assert.equal(r.flagged, 2);
  assert.equal(r.unstamped, true);
  assert.ok(db.t.claims.every((c) => c.value.metadata.filed_unread === true));
  assert.equal(db.t.observations.length, 0);
  // And the backfill's view agrees: nothing reads it as read any more.
  const claims = db.t.claims.map((c) => ({ ref: REF, filed: c.value.metadata.filed_unread, doc: c.value.metadata.doc_type }));
  assert.equal(readRefsFrom({ stamps: [], claims, done: [] }).has(REF), false);
});

test('a call that was really read (it has facts) keeps its stamp', async () => {
  const fact = { id: 'f1', workspace_id: 'ws', property: 'note.f1', invalid_at: null, value: { content: 'a fact', metadata: { source_ref: REF } } };
  const db = fakeDb({ claims: [doc('d1'), fact], observations: [stamp] });
  const r = await markMeetingUnread(db, 'ws', REF);
  assert.equal(r.unstamped, false);
  assert.equal(db.t.observations.length, 1);
});

test('other workspaces and other calls are untouched', async () => {
  const other = { ...doc('d9'), workspace_id: 'ws2' };
  const elsewhere = { ...doc('d8'), value: { content: 'x', metadata: { source_ref: 'source://wispr/other', doc_type: 'meeting_notes' } } };
  const db = fakeDb({ claims: [doc('d1'), other, elsewhere], observations: [stamp, { ...stamp, id: 's2', workspace_id: 'ws2' }] });
  await markMeetingUnread(db, 'ws', REF);
  assert.equal(other.value.metadata.filed_unread, undefined);
  assert.equal(elsewhere.value.metadata.filed_unread, undefined);
  assert.equal(db.t.observations.filter((o) => o.workspace_id === 'ws2').length, 1);
});
