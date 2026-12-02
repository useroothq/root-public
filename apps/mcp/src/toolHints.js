// What each tool does to the workspace, for MCP clients (GET-1061). A client asks before a write
// only if the tool says it writes, so this is what makes that prompt appear. A tool not listed here
// is assumed to write. Who sees which tool is the API's call: see allowedTools.

const READ = { readOnlyHint: true };
const ADDS = { readOnlyHint: false, destructiveHint: false };
const OVERWRITES = { readOnlyHint: false, destructiveHint: true };

export const TOOL_HINTS = {
  whoami: READ, find: READ, context: READ, activity: READ,
  get_account: READ, deals: READ, conversations: READ, pulse: READ, search: READ, sql: READ,
  score: ADDS, record: ADDS,
  set_icp: OVERWRITES, assign: OVERWRITES,
  // my_desk saves a skill and rolls an assignment back (GET-1498), so it is not a read any more.
  my_desk: OVERWRITES,
  tasks: ADDS, inbox: ADDS, rules: OVERWRITES,
  // brain writes the ICP and the rules too since GET-1712.
  brain: OVERWRITES, webhooks: OVERWRITES,
  // `plays`, and `workflows` as the same tool under its old name (GET-1497).
  plays: OVERWRITES, workflows: OVERWRITES,
  records: OVERWRITES, dashboards: OVERWRITES,
  // Read-only script tools a Cloud build may add (GET-1636).
  api_search: READ, execute: READ,
  // The numbers computed in code (GET-1665), `reports` until GET-1712.
  metrics: READ, reports: READ,
  // The audit interview's answers (GET-1671): kept as stated facts, and a defining one becomes a Brain suggestion.
  audit_answers: ADDS,
};

// What a client shows for each tool (GET-1304): Grok made "Conversationsed" out of the bare name.
export const TOOL_TITLES = {
  search: 'Search memory', pulse: 'Read Pulse', conversations: 'Read conversation', get_account: 'Open account',
  deals: 'Check deals', inbox: 'Check Inbox', brain: 'GTM Brain', tasks: 'Tasks', record: 'Record',
  whoami: 'Who am I', find: 'Find', context: 'Get context', activity: 'Activity', sql: 'Run SQL',
  metrics: 'Get metrics', audit_answers: 'Answer the audit',
};

export const toolHints = (name) => ({ ...(TOOL_HINTS[name] ?? { readOnlyHint: false }), ...(TOOL_TITLES[name] ? { title: TOOL_TITLES[name] } : {}) });

/** The tools this caller's role can use, from the API's one table (GET-1111). Null when the check
 *  fails: then nothing is hidden, and the API still refuses what the role can't do. */
export async function allowedTools(whoami, { timeoutMs = 3000 } = {}) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    const tools = (await Promise.race([whoami(), late]))?.you?.tools;
    return Array.isArray(tools) ? new Set(tools) : null;
  } catch { return null; }
  finally { clearTimeout(timer); }
}

// Tools that were renamed (GET-1131). Installed plugins and saved skills still call the old names, so a
// call under one reaches the new tool. tools/list only ever shows the new names.
// `insights` and `get_insights` retired into pulse (GET-1299), and pulse into search (GET-1712).
// GET-1712 cut the list to the everyday set: get_account folded into context, deals into find, pulse into
// search, set_icp and rules into brain, and reports was renamed metrics. Every old name lands on its new
// home with its arguments moved (movedArgs), on stdio and hosted alike. A name whose target is off the
// default list (activity, inbox, records, plays) gets upgradePath.js's pointer unless toolset=all.
export const OLD_TOOL_NAMES = {
  data_model: 'records', get_context: 'context', query: 'activity', attention: 'inbox', priorities: 'inbox',
  get_insights: 'search', insights: 'search', pulse: 'search',
  get_account: 'context', deals: 'find', set_icp: 'brain', rules: 'brain', reports: 'metrics',
  workflows: 'plays',
};

/** An old insights call as a pulse call: its kind becomes a tag, its account a focus. Pure. */
const INSIGHT_KIND = { objection: 'objection', feature: 'feature_ask', bug: 'bug', friction: 'friction', pricing: 'pricing', praise: 'praise', partners: 'comparison', buyers: 'buying_signal' };
export function insightArgs(args = {}) {
  const out = {};
  const tag = INSIGHT_KIND[args?.subtype];
  if (tag) out.tag = tag;
  if (args?.focus) out.focus = args.focus;
  if (args?.limit) out.limit = args.limit;
  return out;
}

/** An old tool's arguments, as its new home takes them. Pure. */
export function movedArgs(old, args) {
  const a = args ?? {};
  switch (old) {
    case 'insights': case 'get_insights': return { ...insightArgs(a), pulse: true };
    // Pulse's reads are search { pulse: true } (GET-1712).
    case 'pulse': return { ...a, pulse: true };
    // attention and priorities folded into inbox (GET-1498) as its own action, so the old call
    // still gets the wider read it asked for and not the Inbox's list of people.
    case 'attention': case 'priorities': return { ...a, action: 'attention' };
    // The full record is context { intent: 'full_record' } (GET-1712).
    case 'get_account': { const { id, intent: _shape, ...rest } = a; return { ...rest, focus: id ?? a.focus, intent: 'full_record' }; }
    // Deal health and odds to close are find { kind: 'outlook' } (GET-1712).
    case 'deals': { const { account, ...rest } = a; return { ...rest, kind: 'outlook', ...(account ? { filters: { account } } : {}) }; }
    case 'set_icp': return { ...a, action: 'set_icp' };
    case 'rules': { const { action, ...rest } = a; return { ...rest, action: 'rules', ...(action ? { rule_action: action } : {}) }; }
    default: return args;
  }
}

/** A JSON-RPC body with any old tool name in tools/call replaced. Pure. */
export function withCurrentToolNames(body) {
  const fix = (m) => {
    const old = m?.method === 'tools/call' ? m.params?.name : undefined;
    const now = old && Object.hasOwn(OLD_TOOL_NAMES, old) ? OLD_TOOL_NAMES[old] : undefined;
    if (!now) return m;
    return { ...m, params: { ...m.params, name: now, arguments: movedArgs(old, m.params.arguments) } };
  };
  return Array.isArray(body) ? body.map(fix) : fix(body);
}

/** Does this JSON-RPC body ask for the tool list? */
/** Does this request list or run prompts? Then the server needs this person's skills. */
export function wantsPrompts(body) {
  return (Array.isArray(body) ? body : [body]).some((m) => m?.method === 'prompts/list' || m?.method === 'prompts/get');
}

/** A skill's slash command: "Call prep" is call-prep. Two skills of one name get a number. Pure. */
export function skillCommands(skills, taken = ['start']) {
  const used = new Set(taken);
  return skills.flatMap((s) => {
    const base = String(s.title ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
    if (!base) return [];
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
    used.add(name);
    return [{ name, id: s.id, title: s.title }];
  });
}

export function wantsToolList(body) {
  return (Array.isArray(body) ? body : [body]).some((m) => m?.method === 'tools/list');
}
