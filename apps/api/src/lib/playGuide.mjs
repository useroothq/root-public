// How to build a Play (GET-1480): what an agent reads before it creates one (MCP workflows { action:
// "guide" }, GET /v2/rev-plays/guide). The rules a good Play keeps, and a recipe for each Play teams
// ask for: its trigger and steps, ready to adapt. Every recipe passes the same checks a create does
// (tests/playGuide.test.mjs), so a recipe the agent copies is never refused.

export const PLAY_RULES = `HOW TO BUILD A PLAY

0. Never rebuild what already runs. Every workspace runs: Deal went quiet, You owe a reply, You promised a follow-up (each with the email drafted) and Champion moved jobs, every row checked against the ICP. Objections and competitors from calls are written into the Brain; win/loss and market shifts arrive as Brain suggestions. For those, the only Play is a report of them by email or Slack.

1. Start from a recipe below, or a playbook (workflows { action: "playbook", slug }) when one matches. Change only what the user asked for.

2. Ask before you build, one question at a time, only what you need:
   - who it is for and where the result goes (a table on the Play, Slack, email, Gmail drafts),
   - for outside data: the inputs (which LinkedIn creators, which signal, which titles),
   - how often (outside data: weekly is the default; daily only if they ask).

3. Show one summary and get a clear yes: what starts it, each step in a few words, where the result goes, and what one run can cost: the usage of its AI steps and its data credits (data_credits_max_per_run comes back on create; say it before the first run).

4. The shape of a good Play:
   - Trigger: a schedule for anything that searches outside; a call ended, a deal change or a webhook for work on one account.
   - Read: a memory step before an AI step that needs what Root knows (calls, emails, deals).
   - Outside data: linkedin_posts, linkedin_engagers, find_companies, company_signals, find_people, find_email. Each has a cap (max). Keep caps small on the first run.
   - find_companies like:'icp' looks for active buyers: the Brain's segments with recent news of one of the Brain's Signals (funding, a new sales leader, ...). Each row names the signal, its date and the article. Lead your report with that reason.
   - Segments: when the Brain's ICP has segments (brain/icp/<segment>.md), each row that fits names its segment, and the company search checks size and country against each segment's own fields. To build a Play for one segment ("find mid-market buyers"), set segment (its name or slug) on both find_companies and icp_check. Say each row's segment when you report.
   - Writing to leads: an AI step after find_people or the ICP check is handed each lead's segment x buyer cell from the Brain (why that segment buys, that buyer's problems and words, what to lead with). Say so in its instructions only if the user wants something different.
   - Name every step: give each a label of two to four words saying what it does, in plain professional terms ("Find LinkedIn commenters", "Check against ICP", "Save to LinkedIn leads"), never a question. The cards show it.
   - A test runs on 10 rows and charges no data credits. Report what each step found.
   - find_people asks for its titles first, then the Brain's personas: a small company with no VP Sales gives its founder, and the row's found_as names the persona. Say so when you report the rows. A company the ICP check put in a segment asks for that segment's Buyers (brain/icp/<segment>.md) before the other personas, and each person row carries the segment.
   - Start from the Brain. company_signals with no signal looks for the Signals in their Brain, and linkedin_posts with no creators searches LinkedIn for their Brain's Signals and Keywords. Leave them out unless the user names something else: the Brain is how the whole team agrees what to look for, and a Play that types its own drifts from it.
   - Check: icp_check after any step that brings in people or companies from outside (linkedin_engagers, find_companies, find_people, and linkedin_posts when it searches, since its authors are the leads), before anything leaves the Play. It drops misfits and the ones already in the CRM, and says why each one fits. The server refuses a Play without it. Give it no model: Root picks the model for the ICP check itself.
   - Emails last: find_email only after the icp_check, so credits go to people who fit.
   - Write: an AI step for drafts or a summary, with instructions that name the output (a JSON list for a table, an email for a draft).
   - Model: every AI step names its model by id from plays { action: "models" }. What the workspace has connected (Root models, the owner's Claude or ChatGPT subscription, an OpenRouter key) decides the list. Pick the cheapest one that does that step's job well: a cheap model to classify or fill rows, the default to write drafts and summaries, a strong one only for judgment across many sources or the one report a run. The ICP check is the exception: it takes no model, Root runs it on its own decision model. A Play without a model on each AI step is refused. In the recipes, <model> is yours to pick. Say which model each step runs on in the summary.
   - Name the fields short: a JSON key becomes a column header, so use one word where a word will do and two at most, with no possessive. calls, not your_calls. waiting, not waiting_on_you. icp, not icp_fit.
   - Deliver: save_rows (a table on the Play's page) for lists; slack or email for a short report; gmail (mode: draft) for emails. Never send email for them: drafts only.

5. Create it once (plays { action: "create" }) with a one-sentence description. It is created OFF. Then test it (action: "test"): at most 5 rows per data step, no credits, every send held, and its rows are saved to the Play's table. Tell them what it found and that they can open the Play to see the rows and thumb each one, then stop and let them decide.
   - "Do more" or "run it for real" on a Play that runs when they run it: action "start" (full size, credits charged), after saying the most it can cost.
   - "Turn it on": action "enable". Never turn a Play on, or start a real run, unless they asked.

6. Report honestly: what it found, what it cost, and what runs next and when. If a step stopped (no ICP in the Brain, credits ran out, a source not set up), say so in their words and how to fix it. Never work around a limit.

7. Never invent inputs. No LinkedIn creator, title, signal or company the user did not give or the Brain does not hold. When the Brain has no Signals yet and the step stops with no_signals_in_brain, say so and offer to add them to the Brain; do not make one up to get past it.`;

const weekly = (day = 'monday', at = '08:00') => ({ type: 'clock', frequency: 'weekly', day_of_week: day, at });

/** The Plays teams ask for, as triggers and steps. `playbook`: build it from that playbook instead. */
export const PLAY_RECIPES = [
  {
    slug: 'follow-up-after-call', name: 'Follow-up after every sales call', ask: 'Which calls (all external, or only with open deals)?',
    description: 'After each external call, a follow-up email with the agreed next steps, as a Gmail draft.',
    trigger: { type: 'call_ended' },
    steps: [
      { id: 'read', type: 'memory' },
      { id: 'write', type: 'agent', action: 'follow_up', model: '<model>' },
      { id: 'draft', type: 'gmail', mode: 'draft' },
    ],
  },
  { slug: 'monday-pipeline-brief', name: 'Monday pipeline brief', playbook: 'pipeline-review', ask: 'Email or Slack? Whose deals: everyone\'s or theirs?',
    description: 'Every Monday, what moved, what slipped and the deals that need attention, as a table by email or Slack.' },
  { slug: 'pre-meeting-brief', name: 'Brief before every meeting', playbook: 'premeeting-brief', ask: 'Slack or email?',
    description: 'Before each external meeting: the history, open questions, objections and who is coming.' },
  { slug: 'win-loss-readout', name: 'Monthly win/loss readout', playbook: 'win-loss', ask: 'Email or Slack?',
    description: 'Every month, why deals were won and lost in buyers\' words, as a table.' },
  { slug: 'clean-crm', name: 'Keep the CRM clean', playbook: 'crm-clean', ask: 'Which fixes may it make in HubSpot after their yes?',
    description: 'Deals with no next step, wrong stages and missing fields, fixed in HubSpot after a yes.' },
  {
    slug: 'linkedin-post-leads', name: 'Leads from LinkedIn posts', ask: 'Which creators (their LinkedIn profile URLs)? Comments only, or reactions too?',
    description: 'Every week, the people who commented on chosen creators\' posts, checked against the ICP, with their work email, as a table.',
    trigger: weekly(),
    steps: [
      { id: 'posts', type: 'linkedin_posts', creators: ['https://www.linkedin.com/in/<creator>/'], posted: 'week', max: 5 },
      { id: 'people', type: 'linkedin_engagers', kinds: ['comments'], max: 200 },
      { id: 'check', type: 'icp_check' },
      { id: 'emails', type: 'find_email', max: 50 },
      { id: 'save', type: 'save_rows', table: 'LinkedIn leads' },
    ],
  },
  {
    slug: 'linkedin-topic-leads', name: 'People posting about a topic on LinkedIn', ask: 'What are they posting about, in their words? Leave it out to listen for the Signals and Keywords in their Brain.',
    description: 'Every week, the people posting on LinkedIn about a topic that means they need you, checked against the ICP, with their work email, as a table.',
    trigger: weekly(),
    steps: [
      { id: 'posts', type: 'linkedin_posts', search: ['<what they post about, e.g. launched our company podcast>'], posted: 'week', max: 50 },
      { id: 'check', type: 'icp_check' },
      { id: 'emails', type: 'find_email', max: 50 },
      { id: 'save', type: 'save_rows', table: 'LinkedIn topic leads' },
    ],
  },
  {
    slug: 'crm-account-signals', name: 'Watch CRM accounts for signals', ask: 'Which accounts: closed-lost, customers, open deals, or all? It looks for the Signals in their Brain unless they name a different one.',
    description: 'Every week, accounts in the CRM with fresh news (hiring, funding, a new tool), with their history and a draft to reach out.',
    trigger: weekly(),
    steps: [
      { id: 'signals', type: 'company_signals', accounts: 'closed_lost', days: 14, max: 50 },
      { id: 'read', type: 'memory' },
      { id: 'write', type: 'agent', model: '<model>', prompt: 'For each account in {{steps.signals.output}}: what happened with them before (from memory), why this news is a reason to reach out now, and a short email to the person we last talked to there. Answer with a JSON list only: [{ "name", "signal", "history", "why_now", "contact", "email_subject", "email_body" }].' },
      { id: 'save', type: 'save_rows', table: 'Re-engage', rows: '{{steps.write.output}}' },
    ],
  },
  {
    slug: 'buyers-like-customers', name: 'Buyers like your best customers', ask: 'Which titles to reach? How many companies a week?',
    description: 'Every week, new companies like your closed-won accounts, checked against the ICP, with the right people and their emails, as a table.',
    trigger: weekly(),
    steps: [
      { id: 'companies', type: 'find_companies', like: 'customers', max: 25 },
      { id: 'fit', type: 'icp_check' },
      { id: 'people', type: 'find_people', titles: ['VP Sales', 'Head of Revenue Operations', 'CRO'], max: 2 },
      { id: 'check', type: 'icp_check' },
      { id: 'emails', type: 'find_email', max: 50 },
      { id: 'save', type: 'save_rows', table: 'Lookalike buyers' },
    ],
  },
  {
    slug: 'new-icp-buyers', name: 'New buyers that fit the ICP', ask: 'Which titles to reach? Any market or size to focus on?',
    description: 'Every week, new companies that match the ICP in the Brain, with the right people and their emails, as a table.',
    trigger: weekly(),
    steps: [
      { id: 'companies', type: 'find_companies', like: 'icp', max: 25 },
      { id: 'fit', type: 'icp_check' },
      { id: 'people', type: 'find_people', titles: ['VP Sales', 'Head of Sales'], max: 2 },
      { id: 'check', type: 'icp_check' },
      { id: 'emails', type: 'find_email', max: 50 },
      { id: 'save', type: 'save_rows', table: 'ICP buyers' },
    ],
  },
  {
    slug: 'hiring-or-funding-new', name: 'New companies hiring or raising', ask: 'Which role or round, in which market?',
    description: 'Every week, companies outside the CRM that are hiring for a role or just raised, checked against the ICP, with the right people.',
    trigger: weekly(),
    steps: [
      { id: 'companies', type: 'find_companies', query: 'B2B software companies hiring a VP of Sales in 2026', max: 25 },
      { id: 'fit', type: 'icp_check' },
      { id: 'people', type: 'find_people', titles: ['VP Sales', 'CRO', 'Founder'], max: 2 },
      { id: 'check', type: 'icp_check' },
      { id: 'save', type: 'save_rows', table: 'Hiring and funding' },
    ],
  },
];

/** What not to build, and what to say instead. */
export const NOT_PLAYS = [
  { ask: 'Deals that went quiet, replies owed, promised follow-ups, champions who moved', say: 'Already running for every workspace, with the email drafted. Show them the Play; do not build it again.' },
  { ask: 'Log objections or competitors from calls', say: 'Already written into the Brain every day. A Play can only report them by email or Slack.' },
  { ask: 'Sync the CRM', say: 'Not a Play: HubSpot syncs once it is connected in Settings.' },
];

/** The guide as text, for an agent. Pure. */
export function playGuideText() {
  const recipe = (r) => r.playbook
    ? `• ${r.name} (${r.slug}): build it from the playbook "${r.playbook}" (workflows { action: "playbook", slug: "${r.playbook}" }). Ask: ${r.ask}`
    : `• ${r.name} (${r.slug}): ${r.description} Ask: ${r.ask}\n  trigger ${JSON.stringify(r.trigger)}\n  steps ${JSON.stringify(r.steps)}`;
  return [PLAY_RULES, '', 'RECIPES (copy the trigger and steps, then change only what the user asked for; <placeholders> are theirs to give):', ...PLAY_RECIPES.map(recipe),
    '', 'NOT A PLAY:', ...NOT_PLAYS.map((n) => `• ${n.ask}: ${n.say}`)].join('\n');
}
