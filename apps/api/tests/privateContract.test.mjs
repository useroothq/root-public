// Personal is private (GET-1143): the same reads as the closed-workspace contract, on an OPEN
// workspace, as an ADMIN. The outside account and its person are a teammate's personal records — not
// in the CRM, never shared — so nothing of them comes back, whatever the reader's role or the dial.
// A new read route belongs in closedBookContract's ROUTES; this file copies them.
//
// Run: cd apps/api && node --test tests/privateContract.test.mjs

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { SignJWT } from 'jose';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.SELF_HOSTED = 'true';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.AUTH_PROVIDER = 'supabase';
process.env.SUPABASE_JWT_SECRET = 'private-contract-secret-private-contract';
process.env.OPENAI_API_KEY = 'test';

const { db } = await import('./fakeRestTables.mjs');
const { default: express } = await import('express');
const { verifyAuthEither } = await import('../src/middleware/authEither.mjs');
const { getSupabaseClient, forgetPrivateIds } = await import('@useroothq/core');
const { memoryForEntity } = await import('./memoryFakes.mjs');
db.rpc.memory_for_entity = memoryForEntity(db);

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
  // What the MCP tools call besides (GET-1143).
  '/v2/score': (await import('../src/routes/v2/score.mjs')).scoreV2Router,
  '/v2/scores': (await import('../src/routes/v2/scores.mjs')).scoresV2Router,
  '/v2/assignments': (await import('../src/routes/v2/desk.mjs')).assignmentsV2Router,
  '/v2/changes': (await import('../src/routes/v2/desk.mjs')).changesV2Router,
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
  '/api/memory': (await import('../src/routes/api/memory.mjs')).memoryApiRouter,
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

const app = express();
app.use(express.json());
for (const [path, router] of Object.entries(routers)) app.use(path, verifyAuthEither, router);
for (const [path, router] of Object.entries(sessionRouters)) app.use(path, router);
const { verifySupabaseAuth } = await import('../src/middleware/supabaseAuth.mjs');
// The app's own reads, mounted as index.mjs and cloud/index.mjs mount them (GET-1143).
app.use('/api/account-overview', verifySupabaseAuth, (await import('../src/routes/api/accountOverview.mjs')).accountOverviewRouter);
app.use('/api/tasks', verifySupabaseAuth, (await import('../src/cloud/routes/api/tasks.mjs')).tasksRouter);
app.use('/api/mind', verifySupabaseAuth, (await import('../src/cloud/routes/api/mind.mjs')).mindRouter);
app.use('/api/home', (await import('../src/cloud/routes/api/home.mjs')).homeApiRouter);
app.use('/v2', verifyAuthEither, (_req, res) => res.status(404).json({ error: 'not_mounted_here' }));
app.use('/api', verifySupabaseAuth, (_req, res) => res.status(404).json({ error: 'not_mounted_here' }));
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
// A busy machine can leave a socket idle past Node's 5s default, and the reused socket then resets.
server.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); });

const ago = (n) => new Date(Date.now() - n * 86400000).toISOString();

beforeEach(() => {
  forgetPrivateIds();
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
    workspaces: [{ id: WS, team_id: TEAM, open_account_visibility: null }],
    teams: [{ id: TEAM }],
    users: [MEMBER, VIEWER].map((id) => ({ id, supabase_user_id: id, email: `${id}@example.com`, team_id: TEAM, team: { id: TEAM } })),
    workspace_members: [{ workspace_id: WS, user_id: MEMBER, role: 'admin' }, { workspace_id: WS, user_id: OTHER, role: 'member' }, { workspace_id: WS, user_id: VIEWER, role: 'viewer' }],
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
        value: { title: `${SECRET} task`, status: 'open', owner_user_id: OTHER } },
    ],
    relationships: [
      { id: 'r1', workspace_id: WS, from_entity_id: DEAL_MINE, to_entity_id: MINE, type: 'belongs_to', valid_to: null },
      { id: 'r2', workspace_id: WS, from_entity_id: DEAL_THEIRS, to_entity_id: THEIRS, type: 'belongs_to', valid_to: null },
      { id: 'r3', workspace_id: WS, from_entity_id: ME_P, to_entity_id: MINE, type: 'belongs_to', valid_to: null },
      { id: 'r4', workspace_id: WS, from_entity_id: THEM_P, to_entity_id: THEIRS, type: 'works_at', valid_to: null },
    ],
    event_log: [
      { id: EVENT, workspace_id: WS, entity_id: THEIRS, type: 'deal.stage_changed', created_at: ago(1), payload: { id: EVENT, type: 'deal.stage_changed', data: { account: { id: THEIRS, name: SECRET } } } },
    ],
    insight_items: [
      { id: 'i1', workspace_id: WS, statement: `${SECRET} wants exports`, company_id: THEIRS, source: 'external', subtype: 'bug', status: 'open', occurred_at: ago(1), source_ref: 'test/i1', lane: 'product', tag_ids: [] },
    ],
    unresolved_ingest: [{ id: 'u1', workspace_id: WS, status: 'pending', source: 'granola', kind: 'meeting', title: `${SECRET} call`, last_seen_at: ago(1), raw: { owner_user_id: OTHER } }],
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
    // Memory (GET-1152): a shared mention on the teammate's personal account, and the teammate's
    // personal mention of my account, which only they may read.
    memory_mentions: [
      { id: 'mm1', workspace_id: WS, owner_user_id: OTHER, source_kind: 'meeting', source_id: 'source://wispr/1', channel: 'call', spoken_name: SECRET, mention_kind: 'company',
        quote: `${SECRET} said yes`, share: 'main', tier: 'linked', standing: 'first_hand', visibility: 'shared', resolved_entity_id: THEIRS, said_at: ago(1), created_at: ago(1) },
      { id: 'mm2', workspace_id: WS, owner_user_id: OTHER, source_kind: 'meeting', source_id: 'source://wispr/2', channel: 'call', spoken_name: 'Mineco', mention_kind: 'company',
        quote: `${SECRET} heard Mineco is moving`, share: 'aside', tier: 'linked', standing: 'hearsay', visibility: 'personal', resolved_entity_id: MINE, said_at: ago(1), created_at: ago(1) },
      // My own open mentions whose names match the teammate's personal account and person: the
      // review list must not offer either as a candidate.
      { id: 'mm3', workspace_id: WS, owner_user_id: MEMBER, source_kind: 'meeting', source_id: 'source://wispr/3', channel: 'call', spoken_name: 'Zzsecret', mention_kind: 'company',
        quote: 'Zzsecret wants a call', share: 'main', tier: 'unresolved', method: 'none', standing: 'first_hand', visibility: 'personal', resolved_entity_id: null, said_at: ago(1), created_at: ago(1) },
      { id: 'mm4', workspace_id: WS, owner_user_id: MEMBER, source_kind: 'meeting', source_id: 'source://wispr/3', channel: 'call', spoken_name: 'Zzsecret', mention_kind: 'person',
        quote: 'Zzsecret asked about pricing', share: 'main', tier: 'unresolved', method: 'none', standing: 'first_hand', visibility: 'personal', resolved_entity_id: null, said_at: ago(1), created_at: ago(1) },
      { id: 'mm5', workspace_id: WS, owner_user_id: MEMBER, source_kind: 'meeting', source_id: 'source://wispr/4', channel: 'call', spoken_name: 'Zzsecret', mention_kind: 'company',
        quote: 'Zzsecret sent the order form', share: 'main', tier: 'unresolved', method: 'none', standing: 'first_hand', visibility: 'personal', resolved_entity_id: null, said_at: ago(1), created_at: ago(1) },
      // The teammate's own personal mentions: never in my review groups.
      { id: 'mm6', workspace_id: WS, owner_user_id: OTHER, source_kind: 'meeting', source_id: 'source://wispr/5', channel: 'call', spoken_name: SECRET, mention_kind: 'company',
        quote: `${SECRET} renewal talk`, share: 'main', tier: 'unresolved', method: 'none', standing: 'first_hand', visibility: 'personal', resolved_entity_id: null, said_at: ago(1), created_at: ago(1) },
    ],
    // Review groups (GET-1152 cold start): mine, whose stored record is the teammate's personal account
    // (proposed before it was theirs), and the teammate's own.
    memory_review_groups: [
      { id: 'a1000000-0000-4000-8000-000000000001', workspace_id: WS, owner_user_id: MEMBER, group_key: 'g1', mention_kind: 'company', mention_ids: ['mm3', 'mm5'],
        descriptors: ['place:london'], candidate_entity_id: THEIRS, status: 'open', created_at: ago(1) },
      { id: 'a1000000-0000-4000-8000-000000000002', workspace_id: WS, owner_user_id: OTHER, group_key: 'g2', mention_kind: 'company', mention_ids: ['mm6', 'mm1'],
        descriptors: ['org:zzsecretcorp'], candidate_entity_id: THEIRS, status: 'open', created_at: ago(1) },
    ],
  };
});

// private_entity_ids, as the migration computes it (2026_11_03_private_entities.sql).
const CRM_KINDS = new Set(['hubspot', 'salesforce', 'pipedrive', 'attio', 'crm']);
db.rpc.private_entity_ids = ({ p_workspace, p_viewer }) => {
  const t = db.tables;
  const owners = new Map();
  const own = (id, u) => { if (!u) return; if (!owners.has(id)) owners.set(id, new Set()); owners.get(id).add(u); };
  for (const c of t.claims ?? []) {
    if (c.workspace_id !== p_workspace || c.property !== 'relationship_owner' || c.invalid_at) continue;
    const v = c.value ?? {};
    for (const u of [v.primary, v.assigned, ...(v.members ?? []).map((m) => m.user_id)]) own(c.entity_id, u);
  }
  for (const r of t.relationships ?? []) {
    if (r.workspace_id === p_workspace && ['works_at', 'belongs_to'].includes(r.type) && !r.valid_to && owners.has(r.from_entity_id)) {
      for (const u of owners.get(r.from_entity_id)) own(r.to_entity_id, u);
    }
  }
  const company = new Set([
    ...(t.entity_identifiers ?? []).filter((i) => i.workspace_id === p_workspace && CRM_KINDS.has(i.kind)).map((i) => i.entity_id),
    ...(t.claims ?? []).filter((c) => c.workspace_id === p_workspace && c.property === 'is_shared' && !c.invalid_at && c.value === true).map((c) => c.entity_id),
  ]);
  const typeOf = new Map((t.entities ?? []).map((e) => [e.id, e.type]));
  const hidden = [...owners].filter(([id, us]) => !company.has(id) && (!p_viewer || !us.has(p_viewer))).map(([id]) => id);
  const out = hidden.filter((id) => ['company', 'person'].includes(typeOf.get(id))).map((id) => ({ entity_id: id, kind: typeOf.get(id) === 'company' ? 'account' : 'person' }));
  for (const r of t.relationships ?? []) {
    if (r.type === 'belongs_to' && !r.valid_to && typeOf.get(r.from_entity_id) === 'deal' && hidden.includes(r.to_entity_id) && !company.has(r.from_entity_id)) out.push({ entity_id: r.from_entity_id, kind: 'deal' });
  }
  return out;
};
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
  ['POST', '/v2/score', { focus: THEIRS }],
  ['POST', '/v2/score', { focus: 'theirs.example' }],
  ['POST', '/v2/scores', { ids: [THEIRS, THEM_P] }],
  ['GET', '/v2/assignments'],
  ['GET', '/v2/changes'],
  ['GET', '/v2/accounts/outlook'],
  ['GET', `/v2/accounts/${THEIRS}/people`],
  ['POST', '/v2/context', { focus: 'theirs.example' }],
  ['POST', '/v2/context', { focus: 'them@theirs.example' }],
];
const SESSION_ROUTES = [
  ['GET', `/api/companies/list?workspaceId=${WS}`],
  ['GET', `/api/companies/list?workspaceId=${WS}&q=Zz`],
  ['GET', `/api/companies/${THEIRS}/detail?workspaceId=${WS}`],
  ['GET', `/api/companies/${THEIRS}/deals?workspaceId=${WS}`],
  ['GET', `/api/companies/${THEIRS}/signals?workspaceId=${WS}`],
  ['GET', `/api/companies/${THEIRS}/intel-timeline?workspaceId=${WS}`],
  ['GET', `/api/companies/${THEIRS}/account-health?workspaceId=${WS}`],
  ['GET', `/api/companies/deals?workspaceId=${WS}`],
  ['GET', `/api/contacts?workspaceId=${WS}`],
  ['GET', `/api/contacts?workspaceId=${WS}&search=Zz`],
  ['GET', `/api/contacts/${THEM_P}?workspaceId=${WS}`],
  ['GET', `/api/contacts/counts?workspaceId=${WS}`],
  ['POST', `/api/account-overview?workspaceId=${WS}`, { workspaceId: WS, ids: [THEIRS, MINE] }],
  ['GET', `/api/tasks?workspaceId=${WS}`],
  ['GET', `/api/tasks?workspaceId=${WS}&team=1`],
  ['GET', `/api/tasks/account/${THEIRS}?workspaceId=${WS}`],
  ['GET', `/api/mind/account/${THEIRS}?workspaceId=${WS}`],
  ['GET', `/api/home?workspaceId=${WS}`],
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
  ['GET', `/api/memory/${THEIRS}`],
  ['GET', `/api/memory/${MINE}`],
  ['GET', `/api/memory/review?workspaceId=${WS}`],
  ['GET', `/api/memory/review?entityId=${MINE}`],
  ['GET', `/api/memory/review/groups?workspaceId=${WS}`],
];

const leaks = (r) => (r.status >= 500 ? `${r.status} ${r.text.slice(0, 200)}`
  : r.text.includes(THEIRS) || r.text.includes(THEM_P) || r.text.includes(DEAL_THEIRS) ? `an outside id came back: ${r.text.slice(0, 300)}`
    : r.text.includes(SECRET) ? `outside content came back: ${r.text.slice(0, 300)}` : null);

const CALLERS = {
  'admin key': () => keyHeaders({ scope: 'admin' }),
  'member key': () => keyHeaders(),
  'read-only key': () => keyHeaders({ capability: 'read_only' }),
  'viewer key': () => keyHeaders({ owner_user_id: VIEWER }),
  'OAuth app': () => oauthHeaders(),
};
for (const [who, headers] of Object.entries(CALLERS)) {
  for (const [method, path, body] of ROUTES) {
    test(`${who}: ${method} ${path} ${body ? JSON.stringify(body).slice(0, 40) : ''} stays out of a teammate's personal records`, async () => {
      assert.equal(leaks(await call(method, path, body, await headers())), null);
    });
  }
}

for (const [method, path, body] of SESSION_ROUTES) {
  test(`admin session: ${method} ${path.split('?')[0]}${path.includes('q=') || path.includes('search=') ? ' (search)' : ''}${path.includes('team=') ? ' (team)' : ''} stays out of a teammate's personal records`, async () => {
    assert.equal(leaks(await call(method, path, body ?? null, await sessionHeaders())), null);
  });
}


// Proof the checks above can fail: once the teammate shares the account, the same reads return it.
test('the contract can fail: shared, the same reads return the account', async () => {
  db.tables.claims.push(
    { id: 's1', workspace_id: WS, entity_id: THEIRS, property: 'is_shared', value: true, invalid_at: null },
    { id: 's2', workspace_id: WS, entity_id: THEM_P, property: 'is_shared', value: true, invalid_at: null },
  );
  const r = await call('GET', `/v2/accounts/${THEIRS}`, null, await keyHeaders({ scope: 'admin' }));
  assert.ok(r.text.includes(SECRET), r.text.slice(0, 200));
});

test('in the CRM, it is the company\'s: everyone reads it', async () => {
  db.tables.entity_identifiers = [{ workspace_id: WS, entity_id: THEIRS, kind: 'hubspot', value: '1' }];
  const r = await call('GET', `/v2/accounts/${THEIRS}`, null, await keyHeaders());
  assert.ok(r.text.includes(SECRET), r.text.slice(0, 200));
});

test('a workspace key reads as the team: nobody\'s personal records, mine included', async () => {
  const team = await keyHeaders({ owner_user_id: null, scope: 'admin' });
  for (const id of [MINE, THEIRS]) {
    const r = await call('GET', `/v2/accounts/${id}`, null, team);
    assert.ok(r.status === 404 || !r.text.includes(id === MINE ? 'Mineco' : SECRET), `${id}: ${r.status} ${r.text.slice(0, 200)}`);
  }
});

test('the owner still reads their own personal account', async () => {
  const r = await call('GET', `/v2/accounts/${MINE}`, null, await keyHeaders({ scope: 'admin' }));
  assert.ok(r.text.includes('Mineco'), r.text.slice(0, 200));
});

// The checks above pass on a refusal too. These reads answer the admin; only what is theirs is gone.
test('the admin\'s own reads answer, with their own account in them', async () => {
  const session = await sessionHeaders();
  const bad = [];
  for (const [method, path, body] of SESSION_ROUTES) {
    if (path.includes(THEIRS) || path.includes(THEM_P)) continue;
    const r = await call(method, path, body ?? null, session);
    if (r.status >= 400) bad.push(`${r.status} ${method} ${path.split('?')[0]} ${r.text.slice(0, 80)}`);
  }
  assert.deepEqual(bad, []);
  const list = await call('GET', `/api/companies/list?workspaceId=${WS}&q=Mine`, null, session);
  assert.ok(list.text.includes('Mineco'), list.text.slice(0, 200));
});

test('a teammate\'s personal account and person answer 404 on their own pages', async () => {
  const session = await sessionHeaders();
  for (const path of [`/api/companies/${THEIRS}/detail?workspaceId=${WS}`, `/api/contacts/${THEM_P}?workspaceId=${WS}`, `/v2/accounts/${THEIRS}`]) {
    const r = await call('GET', path, null, path.startsWith('/v2') ? await keyHeaders({ scope: 'admin' }) : session);
    assert.equal(r.status, 404, `${path}: ${r.status} ${r.text.slice(0, 120)}`);
  }
});

// ── Share with company (GET-1143) ───────────────────────────────────────────
const shareAs = async (user, kind, ids, shared = true) =>
  call('POST', `/api/${kind}/share`, { workspaceId: WS, ids, shared }, await sessionHeaders(user));
const isShared = (id) => (db.tables.claims ?? []).some((c) => c.entity_id === id && c.property === 'is_shared' && !c.invalid_at && c.value === true);
const asOther = () => { db.tables.users.push({ id: OTHER, supabase_user_id: OTHER, email: `${OTHER}@example.com`, team_id: TEAM, team: { id: TEAM } }); };

test('sharing my account shares its people I can see, and the teammate then reads them', async () => {
  db.tables.relationships.push({ id: 'r5', workspace_id: WS, from_entity_id: ME_P, to_entity_id: MINE, type: 'works_at', valid_to: null });
  asOther();
  assert.equal((await call('GET', `/api/companies/${MINE}/detail?workspaceId=${WS}`, null, await sessionHeaders(OTHER))).status, 404, 'personal first');
  const r = await shareAs(MEMBER, 'companies', [MINE]);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.results.map((x) => [x.ok, x.people]), [[true, 1]]);
  assert.ok(isShared(MINE) && isShared(ME_P));
  forgetPrivateIds();
  const seen = await call('GET', `/api/companies/${MINE}/detail?workspaceId=${WS}`, null, await sessionHeaders(OTHER));
  assert.notEqual(seen.status, 404, seen.text.slice(0, 200));
});

test('undo share on the account takes back the people it shared, not one shared on their own', async () => {
  db.tables.relationships.push({ id: 'r5', workspace_id: WS, from_entity_id: ME_P, to_entity_id: MINE, type: 'works_at', valid_to: null });
  await shareAs(MEMBER, 'companies', [MINE]);
  assert.ok(isShared(ME_P));
  const r = await shareAs(MEMBER, 'companies', [MINE], false);
  assert.equal(r.status, 200, r.text);
  assert.equal(isShared(MINE), false);
  assert.equal(isShared(ME_P), false);
  // A person shared by themselves stays shared when the account is taken back.
  await shareAs(MEMBER, 'contacts', [ME_P]);
  await shareAs(MEMBER, 'companies', [MINE]);
  await shareAs(MEMBER, 'companies', [MINE], false);
  assert.equal(isShared(ME_P), true);
});

test('a teammate\'s personal record cannot be shared, and saying so does not reveal it', async () => {
  const r = await shareAs(MEMBER, 'companies', [MINE, THEIRS]);
  assert.deepEqual(r.body.results.map((x) => x.ok ? 'ok' : x.error), ['ok', 'not_found']);
  assert.equal(isShared(THEIRS), false);
  const one = await call('POST', `/api/contacts/${THEM_P}/share`, { shared: true }, await sessionHeaders());
  assert.equal(one.status, 404);
  assert.equal(leaks(one), null);
});

test('only the seat a record is personal to, or an admin, undoes its share', async () => {
  db.tables.workspace_members[0].role = 'member';
  db.tables.claims.push({ id: 's9', workspace_id: WS, entity_id: THEM_P, property: 'is_shared', value: true, invalid_at: null });
  forgetPrivateIds();
  const r = await call('POST', `/api/contacts/${THEM_P}/share`, { shared: false }, await sessionHeaders());
  assert.equal(r.status, 403, r.text);
  assert.equal(isShared(THEM_P), true);
});

test('my review group whose record is now a teammate\'s personal one is not offered, nor is the record (GET-1152)', async () => {
  const r = await call('GET', `/api/memory/review/groups?workspaceId=${WS}`, null, await sessionHeaders());
  assert.equal(r.status, 200, r.text);
  // Review is only real decisions: with no record the viewer may open, the group is not one.
  assert.deepEqual(r.body.groups.map((g) => [g.id, g.candidate]), []);
  assert.equal(leaks(r), null);
});
