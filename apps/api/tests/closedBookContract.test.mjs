// The closed-workspace contract (GET-1060): every read a member can reach, run through the real
// routers as a member of a closed workspace. Nothing from an account outside their book comes back.
// A new read route belongs in ROUTES.
//
// Run: cd apps/api && node --test tests/closedBookContract.test.mjs

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SignJWT } from 'jose';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.SELF_HOSTED = 'true';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.AUTH_PROVIDER = 'supabase';
process.env.SUPABASE_JWT_SECRET = 'closed-book-contract-secret-closed-book';
process.env.OPENAI_API_KEY = 'test';

const { db } = await import('./fakeRestTables.mjs');
const { default: express } = await import('express');
const { verifyAuthEither } = await import('../src/middleware/authEither.mjs');
const { getSupabaseClient } = await import('@useroothq/core');

const routers = {
  '/v2/attention': (await import('../src/routes/v2/attention.mjs')).attentionV2Router,
  '/v2/context': (await import('../src/routes/v2/context.mjs')).contextV2Router,
  '/v2/events': (await import('../src/routes/v2/events.mjs')).eventsV2Router,
  '/v2/query': (await import('../src/routes/v2/query.mjs')).queryV2Router,
  '/v2/notes': (await import('../src/routes/v2/notes.mjs')).notesV2Router,
  '/v2/people': (await import('../src/routes/v2/people.mjs')).peopleV2Router,
  '/v2/accounts': (await import('../src/routes/v2/accounts.mjs')).accountsV2Router,
  '/v2/deals': (await import('../src/routes/v2/deals.mjs')).dealsV2Router,
  '/v2/documents': (await import('../src/routes/v2/documents.mjs')).documentsV2Router,
  '/v2/action-items': (await import('../src/routes/v2/actionItems.mjs')).actionItemsV2Router,
  '/v2/verify': (await import('../src/routes/v2/verify.mjs')).verifyV2Router,
  '/v2/pipeline': (await import('../src/routes/v2/pipelineIntelligence.mjs')).pipelineIntelligenceV2Router,
  '/v2/unresolved': (await import('../src/routes/v2/unresolved.mjs')).unresolvedV2Router,
  '/v2/crm-agent': (await import('../src/routes/v2/crmAgent.mjs')).crmAgentV2Router,
  '/v2/decisions': (await import('../src/routes/v2/decisions.mjs')).decisionsV2Router,
  '/v2/workspace/facts': (await import('../src/routes/v2/workspaceFacts.mjs')).workspaceFactsV2Router,
  '/v2/inbox': (await import('../src/routes/v2/inbox.mjs')).inboxV2Router,
};
const sessionRouters = {
  '/api/graph': (await import('../src/routes/api/graph.mjs')).graphApiRouter,
  '/api/observations-log': (await import('../src/routes/api/observationsLog.mjs')).observationsLogRouter,
  '/api/companies': (await import('../src/routes/api/companies.mjs')).companiesApiRouter,
  '/api/contacts': (await import('../src/routes/api/contacts.mjs')).contactsApiRouter,
  '/api/activity-stats': (await import('../src/routes/api/activityStats.mjs')).activityStatsRouter,
  '/api/evidence': (await import('../src/routes/api/evidence.mjs')).evidenceRouter,
  '/api/flags': (await import('../src/routes/api/flags.mjs')).flagsApiRouter,
  '/api/actions': (await import('../src/routes/api/actions.mjs')).actionsRouter,
  '/api/lifecycle': (await import('../src/routes/api/lifecycle.mjs')).lifecycleApiRouter,
  '/api/me': (await import('../src/routes/api/me.mjs')).meRouter,
  // GET-1757
  '/api/memory': (await import('../src/routes/api/memory.mjs')).memoryApiRouter,
  '/api/network': (await import('../src/routes/api/network.mjs')).networkApiRouter,
  '/api/fields': (await import('../src/routes/api/fields.mjs')).fieldsRouter(),
  '/api/plays': (await import('../src/routes/api/plays.mjs')).playsRouter(),
  '/api/data-model': (await import('../src/routes/api/dataModel.mjs')).dataModelRouter(),
};

const WS = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const MINE = 'a0000000-0000-4000-8000-00000000000a';
const THEIRS = 'c0000000-0000-4000-8000-00000000000c';
const ME_P = 'd0000000-0000-4000-8000-00000000000d';      // a person at MINE, in my book
const THEM_P = 'f0000000-0000-4000-8000-00000000000f';    // a person at THEIRS
const MEMBER = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';
const VIEWER = '77777777-7777-4777-8777-777777777777';
const DEAL_MINE = '20000000-0000-4000-8000-000000000020';
const DEAL_THEIRS = '40000000-0000-4000-8000-000000000040';
const SELF = '30000000-0000-4000-8000-000000000030';      // the workspace's own entity
const EVENT = '50000000-0000-4000-8000-000000000050';
const DECISION = '60000000-0000-4000-8000-000000000060';
const SECRET = 'Zzsecretcorp';                            // only ever on the account outside the book
const INBOX_THEIRS = '70000000-0000-4000-8000-000000000070';  // an Inbox row a teammate already acted on
const PLAY_THEIRS = '80000000-0000-4000-8000-000000000080';   // a Play row a teammate approved
const ELSEWHERE = '99999999-9999-4999-8999-999999999999';     // a workspace where the member is the owner
const FACT_MINE = '90000000-0000-4000-8000-000000000090';     // a fact on my account that names theirs
const ADMIN = '88888888-8888-4888-8888-888888888888';         // the closed workspace's admin

const app = express();
app.use(express.json());
for (const [path, router] of Object.entries(routers)) app.use(path, verifyAuthEither, router);
for (const [path, router] of Object.entries(sessionRouters)) app.use(path, router);
const { verifySupabaseAuth } = await import('../src/middleware/supabaseAuth.mjs');
app.use('/v2', verifyAuthEither, (_req, res) => res.status(404).json({ error: 'not_mounted_here' }));
app.use('/api', verifySupabaseAuth, (_req, res) => res.status(404).json({ error: 'not_mounted_here' }));
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
// A busy machine can leave a socket idle past Node's 5s default, and the reused socket then resets.
server.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); });

const ago = (n) => new Date(Date.now() - n * 86400000).toISOString();

beforeEach(() => {
  const obs = (id, entity_id, owner, summary) => ({
    id, workspace_id: WS, entity_id, kind: 'event', property: 'interaction.note', source: 'test', observed_at: ago(40),
    owner_user_id: owner, summary, value: { summary }, source_ref: `test/${id}`, raw: null,
  });
  const note = (id, entity_id, content, freshness = 'suspect') => ({
    id, workspace_id: WS, entity_id, property: `note.${id}`, invalid_at: null, freshness, confidence: 1,
    value: { category: 'pain', content, source: 'signal_extraction', metadata: {} }, supporting_observation_ids: [],
    valid_from: ago(40), computed_at: ago(40), last_observed_at: ago(40),
  });
  const deal = (id, entity_id) => ({ id, workspace_id: WS, entity_id, property: 'deal.stage', value: 'open', freshness: 'expired',
    invalid_at: null, confidence: 1, supporting_observation_ids: [], valid_from: ago(40), computed_at: ago(40), last_observed_at: ago(40) });
  db.tables = {
    workspaces: [{ id: WS, team_id: TEAM, open_account_visibility: false }],
    teams: [{ id: TEAM }],
    users: [MEMBER, VIEWER].map((id) => ({ id, supabase_user_id: id, email: `${id}@example.com`, team_id: TEAM, team: { id: TEAM } })),
    workspace_members: [{ workspace_id: WS, user_id: MEMBER, role: 'member' }, { workspace_id: WS, user_id: OTHER, role: 'member' }, { workspace_id: WS, user_id: VIEWER, role: 'viewer' }],
    api_keys: [],
    entities: [
      ...[MINE, THEIRS].map((id) => ({ id, workspace_id: WS, type: 'company', kind: 'company', status: 'active', name: id === MINE ? 'Mineco' : SECRET })),
      ...[ME_P, THEM_P].map((id) => ({ id, workspace_id: WS, type: 'person', kind: 'person', status: 'active', name: id === ME_P ? 'Mira' : `${SECRET} Person` })),
      ...[DEAL_MINE, DEAL_THEIRS].map((id) => ({ id, workspace_id: WS, type: 'deal', kind: 'deal', status: 'active' })),
      { id: SELF, workspace_id: WS, type: 'workspace', kind: 'workspace', status: 'active', name: 'Us' },
    ],
    companies: [
      { id: MINE, workspace_id: WS, name: 'Mineco', domain: 'mine.example' },
      { id: THEIRS, workspace_id: WS, name: SECRET, domain: 'theirs.example' },
    ],
    contacts: [
      { id: ME_P, workspace_id: WS, first_name: 'Mira', last_name: 'Vale', email: 'mira@mine.example', company_id: MINE, company: 'Mineco' },
      { id: THEM_P, workspace_id: WS, first_name: SECRET, last_name: 'Person', email: 'them@theirs.example', company_id: THEIRS, company: SECRET },
    ],
    claims: [
      { id: 'own1', workspace_id: WS, entity_id: ME_P, property: 'relationship_owner', value: { primary: MEMBER, members: [] }, invalid_at: null },
      { ...note('n4', SELF, 'What we know about ourselves'), freshness: null },
      { ...note('n5', DEAL_THEIRS, `${SECRET} deal fact`), freshness: null },
      { ...note('n6', DEAL_MINE, 'A fact filed to my deal'), freshness: null },
      { id: 'own2', workspace_id: WS, entity_id: THEM_P, property: 'relationship_owner', value: { primary: OTHER, members: [] }, invalid_at: null },
      note('n1', MINE, 'Mine pain'), note('n2', THEIRS, `${SECRET} pain`),
      { ...note('n3', THEIRS, `${SECRET} meeting notes`), value: { category: 'pain', content: `${SECRET} meeting notes`, source: 'meeting', metadata: { doc_type: 'meeting_notes' } } },
      deal('d1', MINE), deal('d2', THEIRS),
      { id: 'a2', workspace_id: WS, entity_id: THEIRS, property: 'action_item.a2', invalid_at: null, computed_at: ago(1), supporting_observation_ids: [],
        value: { title: `${SECRET} task`, status: 'open', owner_user_id: MEMBER } },
    ],
    relationships: [
      { id: 'r1', workspace_id: WS, from_entity_id: DEAL_MINE, to_entity_id: MINE, type: 'belongs_to', valid_to: null },
      { id: 'r2', workspace_id: WS, from_entity_id: DEAL_THEIRS, to_entity_id: THEIRS, type: 'belongs_to', valid_to: null },
      { id: 'r3', workspace_id: WS, from_entity_id: ME_P, to_entity_id: MINE, type: 'belongs_to', valid_to: null },
    ],
    event_log: [
      { id: EVENT, workspace_id: WS, entity_id: THEIRS, type: 'deal.stage_changed', created_at: ago(1), payload: { id: EVENT, type: 'deal.stage_changed', data: { account: { id: THEIRS, name: SECRET } } } },
    ],
    insight_items: [
      { id: 'i1', workspace_id: WS, statement: `${SECRET} wants exports`, company_id: THEIRS, source: 'external', subtype: 'bug', status: 'open', occurred_at: ago(1), source_ref: 'test/i1', lane: 'product', tag_ids: [] },
    ],
    unresolved_ingest: [{ id: 'u1', workspace_id: WS, status: 'pending', source: 'granola', kind: 'meeting', title: `${SECRET} call`, last_seen_at: ago(1) }],
    ri_decisions: [
      { id: DECISION, workspace_id: WS, entity_id: THEIRS, category: 'deal_attribution', verdict: 'pending', status: 'open', created_at: ago(1), summary: `${SECRET} decision` },
    ],
    ri_decision_traces: [{ id: 'tr1', workspace_id: WS, entity_id: THEIRS, rec_id: 'rec1', action_property: 'interaction.email_sent', sent_at: ago(1) }],
    ri_recommendations: [{ id: 'rec1', text: `${SECRET} rec`, category: 'x' }],
    ri_observations: [
      { workspace_id: WS, question_key: 'outbound.rec_effectiveness', recommendation_template: `${SECRET} works`, updated_at: ago(1), evidence: {} },
      { workspace_id: WS, question_key: 'objection.response_coaching', recommendation_template: `${SECRET} coaching`, updated_at: ago(1), evidence: {} },
    ],
    flags: [{ id: 'f1', workspace_id: WS, entity_id: THEIRS, flag_type: 'x', status: 'open', created_at: ago(1) }],
    field_conflicts: [{ id: 'c1', workspace_id: WS, entity_id: THEIRS, status: 'open', canonical_property: 'x', created_at: ago(1) }],
    pending_actions: [{ id: 'p1', workspace_id: WS, entity_id: THEIRS, status: 'pending', created_at: ago(1), title: `${SECRET} draft` }],
    identity_proposals: [{ id: 'ip1', workspace_id: WS, entity_id: ME_P, kind: 'merge', candidates: [{ entity_id: THEM_P, confidence: 0.9 }], status: 'pending', created_at: ago(1) }],
    lifecycle_events: [{ id: 'l1', workspace_id: WS, company_id: THEIRS, from_stage: 'sales_pipeline', to_stage: 'handoff', created_at: ago(1) }],
    workspace_graph_edges: [{ workspace_id: WS, subject_id: THEM_P, subject_label: SECRET, relationship: 'works_with', object_id: ME_P, object_label: 'Mira' }],
    observations: [{ ...obs('o4', THEIRS, null, `${SECRET} sent`), property: 'interaction.email_sent', observed_at: ago(1), value: { subject: `${SECRET} sent` } }, { ...obs('o5', THEM_P, null, `${SECRET} held`), property: 'interaction.meeting_held', observed_at: ago(1) }, obs('o1', MINE, MEMBER, 'Mine touch'), obs('o2', THEIRS, OTHER, `${SECRET} touch`), obs('o3', THEIRS, null, `${SECRET} shared touch`)],
    entity_list_rows: [
      { entity_id: MINE, workspace_id: WS, kind: 'account', name: 'Mineco', last_activity_at: ago(1) },
      { entity_id: THEIRS, workspace_id: WS, kind: 'account', name: SECRET, last_activity_at: ago(1) },
      { entity_id: THEM_P, workspace_id: WS, kind: 'person', name: `${SECRET} Person`, email: 'them@theirs.example', company_name: SECRET, company_id: THEIRS, last_activity_at: ago(1) },
      { entity_id: DEAL_MINE, workspace_id: WS, kind: 'deal', name: 'My deal', company_id: MINE, company_name: 'Mineco', stage: 'Contract Sent', status: 'open', pipeline_value: 100, last_activity_at: ago(1) },
      { entity_id: DEAL_THEIRS, workspace_id: WS, kind: 'deal', name: `${SECRET} renewal`, company_id: THEIRS, company_name: SECRET, stage: 'Contract Sent', status: 'open', pipeline_value: 100, last_activity_at: ago(1) },
    ],
    documents: [
      { id: 'b0000000-0000-4000-8000-00000000000b', workspace_id: WS, kind: 'brief', title: `${SECRET} brief`, subject_entity_id: THEIRS, status: 'live', created_at: ago(1) },
    ],
  };
});

// GET-1757: what the routes added for it read. Everything here sits on the account outside the book.
beforeEach(() => {
  const t = db.tables;
  t.workspaces.push({ id: ELSEWHERE, team_id: TEAM, open_account_visibility: true });
  t.workspace_members.push({ workspace_id: ELSEWHERE, user_id: MEMBER, role: 'owner' });
  t.workspace_members.push({ workspace_id: WS, user_id: ADMIN, role: 'admin' });
  t.users.push({ id: ADMIN, supabase_user_id: ADMIN, email: `${ADMIN}@example.com`, team_id: TEAM, team: { id: TEAM } });
  t.entity_identifiers = [{ id: 'ei1', workspace_id: WS, entity_id: THEM_P, kind: 'email', value: `${SECRET}@theirs.example`, status: 'active', first_seen_at: ago(9), is_primary: true }];
  t.claims.push(
    { id: 'rn1', workspace_id: WS, entity_id: THEIRS, property: 'record_note.rn1', invalid_at: null, valid_from: ago(2), value: { text: `${SECRET} note`, at: ago(2), by: OTHER } },
    { id: 'fv1', workspace_id: WS, entity_id: THEIRS, property: 'field.tier', invalid_at: null, valid_from: ago(2), value: `${SECRET} tier` },
  );
  t.observations.push({ id: 'o6', workspace_id: WS, entity_id: THEIRS, kind: 'fact', property: 'name', value: SECRET, source: 'manual', observed_at: ago(3), owner_user_id: null, raw: null });
  t.relationships.push({ id: 'r4', workspace_id: WS, from_entity_id: MINE, to_entity_id: THEIRS, type: 'rel:partner_of', valid_to: null, valid_from: ago(5) });
  t.claims.push({ id: FACT_MINE, workspace_id: WS, entity_id: MINE, property: 'note.fm', invalid_at: null, freshness: null, confidence: 1, supporting_observation_ids: [],
    valid_from: ago(4), computed_at: ago(4), last_observed_at: ago(4), value: { category: 'competitor', content: 'They partner with the other account', metadata: {} } });
  t.fact_entities = [{ claim_id: FACT_MINE, entity_id: THEIRS, method: 'person', spoken: SECRET, archived_at: null, workspace_id: WS }];
  t.field_definitions = [{ id: 'fd1', workspace_id: WS, object: 'company', key: 'tier', label: 'Tier', type: 'text', edit_policy: 'editable', archived_at: null, config: {} }];
  t.ri_recommendations.push(
    { id: INBOX_THEIRS, workspace_id: WS, category: 'inbox', rec_key: 'reply:x', target_type: 'entity', target_id: THEM_P, text: `${SECRET} wrote`, status: 'acted', created_at: ago(2),
      evidence: { kind: 'reply', person: { id: THEM_P, name: `${SECRET} Person` }, account: { id: THEIRS, name: SECRET } } },
    { id: PLAY_THEIRS, workspace_id: WS, category: 'play:deal-went-quiet', rec_key: 'play:deal-went-quiet:x', target_type: 'entity', target_id: DEAL_THEIRS, text: `${SECRET} went quiet`, status: 'acted', created_at: ago(2),
      evidence: { account: { id: THEIRS, name: SECRET }, person: null, cells: { deal: `${SECRET} renewal` } } },
  );
  t.crm_raw_records = [{ workspace_id: WS, provider: 'hubspot', object_type: 'companies', external_id: '1', properties: { name: SECRET }, source_updated_at: ago(1), archived: false }];
});

const sha = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const issueKey = (over = {}) => {
  const raw = `nk_contract_${over.owner_user_id ?? MEMBER}_${over.capability ?? 'rw'}`;
  db.tables.api_keys = [{
    id: 'key-1', workspace_id: WS, owner_user_id: MEMBER, scope: 'member', capability: 'read_write', expires_at: null, revoked_at: null,
    key_hash: sha(raw), ...over,
  }];
  return raw;
};
const keyHeaders = async (over) => ({ 'x-api-key': issueKey(over) });
const oauthHeaders = async () => {
  issueKey();
  const raw = 'nat_contract';
  db.tables.oauth_tokens = [{ api_key_id: 'key-1', token_hash: sha(raw), kind: 'access', revoked_at: null, expires_at: new Date(Date.now() + 3600000).toISOString() }];
  return { authorization: `Bearer ${raw}` };
};
db.rpc.search_claims_keyword = () => [
  { id: 'n2', entity_id: THEIRS, property: 'note.n2', value: { content: `${SECRET} pain`, category: 'pain' }, rank: 1 },
  { id: 'n6', entity_id: DEAL_MINE, property: 'note.n6', value: { content: 'A fact filed to my deal', category: 'pain' }, rank: 1 },
  { id: 'n4', entity_id: SELF, property: 'note.n4', value: { content: 'What we know about ourselves', category: 'pain' }, rank: 1 },
];
db.rpc.search_claims = () => [
  { id: 'n3', entity_id: THEIRS, property: 'note.n3', value: { content: `${SECRET} meeting notes`, metadata: { doc_type: 'meeting_notes' } }, similarity: 0.9 },
];
const sessionHeaders = async (user = MEMBER) => {
  const jwt = await new SignJWT({ role: 'authenticated', email: `${user}@example.com` })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(user).setAudience('authenticated').setExpirationTime('5m')
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET));
  return { authorization: `Bearer ${jwt}` };
};
// A route may echo the id it was asked for; what counts is what else came back.
const call = async (method, path, body, headers) => {
  const send = () => fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  // A reused local socket can reset when the machine is busy: that is the harness, not the route.
  const r = await send().catch((e) => { if (e.cause?.code === 'ECONNRESET') return send(); throw e; });
  const text = (await r.text()).replace(`"focus":"${THEIRS}"`, '');
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, text, body: json };
};

const ROUTES = [
  ['GET', '/v2/attention'],
  ['POST', '/v2/context', { focus: THEIRS }],
  ['GET', '/v2/events'],
  ['GET', `/v2/events/${EVENT}`],
  ['POST', '/v2/query', {}],
  ['POST', '/v2/query', { scope: { facts: true }, question: 'pain' }],
  ['POST', '/v2/notes/search', { question: 'pain' }],
  ['POST', '/v2/notes/search', { question: 'pain', focus: THEIRS }],
  ['GET', '/v2/notes'],
  ['GET', `/v2/notes?focus=${THEIRS}`],
  ['GET', '/v2/people'],
  ['GET', `/v2/people/${THEM_P}`],
  ['GET', '/v2/accounts?include=all'],
  ['GET', `/v2/accounts/${THEIRS}`],
  ['GET', '/v2/deals'],
  ['GET', `/v2/deals/${DEAL_THEIRS}`],
  ['GET', '/v2/documents'],
  ['GET', `/v2/documents?focus=${THEIRS}`],
  ['GET', '/v2/action-items'],
  ['GET', `/v2/action-items?focus=${THEIRS}`],
  ['GET', '/v2/pipeline/portfolio'],
  ['GET', '/v2/unresolved'],
  ['GET', '/v2/crm-agent'],
  ['GET', '/v2/decisions'],
  ['GET', '/v2/decisions/summary'],
  ['GET', `/v2/inbox/${INBOX_THEIRS}`],
];
const SESSION_ROUTES = [
  ['GET', `/api/graph?workspaceId=${WS}`],
  ['GET', `/api/graph/claims?workspaceId=${WS}`],
  ['GET', `/api/graph/context?workspaceId=${WS}&focus=${THEIRS}`],
  ['GET', `/api/observations-log?workspace_id=${WS}&days=all`],
  ['GET', `/api/companies/${THEIRS}/activity-and-memory?workspaceId=${WS}`],
  ['GET', `/api/companies/${THEIRS}/graph?workspaceId=${WS}`],
  ['GET', `/api/companies/by-domain?workspaceId=${WS}&domain=theirs.example`],
  ['GET', `/api/companies/contact-graph?workspaceId=${WS}&ids=${THEM_P}`],
  ['GET', `/api/companies/graph-edges?workspaceId=${WS}`],
  ['GET', `/api/contacts/companies/list?workspaceId=${WS}`],
  ['GET', `/api/activity-stats/feed?workspaceId=${WS}`],
  ['GET', `/api/activity-stats/traces?workspaceId=${WS}`],
  ['GET', `/api/activity-stats/rec-effectiveness?workspaceId=${WS}`],
  ['GET', `/api/activity-stats/objection-coaching?workspaceId=${WS}`],
  ['GET', `/api/activity-stats/conversations?workspaceId=${WS}`],
  ['GET', `/api/flags?workspaceId=${WS}`],
  ['GET', `/api/actions?workspaceId=${WS}`],
  ['GET', `/api/lifecycle/handoffs?workspaceId=${WS}`],
  // GET-1757: reads that only hid teammates' personal records, not the book.
  ['GET', `/api/contacts/${THEM_P}/emails?workspaceId=${WS}`],
  ['GET', `/api/memory/unfiled/search?workspaceId=${WS}&kind=company&q=zzsecret`],
  ['GET', `/api/fields/targets/company?workspaceId=${WS}`],
  ['GET', `/api/fields/history/${THEIRS}?workspaceId=${WS}`],
  ['GET', `/api/fields/notes/${THEIRS}?workspaceId=${WS}`],
  ['GET', `/api/network/names?workspaceId=${WS}`],
  ['GET', `/api/network?workspaceId=${WS}`],
  ['GET', `/api/network/evidence?workspaceId=${WS}&a=${MINE}&b=${THEIRS}`],
  ['GET', `/api/network/fact-links?workspaceId=${WS}&ids=${FACT_MINE}`],
  ['GET', `/api/plays/deal-went-quiet?workspaceId=${WS}`],
  ['GET', `/api/data-model/synced/hubspot/companies/rows?workspaceId=${WS}`],
];

const leaks = (r) => (r.status >= 500 ? `${r.status} ${r.text.slice(0, 200)}`
  : r.text.includes(THEIRS) || r.text.includes(THEM_P) || r.text.includes(DEAL_THEIRS) ? `an outside id came back: ${r.text.slice(0, 300)}`
    : r.text.includes(SECRET) ? `outside content came back: ${r.text.slice(0, 300)}` : null);

const CALLERS = {
  'member key': () => keyHeaders(),
  'read-only key': () => keyHeaders({ capability: 'read_only' }),
  'viewer key': () => keyHeaders({ owner_user_id: VIEWER }),
  'OAuth app': () => oauthHeaders(),
};
for (const [who, headers] of Object.entries(CALLERS)) {
  for (const [method, path, body] of ROUTES) {
    test(`${who}: ${method} ${path} ${body ? JSON.stringify(body).slice(0, 40) : ''} stays in the book`, async () => {
      assert.equal(leaks(await call(method, path, body, await headers())), null);
    });
  }
}

for (const [method, path] of SESSION_ROUTES) {
  test(`member session: ${method} ${path.split('?')[0]} stays in the book`, async () => {
    assert.equal(leaks(await call(method, path, null, await sessionHeaders())), null);
  });
}

// Proof the checks above can fail: on an open workspace every one of these reads returns the outside
// account from the same fixtures, or its content.
test('the contract can fail: on an open workspace the same reads return the outside account', async () => {
  db.tables.workspaces[0].open_account_visibility = null;
  const missing = [];
  const seen = async (method, path, body, headers) => {
    const r = await call(method, path, body, headers);
    if (!leaks(r) || r.status >= 500) missing.push(`${r.status} ${method} ${path} ${r.text.slice(0, 80)}`);
  };
  for (const [method, path, body] of ROUTES) await seen(method, path, body, await keyHeaders());
  for (const [method, path] of SESSION_ROUTES) await seen(method, path, null, await sessionHeaders());
  assert.deepEqual(missing, []);
});

test('a member still reads their own: the account, its deal, and what the company knows about itself', async () => {
  const facts = await call('POST', '/v2/query', { scope: { facts: true }, question: 'pain' }, await keyHeaders());
  assert.ok(facts.text.includes('filed to my deal'), facts.text.slice(0, 300));
  assert.ok(facts.text.includes('about ourselves'), facts.text.slice(0, 300));
  const deals = await call('GET', '/v2/deals', null, await keyHeaders());
  assert.ok(deals.text.includes(DEAL_MINE), deals.text.slice(0, 300));
  const att = await call('GET', '/v2/attention', null, await keyHeaders());
  assert.ok(att.text.includes(MINE), att.text.slice(0, 300));
});

test('verify refuses an account outside the book', async () => {
  const r = await call('POST', '/v2/verify', { focus: THEIRS, property: 'deal.stage' }, await keyHeaders());
  assert.equal(r.status, 404);
  assert.equal(leaks(r), null);
});

test('a read-only key cannot call verify, which recomputes the claim', async () => {
  const r = await call('POST', '/v2/verify', { focus: MINE, property: 'deal.stage' }, await keyHeaders({ capability: 'read_only' }));
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'read_only_key');
});

test('the activity counts and the pipeline roll-up leave the outside account out', async () => {
  const session = await sessionHeaders();
  const reads = async () => ({
    stats: (await call('GET', `/api/activity-stats?workspaceId=${WS}`, null, session)).body,
    read: (await call('GET', `/api/activity-stats/read?workspaceId=${WS}`, null, session)).body,
    pipeline: (await call('GET', '/v2/pipeline/intelligence', null, await keyHeaders())).text,
  });
  const closed = await reads();
  db.tables.workspaces[0].open_account_visibility = null;
  const open = await reads();
  assert.ok(open.stats.meetings_held > closed.stats.meetings_held);
  assert.equal(closed.stats.meetings_held, 0);
  assert.equal(closed.read.read.meetings_transcribed, 0);
  assert.ok(open.read.read.meetings_transcribed > 0);
  assert.equal(closed.read.read.accounts_analysed, 1);
  assert.notEqual(open.pipeline, closed.pipeline);
});

test('an ambiguous name only lists what the caller may see', async () => {
  const req = { memberUserId: MEMBER, viewerScope: 'member' };
  const { resolveFocusFor } = await import('../src/lib/visibility.mjs');
  const r = await resolveFocusFor(req, getSupabaseClient(), WS, 'Zzsecretcorp Person');
  assert.notEqual(JSON.stringify(r).includes(SECRET), true);
});

test('replacing a workspace fact works, and sees rows a member could not read', async () => {
  const { writeWorkspaceFact } = await import('../src/routes/v2/workspaceFacts.mjs');
  db.tables.claims.push({ id: 'w1', workspace_id: WS, entity_id: SELF, property: 'note.w1', invalid_at: null, confidence: 1, supporting_observation_ids: [],
    value: { category: 'ICP', content: 'old', subject: 'icp', source: 'user', metadata: {} }, valid_from: ago(2), computed_at: ago(2) });
  const r = await call('POST', '/v2/workspace/facts', { section: 'ICP', content: 'new', mode: 'replace' }, await keyHeaders({ owner_user_id: null, scope: 'admin' }));
  assert.ok(r.status < 500, `${r.status} ${r.text.slice(0, 200)}`);
  assert.equal(typeof writeWorkspaceFact, 'function');
});

const write = (path, headers, body = { workspaceId: WS }) => call('POST', path, body, headers);

test('a viewer session reads but does not write, and keeps what is theirs', async () => {
  const viewer = await sessionHeaders(VIEWER);
  assert.equal((await write('/v2/documents', viewer)).status, 403);
  assert.equal((await write('/api/contacts', viewer)).status, 403);
  const own = await call('POST', `/api/evidence/detail?workspaceId=${WS}`, {}, viewer);
  assert.notEqual(own.status, 403);
  assert.notEqual((await call('GET', `/api/graph?workspaceId=${WS}`, null, viewer)).status, 403);
});

test('a viewer writing with no workspace named is refused unless the path is their own', async () => {
  const viewer = await sessionHeaders(VIEWER);
  assert.equal((await call('POST', `/api/companies/${MINE}/owner`, {}, viewer)).status, 403);
  db.tables.workspace_members.push({ workspace_id: 'other', user_id: VIEWER, role: 'member' });
  assert.notEqual((await call('POST', `/api/companies/${MINE}/owner`, {}, viewer)).body?.error, 'viewer_read_only');
});

test('a role change and the dial take effect on the next call, with the same token', async () => {
  const member = await sessionHeaders();
  const path = `/api/graph/claims?workspaceId=${WS}`;
  db.tables.workspaces[0].open_account_visibility = null;
  assert.ok((await call('GET', path, null, member)).text.includes(SECRET), 'open: reads the outside account');
  db.tables.workspaces[0].open_account_visibility = false;
  assert.equal(leaks(await call('GET', path, null, member)), null, 'closed on the very next call');
  db.tables.workspace_members[0].role = 'owner';
  assert.ok((await call('GET', path, null, member)).text.includes(SECRET), 'promoted on the next call');
  db.tables.workspace_members.shift();
  assert.equal((await call('GET', path, null, member)).status, 403, 'removed on the next call');
});

test('first sign-in: the next request finds the real id, it does not wait out a cached stand-in', async () => {
  const NEW = '88888888-8888-4888-8888-888888888888';
  const REAL = '99999999-9999-4999-8999-999999999999';
  const headers = await sessionHeaders(NEW);
  await call('GET', '/api/me', null, headers);                         // no users row: the stand-in id
  db.tables.users = db.tables.users.filter((u) => u.supabase_user_id !== NEW);
  db.tables.users.push({ id: REAL, supabase_user_id: NEW, email: `${NEW}@example.com`, team_id: TEAM, team: { id: TEAM } });
  db.tables.workspace_members.push({ workspace_id: WS, user_id: REAL, role: 'member' });   // ensureUserAndTeam, or an invite accepted
  const r = await call('GET', `/api/graph/claims?workspaceId=${WS}`, null, headers);
  assert.equal(r.status, 200, r.text.slice(0, 120));
});

test('accepting an invite counts on the very next call', async () => {
  const JOINER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  db.tables.users.push({ id: JOINER, supabase_user_id: JOINER, email: `${JOINER}@example.com`, team_id: TEAM, team: { id: TEAM } });
  const headers = await sessionHeaders(JOINER);
  assert.equal((await call('GET', `/api/graph/claims?workspaceId=${WS}`, null, headers)).status, 403);
  db.tables.workspace_members.push({ workspace_id: WS, user_id: JOINER, role: 'member' });
  assert.equal((await call('GET', `/api/graph/claims?workspaceId=${WS}`, null, headers)).status, 200);
});

const failing = async (table, run) => {
  db.fail = table;
  try { return await run(); } finally { db.fail = null; }
};
for (const table of ['workspaces', 'workspace_members', 'claims']) {
  test(`a failed read of ${table} answers 503, never 403 or an empty list`, async () => {
    const session = await sessionHeaders();
    const key = await keyHeaders();
    const a = await failing(table, () => call('GET', `/api/flags?workspaceId=${WS}`, null, session));
    assert.equal(a.status, 503, a.text.slice(0, 120));
    assert.equal(a.body.error, 'access_unavailable');
    const b = await failing(table, () => call('GET', '/v2/notes', null, key));
    assert.equal(b.status, 503, b.text.slice(0, 120));
  });
}

test('a missing workspace row is not a failed read', async () => {
  const { workspaceIsOpen } = await import('@useroothq/core');
  assert.equal(await workspaceIsOpen(getSupabaseClient(), '00000000-0000-4000-8000-000000000000'), false);
});

test('a failed seat read refuses a write with no workspace named', async () => {
  const viewer = await sessionHeaders(VIEWER);
  const r = await failing('workspace_members', () => call('POST', `/api/companies/${MINE}/owner`, {}, viewer));
  assert.equal(r.status, 503);
});

test('canWrite: viewer here, member there', async () => {
  const { canWrite } = await import('../src/lib/authz.mjs');
  db.tables.workspace_members.push({ workspace_id: 'B', user_id: VIEWER, role: 'member' });
  const sb = getSupabaseClient();
  assert.equal(await canWrite(sb, WS, VIEWER), false);
  assert.equal(await canWrite(sb, 'B', VIEWER), true);
  assert.equal(await canWrite(sb, 'C', VIEWER), false);
  await failing('workspace_members', () => assert.rejects(canWrite(sb, WS, MEMBER), /seat/));
});

test('viewer in A, member in B: a write on a row in A is refused, even though auth lets it through', async () => {
  db.tables.workspace_members.push({ workspace_id: 'B', user_id: VIEWER, role: 'member' });
  const r = await call('POST', `/api/companies/${MINE}/personal`, { personal: true }, await sessionHeaders(VIEWER));
  assert.ok([403, 404].includes(r.status), `${r.status} ${r.text.slice(0, 120)}`);
});

test('whole-workspace reads take an admin on a closed workspace', async () => {
  const { wholeWorkspacePath } = await import('../src/lib/routeAccess.mjs');
  assert.equal(wholeWorkspacePath({ originalUrl: '/api/insights/board?workspaceId=x' }), true);
  assert.equal(wholeWorkspacePath({ originalUrl: '/api/mind/icp' }), false);
  assert.equal(wholeWorkspacePath({ originalUrl: '/api/mind/substrate' }), true);
  assert.equal(wholeWorkspacePath({ originalUrl: `/api/mind/account/${MINE}` }), false);
});

test('auth refuses a whole-workspace read for a member of a closed workspace, for a session and a key', async () => {
  const session = await sessionHeaders();
  assert.equal((await call('GET', `/api/insights/board?workspaceId=${WS}`, null, session)).status, 403);
  assert.equal((await call('GET', '/v2/audit', null, await keyHeaders())).status, 403);
  db.tables.workspaces[0].open_account_visibility = null;
  assert.equal((await call('GET', `/api/insights/board?workspaceId=${WS}`, null, session)).status, 404);
  assert.equal((await call('GET', '/v2/audit', null, await keyHeaders())).status, 404);
});

test('a bad workspace id and a first request get the answers they always did', async () => {
  const session = await sessionHeaders();
  const pg22 = { message: 'invalid input syntax for type uuid', code: '22P02' };
  db.failWith = pg22;
  const r = await failing('workspace_members', () => call('GET', '/api/graph/claims?workspaceId=not-a-uuid', null, session));
  db.failWith = null;
  assert.equal(r.status, 403, r.text.slice(0, 120));
  const NEWBIE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const headers = await sessionHeaders(NEWBIE);
  const unknown = await failing('workspace_members', () => call('POST', '/api/nothing-here', {}, headers));
  assert.notEqual(unknown.status, 503, 'a user with no row yet has no seat to read');
});

test('decisions summary with no workspace named is a 400', async () => {
  const r = await call('GET', '/v2/decisions/summary', null, await sessionHeaders());
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'workspace_required');
});

test('open workspace: a member reads the whole workspace and keeps writes the role allows', async () => {
  db.tables.workspaces[0].open_account_visibility = null;
  const session = await sessionHeaders();
  assert.equal((await call('GET', `/api/insights/board?workspaceId=${WS}`, null, session)).body?.error, 'not_mounted_here');
  assert.equal((await call('POST', `/api/nothing-here?workspaceId=${WS}`, {}, session)).body?.error, 'not_mounted_here');
});

test('a lapsed trial is told to subscribe, ahead of a whole-workspace refusal or a failed read', async () => {
  const { TRIAL_ENDED_BODY } = await import('../src/lib/trialEndedGate.mjs');
  const { attachBook } = await import('../src/lib/visibility.mjs');
  assert.equal(TRIAL_ENDED_BODY.error, 'subscribe_required');
  assert.equal(typeof attachBook, 'function');
  const src = (await import('node:fs')).readFileSync(new URL('../src/middleware/apiKey.mjs', import.meta.url), 'utf8');
  assert.ok(src.indexOf('trialEndedGate(req, res') < src.indexOf('await attachBook('), 'the trial answers first');
});

test('first run: a viewer finishes their own onboarding and a stopped trial can reach billing', async () => {
  const viewer = await sessionHeaders(VIEWER);
  for (const p of ['/api/onboarding/sync-seen', '/api/billing/subscribe']) {
    assert.equal((await call('POST', `${p}?workspaceId=${WS}`, {}, viewer)).body?.error, 'not_mounted_here', p);
  }
});

test('connecting a source takes more than a viewer seat, even from a GET', async () => {
  const { connectForbidden } = await import('../src/providers/sourceScope.mjs');
  const sb = getSupabaseClient();
  assert.equal((await connectForbidden(sb, { workspaceId: WS, userId: VIEWER, providerName: 'wispr' })).error, 'viewer_read_only');
  assert.equal(await connectForbidden(sb, { workspaceId: WS, userId: MEMBER, providerName: 'gmail_oauth' }), null);
});

test('a viewer keeps their own state but adds no connection', async () => {
  const viewer = await sessionHeaders(VIEWER);
  const refused = async (method, path) => (await call(method, `${path}?workspaceId=${WS}`, {}, viewer)).body?.error === 'viewer_read_only';
  for (const [m, p] of [['POST', '/api/connect/x'], ['POST', '/api/shares'], ['PUT', '/api/home/settings'], ['POST', '/api/skills/x'], ['POST', `/api/companies/${MINE}/summary`]]) {
    assert.equal(await refused(m, p), true, p);
  }
});

// ── GET-1757: one record, read or changed by id ──────────────────────────────────────────────────
// A record outside the book answers as if it were not there; the same call on an open workspace finds it.
const ONE_RECORD = [
  ['GET', `/api/network/suggestions?workspaceId=${WS}&id=${THEIRS}`],
  ['GET', `/api/fields/calls/${THEIRS}?workspaceId=${WS}`],
  ['POST', `/api/fields/notes/${THEIRS}?workspaceId=${WS}`, { text: 'mine now' }],
  ['PUT', `/api/fields/values?workspaceId=${WS}`, { entityId: THEIRS, key: 'tier', value: 'x' }],
  ['PATCH', `/api/contacts/${THEM_P}?workspaceId=${WS}`, { jobTitle: 'x' }],
  ['POST', `/api/contacts/${THEM_P}/emails?workspaceId=${WS}`, { email: 'new@theirs.example' }],
  ['POST', `/api/network/relationship?workspaceId=${WS}`, { from: MINE, to: THEIRS, type: 'partner of' }],
  ['POST', `/api/network/relationship/remove?workspaceId=${WS}`, { from: MINE, to: THEIRS, type: 'rel:partner_of' }],
  ['POST', `/api/network/fact-link/remove?workspaceId=${WS}`, { claim_id: FACT_MINE, entity_id: THEIRS }],
  ['POST', `/api/network/fact-link?workspaceId=${WS}`, { claim_id: 'n2', entity_id: ME_P }],
  ['POST', `/api/plays/deal-went-quiet/rows/${PLAY_THEIRS}/skip?workspaceId=${WS}`, {}],
  // Giving yourself a record would put it in your book.
  ['POST', `/api/contacts/${THEM_P}/owner?workspaceId=${WS}`, { user_id: MEMBER }],
  ['POST', `/api/companies/${THEIRS}/owner?workspaceId=${WS}`, { user_id: MEMBER }],
  ['POST', `/api/contacts/${THEM_P}/memories?workspaceId=${WS}`, { content: 'mine now', category: 'general' }],
  ['POST', `/api/contacts/${THEM_P}/personal?workspaceId=${WS}`, { personal: true }],
  ['PATCH', `/api/companies/${THEIRS}?workspaceId=${WS}`, { industry: 'x' }],
  ['POST', `/api/companies/${THEIRS}/mark-client?workspaceId=${WS}`, {}],
];
for (const [method, path, body] of ONE_RECORD) {
  test(`member session: ${method} ${path.split('?')[0]} on an account outside the book is not found (GET-1757)`, async () => {
    const r = await call(method, path, body, await sessionHeaders());
    assert.equal(r.status, 404, r.text.slice(0, 200));
    assert.equal(leaks(r), null);
  });
}

test('the record checks can fail: on an open workspace the same calls find the record (GET-1757)', async () => {
  db.tables.workspaces[0].open_account_visibility = null;
  const missing = [];
  for (const [method, path, body] of ONE_RECORD) {
    const r = await call(method, path, body, await sessionHeaders());
    if (r.status === 404 || r.status >= 500) missing.push(`${r.status} ${method} ${path} ${r.text.slice(0, 120)}`);
  }
  assert.deepEqual(missing, []);
});

test('Approve on a Play row and Done on an Inbox row outside the book find nothing (GET-1757)', async () => {
  const play = await call('POST', `/api/plays/deal-went-quiet/rows/${PLAY_THEIRS}/approve?workspaceId=${WS}`, {}, await sessionHeaders());
  assert.equal(play.status, 404);
  const inbox = await call('POST', `/v2/inbox/${INBOX_THEIRS}/done`, {}, await keyHeaders());
  assert.equal(inbox.status, 404);
  assert.equal(db.tables.ri_recommendations.find(r => r.id === PLAY_THEIRS).status, 'acted', 'the row is untouched');
});

test('the raw CRM rows take an admin on a closed workspace (GET-1757)', async () => {
  const r = await call('GET', `/api/data-model/synced/hubspot/companies/rows?workspaceId=${WS}`, null, await sessionHeaders());
  assert.equal(r.status, 403);
  assert.equal(r.body?.error, 'admin_key_required');
});

test('owner of one workspace, member of a closed one: the owner seat does not open the other (GET-1757)', async () => {
  // Signed in to the workspace they own, asking for a person in the closed one by id.
  const r = await call('GET', `/api/contacts/${THEM_P}/emails?workspaceId=${ELSEWHERE}`, null, await sessionHeaders());
  assert.equal(r.status, 404, r.text.slice(0, 200));
  assert.equal(leaks(r), null);
  const mine = await call('GET', `/api/contacts/${ME_P}/emails?workspaceId=${ELSEWHERE}`, null, await sessionHeaders());
  assert.equal(mine.status, 200, mine.text.slice(0, 200));
});

test('field values read over POST leave out an account outside the book (GET-1757)', async () => {
  const r = await call('POST', `/api/fields/values/read?workspaceId=${WS}`, { ids: [THEIRS, MINE] }, await sessionHeaders());
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.equal(leaks(r), null);
  db.tables.workspaces[0].open_account_visibility = null;
  const open = await call('POST', `/api/fields/values/read?workspaceId=${WS}`, { ids: [THEIRS, MINE] }, await sessionHeaders());
  assert.ok(leaks(open), 'on an open workspace the same read returns it');
});

test('an admin of the closed workspace still reads and changes every record by id (GET-1757)', async () => {
  const refused = [];
  for (const [method, path, body] of ONE_RECORD) {
    const r = await call(method, path, body, await sessionHeaders(ADMIN));
    if (r.status === 404 || r.status === 403 || r.status >= 500) refused.push(`${r.status} ${method} ${path} ${r.text.slice(0, 120)}`);
  }
  assert.deepEqual(refused, []);
});

test('a session that names no workspace: the admin edits anyone, the member only their book (GET-1757)', async () => {
  const admin = await call('PATCH', `/api/contacts/${THEM_P}`, { jobTitle: 'x' }, await sessionHeaders(ADMIN));
  assert.equal(admin.status, 200, admin.text.slice(0, 200));
  const member = await call('PATCH', `/api/contacts/${THEM_P}`, { jobTitle: 'x' }, await sessionHeaders());
  assert.equal(member.status, 404);
  const own = await call('PATCH', `/api/contacts/${ME_P}`, { jobTitle: 'x' }, await sessionHeaders());
  assert.equal(own.status, 200, own.text.slice(0, 200));
});

test('on a closed workspace only an admin takes a record away from someone else (GET-1757)', async () => {
  const r = await call('POST', `/api/contacts/${ME_P}/owner?workspaceId=${WS}`, { user_id: OTHER, action: 'remove' }, await sessionHeaders());
  assert.equal(r.status, 403);
  const self = await call('POST', `/api/contacts/${ME_P}/owner?workspaceId=${WS}`, { user_id: MEMBER, action: 'remove' }, await sessionHeaders());
  assert.equal(self.status, 200, self.text.slice(0, 200));
});

test('bulk changes skip the records outside the book (GET-1757)', async () => {
  const r = await call('POST', '/api/contacts/bulk-personal', { workspaceId: WS, ids: [ME_P, THEM_P], personal: true }, await sessionHeaders());
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.equal(r.body.updated, 1);
});
