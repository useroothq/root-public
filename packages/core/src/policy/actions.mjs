// What each role may do (GET-1111): one table, read by the API's refusals and by what MCP lists.
// A tool has one rule per thing it does, so `rules` stays readable by a viewer while writing a rule
// takes an admin. Each rule names the lowest role allowed. Owner counts as admin. A key is never
// more than its person, and a read-only key is never more than a viewer.

const RANK = { viewer: 1, member: 2, admin: 3 };

export const TOOL_RULES = {
  whoami: { use: 'viewer' }, find: { use: 'viewer' }, brief: { use: 'viewer' }, activity: { use: 'viewer' },
  // my_desk absorbed the assignment log and its rollback (GET-1498), so it is no longer a pure read:
  // anyone reads their desk, an operator reads the log and puts a change back. /v2/changes guards
  // that itself (changesV2Router.use(operator)), so a member is refused there, not here.
  skills: { read: 'viewer', write: 'admin' },
  get_account: { use: 'viewer' }, deals: { use: 'viewer' },
  // Reads only; the Permissions settings decide what comes back (GET-1271).
  conversations: { use: 'viewer' },
  // Pulse and the one search box (GET-1284, GET-1287): reads, so anyone who may read.
  pulse: { use: 'viewer' }, search: { use: 'viewer' },
  record: { use: 'member' },
  // A rep's agent isn't offered how the company scores or where its events go (GET-1121).
  // set_icp and rules are brain actions on MCP since GET-1712; these rows still guard their routes and actions.
  set_icp: { use: 'admin' }, assign: { use: 'admin' },
  // Not an MCP tool any more: the in-app agent's and /v2/brain's.
  write_brain: { use: 'admin' },
  // Not an MCP tool since GET-1498 either (save_page went), but the in-app agent's present_document and
  // present_brief still write a page a member keeps, so the rule they name has to exist (GET-1494).
  pages: { read: 'viewer', write: 'member' },
  // Personal & workspace documents on MCP (GET-1941): anyone reads visible docs; members save personal or workspace docs.
  documents: { read: 'viewer', write: 'member' },
  score: { read: 'viewer', write: 'member' },
  tasks: { read: 'viewer', write: 'member' },
  inbox: { read: 'viewer', write: 'member' },
  // The GTM Brain (GET-1400): anyone reads it; a member suggests, accepts and dismisses; writing an
  // item directly is an admin's (it is how the whole team sells).
  brain: { read: 'viewer', propose: 'member', decide: 'member', write: 'admin' },
  rules: { read: 'viewer', write: 'member' },
  webhooks: { read: 'admin', write: 'admin' },
  // Any member makes a personal one; sharing it is an admin's (lib/routineVisibility.mjs).
  workflows: { read: 'viewer', write: 'member' },
  // The fields and the records that carry them, one tool since GET-1498: anyone reads the model, any
  // member keeps records, and changing the model itself stays an admin's (/v2/fields/scaffold guards it).
  records: { read: 'viewer', write: 'member' },
  dashboards: { read: 'viewer', write: 'member' },
  // Read-only SQL over the warehouse views (GET-1616), held to the caller's book (GET-1645): anyone who may read.
  sql: { read: 'viewer' },
  // Read-only script tools a Cloud build may add (GET-1636): anyone who may read.
  // Code Mode (api_search, execute) retired in favour of sql and metrics.
  // Whole-workspace reports computed in code (GET-1665). Listed for anyone who may read; /v2/report is a
  // whole-workspace path, so on a closed workspace the API itself refuses a member (routeAccess.mjs).
  // Renamed metrics in GET-1712 (numbers and definitions only); the old name stays while callers move.
  metrics: { use: 'viewer' }, reports: { use: 'viewer' },
  // The audit's interview answers (GET-1671): stated facts the team gives, so a member, like record.
  audit_answers: { use: 'member' },
};

// The in-app agent's tools, against the same table. A tool that only reads maps to null. A tool that
// writes names the rule it needs (complete_onboarding is null: it stamps the person's own seat, and
// its handler checks ctx.canOnboard). A tool in neither list is refused, and a test fails on it.
export const AGENT_TOOL_ACTIONS = {
  // Writes to the record.
  save_note: 'record.use', remember_account: 'record.use', record: 'record.use',
  // record_insight files what a conversation showed, as POST /v2/insights does: a member's write, like
  // record. It lost its own rule when the MCP tool went (GET-1302) while the agent kept the tool.
  record_insight: 'record.use',
  verify: 'record.use', score: 'score.write', present_document: 'pages.write', present_brief: 'pages.write',
  watch_account: 'tasks.write', run_play: 'tasks.write', run_skill: 'tasks.write', write_skill: 'tasks.write',
  propose_email: 'tasks.write', propose_linkedin_message: 'tasks.write', propose_linkedin_invite: 'tasks.write',
  schedule_automation: 'rules.write', update_automation: 'rules.write',
  // Writes to how the whole team works.
  write_brain: 'write_brain.use',
  set_workspace_pipelines: 'set_icp.use', set_workspace_stages: 'set_icp.use', set_workspace_profile: 'set_icp.use',
  write_icp: 'set_icp.use', write_company_overview: 'set_icp.use', build_icp_model: 'set_icp.use',
  train_icp_model: 'set_icp.use',
};
export const AGENT_READ_TOOLS = new Set([
  'connect_sources', 'show_backfill', 'ask_user', 'get_icp', 'get_foundation', 'whoami',
  'reporting', 'insights', 'crm_lookup', 'source_lookup', 'get_context', 'read_intelligence',
  'get_account', 'query', 'attention', 'win_loss_data', 'metrics', 'present_answer', 'crm_coverage_data',
  'customer_success_data', 'revenue_report_data', 'pipeline', 'deals', 'recommendations',
  'list_documents', 'read_document', 'explain_identity', 'provenance', 'assess', 'search', 'calendar', 'load_skill',
  'read_skill_reference', 'test_skill_triggers', 'read_brain', 'learn_preference', 'list_automations',
  'read_website', 'complete_onboarding', 'get_workspace_pipelines', 'icp_model_basis', 'get_workspace_stages', 'fetch_crm_stages',
]);

/** The rule an agent tool needs: a `tool.rule`, null for a read, undefined for a tool nobody listed. */
export function agentToolAction(name) {
  if (Object.hasOwn(AGENT_TOOL_ACTIONS, name)) return AGENT_TOOL_ACTIONS[name];
  return AGENT_READ_TOOLS.has(name) ? null : undefined;
}

/** The role a principal acts with today, or null when it has none we know. */
export function effectiveRole(principal) {
  if (!principal) return null;
  if (principal.kind === 'system') return 'admin';
  const role = principal.role === 'owner' ? 'admin' : principal.role;
  if (!RANK[role]) return null;
  return principal.capability === 'read_only' ? 'viewer' : role;
}

/** May this principal do this `tool.rule`? An action not in the table is refused. */
export function can(principal, action) {
  const [tool, rule, ...rest] = String(action).split('.');
  const need = rest.length || !Object.hasOwn(TOOL_RULES, tool) ? undefined
    : Object.hasOwn(TOOL_RULES[tool], rule) ? TOOL_RULES[tool][rule] : undefined;
  const role = effectiveRole(principal);
  return !!need && !!role && RANK[role] >= RANK[need];
}

/** The tools this principal can do anything with: what MCP lists for them. */
export function toolsFor(principal) {
  return Object.keys(TOOL_RULES).filter((tool) => Object.keys(TOOL_RULES[tool]).some((rule) => can(principal, `${tool}.${rule}`)));
}
