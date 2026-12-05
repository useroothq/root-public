// The metrics, audit and Code Mode tools on the MCP plugin surface. server.js registers them with the
// rest; open source since GET-1722 (they were the Cloud module, src/cloud/index.js). The brain's tools
// left on 2026-11-01 (GET-1117) and read_intelligence on 2026-11-02 (GET-1131).
//
// Code Mode (GET-1636): `api_search` + `execute`. For questions across many accounts the agent writes
// one script over the typed read API; it runs in the API's sandbox and only its answer comes back.
// One account (`context`) and every write (`record`) stay plain tools. Off the default list since
// GET-1712 (sql answers the cross-account questions); ?toolset=all still serves them.

//
// Metrics (GET-1665, `reports` until GET-1712): the numbers behind the revenue report, CRM coverage,
// win/loss, customer success, the forecast, the audit and window metrics, each computed once in code
// (GET /v2/report/:kind), and what each number means. Numbers and definitions only: the agent writes the
// report. The old name still answers (toolHints OLD_TOOL_NAMES).

export const toolNames = ["metrics", "audit_answers", "api_search", "execute"];
// Listed by default, next to the core tools. api_search and execute only with toolset=all (GET-1712).
export const coreToolNames = ["metrics", "audit_answers"];
// Only reads, so it stays on a read-only toolset.
export const readOnlyToolNames = ["metrics"];

export const REPORT_KINDS = ["revenue", "crm_coverage", "win_loss", "customer_success", "metric", "forecast", "audit", "roadmap", "definitions"];

const fmtResult = (r) => {
  const parts = [];
  if (r.ok) {
    const body = typeof r.result === "string" ? r.result : JSON.stringify(r.result, null, 2);
    parts.push(body);
    if (r.truncated) {
      const size = r.bytes ? `the answer was ${Math.round(r.bytes / 1024)} KB, over the 60 KB limit` : "the answer was over the 60 KB limit";
      parts.push(`\n[cut: ${size}. Return less: aggregate, pick fields, or slice.]`);
    }
  } else {
    parts.push(`Script failed: ${r.error}`);
  }
  if (r.logs?.length) parts.push(`\nconsole:\n${r.logs.join("\n")}`);
  parts.push(`\n(${r.calls ?? 0} api call${r.calls === 1 ? "" : "s"}, ${r.ms ?? "?"} ms)`);
  return parts.join("\n");
};

export function register({ tool, z, get, post }) {
  // A client holding an older copy of this schema sends a list of ids as one comma string (GET-1782):
  // read it as the list it means. The schema it advertises stays a plain array of strings.
  const idList = () => z.preprocess(
    (v) => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter(Boolean) : v),
    z.array(z.string()).max(500),
  ).optional();
  tool(
    "metrics",
    "METRICS: whole-workspace numbers and their definitions, every number computed in code, so you narrate and never count. " +
    "It returns numbers and definitions only; you write any report from them. kind:\n" +
    "- revenue: the numbers behind a revenue report: headline (pipeline created, closed won, created-to-won), stage funnel with conversion and median days, created pipeline by outcome, won vs not-won separators, velocity, leakage over the OPEN pipeline, the recovery set. months 1-36, default 6.\n" +
    "- crm_coverage: what the CRM did not know: conversations never logged, open commitments, unanswered buyer questions, risks no field holds, deals gone quiet, close dates moved twice, expansion asked for with no deal. since_days, default 30.\n" +
    "- win_loss: the closed cohort, loss causes from evidence (not a dropdown), objections with the answer that worked, who we lose to. months, default 6. Below 20 closed deals it says it cannot carry a report.\n" +
    "- customer_success: customers at risk and expansion, from the CRM's own health fields and the conversations. limit.\n" +
    "- forecast: what will close this month (or period: quarter): expected revenue, the p10-p90 band, open pipeline, the deals carrying it with P(win), P(close) and the rep's category and next step, `basis` (priors vs this workspace's history), since_last_snapshot (what moved since Monday's snapshot). since: that date's snapshot instead, plus changes_since (new, pushed, pulled in, amount changed, won, lost). commit_evidenced and commit_questioned (deal ids you placed): commit_split, the totals and share. Say the basis and the band, never only the expected number.\n" +
    "- audit: the GTM audit's check register over the CRM (areas icp, pipeline, process, data_hygiene): each check with id, version, eligible, failing, rate, red/yellow/green on fixed thresholds and samples; a scorecard per area with hygiene_score 0-100 (weights high 3, medium 2, low 1); what was read and `not_yet_checked`; since_last_reading (what improved and slipped, same check versions only) and readings.past (the trend). Each full run is kept as a reading. area to run one area (not kept; icp adds icp_criteria). Checks that could not run say not_assessed and why: never fill them in. Then run its `interview`: ask the people only `interview.questions` (what the data cannot show: an outlier, a parked pipeline, the cause of a red check) and send their answers with audit_answers; at most three rounds. Present `interview.findings` (the register), `working` and `unknowns`, and give fixes as owner, why first, what changes, done when. " +
    "No CRM synced to Root? Read it through YOUR OWN CRM connector and send it as `snapshot` (records mode; Root keeps it). " +
    "Read from HubSpot: deals {id, name, amount, currency, stage (dealstage id), stage_label, is_closed and is_won (the stage's closed/won flags), stage_probability (the stage's pipeline probability), pipeline_id, close_date (closedate), opened_at (createdate), owner_id (hubspot_owner_id), account_id (the associated company id), lost_reason (closed_lost_reason), forecast_category, next_step, next_step_at (hs_next_step_updated_at), last_touch_at (notes_last_contacted, optional)}; " +
    "stage_history {deal_id, stage, stage_label, changed_at} and close_date_history {deal_id, close_date, changed_at} from property history if your connector reads it; accounts {id, name, domain, owner_id}. " +
    "Records and dates only, never notes, emails or transcripts. Up to 5,000 deals; a bigger portal uses count mode. " +
    "Count mode: metrics { kind: 'audit', mode: 'counts', crm: 'hubspot'|'salesforce' } returns the plan: per check two queries (eligible and affected) and `how` to run them through your connector. Run each and send ONLY the totals and up to 5 sample ids as `counts` { crm, as_of, checks: { '<rule_id>': { eligible, affected, sample_ids } } }; never the records. Root scores them; what a count cannot answer (stage history, cross-record checks) comes back not_assessed, listed in the plan's not_countable.\n" +
    "- roadmap: the fix-first roadmap and its one-page readout, from the audit. Once an audit has run; before that ready:false with `missing`. `fixes` in Root's order, each with status (now, next or later), area, owner (a role; ask the user who by name), effort (level 1-3), why_first, order_reason, what_changes, done_when (measurable) and the findings it closes; each area's lead fix has lead:true and is the one to show in full. `investigate_first`: what to find out before any bulk change (ask those people, send answers with audit_answers). `not_measured`: what the audit could not check and why. `since_last_roadmap`: fixes the team closed since. `readout`: the one page (headline, bands, areas, fixes by status, open questions, since last time) with `formats`: ask which, draw it from the readout only. Never reorder or add fixes of your own.\n" +
    "- metric: one measure over a window with the previous window beside it: measure (touches|stage_moves|pipeline_by_stage|deals_closed|new_accounts|tasks_created|signals_raised), since_days, group_by (day|week|channel|type|source|stage|outcome), channel.\n" +
    "- win_loss and forecast with no CRM synced read the last audit snapshot your agent sent.\n- definitions: what every number means in THIS workspace (win rate, deals closed, health, days quiet, …), with its settings from the Brain's METRICS.md filled in, and where each number is served. Read it before you explain a number, and use its wording. To change a definition, propose settings_file.template (edited) into the Brain; an admin accepts it.\n" +
    "Read `supports` FIRST and never write a section it marks false; state `provenance.caveats`; each cohort carries its n, so say when n is small. " +
    "Leakage patterns overlap: never add them up. Do no arithmetic on what comes back. On a closed workspace only an admin can read these.",
    {
      kind: z.enum(REPORT_KINDS).describe("Which numbers."),
      months: z.number().int().min(1).max(36).optional().describe("revenue, win_loss: how far back, in months."),
      since_days: z.number().int().min(1).max(365).optional().describe("crm_coverage, metric: the window in days."),
      limit: z.number().int().min(1).max(100).optional().describe("customer_success: how many accounts per list."),
      measure: z.string().optional().describe("metric: the measure."),
      group_by: z.string().optional().describe("metric: day, week, channel, type, source, stage or outcome."),
      channel: z.string().optional().describe("metric: email, linkedin, call or meeting."),
      area: z.enum(["icp", "pipeline", "process", "data_hygiene", "activity", "renewals"]).optional().describe("audit: one area only."),
      snapshot: z.object({
        as_of: z.string().optional().describe("When you read the CRM, ISO."),
        deals: z.array(z.record(z.any())).min(1).max(5000).describe("The deals, one object each, fields as listed above."),
        stage_history: z.array(z.record(z.any())).max(20000).optional(),
        close_date_history: z.array(z.record(z.any())).max(20000).optional(),
        accounts: z.array(z.record(z.any())).max(10000).optional(),
      }).optional().describe("audit only: the CRM records your own connector read (records mode). Root keeps them and audits them."),
      mode: z.enum(["counts"]).optional().describe("audit: 'counts' returns the count plan (queries for your own CRM connector) instead of the audit."),
      crm: z.enum(["hubspot", "salesforce"]).optional().describe("audit with mode counts: which CRM the queries are for."),
      counts: z.object({
        crm: z.enum(["hubspot", "salesforce"]).describe("The CRM you counted."),
        as_of: z.string().optional().describe("When you ran the queries, ISO."),
        checks: z.record(z.object({
          eligible: z.number().int().min(0).describe("The eligible query's total."),
          affected: z.number().int().min(0).describe("The affected query's total."),
          sample_ids: z.array(z.string()).max(5).optional().describe("Up to 5 ids from the affected query."),
        })).describe("Per rule_id from the count plan."),
      }).optional().describe("audit only: the totals from the count plan (count mode). Root scores and keeps them."),
      period: z.enum(["month", "quarter"]).optional().describe("forecast: the calendar month (default) or quarter."),
      period_start: z.string().optional().describe("forecast: custom period start, ISO date."),
      period_end: z.string().optional().describe("forecast: custom period end, ISO date."),
      since: z.string().optional().describe("forecast: ISO date to compare with."),
      commit_evidenced: idList(),
      commit_questioned: idList(),
    },
    async ({ kind, snapshot, counts, ...q }) => {
      if (snapshot || counts) {
        if (kind !== "audit") return { content: [{ type: "text", text: JSON.stringify({ error: "snapshot_is_audit_only" }) }], isError: true };
        if (snapshot && counts) return { content: [{ type: "text", text: JSON.stringify({ error: "send_snapshot_or_counts_not_both" }) }], isError: true };
        const r = await post("/v2/report/audit", snapshot ? { snapshot } : { counts });
        return { content: [{ type: "text", text: JSON.stringify(r) }], ...(r?.error ? { isError: true } : {}) };
      }
      const params = Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)]));
      const r = kind === "definitions"
        ? await get("/v2/metrics/definitions")
        : await get(`/v2/report/${kind}`, Object.keys(params).length ? params : undefined);
      return { content: [{ type: "text", text: JSON.stringify(r) }], ...(r?.ok === false && r?.error && r.error !== "no_pipeline_history" ? { isError: true } : {}) };
    },
  );

  // GET-1671: the people's answers to the audit's interview round. A write, so its own tool: `metrics`
  // stays a read a client never asks about.
  tool(
    "audit_answers",
    "Give the GTM audit the people's answers to its interview questions. metrics { kind: 'audit' } returns `interview`: " +
    "the next round's `questions` (each with id, ask, who should answer, and choices). Ask the user (or the person named in `who`) " +
    "in your own words, map each answer to ONE of its choices (use 'unknown' for I don't know, 'other' with their words in text), " +
    "and send them here with their words in `text` and who said it in `by`. Never answer a question yourself and never guess a choice. " +
    "At most three rounds. It returns the audit again: the findings register (each finding with its cause: confirmed, suspected or unresolved, " +
    "its evidence and status), `working` (what is good: say it), `unknowns` (open questions with who should answer: never findings), " +
    "and the next round, if any. A pipeline the team keeps apart on purpose and a large deal they confirm as real leave the register. " +
    "Answers that define how the team works (stage exit criteria, the pipeline review, handoffs) become suggested updates in the GTM Brain for an admin to accept.",
    {
      answers: z.array(z.object({
        question_id: z.string().describe("The question's id from interview.questions."),
        choice: z.string().describe("One of that question's choices."),
        text: z.string().optional().describe("Their words, especially for 'other' and anything that defines something (where the exit criteria are, who runs the review)."),
        by: z.string().optional().describe("Who said it: name and role."),
      })).min(1).max(20),
    },
    async ({ answers }) => {
      const r = await post("/v2/report/audit/answers", { answers });
      return { content: [{ type: "text", text: JSON.stringify(r) }] };
    },
  );

  tool(
    "api_search",
    "The typed read API that `execute` scripts call, as TypeScript. Call it before writing a script, with a few " +
    "words about what you need (e.g. 'deals closing', 'objections pricing', 'calls transcript'); leave q empty for all of it.",
    { q: z.string().optional().describe("Words about what the script needs to read.") },
    async ({ q }) => {
      const r = await get("/v2/code/api", q ? { q } : undefined);
      return { content: [{ type: "text", text: r.declarations }] };
    },
  );

  tool(
    "execute",
    "Run a short JavaScript script over the read API, server side, and get back only what it returns. Use it when " +
    "the answer spans MANY accounts, deals, calls or tasks: fan out, filter, join and count in code instead of making " +
    "dozens of tool calls. For one account use context; to write anything use record.\n" +
    "The code is the body of an async function: `await api.<name>(args)` (see api_search), `Promise.all` to fan out, " +
    "`return` the answer, `console.log` to debug. No fetch, no imports, read only. Limits: 20 s, 100 api calls (8 at a time), 60 KB back.\n" +
    "A failed api call throws an Error with e.status and e.code; catch it to keep the other results.\n" +
    "Return the small answer, not the rows: names, ids, counts, and each claim's confidence and freshness when you cite one.\n" +
    "Example: const { deals } = await api.deals({ status: 'open', closing_within_days: 30, limit: 200 });\n" +
    "  const quiet = deals.filter(d => !d.last_activity_at || Date.now() - Date.parse(d.last_activity_at) > 14*864e5);\n" +
    "  return quiet.map(d => ({ id: d.id, name: d.name, amount: d.amount }));",
    { code: z.string().describe("The script: the body of an async function. `return` the answer.") },
    async ({ code }) => {
      const r = await post("/v2/code/execute", { code });
      return { content: [{ type: "text", text: fmtResult(r) }], ...(r.ok ? {} : { isError: true }) };
    },
  );
}
