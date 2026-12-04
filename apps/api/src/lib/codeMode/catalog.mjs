// Code Mode's read API (GET-1636): what a script may call, and nothing else.
//
// Each entry is one /v2 read the MCP tools already use, named the way a script reads it
// (`api.deals({...})`). The sandbox can only dispatch names in this list, so a script can't
// write: writes stay the plain `record` tool, one visible verb. Three POSTs are here because they
// are reads with a body (context, query, sql); nothing else may POST.
//
// `sig` is the TypeScript the agent sees through api_search. Keep it short and honest: the
// shapes are what the route returns today, not a promise of more.

/** @typedef {{ name: string, method: 'GET'|'POST', path: string, pathParams?: string[], fixed?: Record<string,string>, rename?: Record<string,string>, about: string, sig: string, tags: string }} ApiEntry */

/** @type {ApiEntry[]} */
export const CATALOG = [
  {
    name: 'whoami', method: 'GET', path: '/v2/workspace/whoami',
    about: 'Who this key acts as: workspace, scope, GTM role(s), usage left.',
    sig: 'whoami(): Promise<{ workspace: object, scope: string, roles: string[] }>',
    tags: 'identity key scope role usage',
  },
  {
    name: 'people', method: 'GET', path: '/v2/people',
    rename: { stage: 'pipeline_stage' },
    about: 'List people. Filters: search, stage, source, status, has_email, has_linkedin, email, linkedin_url, icp_fit, min_icp_score, last_activity_before/after (e.g. "30d"), account, include_all (cold leads too). Sorts: last_activity, last_activity_asc, icp_score, icp_score_asc, recently_added. limit max 1000, offset.',
    sig: 'people(f?: { search?: string, stage?: string, account?: string, icp_fit?: boolean, min_icp_score?: number, last_activity_before?: string, last_activity_after?: string, include_all?: boolean, sort?: string, limit?: number, offset?: number }): Promise<{ people: Person[], has_more: boolean, offset: number }>',
    tags: 'people persons contacts list filter find who leads',
  },
  {
    name: 'accounts', method: 'GET', path: '/v2/accounts',
    about: 'List accounts. Filters: search, stage, icp_fit, min_icp_score, owner, country, has_open_deal, last_activity_before/after, include_all. Sorts: last_activity, icp_score, pipeline_value, health, win_chance. limit max 200, offset.',
    sig: 'accounts(f?: { search?: string, stage?: string, icp_fit?: boolean, min_icp_score?: number, owner?: string, country?: string, has_open_deal?: boolean, last_activity_before?: string, last_activity_after?: string, include_all?: boolean, sort?: string, limit?: number, offset?: number }): Promise<{ accounts: Account[], has_more: boolean, offset: number }>',
    tags: 'accounts companies list filter find quiet icp',
  },
  {
    name: 'deals', method: 'GET', path: '/v2/deals',
    about: 'List CRM deals. Filters: account, pipeline, status (open|won|lost), stage, owner, closing_within_days, min_amount, implied. Sorts: last_activity, close_date, amount, win_probability. limit max 200, offset. No text search.',
    sig: 'deals(f?: { account?: string, status?: "open"|"won"|"lost", stage?: string, owner?: string, pipeline?: string, closing_within_days?: number, min_amount?: number, implied?: boolean, sort?: string, limit?: number, offset?: number }): Promise<{ deals: Deal[], has_more: boolean, offset: number }>',
    tags: 'deals pipeline opportunities opportunity list won lost closing amount',
  },
  {
    name: 'account', method: 'GET', path: '/v2/accounts/:id', pathParams: ['id'], fixed: { compress: '1' },
    about: 'One full account record: every claim with confidence and freshness, plus ranked activity. id = email, domain, entity UUID, LinkedIn URL or name (a name can come back { status: "ambiguous", candidates }).',
    sig: 'account(a: { id: string, intent?: "meeting_prep"|"call_prep"|"account_review"|"follow_up"|"draft_email" }): Promise<{ entity_id: string, claims: Claim[], activity: object[] } | { status: "ambiguous", candidates: object[] }>',
    tags: 'account record claims facts one person company',
  },
  {
    name: 'context', method: 'POST', path: '/v2/context',
    about: 'Engineered context for one focus and one task: ranked claims, timeline, stakeholders, predictions, ICP fit.',
    sig: 'context(a: { focus: string, intent?: string, budget_tokens?: number }): Promise<object>',
    tags: 'context brief prep focus engineered',
  },
  {
    name: 'outlook', method: 'GET', path: '/v2/accounts/:id/outlook', pathParams: ['id'],
    about: 'One account\'s deal health and how likely it is to close, and why.',
    sig: 'outlook(a: { id: string, within_days?: number }): Promise<object>',
    tags: 'deal health win probability close likely forecast one account',
  },
  {
    name: 'pipelineOutlook', method: 'GET', path: '/v2/accounts/outlook',
    about: 'The open deals ranked by how likely they are to close within N days (max 25).',
    sig: 'pipelineOutlook(a?: { within_days?: number, limit?: number }): Promise<object>',
    tags: 'pipeline forecast ranked close likely deals health',
  },
  {
    name: 'conversations', method: 'GET', path: '/v2/conversations',
    about: 'Conversation cards (calls, emails, meetings). Filters: account, person (entity ids), tags, call_type, since, until (ISO), relationship, limit (max 50).',
    sig: 'conversations(f?: { account?: string, person?: string, tags?: string[], call_type?: string, since?: string, until?: string, relationship?: string, limit?: number }): Promise<{ conversations: Conversation[] }>',
    tags: 'conversations calls meetings emails transcript list',
  },
  {
    name: 'searchConversations', method: 'GET', path: '/v2/conversations/search',
    about: 'Search what was said across calls: summaries and passages ranked by meaning. Same filters as conversations, plus search and recency.',
    sig: 'searchConversations(f: { search: string, recency?: boolean, account?: string, since?: string, until?: string, limit?: number }): Promise<object>',
    tags: 'search calls transcript said passages quote semantic',
  },
  {
    name: 'conversationSource', method: 'GET', path: '/v2/conversations/source',
    about: 'Read the words of one source (source://...). find narrows to passages around a phrase; offset pages a long transcript.',
    sig: 'conversationSource(a: { ref: string, find?: string, offset?: number }): Promise<object>',
    tags: 'transcript source read words quote',
  },
  {
    name: 'pulse', method: 'GET', path: '/v2/pulse',
    about: 'Topics and points heard across calls: objections, feature asks, pricing, competitors. Filters: q, topic, focus, tag (objection|feature_ask|bug|friction|pricing|praise|comparison|buying_signal|churn_risk|referral), side, limit (max 100).',
    sig: 'pulse(f?: { q?: string, topic?: string, focus?: string, tag?: string, side?: "buyers"|"all", limit?: number }): Promise<object>',
    tags: 'pulse topics objections feature asks pricing competitors themes market',
  },
  {
    name: 'query', method: 'POST', path: '/v2/query',
    about: 'Activity and facts across many entities: scope { kind, property, source, entity_id, since_days, from, to, order, limit, facts }, without {...} to subtract a set, return "observations"|"entities", question for semantic ranking.',
    sig: 'query(a: { scope?: object, without?: object, return?: "observations"|"entities", question?: string }): Promise<object>',
    tags: 'query activity facts across rollup observations emails replied meetings',
  },
  {
    // GET-1646: read-only SQL through POST /v2/sql with the caller's key, so it is held to the same
    // book (GET-1645) and metered like any call.
    name: 'sql', method: 'POST', path: '/v2/sql',
    about: 'One read-only Postgres SELECT over the CRM warehouse, held to what this key may see. Views: accounts(crm_id, entity_id, name, domain, industry, country, lifecycle_stage, owner_id, created_at, properties), people(crm_id, entity_id, email, name, job_title, company_name, lifecycle_stage, owner_id), deals(crm_id, entity_id, name, amount, currency, stage, stage_label, close_date, opened_at, won_reason, lost_reason, owner_id, account_entity_id, archived, properties), activities(type, occurred_at, title, direction, status, duration_ms, owner_id), deal_stage_history(deal_crm_id, deal_entity_id, stage, stage_label, changed_at), sync_runs(status, started_at, finished_at, counts). stage is canonical (closed_won, closed_lost, ...); properties is jsonb (->>). Plain built-in functions only. limit default 1000, max 5000.',
    sig: 'sql(a: { query: string, limit?: number }): Promise<{ columns: string[], rows: unknown[][], row_count: number, truncated: boolean, ms: number }>',
    tags: 'sql select query warehouse count sum average group by cohort trend month revenue table accounts people deals activities deal_stage_history sync_runs',
  },
  {
    // GET-1665: the reports whose arithmetic is done in code. A script narrates them; it never recounts.
    name: 'report', method: 'GET', path: '/v2/report/:kind', pathParams: ['kind'],
    about: 'A whole-workspace report, computed server side: kind "revenue" (funnel, conversion, cycle, leakage, recovery set; months 1-36), "crm_coverage" (what the CRM missed vs the conversations; since_days), "win_loss" (closed cohort, loss causes, competitors; months), "customer_success" (at-risk and expansion; limit), "metric" (one measure over a window: measure, since_days, group_by, channel), "forecast" (expected revenue for period month|quarter with the p10-p90 band, the deals carrying it, and since_last_snapshot), "audit" (the GTM audit check register: for each check the eligible, affected, rate, colour and samples, and a scorecard per area; area icp|pipeline|process|data_hygiene). Read `supports` first and never report a section it marks false; every cohort carries its n.',
    sig: 'report(a: { kind: "revenue"|"crm_coverage"|"win_loss"|"customer_success"|"metric"|"forecast"|"audit", area?: "icp"|"pipeline"|"process"|"data_hygiene", period?: "month"|"quarter", months?: number, since_days?: number, limit?: number, measure?: "touches"|"stage_moves"|"pipeline_by_stage"|"deals_closed"|"new_accounts"|"tasks_created"|"signals_raised", group_by?: string, channel?: string }): Promise<{ kind: string, as_of: string, params: object, supports?: object, provenance?: object } & Record<string, unknown>>',
    tags: 'report audit hygiene scorecard forecast commit revenue funnel conversion cycle leakage stalled win loss coverage crm missed customer success churn expansion metric touches stage moves closed pipeline',
  },
  {
    name: 'attention', method: 'GET', path: '/v2/attention',
    about: 'What needs attention now: accounts gone quiet, claims decayed.',
    sig: 'attention(a?: { limit?: number }): Promise<object>',
    tags: 'attention priorities quiet decayed focus today',
  },
  {
    name: 'inbox', method: 'GET', path: '/v2/inbox',
    about: 'Signals waiting on the user: replies owed, follow-ups, signals, stalled deals.',
    sig: 'inbox(f?: { kind?: "reply"|"followup"|"signal"|"stalled", limit?: number }): Promise<object>',
    tags: 'inbox replies follow ups owed stalled signals',
  },
  {
    name: 'tasks', method: 'GET', path: '/v2/action-items',
    about: 'Tasks from calls and emails. owner me|prospect|all, status open|done|all, focus, due today|week|all, limit (max 500).',
    sig: 'tasks(f?: { owner?: "me"|"prospect"|"all", status?: "open"|"done"|"all", focus?: string, due?: "today"|"week"|"all", limit?: number }): Promise<{ items: Task[] }>',
    tags: 'tasks todo to-do action items commitments promised owe',
  },
  {
    name: 'brain', method: 'GET', path: '/v2/gtm-brain',
    about: 'The GTM Brain overview: its folders and files.',
    sig: 'brain(): Promise<object>',
    tags: 'brain gtm strategy icp positioning motions plays playbook',
  },
  {
    name: 'brainSearch', method: 'GET', path: '/v2/gtm-brain/search',
    about: 'Search the GTM Brain\'s files.',
    sig: 'brainSearch(a: { q: string }): Promise<object>',
    tags: 'brain search strategy positioning objections handling',
  },
  {
    name: 'brainFile', method: 'GET', path: '/v2/gtm-brain/file',
    about: 'Read one GTM Brain file by path.',
    sig: 'brainFile(a: { path: string }): Promise<{ file: object }>',
    tags: 'brain file read playbook document',
  },
];

const BY_NAME = new Map(CATALOG.map((e) => [e.name, e]));

export function findApi(name) {
  return BY_NAME.get(name) ?? null;
}

/**
 * Turn a script's call into the HTTP request it stands for. Path params come out of args, the rest
 * go to the query (GET) or the body (POST). Throws on a missing path param.
 */
export function buildRequest(entry, args = {}) {
  const rest = { ...(args ?? {}) };
  let path = entry.path;
  for (const p of entry.pathParams ?? []) {
    const v = rest[p];
    if (v == null || v === '') throw new Error(`${entry.name} needs ${p}`);
    path = path.replace(`:${p}`, encodeURIComponent(String(v)));
    delete rest[p];
  }
  if (entry.method === 'POST') return { method: 'POST', path, body: rest };
  const query = {};
  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined || v === null || v === '') continue;
    if (k === 'include_all') { if (v === true) query.include = 'all'; continue; }
    const key = entry.rename?.[k] ?? k;
    query[key] = Array.isArray(v) ? v.join(',') : String(v);
  }
  Object.assign(query, entry.fixed ?? {});
  return { method: 'GET', path, query };
}

/**
 * The TypeScript the agent reads before it writes a script. With `q`, only entries whose name,
 * tags or description share a word with it (the whole catalog when nothing matches).
 */
export function declarations(q) {
  const words = String(q ?? '').toLowerCase().split(/[^a-z0-9_]+/).filter((w) => w.length > 2);
  let picked = CATALOG;
  let missed = false;
  if (words.length) {
    // A word matches inside the name, tags or description, or by its stem, so "company" finds
    // "companies" and "opportunity" finds "opportunities" (GET-1652).
    const hits = CATALOG.filter((e) => {
      const hay = `${e.name} ${e.tags} ${e.about}`.toLowerCase();
      const stems = new Set(hay.split(/[^a-z0-9_]+/).map(stem));
      return words.some((w) => hay.includes(w) || stems.has(stem(w)));
    });
    if (hits.length) picked = hits;
    else missed = true;
  }
  const lines = [
    '// Root read API. In a script: const r = await api.<name>(args). Read only.',
    '// Claims carry confidence (0-1) and freshness; keep them when you summarise.',
  ];
  if (missed) lines.push(`// Nothing matched "${String(q).slice(0, 80)}", so this is the whole API.`);
  lines.push('declare const api: {');
  for (const e of picked) lines.push(`  /** ${e.about} */`, `  ${e.sig};`);
  lines.push('};');
  return lines.join('\n');
}

/** A crude English stem: enough for plurals ("companies" ~ "company", "deals" ~ "deal"). */
function stem(w) {
  return w.length > 4 ? w.replace(/(ies|es|s|y)$/, '') : w.replace(/s$/, '');
}
