// Connecting a teammate's own WhatsApp (GET-1354): the account Unipile reports is bound only to the
// member whose signed state it carries, and never to a second member or workspace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectState, readConnectState, accountPhone, saveWhatsAppConnection, STATE_TTL_MS } from '../src/lib/whatsappConnect.mjs';
import { sourceScope } from '../src/providers/sourceScope.mjs';
import { scopeOf, getProvider, logoOf } from '../src/providers/catalogue.mjs';

const env = { ENCRYPTION_KEY: 'k'.repeat(64) };
const WS = '11111111-1111-4111-8111-111111111111';
const ME = '22222222-2222-4222-8222-222222222222';
const YOU = '33333333-3333-4333-8333-333333333333';

test('a state we issued reads back; a changed, expired or foreign one does not', () => {
  const now = 1_700_000_000_000;
  const s = connectState(WS, ME, { now, env });
  assert.deepEqual(readConnectState(s, { now, env }), { workspaceId: WS, userId: ME });
  assert.equal(readConnectState(s.replace(ME, YOU), { now, env }), null);
  assert.equal(readConnectState(s, { now: now + STATE_TTL_MS + 1, env }), null);
  assert.equal(readConnectState(s, { now, env: { ENCRYPTION_KEY: 'other' } }), null);
  assert.equal(readConnectState('myuser1234', { now, env }), null);
});

test('the account number is read as E.164', () => {
  assert.equal(accountPhone({ connection_params: { im: { phone_number: '33612345678' } } }), '+33612345678');
  assert.equal(accountPhone({}), null);
});

test('WhatsApp is a personal source on Team, with its own logo', () => {
  assert.equal(sourceScope('whatsapp'), 'personal');
  assert.equal(scopeOf('whatsapp'), 'personal');
  assert.equal(getProvider('whatsapp').auth, 'oauth2');
  assert.equal(logoOf('whatsapp'), '/provider-logos/whatsapp.svg');
});

function database(held = []) {
  const writes = [];
  const api = {
    writes,
    from(table) {
      const q = {
        _f: {},
        select() { return q; },
        eq(c, v) { q._f[c] = v; return q; },
        maybeSingle: async () => (table === 'workflow_providers' ? { data: { id: 'prov' } } : { data: null }),
        update(row) { writes.push(['update', row]); return { eq: async () => ({ error: null }) }; },
        insert(row) { writes.push(['insert', row]); return { select: () => ({ single: async () => ({ data: { id: 'new' }, error: null }) }) }; },
        then(resolve) { return resolve({ data: held, error: null }); },
      };
      return q;
    },
  };
  return api;
}

test('a new account is saved for the member, named by its number', async () => {
  const db = database();
  const r = await saveWhatsAppConnection(db, { workspaceId: WS, userId: ME, accountId: 'acc', details: { connection_params: { im: { phone_number: '33612345678' } } } });
  assert.deepEqual(r, { connectionId: 'new', reconnected: false, phone: '+33612345678' });
  const [, row] = db.writes[0];
  assert.equal(row.owner_user_id, ME);
  assert.equal(row.name, '+33612345678');
  assert.equal(row.encrypted_credentials.unipile_account_id, 'acc');
});

test('an account someone else holds is refused; the same member reconnecting updates their row', async () => {
  await assert.rejects(saveWhatsAppConnection(database([{ id: 'c', workspace_id: WS, owner_user_id: YOU, encrypted_credentials: {} }]),
    { workspaceId: WS, userId: ME, accountId: 'acc' }), /whatsapp_account_in_use/);
  const db = database([{ id: 'c', workspace_id: WS, owner_user_id: ME, encrypted_credentials: { connected_at: '2026-11-01T00:00:00.000Z', webhook_id: 'wh' } }]);
  const r = await saveWhatsAppConnection(db, { workspaceId: WS, userId: ME, accountId: 'acc' });
  assert.equal(r.reconnected, true);
  const [kind, row] = db.writes[0];
  assert.equal(kind, 'update');
  assert.equal(row.encrypted_credentials.connected_at, '2026-11-01T00:00:00.000Z');
  assert.equal(row.encrypted_credentials.webhook_id, 'wh');
});
