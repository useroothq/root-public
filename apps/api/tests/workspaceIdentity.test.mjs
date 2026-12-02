// GET-1675: the agent sets the company website at the start of onboarding in a chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWebsite, setWorkspaceIdentity } from '../src/lib/workspaceIdentity.mjs';

test('a website as typed becomes one clean URL; anything else is refused', () => {
  assert.equal(normalizeWebsite('harborline.example'), 'https://harborline.example');
  assert.equal(normalizeWebsite(' https://WWW.Harborline.example/ '), 'https://www.harborline.example');
  assert.equal(normalizeWebsite('http://fernpoint.example/en/'), 'http://fernpoint.example/en');
  for (const bad of ['', null, 'harborline', 'two words.example', 'ftp://x.example', 'mailto:a@b.example']) {
    assert.equal(normalizeWebsite(bad), null, String(bad));
  }
});

function fakeDb(row = { website: null }) {
  const writes = [];
  return {
    writes,
    from(table) {
      const q = {
        select: () => q, eq: () => q,
        maybeSingle: async () => ({ data: row }),
        update: (u) => { writes.push({ table, u }); return { eq: async () => ({ error: null }) }; },
        insert: async () => ({ error: null }),
      };
      return q;
    },
  };
}

test('only what was sent is written', async () => {
  const db = fakeDb();
  assert.deepEqual(await setWorkspaceIdentity(db, 'ws1', {}), {});
  assert.equal(db.writes.length, 0);
  const out = await setWorkspaceIdentity(db, 'ws1', { name: '  Harborline  ' });
  assert.deepEqual(out, { name: 'Harborline' });
  assert.deepEqual(db.writes[0], { table: 'workspaces', u: { name: 'Harborline' } });
});
