// A small invented workspace for tests that drive the real /v2 API end to end over the in-process
// fake PostgREST (fakeRestTables.mjs): the OpenAPI response-shape check (openapiDrift.test.mjs) and
// the SDK end-to-end tests (packages/sdk/test/fake-api.mjs, packages/sdk-python). Harborline,
// Fernpoint and friends on `.example` domains; nothing here is a real company or person.
import crypto from 'node:crypto';

export const WS = '11111111-1111-4111-8111-111111111111';
export const TEAM = '22222222-2222-4222-8222-222222222222';
export const MEMBER = '55555555-5555-4555-8555-555555555555';
export const SELF = '30000000-0000-4000-8000-000000000030';
export const PERSON = 'b0000000-0000-4000-8000-00000000000b';
export const DEAL = 'd0000000-0000-4000-8000-00000000000d';
export const NAMES = ['Harborline', 'Fernpoint', 'Lumen Freight', 'Ørsted Café ☕', 'Quayside', 'Tidewater', 'Kestrel'];
/** Account ids, one per name. The first is Harborline. */
export const ACCOUNTS = NAMES.map((_, i) => `a0000000-0000-4000-8000-00000000000${i}`);
export const domainOf = (name) => `${name.toLowerCase().replace(/[^a-z]/g, '')}.example`;
/** Raw API keys, by role. `revoked` and `expired` must fail; `readonly` may not write. */
export const KEYS = {
  admin: 'pk_e2e_admin',
  member: 'pk_e2e_member',
  readonly: 'pk_e2e_readonly',
  revoked: 'pk_e2e_revoked',
  expired: 'pk_e2e_expired',
  ratelimit: 'pk_e2e_ratelimit',
};

const sha = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();

/** Reset the fake database's tables to this world. */
export function seedV2World(db) {
  const key = (name, over) => ({
    id: `key-${name}`, workspace_id: WS, owner_user_id: null, scope: 'admin', capability: 'read_write',
    expires_at: null, revoked_at: null, key_hash: sha(KEYS[name]), ...over,
  });
  db.tables = {
    workspaces: [{ id: WS, team_id: TEAM, name: 'Harborline Demo', open_account_visibility: true }],
    teams: [{ id: TEAM }],
    users: [{ id: MEMBER, supabase_user_id: MEMBER, email: 'mira@harborline.example', team_id: TEAM, team: { id: TEAM } }],
    workspace_members: [{ workspace_id: WS, user_id: MEMBER, role: 'member' }],
    api_keys: [
      key('admin'), key('ratelimit'),
      key('member', { owner_user_id: MEMBER, scope: 'member' }),
      key('readonly', { capability: 'read_only' }),
      key('revoked', { revoked_at: ago(1) }),
      key('expired', { expires_at: ago(1) }),
    ],
    entities: [
      ...ACCOUNTS.map((id, i) => ({ id, workspace_id: WS, type: 'company', kind: 'company', status: 'active', name: NAMES[i] })),
      { id: PERSON, workspace_id: WS, type: 'person', kind: 'person', status: 'active', name: 'Rowan Vale' },
      { id: DEAL, workspace_id: WS, type: 'deal', kind: 'deal', status: 'active', name: 'Harborline pilot' },
      { id: SELF, workspace_id: WS, type: 'workspace', kind: 'workspace', status: 'active', name: 'Us' },
    ],
    entity_identifiers: [
      ...ACCOUNTS.map((id, i) => ({ id: `ei-${i}`, workspace_id: WS, entity_id: id, kind: 'domain', type: 'domain', value: domainOf(NAMES[i]), normalized_value: domainOf(NAMES[i]), status: 'active' })),
      { id: 'ei-p', workspace_id: WS, entity_id: PERSON, kind: 'email', type: 'email', value: 'rowan@harborline.example', normalized_value: 'rowan@harborline.example', status: 'active' },
    ],
    companies: ACCOUNTS.map((id, i) => ({ id, workspace_id: WS, name: NAMES[i], domain: domainOf(NAMES[i]) })),
    contacts: [{ id: PERSON, workspace_id: WS, first_name: 'Rowan', last_name: 'Vale', email: 'rowan@harborline.example', company_id: ACCOUNTS[0], company: 'Harborline', pipeline_stage: 'interested', last_activity_at: ago(2) }],
    claims: [],
    observations: [],
    relationships: [
      { id: 'r1', workspace_id: WS, from_entity_id: PERSON, to_entity_id: ACCOUNTS[0], type: 'works_at', valid_to: null },
      { id: 'r2', workspace_id: WS, from_entity_id: DEAL, to_entity_id: ACCOUNTS[0], type: 'belongs_to', valid_to: null },
    ],
    entity_list_rows: [
      ...ACCOUNTS.map((id, i) => ({
        entity_id: id, workspace_id: WS, kind: 'account', name: NAMES[i], domain: domainOf(NAMES[i]), last_activity_at: ago(i + 1),
      })),
      { entity_id: PERSON, workspace_id: WS, kind: 'person', name: 'Rowan Vale', email: 'rowan@harborline.example', company_id: ACCOUNTS[0], company_name: 'Harborline', last_activity_at: ago(2) },
      { entity_id: DEAL, workspace_id: WS, kind: 'deal', name: 'Harborline pilot', company_id: ACCOUNTS[0], company_name: 'Harborline', stage: 'Discovery', status: 'open', pipeline_value: 12000, last_activity_at: ago(2) },
    ],
  };
  // POST /v2/sql: the database function, as the warehouse answers a tiny query.
  db.rpc.run_readonly_sql = ({ query, row_limit }) => {
    if (/slow_view/i.test(query)) return { error: { sqlstate: '57014', message: 'canceling statement due to statement timeout' } };
    const rows = NAMES.slice(0, Math.min(row_limit, NAMES.length)).map((n, i) => [ACCOUNTS[i], n]);
    return { columns: ['entity_id', 'name'], rows, truncated: row_limit < NAMES.length };
  };
}
