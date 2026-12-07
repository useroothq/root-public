// Company logos by domain (GET-1814): the map every company avatar in the app reads.
//
// Run: cd apps/api && node --test tests/companyLogos.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspaceLogosByDomain, logosForAccounts } from '../src/lib/listRows.mjs';

/** A fake that answers each table with its rows, honouring eq/in/is on the columns asked. */
function fakeDb(tables) {
  return {
    from(table) {
      let rows = [...(tables[table] ?? [])];
      const q = {
        select: () => q,
        eq: (col, v) => { rows = rows.filter(r => r[col] === v); return q; },
        is: (col, v) => { rows = rows.filter(r => (r[col] ?? null) === v); return q; },
        in: (col, vs) => { rows = rows.filter(r => vs.includes(r[col])); return q; },
        order: () => q,
        limit: () => q,
        then: (ok, bad) => Promise.resolve({ data: rows, error: null }).then(ok, bad),
      };
      return q;
    },
  };
}

const WS = 'ws-1';
const claim = (entity_id, value, extra = {}) => ({ workspace_id: WS, entity_id, property: 'logo_url', value, confidence: 0.9, invalid_at: null, ...extra });
const domain = (entity_id, value) => ({ workspace_id: WS, entity_id, kind: 'domain', status: 'active', value });

test('each company with an https logo is keyed by its domain', async () => {
  const db = fakeDb({
    claims: [
      claim('co-1', 'https://cdn.harborline.example/logo.png'),
      claim('co-2', { value: 'https://cdn.fernpoint.example/mark.svg' }),
      claim('co-3', 'http://insecure.example/logo.png'),
      claim('co-4', 'https://old.example/logo.png', { invalid_at: '2026-01-01' }),
    ],
    entity_identifiers: [domain('co-1', 'harborline.example'), domain('co-2', 'www.fernpoint.example'), domain('co-3', 'insecure.example'), domain('co-4', 'old.example')],
  });
  assert.deepEqual(await workspaceLogosByDomain(db, WS), {
    'harborline.example': 'https://cdn.harborline.example/logo.png',
    'fernpoint.example': 'https://cdn.fernpoint.example/mark.svg',
  });
});

test('a company the viewer may not see gives no logo', async () => {
  const db = fakeDb({ claims: [claim('co-1', 'https://cdn.harborline.example/logo.png')], entity_identifiers: [domain('co-1', 'harborline.example')] });
  assert.deepEqual(await workspaceLogosByDomain(db, WS, { hidden: new Set(['co-1']) }), {});
});

test('the list rows read the same logo per company id', async () => {
  const db = fakeDb({ claims: [claim('co-1', 'https://cdn.harborline.example/logo.png'), claim('co-2', 'not a link')] });
  const logos = await logosForAccounts(db, WS, ['co-1', 'co-2', 'co-3']);
  assert.equal(logos.get('co-1'), 'https://cdn.harborline.example/logo.png');
  assert.equal(logos.has('co-2'), false);
  assert.equal(logos.has('co-3'), false);
});
