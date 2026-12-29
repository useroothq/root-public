import { onboardingProgress } from './onboardingProgress.mjs';

// Where setup stands and what to do next (GET-1666), for whoami. Pure.
//
// An agent in Claude or ChatGPT runs setup from here: whoami returns `next_step` (the one thing to do
// now: what, why, and the tool call or app page that does it) and `next_steps` (the whole ranked
// list). A workspace that is set up gets none. GET /v2/workspace/status keeps its long how-to list for
// the older setup flow; this is the short one, in the words of today's tools.
//
// The order is onboarding (GET-1865): who they are, the GTM Brain (the foundation), the GTM audit, the
// roadmap. That is the free result, in the user's own agent. The audit reads the CRM through the
// user's own agent (GET-1677); Root does not ask for a CRM sync. The audit and the roadmap can be
// skipped for now (whoami { defer }) and come back with whoami { resume }. Connecting email and a
// note-taker is not onboarding: it is offered once onboarding is done, as the Team trial's next step.
// Steps marked `optional` are offered as "connect it now, or skip".

/**
 * @param setup   whoami's setup block: { onboarded, has_icp, crm_connected, email_connected,
 *                notetaker_connected, sync, brain: { setup }, audit_readings, audit_roadmaps,
 *                onboarding_progress (workspaces.onboarding_progress as stored) }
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
  const progress = onboardingProgress(s, s.onboarding_progress);
  const deferred = (id) => progress.steps.find((st) => st.id === id)?.state === 'deferred';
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

  // The Brain: done when a setup run finished, or (workspaces older than setup runs) an ICP exists.
  const brainDone = s.brain?.setup === 'done' || s.has_icp === true;
  if (!brainDone && can('brain') && admin) {
    const running = ['running', 'waiting', 'queued'].includes(s.brain?.setup);
    const needsSite = s.website === null; // undefined: not read, don't ask
    steps.push({
      id: 'gtm_brain',
      what: running ? 'Finish setting up the GTM Brain' : needsSite ? 'Set up the GTM Brain: ask for the company website first' : 'Set up the GTM Brain',
      why: 'Everything Root does reads it: who you are, who you sell to, your competitors and your voice. It is researched from the website and anything the user already wrote down, one step at a time in a set order, and nothing goes in until the user approves it in this chat. At the end, give them the link to see it in the app.',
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
      do: { tool: 'skills', args: { skill: 'system:build-icp' } },
    });
  }

  // The first audit, after the Brain: once the CRM has synced, read it. Only when we know no reading
  // exists yet (audit_readings is null where the count could not be read, e.g. a self-hosted build
  // without it), and not when the user skipped it for now. It names the gtm-audit skill, which holds
  // how to run it (score, interview, then the roadmap and readout). No CRM access: skip it with
  // `defer`, the roadmap waits with it.
  const synced = s.crm_connected && (s.sync?.state === 'done' || Number(s.sync?.counts?.accounts ?? 0) > 0);
  if (synced && s.audit_readings === 0 && !deferred('audit') && can('metrics')) {
    steps.push({
      id: 'first_audit', skill: AUDIT_SKILL,
      what: 'Run the GTM audit',
      why: 'A scorecard of your pipeline, process and data quality, every number computed from your CRM. It is saved, so the next one shows what changed.',
      do: { tool: 'metrics', args: { kind: 'audit' } },
      ...(admin && can('whoami') ? { defer: DEFER('audit') } : {}),
    });
  } else if (!synced && s.audit_readings === 0 && !deferred('audit') && can('metrics')) {
    // No CRM synced to Root yet (GET-1677), or a sync still running: the agent reads the CRM through its
    // own connector (or a CSV export). Records and dates only, never notes, emails or transcripts. A big
    // CRM goes through count mode: totals only.
    steps.push({
      id: 'first_audit', skill: AUDIT_SKILL,
      what: 'Run the GTM audit through your own CRM connector',
      why: 'The audit needs the user\'s relationships, read in this chat: nothing is connected to Root. Look for a CRM connector you have here (HubSpot, Salesforce, Attio, Pipedrive). None: ask the user where their relationships live (a CRM, a spreadsheet) and ask them to connect it to you with this chat\'s connectors, or to share a CSV export. Read the deals (with stage history if the connector has it) and the companies, records and dates only, and send them; Root scores them, keeps the snapshot and the reading, so the next run shows what changed. More than a few thousand deals: use count mode (metrics { kind: "audit", mode: "counts", crm }) and send only the totals. The metrics tool lists the exact fields.',
      do: { tool: 'metrics', args: { kind: 'audit', snapshot: { deals: '<deals read through your CRM connector>', stage_history: '<optional>', accounts: '<companies>' } } },
      ...(admin && can('whoami') ? { defer: DEFER('audit') } : {}),
    });
  }

  // The roadmap (GET-1672): after the first audit (GET-1777: the Brain is not required). Once one is
  // kept it is no longer a setup step; the agent asks for it again. Skipped for now: not listed.
  if (roadmapGate(s).ready && Number(s.audit_readings) > 0 && s.audit_roadmaps === 0 && !deferred('roadmap') && can('metrics')) {
    steps.push({
      id: 'roadmap', skill: AUDIT_SKILL,
      what: 'Build the fix-first roadmap',
      why: 'The audit says what is wrong; the roadmap says what to change first, who owns it and how you will know it worked. It is kept, so the next one shows what the team closed.',
      do: { tool: 'metrics', args: { kind: 'roadmap' } },
      ...(admin && can('whoami') ? { defer: DEFER('roadmap') } : {}),
    });
  }

  // The Context Graph: only once onboarding is done (the Team trial's next step, GET-1871), offered as
  // "connect now, or skip and do it later in the app". A member joining a workspace that is already
  // onboarded gets these: their own mailbox and calls are theirs to connect.
  if (progress.done && !s.email_connected) {
    steps.push({
      id: 'connect_email', group: 'context_graph', optional: true,
      what: 'Connect your email (Gmail or Outlook)',
      why: 'The conversations themselves come from your mailbox, not the CRM: who replied, what they asked, who went quiet.',
      do: connect('email'),
    });
  }

  if (progress.done && !s.notetaker_connected) {
    steps.push({
      id: 'connect_notetaker', group: 'context_graph', optional: true,
      what: 'Connect your note-taker (Granola, Fireflies, Fathom, Gong)',
      why: 'Calls become part of the record: objections, next steps, who said what. Win/loss reasons come from here.',
      do: connect('notetaker'),
    });
  }

  return steps;
}

/** How to skip a step for now: the call, and when to offer it. */
const DEFER = (step) => ({
  tool: 'whoami', args: { defer: step },
  when: step === 'audit'
    ? 'Only after you asked where their relationships live and they cannot connect a CRM or share a CSV now, or want it later; whoami { resume: "audit" } takes it back up.'
    : 'Only when the user wants it later; whoami { resume: "roadmap" } takes it back up.',
});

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
  crm: { open: 'hubspot', choices: [['hubspot', 'HubSpot']] },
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
