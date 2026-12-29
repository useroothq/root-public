// How the agent opens and closes onboarding (GET-1891), for whoami. Pure.
//
// The opening is for a workspace where nothing is done yet: say what they walk away with by the end of
// this chat, that talking is easier than typing, and that anything already written down (the website,
// a deck, Notion or Google Docs pages) makes it faster. The closing is for the moment onboarding is
// done and their data is not connected yet: what they have now, what to run next, what to connect and
// why, where security questions are answered, what they use it for (day to day, the operating rhythm)
// and the engine it grows into.

export const TRUST_URL = 'https://docs.useroothq.com/trust/overview/';

/** The jobs to offer first after the audit: one line each, in the user's words, with the skill that runs it. */
export const FIRST_JOBS = [
  { skill: 'system:keep-the-crm-clean', name: 'CRM reliability review', line: 'how far the CRM can be trusted: the gaps, the missing owners, dates and reasons, and what to fix first' },
  { skill: 'system:quiet-deals', name: 'Pipeline risk review', line: 'the open deals going quiet or slipping, deal by deal: re-engage or close' },
  { skill: 'system:win-loss', name: 'Win/loss', line: 'why deals are won and lost, and to whom' },
  { skill: 'system:build-icp', name: 'ICP refinement', line: 'the ICP checked against the deals actually won, and which market to target' },
];

/**
 * What they use Root for once it is set up (GET-1893), following the site's direction (root-site
 * src/llms.txt: Diagnose, Strategize, Execute, then a revenue engine that compounds), never its wording. Only what a skill runs today;
 * each use case names the skill, so the agent can offer it. Nothing here runs on a schedule yet: the
 * rhythm is the person asking each week or month.
 */
export const USE_CASES = {
  execution: {
    label: 'Day-to-day sales execution',
    items: [
      { name: 'Before a call', skill: 'system:premeeting-brief', line: 'who is in the room, where the deal stands, what is still open' },
      { name: 'Deals at risk', skill: 'system:quiet-deals', line: 'the deals going quiet or slipping, deal by deal' },
      { name: 'Objections', skill: 'system:objections', line: 'the pushback you hear and the answers that work' },
      { name: 'A clean CRM', skill: 'system:keep-the-crm-clean', line: 'missing owners, overdue dates and reasons, fixed at the source' },
    ],
  },
  rhythm: {
    label: 'Operating rhythm',
    items: [
      { name: 'Weekly pipeline review', skill: 'system:pipeline-review', line: 'what moved, what stalled, what needs a decision' },
      { name: 'Forecast review', skill: 'system:forecast', line: 'Commit backed by what buyers said, and what moved since last week' },
      { name: 'Win/loss and competitors', skill: 'system:win-loss', line: 'why you win and lose, and to whom' },
      { name: 'Rep coaching', skill: 'system:coach-reps-from-calls', line: 'what each rep does well and misses, from their calls' },
      { name: 'ICP and the audit again', skill: 'system:gtm-audit', line: 'the ICP checked against real wins, and the audit re-run to see what moved' },
    ],
  },
  // The direction, never a line to recite: the agent says it in its own words, fitted to the person.
  engine: 'the foundation their revenue engine is built on, which gets better with every conversation and deal, with them approving what changes, on their server or ours',
};

const useCaseLine = (g) => `${g.label}: ${g.items.map((u) => `${u.name} (${u.line})`).join('; ')}.`;

const NOT_YET = new Set(['not_started', 'unknown']);

/**
 * The opening, when no onboarding step has started. -> { say: [..] } or null.
 * @param onboarding  onboardingProgress(..) or null
 * @param opts        { asksAboutYou: whether the first step asks for name, company and website }
 */
export function onboardingOpening(onboarding, { asksAboutYou = false } = {}) {
  if (!onboarding || onboarding.done || !Array.isArray(onboarding.steps)) return null;
  if (!onboarding.steps.every((s) => NOT_YET.has(s.state))) return null;
  return {
    say: [
      'Open with what they get by the end of this chat, before any step: (1) their GTM Brain, the ICP, personas, competitors, positioning and how they sell, written down and approved by them; (2) a GTM audit of their CRM, every area scored red, yellow or green; (3) a fix-first roadmap with owners, handed over as a report they can share. Then the steps, one line.',
      'Tell them talking is easier than typing: dictate (Wispr Flow, or the microphone on their keyboard) and talk it through roughly, you sort it out.',
      'Ask for anything already written down: the website, a pitch deck, a one-pager, Notion or Google Docs pages, sales notes. They paste it, share a link, or say where it lives if a connector for it is in this chat. Their own words come first; research only fills the gaps.',
      ...(asksAboutYou ? ['Then ask, in the same message, for their full name, the company name and its website.'] : []),
    ],
  };
}

/**
 * The closing, once onboarding is done and their email or note-taker is not connected yet.
 * -> { say: [..], jobs, connect, trust, use_cases } or null.
 * @param onboarding  onboardingProgress(..)
 * @param setup       whoami's setup ({ email_connected, notetaker_connected, crm_connected })
 * @param opts        { appUrl, plan_note: planNote(..) or null }
 */
export function onboardingClosing(onboarding, setup = {}, { appUrl = 'https://app.useroothq.com', plan_note = null } = {}) {
  if (!onboarding?.done) return null;
  const s = setup ?? {};
  if (s.email_connected && s.notetaker_connected) return null;
  const connect = `${String(appUrl).replace(/\/+$/, '')}/settings?section=integrations`;
  const trial = plan_note?.kind === 'team_trial' ? ` for the ${plan_note.days_left} days left of their Team trial` : '';
  return {
    jobs: FIRST_JOBS,
    connect,
    trust: TRUST_URL,
    use_cases: USE_CASES,
    say: [
      'Close the setup as a short pitch, not a checklist. First, what they have now: the GTM Brain, the audit kept in the Brain, the roadmap and the report.',
      `Then what they can run right now${trial}, tied to what their audit found, one line each, and that they just ask for it here ("run a win/loss"): ${FIRST_JOBS.map((j) => `${j.name} (${j.line})`).join('; ')}.`,
      `Then what makes those run on real data: connect their email, meeting notes and CRM sync at ${connect}. Root puts every call, email and deal into one record, so they start from clean, reliable data instead of fields nobody updates.`,
      `Security: the data is kept secure; questions on how and where it is stored are answered at ${TRUST_URL}. If they want Root's team to run it on their own server, with local models so the data never leaves it, they can ask the Root team for that.`,
      `Then what they use it for from here, two short groups in your own words, a few words per item, leaving out what you already offered above: ${useCaseLine(USE_CASES.execution)} ${useCaseLine(USE_CASES.rhythm)}`,
      `End on the foundation, one line in your own words (the direction, not a script): ${USE_CASES.engine}.`,
      'End with one question: which of the jobs above to run first.',
    ],
  };
}
