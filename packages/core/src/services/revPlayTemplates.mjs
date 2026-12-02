// Workflow templates (GET-528, GET-1087): a name, one line on what it does, the tools it touches, and
// the flow it opens as. The one source: the app reads them from GET /api/automations and agents from
// /v2/rev-plays/templates. Pure data, no imports, so anything can read it.
//
// Some of these Root already runs for every Workspace-plan workspace. Those are `byDefault`: they
// show on the Workflows page as locked presets and in the gallery they say so instead of offering a
// copy. `today` says what actually runs today, plainly. Stale deal, Deal risk and Expansion signals
// do write theirs (GET-685, api lib/detectorDrafts.mjs): each night the approval then Gmail draft steps
// run as a pending draft in the approvals inbox, never a send.
import { randomUUID } from 'node:crypto';

export const TEMPLATE_GROUPS = { sales: 'Sales', cs: 'Customer success', reporting: 'Reporting', product: 'Product', market: 'Market' };

const newId = () => `s${randomUUID().replace(/-/g, '').slice(0, 12)}`;

const agent = (prompt, job = null, model) => ({
  id: newId(), type: "agent",
  config: { ...(job ? { mode: "pick", job, extra: "", prompt: "" } : { mode: "write", job: null, extra: "", prompt }), ...(model ? { model } : {}) },
});
const approval = () => ({ id: newId(), type: "approval", config: {} });
const gmailDraft = (from) => ({
  id: newId(), type: "gmail",
  config: { mode: "draft", to: "{{person.email}}", cc: "", subject: "", body: `{{steps.${from.id}.output}}` },
});

/** AI → approval → Gmail draft: the "drafted for you, just hit send" shape. The defaults run
 *  it on Root's model; that is theirs alone. */
const drafted = (prompt, job = null) => () => {
  const a = agent(prompt, job, "root");
  return [a, approval(), gmailDraft(a)];
};

const RECORDER = { slug: "granola", label: "Granola" };
const HUBSPOT = { slug: "hubspot", label: "HubSpot" };
const GMAIL = { slug: "gmail", label: "Gmail" };
const POSTHOG = { slug: "posthog", label: "PostHog" };
const AGENT = { glyph: "agent", label: "AI" };
const REDDIT = { slug: "reddit", label: "Reddit" };
const SLACK = { slug: "slack", label: "Slack" };

const TEMPLATES = [
  {
    id: "sales_follow_up", group: "sales", byDefault: true, today: "drafts from Focus",
    name: "Sales follow-up",
    does: "After a meeting, the follow-up email is drafted and waiting to send.",
    tools: [RECORDER, AGENT, GMAIL],
    flow: () => ({ trigger: { kind: "call_ended", config: {} }, steps: drafted("", "follow_up")() }),
  },
  {
    id: "stale_deal", group: "sales", byDefault: true, today: "drafts nightly",
    name: "Stale deal detection",
    does: "A deal goes quiet, and a follow-up is drafted for you. Just hit send.",
    tools: [HUBSPOT, AGENT, GMAIL],
    flow: () => ({
      trigger: { kind: "deal_stalled", config: { days: 14 } },
      steps: drafted("This deal has had no activity for a while. Draft a short, specific follow-up to the main contact that picks up from the last real conversation and asks for one next step.")(),
    }),
  },
  {
    id: "deal_signals", group: "sales", byDefault: true, today: "drafts within the hour",
    name: "Deal signals",
    does: "A call raises an objection, a competitor, a buying signal or a departure, and the right follow-up is drafted for you.",
    tools: [{ glyph: "signals", label: "Signals" }, AGENT, GMAIL],
    flow: () => ({
      trigger: { kind: "account_signal", config: { signals: ["objection_raised", "competitor_evaluating", "buying_signal", "stakeholder_left"] } },
      steps: drafted("Something just changed on this deal. Draft a short, specific follow-up to the main contact that responds to it and asks for one next step.")(),
    }),
  },
  {
    id: "crm_sync_back", group: "sales",
    name: "CRM sync back",
    does: "After a call, the next step lands on the HubSpot deal and a task is created.",
    tools: [RECORDER, AGENT, HUBSPOT],
    flow: () => {
      const a = agent("From this call, write the agreed next step in one sentence. Nothing else.");
      return {
        trigger: { kind: "call_ended", config: {} },
        steps: [
          a, approval(),
          { id: newId(), type: "hubspot", config: { action: "update_deal", properties: [{ name: "hs_next_step", value: `{{steps.${a.id}.output}}` }] } },
          { id: newId(), type: "hubspot", config: { action: "task", title: "Next step: {{account.name}}", body: `{{steps.${a.id}.output}}`, due_days: 2 } },
        ],
      };
    },
  },
  {
    id: "account_handoff", group: "cs",
    name: "Account handoff",
    does: "When a deal is won, CS gets the account summary by email.",
    tools: [HUBSPOT, AGENT, { glyph: "email", label: "Email" }],
    flow: () => {
      const a = agent("", "deal_handoff");
      return {
        trigger: { kind: "deal_closed_won", config: {} },
        steps: [a, { id: newId(), type: "email", config: { to: "", cc: "", subject: "Won: {{account.name}}", body: `{{steps.${a.id}.output}}` } }],
      };
    },
  },
  {
    id: "deal_risk", group: "cs", byDefault: true, today: "drafts nightly",
    name: "Deal risk detection",
    does: "An account turns at-risk, and a follow-up is drafted for you. Just hit send.",
    tools: [{ glyph: "signals", label: "Signals" }, AGENT, GMAIL],
    flow: () => ({
      trigger: { kind: "health_changed", config: { to: "at_risk" } },
      steps: drafted("This account just turned at-risk. Say in one line why, then draft a short check-in to the main contact that addresses it directly.")(),
    }),
  },
  {
    id: "expansion", group: "cs", byDefault: true, today: "drafts nightly",
    name: "Expansion signals",
    does: "An expansion signal shows, and a follow-up is drafted for you. Just hit send.",
    tools: [{ glyph: "signals", label: "Signals" }, AGENT, GMAIL],
    flow: () => ({
      trigger: { kind: "expansion_signal", config: {} },
      steps: drafted("An expansion signal just showed on this account. Draft a short note to the main contact that picks up on it and suggests a conversation.")(),
    }),
  },
  {
    id: "usage_drop", group: "product",
    name: "Product usage drop",
    does: "When PostHog sees a session quit, the account owner gets an email.",
    tools: [POSTHOG, AGENT, { glyph: "email", label: "Email" }],
    flow: () => {
      const a = agent("A user on this account just quit a session. Say who, what they were doing, and whether it looks like a pattern on this account.");
      return {
        trigger: { kind: "posthog_event", config: { event: "session_quit" } },
        steps: [a, { id: newId(), type: "email", config: { to: "", cc: "", subject: "{{account.name}}: usage dropped", body: `{{steps.${a.id}.output}}` } }],
      };
    },
  },
  {
    id: "weekly_insights", group: "reporting",
    name: "Weekly insights report",
    does: "Every Monday, what the week's calls said, in one email.",
    tools: [{ glyph: "clock", label: "Schedule" }, AGENT, { glyph: "email", label: "Email" }],
    flow: () => {
      const a = agent("Write this week's insights report from every conversation: what customers asked for, what they objected to, what moved deals, and what changed since last week. Lead with the three things that matter most.");
      return {
        trigger: { kind: "clock", config: { frequency: "weekly", at: "08:00" } },
        steps: [a, { id: newId(), type: "email", config: { to: "", cc: "", subject: "Weekly insights", body: `{{steps.${a.id}.output}}` } }],
      };
    },
  },
  {
    id: "weekly_feedback", group: "product",
    name: "Product feedback report",
    does: "Every week, the feature requests and product feedback from calls.",
    tools: [{ glyph: "clock", label: "Schedule" }, AGENT, { glyph: "email", label: "Email" }],
    flow: () => {
      const a = agent("Collect this week's feature requests and product feedback from every conversation. Group them by theme, count how often each came up, and name the accounts behind each.");
      return {
        trigger: { kind: "clock", config: { frequency: "weekly", at: "09:00" } },
        steps: [a, { id: newId(), type: "email", config: { to: "", cc: "", subject: "Product feedback this week", body: `{{steps.${a.id}.output}}` } }],
      };
    },
  },
  {
    // Monitor workflows (GET-1261): Reddit read three times a day, the posts worth answering picked and
    // filed in a table, one Slack digest per pass. Subreddits and what counts are yours to fill in.
    id: "reddit_monitor", group: "market",
    name: "Reddit posts worth answering",
    does: "Three times a day, people whose problem you solve, with a fit score and a message drafted to each, in one Slack digest.",
    tools: [REDDIT, AGENT, SLACK],
    flow: () => {
      const pick = { id: newId(), type: "pick_posts", config: { criteria: "", min_score: 6, message: true, reply: false } };
      return {
        trigger: { kind: "monitor", config: { source: "reddit", keywords: [], subreddits: [], accounts: "all", market: true, every: "times", times: ["07:00", "15:00", "20:00"] } },
        steps: [
          pick,
          { id: newId(), type: "only_if", config: { match: "all", rules: [{ field: "picked.count", op: "gt", value: "0" }] } },
          { id: newId(), type: "slack", config: { channel: "", text: "{{picked.count}} people on Reddit with a problem you solve\n\n{{picked.list}}" } },
        ],
      };
    },
  },
  // Win/loss (GET-1375): one built-in job, three shapes. Root memory feeds the job (calls, emails,
  // meetings, notes); the job finds the real reason per deal, with a quote and source for each, and
  // saves a row in the Win/loss table; the report reads the table. Names, lists and columns are fixed
  // in winLoss.mjs, so a short prompt still gets the whole thing.
  {
    id: "win_loss_each_deal", group: "reporting",
    name: "Win/loss: each closed deal",
    does: "When a deal is won or lost, the real reason from calls and emails, with quotes, saved as a row in the Win/loss table.",
    tools: [HUBSPOT, AGENT],
    flow: () => ({
      trigger: { kind: "deal_closed_won", config: { also: [{ kind: "deal_closed_lost", config: {} }] } },
      steps: winLossRows({}),
    }),
  },
  {
    id: "win_loss_last_12_months", group: "reporting",
    name: "Win/loss: last 12 months",
    does: "Run once: a reason row for every deal closed in the last 12 months that has none yet, then the report as a page.",
    tools: [HUBSPOT, AGENT],
    flow: () => ({
      trigger: { kind: "manual", config: {} },
      steps: [...winLossRows({ since: "365d" }), ...winLossReport("365d")],
    }),
  },
  {
    id: "win_loss_quarterly", group: "reporting",
    name: "Win/loss: quarterly report",
    does: "Every quarter, missing reason rows filled in first, then the report as a page: why you win, why you lose, and three things to change.",
    tools: [HUBSPOT, AGENT],
    flow: () => ({
      trigger: { kind: "clock", config: { frequency: "quarterly", at: "08:00", day_of_month: 1 } },
      steps: [...winLossRows({ since: "quarter" }), ...winLossReport("quarter")],
    }),
  },
];

/** Memory → find the real reason → save rows. `since` reads the period's closed deals without a row; none, the run's own deal. */
function winLossRows({ since = null }) {
  // No model named: the job's default applies (winLoss.mjs WIN_LOSS_MODELS, GET-1381), Sonnet here.
  const why = agent("", "win_loss_reason");
  return [
    { id: newId(), type: "memory", config: since ? { deals: { since, outcome: "both", skip_table: "Win/loss" } } : {} },
    why,
    // A living table (GET-1381): one row per deal, matched on its id, updated in place.
    { id: newId(), type: "save_rows", config: { table: "Win/loss", fields: WIN_LOSS_FIELDS, upsert_on: "deal_id", rows: `{{steps.${why.id}.output}}` } },
  ];
}
/**
 * The report, saved as a page → the live Win/loss dashboard. The report job reads the table's rows
 * of the period itself (GET-1381): a memory step before it only read the same rows again.
 * No model named: the report's default applies, Opus thinking hard.
 */
function winLossReport(since) {
  return [
    (({ config, ...st }) => ({ ...st, config: { ...config, since } }))(agent("", "win_loss_report")),
    // The live dashboard over the table (GET-1376): made on the first run, read live after.
    { id: newId(), type: "save_dashboard", config: { template: "win_loss", title: "Win/loss" } },
  ];
}

/** The Win/loss table's columns (winLoss.mjs WIN_LOSS_TABLE; kept here so this file needs no imports). */
const WIN_LOSS_FIELDS = [
  { key: "won_lost", label: "Won/lost", type: "select", options: ["Won", "Lost"] },
  { key: "amount", label: "Amount", type: "number" },
  { key: "main_reason", label: "Main reason", type: "text" },
  { key: "secondary", label: "Secondary", type: "text" },
  { key: "competitor", label: "Competitor", type: "text" },
  { key: "crm_reason", label: "CRM reason", type: "text" },
  { key: "agrees_with_crm", label: "Agrees with CRM", type: "select", options: ["Agrees", "Differs", "No CRM reason"] },
  { key: "confidence", label: "Confidence", type: "select", options: ["Proven", "Hunch"] },
  { key: "quotes", label: "Quotes", type: "text" },
  { key: "closed_on", label: "Closed", type: "date" },
  { key: "evidence", label: "Evidence", type: "text" },
  { key: "deal_id", label: "Deal", type: "text" },
  { key: "hubspot_url", label: "HubSpot", type: "url" },
  { key: "updated", label: "Updated", type: "date" },
];

/** Every template with its flow drawn, fresh step ids each call. */
export function listRevPlayTemplates() {
  return TEMPLATES.map(({ flow, ...t }) => ({ ...t, flow: flow() }));
}

/** One template with its flow drawn, or null. */
export function revPlayTemplateById(id) {
  const t = TEMPLATES.find(x => x.id === id);
  if (!t) return null;
  const { flow, ...rest } = t;
  return { ...rest, flow: flow() };
}
