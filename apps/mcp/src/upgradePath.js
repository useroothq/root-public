// The upgrade path for old plugin installs (GET-1666). Names the retired plugin on purpose, so
// scripts/check-root-brand.mjs excludes this file as explicit upgrade tooling.

// Tools that were removed with no successor of the same shape (GET-1666). Older plugin installs
// (opennous 0.13 and before) and saved skills still call them; a call gets this answer, not a raw
// "Tool not found", so the agent can tell the user what to do. Each says what does the job now.
// Renamed and folded tools are in OLD_TOOL_NAMES (toolHints.js) and still work; these are never listed.
export const RETIRED_TOOLS = {
  record_insight: 'record (you observe; Root derives the insight)',
  record_closed_deals: 'connect the CRM: decided deals train the ICP after each sync',
  record_signal: 'record',
  get_workspace_status: 'whoami (it returns the next setup step)',
  set_workspace_profile: 'brain { action: "setup" }',
  get_playbook: 'brain { action: "read" }',
  sync_playbook: 'brain { action: "propose" }',
  sync_icp: 'brain { action: "write", path: "brain/icp/core.md", text }',
  get_icp: 'brain { action: "read" } for the ICP',
  export_icp_model: 'score',
  get_icp_model: 'score',
  build_scoring_model: 'brain { action: "write", path: "brain/icp/core.md", text } (it builds the model on a fresh workspace)',
  save_note: 'record',
  search_notes: 'search',
  get_action_items: 'the Tasks list in the app; record logs a new commitment',
  verify: 'context { focus, intent: "full_record" }',
  connect_integration: 'the Integrations page in the app',
  configure_crm_sync: 'the Integrations page in the app',
  sync_crm_now: 'the Integrations page in the app',
  set_trigger: 'nothing for now: Plays are coming soon',
  list_triggers: 'nothing for now: Plays are coming soon',
  rev_plays: 'nothing for now: Plays are coming soon',
  get_routing_preferences: 'my_desk',
  scrape_engagers: 'nothing for now: Plays are coming soon',
  // Off the default list since GET-1712, so the agent's context holds about half the tool text. Their
  // /v2 routes are untouched, and ?toolset=all (hosted) or ROOT_TOOLSET=all (stdio) still lists and
  // serves them for power users. A call on the default list gets the pointer below.
  activity: 'search for what was said, find for lists, or sql for counts across many accounts',
  inbox: 'find { kind: "accounts", filters: { last_activity_before: "14d" } } for who went quiet, or context { focus } for one account',
  tasks: 'the Tasks list in the app; record logs a new commitment',
  assign: 'my_desk for the team\'s skills; assigning is done in the app',
  records: 'find and context to read records, record to add what you learned',
  plays: 'nothing for now: Plays are coming soon',
  webhooks: 'the Webhooks settings in the app',
  execute: 'sql for questions across many accounts',
  api_search: 'sql for questions across many accounts',
  // Off the default list since GET-1791: no one called it. A team rule goes into the GTM Brain's BRAIN.md instead.
  rules: 'brain { action: "propose", path: "brain/BRAIN.md", text } for a rule the team follows',
};

/** Tools still served with toolset=all, off the default list since GET-1712. */
export const UNLISTED_TOOLS = new Set(['activity', 'inbox', 'tasks', 'assign', 'records', 'plays', 'webhooks', 'execute', 'api_search', 'rules']);

/** "Use X instead.", or for a job with no tool yet ("nothing for now: …") that sentence itself. Pure. */
const pointer = (instead) => !instead ? '' : instead.startsWith('nothing') ? `${instead[0].toUpperCase()}${instead.slice(1)}. ` : `Use ${instead} instead. `;

/** The answer to a call to a retired tool. `called` is the name the caller used, when a rename led here. Pure. */
export function retiredToolResult(name, called = name) {
  const instead = RETIRED_TOOLS[name];
  if (UNLISTED_TOOLS.has(name)) {
    return {
      isError: true,
      content: [{ type: 'text', text:
        `\`${called}\` is no longer one of Root's default tools. ` +
        pointer(instead) +
        'To call it directly, connect with ?toolset=all on the hosted URL (or ROOT_TOOLSET=all for the local server).' }],
    };
  }
  return {
    isError: true,
    content: [{ type: 'text', text:
      `\`${called}\` was removed from Root, so this plugin or skill is out of date. ` +
      pointer(instead) +
      'Tell the user to update: in Claude Code, `/plugin uninstall opennous@opennous` if the old plugin is installed, then ' +
      '`/plugin marketplace add useroothq/root-plugin` and `/plugin install root@root`. Call `whoami` to see where setup stands.' }],
  };
}
