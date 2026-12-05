// Where setup stands and what to do next (GET-1666), for whoami. Pure.
//
// An agent in Claude or ChatGPT runs setup from here: whoami returns `next_step` (the one thing to do
// now: what, why, and the tool call or app page that does it) and `next_steps` (the whole ranked
// list). A workspace that is set up gets none. GET /v2/workspace/status keeps its long how-to list for
// the older setup flow; this is the short one, in the words of today's tools.
//
// The order is the onboarding in chat (GET-1675): the audit first when there is CRM data to read (it is
// what a new user came for), the GTM Brain from their website (they choose what goes in), then the
// Context Graph (email, meeting notes), which the user may skip and do later in the app. Root does not
// ask for a CRM sync during onboarding: the audit reads the CRM through the user's own agent (GET-1677).
// Steps marked `optional` are offered as "connect it now, or skip".

/**
 * @param setup   whoami's setup block: { onboarded, has_icp, crm_connected, email_connected,
 *                notetaker_connected, sync, brain: { setup }, audit_readings, audit_roadmaps }
 * @param opts    { tools: the tools this caller may use (null = unknown, all), appUrl, admin }
 * @returns       [{ id, what, why, do: { tool, args } | { open: url, choices?: [{ provider, label, open }] }, optional?, group?, skill? }]
 *                `skill`: the skill to open first (my_desk { skill }) and follow for this step.
 */
/** The skill the first audit and the roadmap follow (apps/api/src/systemSkills/gtm-audit). */
export const AUDIT_SKILL = 'system:gtm-audit';

/**
 * Names a sign-up made up (GET-1739): the workspace and the person named after the email address, or
 * the defaults ("My Workspace", "<name>'s Team"). A chat sign-up has no /welcome to fix them, so whoami
 * asks first. -> { your_name, workspace_name } (what to confirm), or null when both look real. Pure.
 */
export function identityToConfirm({ workspaceName = null, you = {} } = {}) {
  const local = String(you?.email ?? '').split('@')[0].trim().toLowerCase();
  const person = String(you?.name ?? '').trim();
  const ws = String(workspaceName ?? '').trim();
  const fromEmail = (v) => !!local && v.toLowerCase() === local;
  const your_name = !person || person.includes('@') || fromEmail(person);
  const workspace_name = !ws || fromEmail(ws) || /^my (workspace|team)$/i.test(ws) || /'s (team|workspace)$/i.test(ws) || ws.includes('@')
    || (!!person && ws.toLowerCase() === person.toLowerCase());
  return your_name || workspace_name ? { your_name, workspace_name } : null;
}

export function setupSteps(setup = {}, { tools = null, appUrl = 'https://app.useroothq.com', admin = true } = {}) {
  const s = setup ?? {};
  const can = (t) => !tools || tools.includes(t);
  const page = (path) => `${String(appUrl).replace(/\/+$/, '')}${path}`;
  const connect = (group) => connectDo(page, group);
  const steps = [];

  // Who they are (GET-1739), first: a chat sign-up never passes /welcome, so the names are still the
  // ones made from the email address. The agent asks and saves them with whoami. The workspace's name
  // and website are the admin's to set; a member only fixes their own name.
  const id = s.identity;
  const asks = id ? {
    ...(id.your_name ? { your_name: '<ask the user>' } : {}),
    ...(id.workspace_name && admin ? { workspace_name: '<ask the user: the company name>' } : {}),
    ...(id.workspace_name && admin && s.website === null ? { website: '<ask the user>' } : {}),
  } : {};
  if (Object.keys(asks).length && can('whoami')) {
    steps.push({
      id: 'about_you',
      what: 'Confirm who they are: their full name, the company name and website',
      why: 'The sign-up only had an email address, so the names are placeholders. Ask in one short message, then save them; the website is what the GTM Brain is researched from.',
      do: { tool: 'whoami', args: asks },
    });
  }

  // The first audit: once the CRM has synced, read it. Only when we know no reading exists yet
  // (audit_readings is null where the count could not be read, e.g. a self-hosted build without it).
  // Wherever the person started (the app's /welcome or a chat), the first audit is the first thing the
  // agent does: the app hands over with "run our first GTM audit" and this step is it. It names the
  // gtm-audit skill, which holds how to run it (score, interview, then the roadmap and readout).
  const synced = s.crm_connected && (s.sync?.state === 'done' || Number(s.sync?.counts?.accounts ?? 0) > 0);
  if (synced && s.audit_readings === 0 && can('metrics')) {
    steps.push({
      id: 'first_audit', skill: AUDIT_SKILL,
      what: 'Run the GTM audit',
      why: 'A scorecard of your pipeline, process and data quality, every number computed from your CRM. It is saved, so the next one shows what changed.',
      do: { tool: 'metrics', args: { kind: 'audit' } },
    });
  } else if (!synced && s.audit_readings === 0 && can('metrics')) {
    // No CRM synced to Root yet (GET-1677), or a sync still running: the agent reads the CRM through its
    // own connector (or a CSV export). Records and dates only, never notes, emails or transcripts. A big
    // CRM goes through count mode: totals only.
    steps.push({
      id: 'first_audit', skill: AUDIT_SKILL,
      what: 'Run the GTM audit through your own CRM connector',
      why: 'Root does not need your CRM connected to it. Read the deals (with stage history if your connector has it) and the companies through your own HubSpot connector or a CSV export, records and dates only, and send them; Root scores them, keeps the snapshot and the reading, so the next run shows what changed. More than a few thousand deals: use count mode (metrics { kind: "audit", mode: "counts", crm }) and send only the totals. The metrics tool lists the exact fields.',
      do: { tool: 'metrics', args: { kind: 'audit', snapshot: { deals: '<deals read through your CRM connector>', stage_history: '<optional>', accounts: '<companies>' } } },
    });
  }

  // The Brain: done when a setup run finished, or (workspaces older than setup runs) an ICP exists.
  const brainDone = s.brain?.setup === 'done' || s.has_icp === true;
  if (!brainDone && can('brain') && admin) {
    const running = ['running', 'waiting', 'queued'].includes(s.brain?.setup);
    const needsSite = s.website === null; // undefined: not read, don't ask
    steps.push({
      id: 'gtm_brain',
      what: running ? 'Finish setting up the GTM Brain' : needsSite ? 'Set up the GTM Brain: ask for the company website first' : 'Set up the GTM Brain',
      why: 'Everything Root does reads it: who you are, who you sell to, your competitors and your voice. It is researched from the website and anything the user already wrote down, and the user decides what goes in.',
      do: { tool: 'brain', args: needsSite ? { action: 'setup', website: '<ask the user>', name: '<ask the user>' } : { action: 'setup' } },
    });
  }

  // The ICP, when the Brain is set up but holds none (setup skipped the step).
  if (brainDone && !s.has_icp && can('brain') && admin) {
    steps.push({
      id: 'icp',
      what: 'Write down your ICP',
      why: 'Every account is scored against it, and the audit checks your pipeline against it.',
      // The ICP is the Brain's file brain/icp/core.md (GET-1791): the build-icp skill drafts it with the user.
      do: { tool: 'my_desk', args: { skill: 'system:build-icp' } },
    });
  }

  // The Context Graph: after the Brain, offered as "connect now, or skip and do it later in the app".
  if (!s.email_connected) {
    steps.push({
      id: 'connect_email', group: 'context_graph', optional: true,
      what: 'Connect your email (Gmail or Outlook)',
      why: 'The conversations themselves come from your mailbox, not the CRM: who replied, what they asked, who went quiet.',
      do: connect('email'),
    });
  }

  if (!s.notetaker_connected) {
    steps.push({
      id: 'connect_notetaker', group: 'context_graph', optional: true,
      what: 'Connect your note-taker (Granola, Fireflies, Fathom, Gong)',
      why: 'Calls become part of the record: objections, next steps, who said what. Win/loss reasons come from here.',
      do: connect('notetaker'),
    });
  }

  // The roadmap (GET-1672), last: after the first audit (GET-1777: the Brain is not required). Once one is kept it is no longer a setup step; the agent asks for it again.
  if (roadmapGate(s).ready && Number(s.audit_readings) > 0 && s.audit_roadmaps === 0 && can('metrics')) {
    steps.push({
      id: 'roadmap', skill: AUDIT_SKILL,
      what: 'Build the fix-first roadmap',
      why: 'The audit says what is wrong; the roadmap says what to change first, who owns it and how you will know it worked. It is kept, so the next one shows what the team closed.',
      do: { tool: 'metrics', args: { kind: 'roadmap' } },
    });
  }

  return steps;
}

/**
 * Whether the roadmap can be offered (GET-1672, GET-1777): Root has the CRM's records to build it on.
 * That is a kept audit reading (the audit read the CRM, synced to Root or through the user's own agent
 * and its connector), a CRM synced to Root, or email or a note-taker. The GTM Brain is not required:
 * the roadmap works without the Root product, and a Brain not set up shows inside it. Pure.
 * -> { ready, missing: [{ id, what }] }
 */
export function roadmapGate(setup = {}) {
  const s = setup ?? {};
  const missing = [];
  const crmSynced = Boolean(s.crm_connected && (s.sync?.state === 'done' || Number(s.sync?.counts?.accounts ?? 0) > 0));
  const audited = Number(s.audit_readings) > 0;
  if (!audited && !crmSynced && !s.email_connected && !s.notetaker_connected) {
    missing.push({
      id: 'crm_data', what: 'Run the GTM audit first: read the CRM through your own connector and send it',
      do: { tool: 'metrics', args: { kind: 'audit', snapshot: { deals: '<deals read through your CRM connector>', accounts: '<companies>' } } },
    });
  }
  return { ready: missing.length === 0, missing };
}

// Connect links (GET-1676): each source has its own page in the app, /connect/<slug>, that runs that
// provider's connect flow (even before the person has finished /welcome) and ends on "Connected.
// Return to your chat". The agent hands the user the link; the next whoami shows the source. `open`
// is the link to give when the agent doesn't know which one the user has; `choices` names each.
// The slugs are the ones apps/frontend/src/lib/connectSources.ts resolves.
export const CONNECT_CHOICES = {
  email: { open: 'gmail', choices: [['gmail', 'Gmail'], ['calendar', 'Google Calendar']] },
  notetaker: { open: 'notetaker', choices: [['granola', 'Granola'], ['fireflies', 'Fireflies'], ['fathom', 'Fathom']] },
  crm: { open: 'hubspot', choices: [['hubspot', 'HubSpot']] },   // Salesforce is not offered (GET-1728)
};

/** A connect step's `do`: the link to open, plus one link per provider. Pure. */
function connectDo(page, group) {
  const g = CONNECT_CHOICES[group];
  return {
    open: page(`/connect/${g.open}`),
    choices: g.choices.map(([provider, label]) => ({ provider, label, open: page(`/connect/${provider}`) })),
  };
}

/** One line for an agent: what to do and how. Pure. */
export function stepLine(step) {
  if (!step) return null;
  const how = step.do?.tool
    ? `call \`${step.do.tool}\`${Object.keys(step.do.args ?? {}).length ? ` ${JSON.stringify(step.do.args)}` : ''}`
    : step.do?.open ? `the user opens ${step.do.open} (you can't connect it for them)${choiceList(step.do.choices)}` : '';
  return `${step.what}: ${how}. ${step.why}`;
}

/** ", or the one for their tool: Gmail <url>, …". Empty without choices. Pure. */
export function choiceList(choices) {
  if (!Array.isArray(choices) || !choices.length) return '';
  return `, or the one for their tool: ${choices.map((c) => `${c.label} ${c.open}`).join(', ')}`;
}
