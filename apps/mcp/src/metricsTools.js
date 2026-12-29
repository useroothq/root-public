// The metrics and audit tool on the MCP plugin surface. server.js registers it with the
// rest; open source since GET-1722 (it was the Cloud module, src/cloud/index.js). The brain's tools
// left on 2026-11-01 (GET-1117), read_intelligence on 2026-11-02 (GET-1131), and Code Mode
// (api_search, execute) was retired in favour of sql and metrics.

//
// Metrics (GET-1665, `reports` until GET-1712): the numbers behind the revenue report, CRM coverage,
// win/loss, customer success, the forecast, the audit and window metrics, each computed once in code
// (GET /v2/report/:kind), and what each number means. Numbers and definitions only: the agent writes the
// report. The old name still answers (toolHints OLD_TOOL_NAMES).

// audit_answers folded into metrics { kind: "audit", answers } (GET-1791); the old name still answers.
export const toolNames = ["metrics"];
// Listed by default, next to the core tools.
export const coreToolNames = ["metrics"];
// Only reads, so it stays on a read-only toolset.
export const readOnlyToolNames = ["metrics"];

export const REPORT_KINDS = ["revenue", "crm_coverage", "win_loss", "complaints", "customer_success", "metric", "forecast", "audit", "roadmap", "coverage", "capacity", "definitions"];

// The win-loss report is about 100 KB on a real book, more than an agent reads in one answer, so the
// part a question needs (where wins came from) was lost in a file it never opened (GET-1889). By
// default the agent gets it without `paths` and `traces` and with the newest WIN_LOSS_DEALS deals;
// `section` returns one part whole, with the headline and what it covers.
export const WIN_LOSS_SECTIONS = ["primary_reasons", "wins_by_source", "deals", "competitors", "objections", "taxonomy", "rep_stated", "paths", "traces"];
export const WIN_LOSS_DEALS = 25;
const WIN_LOSS_KEEP = ["kind", "as_of", "params", "window", "crm", "headline", "supports", "provenance"];

/** What the agent gets of a win-loss report: one section, or the report without its two largest parts. Pure. */
export function shapeWinLoss(r, section = null) {
  if (!r || typeof r !== "object" || r.ok === false || r.error) return r;
  if (section) {
    const out = Object.fromEntries(WIN_LOSS_KEEP.filter((k) => k in r).map((k) => [k, r[k]]));
    out[section] = r[section] ?? null;
    return out;
  }
  const { paths, traces, deals, ...rest } = r;
  const left = {};
  if (paths !== undefined) left.paths = "how deals moved before they closed: pass section: \"paths\"";
  if (traces !== undefined) left.traces = "the evidence chain per deal: pass section: \"traces\"";
  const list = Array.isArray(deals) ? deals : null;
  if (list && list.length > WIN_LOSS_DEALS) left.deals = `the ${list.length - WIN_LOSS_DEALS} older deals: pass section: "deals" for all ${list.length}`;
  return { ...rest, ...(deals !== undefined ? { deals: list ? list.slice(0, WIN_LOSS_DEALS) : deals } : {}), ...(Object.keys(left).length ? { left_out: left } : {}) };
}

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

// `readOnly`: the read toolset (a Play's AI step, GET-1375). metrics then reads only: no snapshot, counts or answers.
export function register({ tool, z, get, post, readOnly = false }) {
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
    "- win_loss: answers \"why did we lose\" (our last 5 deals, this quarter) and \"who do we lose to\". primary_reasons: ONE main reason per deal that did not close (what the buyer said nearest the close: a competitor chosen, budget, timing, status quo, champion left, security; else no decision when it went quiet), counts that add up to the lost total; primary_reasons.split: the same counts with each competitor BY NAME on its own line, the answer to \"who are we losing to\" (give every line with its count, never fold no decision, budget and timing into \"no competitor\"); each reason's evidence: stated, inferred (judged from the buyer's own hints, still the reason), silence or background; deals: each deal, newest close first, with its reason, the buyer's quote, its source and the CRM's reason (agrees or contradicts); competitors.losses_by_competitor: deals lost to each competitor BY NAME beside how often it was mentioned. wins_by_source: \"where do our best customers come from\": every win in one source (a founder's network, a partner by name, a referral, the free trial, inbound, outbound, an event, or no source on record), counts that add up to the wins, each with its deals and the quote that says so; give split line by line. Also objections with the answer that worked, and overlapping mention flags (taxonomy) as background. months, default 6; when the person names no period (\"who do we lose to\"), pass months: 36 so older losses count, and say the window. Below 20 closed deals it says it cannot carry a full report.\n" +
    "- complaints: answers \"what do customers complain about most\" (top complaints this quarter): what existing customers find slow, broken, missing or annoying, counted by theme, each with how many DISTINCT customers raised it in the window, the window before, and quotes with their source. Call it first for that question; read transcripts only to quote. since: quarter (default, this calendar quarter), month, year, Nd or a date.\n" +
    "- customer_success: customers at risk and expansion, from the CRM's own health fields and the conversations. limit.\n" +
    "- forecast: what will close this month (or period: quarter): expected revenue, the p10-p90 band, open pipeline, the deals carrying it with P(win), P(close), the rep's category and next step, and each deal's close-date moves and the buyer's stated timing; `evidence` (the expected number with what buyers said, and the deals behind the gap); `basis` (priors vs this workspace's history), since_last_snapshot (what moved since Monday's snapshot). since: that date's snapshot instead, plus changes_since (new, pushed, pulled in, amount changed, won, lost). commit_evidenced and commit_questioned (deal ids you placed): commit_split, the totals and share. Say the basis and the band, never only the expected number.\n" +
    "- audit: the GTM audit's checks over the CRM, red, yellow or green per area, kept as a reading with what moved since the last one; `area` runs one area. Checks that could not run say not_assessed: never fill them in. Then ask the people only `interview.questions` and send their answers as `answers` (at most three rounds). " +
    "No CRM synced to Root: send what your own CRM connector read as `snapshot`, or for a big CRM use `mode: 'counts'` and send `counts`.\n" +
    "- coverage: answers \"do we have enough pipeline for next quarter / to hit our target\": the period's target from the Brain's TARGETS.md, won so far, remaining target, required pipeline, open pipeline that can close in the period, coverage against what THIS team needs (never a fixed 3x) and the gap. basis \"history\": the coverage needed is learned from the team's past quarters in the CRM (learned_coverage: how much of the pipeline open on day one was won that quarter, how much slipped or was lost, the share of wins from deals created mid-quarter, and the range across quarters); basis \"win_rate\": too little history, so remaining ÷ win rate, with the win rate and its closed-deal count. period: this_quarter (default), next_quarter, this_month or next_month. status no_target: ask the person for the target and propose it into brain/TARGETS.md; never assume one. Say which basis was used and how many quarters it rests on, and every caveat (amounts are today's, an unstable win rate, past-due deals left out, an old target).\n" +
    "- capacity: answers \"do we have enough sales capacity / reps to hit our target\": headcount, ramped rep equivalents, ramped quota and ramp cost from the Brain's CAPACITY.md (start dates, end dates, linear ramp months and quarterly quota), measured against the period's target in TARGETS.md when set (capacity_coverage_pct, capacity_gap_usd, capacity_surplus_usd). period: this_quarter (default), next_quarter, this_month or next_month. status no_capacity: ask the person for their quota-carrying reps, start dates, ramp length and quarterly quotas and propose them into brain/CAPACITY.md; never invent headcount or quotas. State every caveat (no target set, stale confirmations, missing start dates or ramp lengths).\n" +
    "- roadmap: the fix-first roadmap and its one-page `readout`, once an audit has run (ready:false lists what is `missing`). Never reorder or add fixes.\n" +
    "How to run the audit, the fields to read and how to present the roadmap: the gtm-audit skill (skills { skill: 'system:gtm-audit' }).\n" +
    "- metric: one measure over a window with the previous window beside it: measure (touches|stage_moves|pipeline_by_stage|deals_closed|new_accounts|tasks_created|signals_raised), since_days, group_by (day|week|channel|type|source|stage|outcome), channel.\n" +
    "- win_loss and forecast with no CRM synced read the last audit snapshot your agent sent.\n- definitions: what every number means in THIS workspace (win rate, deals closed, health, days quiet, …), with its settings from the Brain's METRICS.md filled in, and where each number is served. Read it before you explain a number, and use its wording. To change a definition, propose settings_file.template (edited) into the Brain; an admin accepts it.\n" +
    "Read `supports` FIRST and never write a section it marks false; state `provenance.caveats`; each cohort carries its n, so say when n is small. " +
    "Leakage patterns overlap: never add them up. Do no arithmetic on what comes back. On a closed workspace only an admin can read these.",
    {
      kind: z.enum(REPORT_KINDS).describe("Which numbers."),
      months: z.number().int().min(1).max(36).optional().describe("revenue, win_loss: how far back, in months."),
      section: z.enum(WIN_LOSS_SECTIONS).optional().describe("win_loss: return this one part whole (with the headline), e.g. wins_by_source for where customers come from. Without it you get the report without paths and traces, and the newest 25 deals."),
      since_days: z.number().int().min(1).max(365).optional().describe("crm_coverage, metric: the window in days."),
      limit: z.number().int().min(1).max(100).optional().describe("customer_success: how many accounts per list."),
      measure: z.string().optional().describe("metric: the measure."),
      group_by: z.string().optional().describe("metric: day, week, channel, type, source, stage or outcome."),
      channel: z.string().optional().describe("metric: email, linkedin, call or meeting."),
      area: z.enum(["icp", "pipeline", "process", "data_hygiene", "activity", "renewals"]).optional().describe("audit: one area only."),
      // Loose on purpose (GET-1792): the API validates both (validateAgentSnapshot, validateCounts); the shape is in the gtm-audit skill.
      snapshot: z.record(z.any()).optional().describe("audit only: the CRM records your own connector read { as_of?, deals[], stage_history?, close_date_history?, accounts? }, fields as the gtm-audit skill lists them."),
      mode: z.enum(["counts"]).optional().describe("audit: 'counts' returns the count plan (queries for your own CRM connector) instead of the audit."),
      crm: z.enum(["hubspot", "salesforce"]).optional().describe("audit with mode counts: which CRM the queries are for."),
      counts: z.record(z.any()).optional().describe("audit only: the count plan's totals { crm, as_of?, checks: { <rule_id>: { eligible, affected, sample_ids? } } }, as the gtm-audit skill says."),
      period: z.union([
        z.enum(["month", "quarter", "this_quarter", "next_quarter", "this_month", "next_month"]),
        z.string().regex(/^\d{4}-(?:Q[1-4]|0[1-9]|1[0-2])$/, "Use a named period or YYYY-Q1..Q4 / YYYY-MM"),
      ]).optional().describe("forecast: month (default) or quarter. coverage and capacity: this_quarter (default), next_quarter, this_month, next_month, or an explicit period like 2027-Q2 or 2027-04."),
      period_start: z.string().optional().describe("forecast: custom period start, ISO date."),
      period_end: z.string().optional().describe("forecast: custom period end, ISO date."),
      since: z.string().optional().describe("forecast: ISO date to compare with. complaints: the window, quarter (default), month, year, Nd (e.g. 90d) or an ISO date."),
      commit_evidenced: idList(),
      commit_questioned: idList(),
      // The interview's answers (GET-1671), audit_answers until GET-1791.
      answers: z.array(z.object({
        question_id: z.string().describe("The question's id from interview.questions."),
        choice: z.string().describe("One of its choices: 'unknown' for I don't know, 'other' with their words in text."),
        text: z.string().optional().describe("Their words, above all for 'other' and for anything that defines how they work."),
        by: z.string().optional().describe("Who said it: name and role."),
      })).min(1).max(20).optional().describe("audit: the people's answers to interview.questions. Never answer one yourself or guess a choice. Returns the audit again with the next round."),
    },
    async ({ kind, snapshot, counts, answers, section, ...q }) => {
      if (readOnly && (answers || snapshot || counts)) {
        return { content: [{ type: "text", text: JSON.stringify({ error: "read_only_toolset", detail: "This tool set only reads: run the audit with a snapshot, counts or answers from the person's own agent." }) }], isError: true };
      }
      if (answers) {
        if (kind !== "audit") return { content: [{ type: "text", text: JSON.stringify({ error: "answers_are_audit_only" }) }], isError: true };
        const r = await post("/v2/report/audit/answers", { answers });
        return { content: [{ type: "text", text: JSON.stringify(r) }], ...(r?.error ? { isError: true } : {}) };
      }
      if (snapshot || counts) {
        if (kind !== "audit") return { content: [{ type: "text", text: JSON.stringify({ error: "snapshot_is_audit_only" }) }], isError: true };
        if (snapshot && counts) return { content: [{ type: "text", text: JSON.stringify({ error: "send_snapshot_or_counts_not_both" }) }], isError: true };
        const r = await post("/v2/report/audit", snapshot ? { snapshot } : { counts });
        return { content: [{ type: "text", text: JSON.stringify(r) }], ...(r?.error ? { isError: true } : {}) };
      }
      const params = Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)]));
      let r = kind === "definitions"
        ? await get("/v2/metrics/definitions")
        : await get(`/v2/report/${kind}`, Object.keys(params).length ? params : undefined);
      if (kind === "win_loss") r = shapeWinLoss(r, section ?? null);
      return { content: [{ type: "text", text: JSON.stringify(r) }], ...(r?.ok === false && r?.error && r.error !== "no_pipeline_history" ? { isError: true } : {}) };
    },
  );
}
