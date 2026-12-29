// A first look at a new person (GET-1322): headers and calendar in, an About you draft out; an
// existing page is never rewritten.
//
// Run: node --test apps/worker/tests/firstLook.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstLook } from '../src/workers/firstLook.mjs';

function db({ page = null, conns = [] } = {}) {
  const inserts = [];
  const from = (t) => {
    const c = {
      maybeSingle: async () => ({ data: null }), select: () => c, eq: () => c, in: () => c, contains: () => c, order: () => c,
      limit: async () => ({ data: t === 'workspace_context_files' ? (page ? [page] : []) : t === 'users' ? [{ name: 'Ada Brook', email: 'ada@fernpoint.example' }] : [], error: null }),
      then: (r) => r({ data: t === 'workflow_provider_connections' ? conns : [], error: null }),
      insert: (v) => { inserts.push([t, v]); return { select: () => ({ single: async () => ({ data: { id: 'f1', ...v }, error: null }) }) }; },
    };
    return c;
  };
  return { from, inserts };
}

const CONNS = [
  { id: 'g', owner_user_id: 'u', account_email: 'ada@fernpoint.example', workflow_providers: { name: 'gmail_oauth' } },
  { id: 'c', owner_user_id: 'u', workflow_providers: { name: 'google_calendar' } },
];

test('an existing About you page comes back as it is', async () => {
  const r = await firstLook(db({ page: { id: 'p', body: '# Ada Brook\n\nAlready known.' } }), 'w', 'u', { deps: { write: async () => { throw new Error('no write'); } } });
  assert.deepEqual(r, { body: '# Ada Brook\n\nAlready known.', existing: true });
});

test('headers and calendar become a draft About you page, private to the person', async () => {
  const d = db({ conns: CONNS });
  let asked;
  const r = await firstLook(d, 'w', 'u', { now: Date.parse('2026-11-13T12:00:00Z'), deps: {
    mailHeaders: async () => [{ from: 'Ada Brook <ada@fernpoint.example>', to: 'Kai <kai@harborline.example>', subject: 'Pilot', date: '2026-11-10' }],
    calendarEvents: async () => [],
    write: async (system, user) => { asked = user; return '# Ada Brook\n\nWorks with Kai.'; },
  } });
  assert.equal(r.body, '# Ada Brook\n\nWorks with Kai.');
  assert.match(asked, /kai@harborline\.example/);
  const [, file] = d.inserts.find(([t]) => t === 'workspace_context_files');
  assert.deepEqual(file.shared_user_ids, ['u']);
  assert.equal(file.visibility, 'people');
  assert.match(file.body, /first look from your email headers/);
});

test('nobody to write about: nothing written', async () => {
  const d = db({ conns: CONNS });
  const r = await firstLook(d, 'w', 'u', { deps: { mailHeaders: async () => [], calendarEvents: async () => [], write: async () => { throw new Error('no'); } } });
  assert.deepEqual(r, { body: null, empty: true });
  assert.equal(d.inserts.length, 0);
});
