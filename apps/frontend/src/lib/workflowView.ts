// Workflows, read-only (GET-1371). A workflow is made and changed by the user's own agent over MCP;
// the app only shows it. This file turns the saved row into what the page reads: the trigger in
// words, each step's plain title, the health of the last runs, and the definition as code.
//
// Pure, no app imports, so it runs under node --test (tests/workflowView.test.ts).
import { fileHref, pageHref } from "./pageLinks.ts";

export type WfStep = { id: string; type: string; config?: Record<string, unknown> | null };
export type WfRow = {
  name: string; description?: string | null; when: string;
  trigger_config?: Record<string, unknown> | null;
  frequency?: string | null; at_time?: string | null; offset_minutes?: number | null;
  /** A clock's zone and day, as the row keeps them (GET-1370). */
  timezone?: string | null; day_of_week?: number | null; day_of_month?: number | null; weekdays_only?: boolean | null;
  steps?: WfStep[] | null; artifact?: string | null; prompt?: string | null;
};
export type RecentRun = {
  status: string; started_at: string; finished_at?: string | null; error?: string | null;
  /** "runner": an AI step waits on the owner's Claude or Codex (GET-1374). */
  waiting_for?: string | null;
};

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** 1 → "1st", 2 → "2nd", 11 → "11th". */
export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${s}`;
}

const DAY_KEYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** A day of the week as 0-6 (0 is Sunday): a number, or a day's name. Null when it is neither. */
function dayIndex(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 0 && n <= 6) return n;
  const i = DAY_KEYS.findIndex(d => d.startsWith(str(v).trim().toLowerCase().slice(0, 3)) && str(v).trim().length >= 3);
  return i >= 0 ? i : null;
}

/** The clock's settings, from the trigger config first and the row's columns after. */
function clockOf(row: WfRow) {
  const c = row.trigger_config ?? {};
  const frequency = str(c.frequency) || row.frequency || "daily";
  const at = (str(c.at) || row.at_time || "08:00").slice(0, 5);
  const dom = Number(c.day_of_month ?? c.day ?? row.day_of_month ?? 1) || 1;
  const dow = dayIndex(c.day_of_week ?? row.day_of_week) ?? 1;
  const tz = str(c.timezone) || str(row.timezone) || "";
  const weekdays = c.weekdays_only === true || row.weekdays_only === true;
  return { frequency, at, dom, dow, tz, weekdays };
}

/** "Europe/Berlin" → "Berlin", "America/New_York" → "New York", "UTC" → "UTC". Empty for none. */
export function zoneName(tz: string | null | undefined): string {
  const t = str(tz).trim();
  if (!t) return "";
  return t.split("/").pop()!.replace(/_/g, " ");
}

/**
 * When a clock runs, exactly: "1st of each quarter, 08:00 (Berlin)", "Mondays, 08:00",
 * "Weekdays, 07:30", "Every day, 08:00". The zone shows only when the workflow names one. Pure.
 */
export function clockWords(row: WfRow): string {
  const { frequency, at, dom, dow, tz, weekdays } = clockOf(row);
  const zone = zoneName(tz);
  const when = frequency === "weekly" ? `${DAYS[dow] ?? "Monday"}s`
    : frequency === "monthly" ? `${ordinal(dom)} of each month`
    : frequency === "quarterly" ? `${ordinal(dom)} of each quarter`
    : weekdays ? "Weekdays" : "Every day";
  return `${when}, ${at}${zone ? ` (${zone})` : ""}`;
}

const KIND_WORDS: Record<string, string> = {
  call_ended: "After every call",
  deal_closed_won: "After a deal is won",
  deal_closed_lost: "After a deal is lost",
  deal_created: "When a deal is created",
  deal_stage_changed: "When a deal changes stage",
  deal_stalled: "When a deal stalls",
  email_received: "When a reply comes in",
  account_signal: "When a signal lands",
  record_created: "When a record is created",
  record_field_changed: "When a field changes",
  webhook_in: "When a webhook arrives",
  monitor: "When a monitor finds something",
  manual: "When you run it",
};

/**
 * The trigger in words: "Every quarter, 1st at 08:00", "After a deal closes". `fallback` names a
 * kind this file does not know (the app's trigger catalogue).
 */
export function triggerWords(row: WfRow, fallback?: (kind: string) => string | null): string {
  const kind = row.when;
  if (kind === "clock") return clockWords(row);
  if (kind === "before_meeting") {
    const mins = Number(row.trigger_config?.offset ?? row.offset_minutes ?? 30) || 30;
    const span = mins % 1440 === 0 ? `${mins / 1440} day${mins === 1440 ? "" : "s"}` : mins % 60 === 0 ? `${mins / 60} hour${mins === 60 ? "" : "s"}` : `${mins} min`;
    return `${span} before a meeting`;
  }
  // A won trigger that also starts on lost is "a deal closes".
  const also = Array.isArray(row.trigger_config?.also) ? (row.trigger_config!.also as { kind?: string }[]).map(a => a?.kind) : [];
  if ((kind === "deal_closed_won" && also.includes("deal_closed_lost")) || (kind === "deal_closed_lost" && also.includes("deal_closed_won"))) return "After a deal closes";
  return KIND_WORDS[kind] ?? fallback?.(kind) ?? (kind ? kind.replace(/_/g, " ").replace(/^./, c => c.toUpperCase()) : "No trigger");
}

/** The trigger in words for a card: the same exact words (GET-1381). */
export function triggerShort(row: WfRow, fallback?: (kind: string) => string | null): string {
  return triggerWords(row, fallback);
}

// ── Steps ──────────────────────────────────────────────────────────────────

const JOB_TITLES: Record<string, string> = {
  premeeting_brief: "Write a meeting brief",
  call_summary: "Summarise the call",
  follow_up: "Draft a follow-up",
  account_summary: "Write an account summary",
  deal_handoff: "Write a CS handoff",
  call_score: "Score the call",
  win_loss_reason: "Find the reasons",
  win_loss_report: "Write the report",
};

/** A step's plain title: "Read closed deals", "Save to Pages", "Post to #sales". */
export function stepTitle(s: WfStep): string {
  const c = s.config ?? {};
  // A title the agent gave the step wins.
  const named = str(c.label) || str(c.step_name) || (s.type === "agent" ? str(c.name) : "");
  if (named) return named;
  switch (s.type) {
    // A short title, never the prompt itself (GET-1375).
    case "agent": return aiTitle(c);
    case "hubspot": {
      const a = str(c.action);
      if (a === "read") return `Read ${str(c.object_label) || "HubSpot records"}`;
      if (a === "task") return "Create a HubSpot task";
      if (a === "update_deal") return "Update the deal";
      if (a === "update_contact") return "Update the contact";
      return "Add a HubSpot note";
    }
    case "gmail": return c.mode === "send" ? "Send an email" : "Draft an email";
    case "email": return "Send an email";
    case "slack": {
      if (c.action === "dm") return c.user_name ? `Message ${str(c.user_name)}` : "Send a Slack message";
      const ch = str(c.channel).replace(/^#/, "");
      return ch ? `Post to #${ch}` : "Post to Slack";
    }
    case "webhook": return "Send to a webhook";
    case "document": return "Save to Pages";
    case "save_rows": {
      const table = str(c.table_label) || str(c.table) || str(c.object_label);
      return table ? `Save to ${table}` : "Save rows";
    }
    case "update_record": return "Update the record";
    case "create_record": return c.object_label ? `Create ${str(c.object_label)}` : "Create a record";
    case "pick_posts": return "Pick posts worth answering";
    case "memory": return "Root memory";
    // Outside data (GET-1480).
    // Plain professional names (GET-1556): what the step does, not a question.
    case "linkedin_posts": return Array.isArray(c.creators) && c.creators.length ? "Find LinkedIn posts" : "Search LinkedIn posts";
    case "linkedin_engagers": return Array.isArray(c.kinds) && (c.kinds as unknown[]).includes("reactions") ? "Find LinkedIn engagers" : "Find LinkedIn commenters";
    case "find_companies": return c.like === "customers" ? "Companies like your customers" : c.like === "icp" ? "Companies that fit your ICP" : "Find companies";
    case "company_signals": return str(c.signal) ? `Accounts ${str(c.signal).replace(/^is\s+/, "")}` : "Account signals";
    case "find_people": return "Find the right people";
    case "find_email": return "Find work emails";
    case "icp_check": return "Check against your ICP";
    case "only_if": return "Only if";
    case "wait": {
      const n = Number(c.amount) || 1;
      const unit = str(c.unit) || "days";
      return c.mode === "until_reply" ? "Wait for a reply" : `Wait ${n} ${n === 1 ? unit.replace(/s$/, "") : unit}`;
    }
    case "approval": return "Wait for approval";
    default: return s.type ? s.type.replace(/_/g, " ").replace(/^./, ch => ch.toUpperCase()) : "Step";
  }
}

/** The steps a row runs: its flow, or the agent and send a row from before flows had. */
export function stepsOf(row: WfRow): WfStep[] {
  if (Array.isArray(row.steps) && row.steps.length) return row.steps;
  const out: WfStep[] = [];
  if (row.artifact || row.prompt) out.push({ id: "agent", type: "agent", config: row.artifact ? { mode: "pick", job: row.artifact } : { mode: "write", prompt: row.prompt ?? "" } });
  return out;
}

// ── Runs ───────────────────────────────────────────────────────────────────

/** A run's status in one word, and its dot. */
export const RUN_WORD: Record<string, string> = { ok: "Done", error: "Failed", running: "Running", waiting: "Waiting", awaiting_approval: "Needs approval", rejected: "Skipped", skipped: "Skipped" };
export const runTone = (s: string): "ok" | "failing" | "running" | "none" =>
  s === "ok" ? "ok" : s === "error" ? "failing" : s === "running" || s === "waiting" || s === "awaiting_approval" ? "running" : "none";

export type Health = { state: "none" | "ok" | "failing" | "running"; text: string; reason: string | null };

/** A run waiting on its owner's Claude or Codex (GET-1374): what it says, and how to start the runner. */
export const WAITING_FOR_RUNNER = "Waiting for your Claude or Codex";
export const RUNNER_INSTALL = "root runner install";
export const waitsForRunner = (r: { status: string; waiting_for?: string | null } | null | undefined) => r?.status === "waiting" && r?.waiting_for === "runner";

/** A run's status in words, with what a waiting run waits for. */
export function runWord(r: { status: string; waiting_for?: string | null }): string {
  return waitsForRunner(r) ? WAITING_FOR_RUNNER : RUN_WORD[r.status] ?? r.status;
}

/** The last three runs, read as one word: no runs, ok, or failing with the latest reason. */
export function healthOf(recent: RecentRun[] | null | undefined): Health {
  const last = (recent ?? []).slice(0, 3);
  if (!last.length) return { state: "none", text: "No runs yet", reason: null };
  const failed = last.find(r => r.status === "error");
  if (failed) return { state: "failing", text: "Failing", reason: cleanError(failed.error) };
  if (waitsForRunner(last[0])) return { state: "running", text: WAITING_FOR_RUNNER, reason: `Start it: ${RUNNER_INSTALL}` };
  if (last[0].status === "running") return { state: "running", text: "Running", reason: null };
  return { state: "ok", text: last.length === 1 ? "Last run ok" : `Last ${last.length} ok`, reason: null };
}

/** A run's error as a person reads it: no stack, no "Error:" prefix, one line. */
export function cleanError(e: string | null | undefined): string | null {
  if (!e) return null;
  const one = e.replace(/^(Error|TypeError):\s*/i, "").split("\n")[0].trim();
  return one.length > 140 ? `${one.slice(0, 139)}…` : one;
}

/** How long a run took: "42s", "3m 10s", "1h 5m". Empty while it has no end. */
export function duration(start: string | null | undefined, end: string | null | undefined): string {
  if (!start || !end) return "";
  const ms = Date.parse(end) - Date.parse(start);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export type StepRun = { step: number; status: string; detail?: string | null };

/** A step_log line as the run detail returns it, with what GET-1370 logs on top: a document step's page, a save_rows step's table. */
export type LoggedStep = StepRun & {
  type?: string | null; name?: string | null;
  file_id?: string | null; file_title?: string | null;
  table?: string | null; table_label?: string | null; count?: number | null; held?: boolean | null;
  /** The rows a save_rows step saved, by id (saveRows.mjs). */
  record_ids?: string[] | null;
  /** A page an AI step wrote (the documents table). */
  document_id?: string | null;
  /** A save_dashboard step's live dashboard (GET-1376). */
  dashboard_id?: string | null; dashboard_title?: string | null;
  /** The records a step found (GET-1381): a memory step's deals, as they are read. */
  items?: RunItem[] | null;
  /** What an AI step decided per record (GET-1381): the win/loss reason job's rows. */
  item_results?: ItemResult[] | null;
  /** What a save_rows step did per row (GET-1381): made, updated, unchanged, and fields kept as edited. */
  saved?: SavedRow[] | null;
  /** Deals a memory step had no room for this run. */
  more?: number | null;
};
/** A record a step found, with what the CRM says about it. */
export type RunItem = {
  key: string; name: string; deal_id?: string | null; account_id?: string | null;
  outcome?: string | null; stage?: string | null; amount?: number | string | null; currency?: string | null;
  closed?: string | null; owner?: string | null; url?: string | null; evidence?: string | null;
  crm_reason?: string | null;
  /** "reading": its account's history is shorter than the deal, and is being read first. "short": it
   *  was read as far as memory goes (or this was a test). */
  history?: "ok" | "reading" | "short" | null;
  status?: "ok" | "failed" | null; why?: string | null;
};
export type ItemResult = {
  key?: string | null; name: string; main_reason?: string | null; confidence?: string | null;
  agrees_with_crm?: string | null; competitor?: string | null; status?: "ok" | "failed" | "no_evidence" | null; why?: string | null;
};
export type SavedRow = { id: string; name: string; key?: string | null; state: "created" | "updated" | "unchanged"; edited?: string[] | null };
export type RunPages = { step: number; id: string; title: string | null }[];
export type RunRows = { step: number; table: string; label: string; count: number; held: boolean; recordIds: string[] }[];
export type RunDashboards = { step: number; id: string | null; title: string }[];

/** Where a run's output landed, from its step log (the same reading as /v2/rev-plays): Wiki pages and table rows. Missing fields, nothing. */
export function runOutputs(log: LoggedStep[] | null | undefined): { pages: RunPages; rows: RunRows; dashboards: RunDashboards } {
  const steps = log ?? [];
  return {
    pages: steps.filter(x => x.file_id).map(x => ({ step: x.step, id: String(x.file_id), title: x.file_title ?? null })),
    dashboards: steps.filter(x => x.type === "save_dashboard" && (x.dashboard_id || x.dashboard_title)).map(x => ({ step: x.step, id: x.dashboard_id ?? null, title: x.dashboard_title || "Dashboard" })),
    rows: steps.filter(x => x.type === "save_rows" && x.table).map(x => ({ step: x.step, table: String(x.table), label: x.table_label || String(x.table), count: Number(x.count) || 0, held: !!x.held,
      recordIds: Array.isArray(x.record_ids) ? x.record_ids.map(String) : [] })),
  };
}

/** What a step did in the latest run, for the line under its card: "✓ 500 found", "Running". */
export function stepResult(r: StepRun | null | undefined): { tone: "ok" | "failed" | "waiting" | "muted"; text: string } | null {
  if (!r) return null;
  const detail = str(r.detail).trim();
  if (r.status === "ok") return { tone: "ok", text: `✓ ${detail || "Done"}` };
  if (r.status === "failed" || r.status === "error") return { tone: "failed", text: detail ? `Failed: ${detail}` : "Failed" };
  if (r.status === "running") return { tone: "waiting", text: "Running" };
  if (r.status === "waiting") return { tone: "waiting", text: detail || "Waiting" };
  return { tone: "muted", text: detail || "Skipped" };
}

// ── As code ────────────────────────────────────────────────────────────────

const IDENT = /^[A-Za-z_$][\w$]*$/;
const isEmpty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v as object).length);

/** A value as a TypeScript literal. Multi-line strings become template literals. */
function lit(v: unknown, depth: number): string {
  const pad = "  ".repeat(depth);
  if (typeof v === "string") {
    if (v.includes("\n")) return "`" + v.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${") + "`";
    return `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  }
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v == null) return "null";
  if (Array.isArray(v)) {
    const items = v.map(x => lit(x, depth + 1));
    const one = `[${items.join(", ")}]`;
    return one.length <= 72 && !one.includes("\n") ? one : `[\n${items.map(i => `${pad}  ${i},`).join("\n")}\n${pad}]`;
  }
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => !isEmpty(x))
    .map(([k, x]) => `${IDENT.test(k) ? k : `'${k}'`}: ${lit(x, depth + 1)}`);
  if (!entries.length) return "{}";
  const one = `{ ${entries.join(", ")} }`;
  return one.length <= 72 && !one.includes("\n") ? one : `{\n${entries.map(e => `${pad}  ${e},`).join("\n")}\n${pad}}`;
}

/** What a step's call shows: its settings, without the empty ones and the default model. */
function stepArgs(s: WfStep): Record<string, unknown> {
  const c = { ...(s.config ?? {}) };
  if (c.model === "root") delete c.model;
  if (s.type === "agent" && c.mode === "write") delete c.mode;
  for (const k of Object.keys(c)) if (isEmpty(c[k])) delete c[k];
  return c;
}

/**
 * The workflow as code (Deepline style): a config with the name and trigger, then one call per step.
 * Read-only: it is how the definition reads, not something the app runs.
 */
export function workflowCode(row: WfRow): string {
  const trigger: Record<string, unknown> = { kind: row.when, ...(row.trigger_config ?? {}) };
  if (row.when === "clock") {
    const { frequency, at } = clockOf(row);
    trigger.frequency ??= frequency;
    trigger.at ??= at;
  }
  if (row.when === "before_meeting" && trigger.offset == null && row.offset_minutes != null) trigger.offset = row.offset_minutes;
  const config: Record<string, unknown> = { name: row.name, description: row.description ?? undefined, trigger };
  const lines = [`export const config = ${lit(config, 0)};`, "", "export default async function () {"];
  const steps = stepsOf(row);
  for (const s of steps) {
    const args = stepArgs(s);
    const call = `steps.${IDENT.test(s.type) ? s.type : "step"}(${Object.keys(args).length ? lit(args, 1) : ""})`;
    lines.push(`  await ${call};`);
  }
  if (!steps.length) lines.push("  // No steps yet.");
  lines.push("}");
  return lines.join("\n");
}

export type Token = { text: string; kind: "kw" | "str" | "key" | "fn" | "num" | "comment" | "plain" };

const KEYWORDS = new Set(["export", "const", "default", "async", "function", "await", "true", "false", "null", "return"]);

/** The code split into coloured tokens: keywords, strings, keys, step calls, numbers, comments. */
export function codeTokens(code: string): Token[] {
  const out: Token[] = [];
  const re = /(\/\/[^\n]*)|('(?:\\.|[^'\\\n])*')|(`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\bsteps\.[A-Za-z_$][\w$]*)|([A-Za-z_$][\w$]*)(?=\s*:)|([A-Za-z_$][\w$]*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  const push = (text: string, kind: Token["kind"]) => {
    if (!text) return;
    const prev = out[out.length - 1];
    if (prev && prev.kind === kind && kind === "plain") prev.text += text;
    else out.push({ text, kind });
  };
  while ((m = re.exec(code))) {
    push(code.slice(last, m.index), "plain");
    if (m[1]) push(m[1], "comment");
    else if (m[2] || m[3]) push(m[0], "str");
    else if (m[4]) push(m[0], "num");
    else if (m[5]) push(m[0], "fn");
    else if (m[6]) push(m[0], "key");
    else push(m[0], KEYWORDS.has(m[0]) ? "kw" : "plain");
    last = re.lastIndex;
  }
  push(code.slice(last), "plain");
  return out;
}

// ── The diagram (GET-1375) ─────────────────────────────────────────────────
// Deepline's play canvas: centred cards, each with the real tool's logo, a two to four word title
// (never the prompt), and the latest run's result on the edge under it. The trigger's source (the CRM
// a deal comes from) and where the output lands (a table, a page) are cards of their own.

export type NodeKind = "trigger" | "source" | "step" | "output";
export type DiagramNode = {
  key: string; kind: NodeKind; title: string;
  /** A logo path under /public, or null for a plain glyph (`glyph`). */
  logo: string | null; glyph: "clock" | "play" | "bolt" | "table" | "page" | "filter" | "wait" | "check" | "branch" | "webhook" | "ai" | "record" | "dashboard" | "search" | "people" | "mail";
  sub?: string | null;
  /** The step's index in the workflow's steps, for its run result. */
  step?: number;
  /** A memory step folded into this card (GET-1381): its result goes on the edge into it. */
  feed?: number;
  /** For an output card: what to open. */
  table?: string; page?: boolean;
};

/**
 * The tools' logos. AI steps carry Root's own mark, never a model vendor's (GET-1381): the
 * person's plan answers them, and the card says so ("On your plan").
 */
export const LOGOS = {
  hubspot: "/provider-logos/hubspot.svg", salesforce: "/provider-logos/salesforce.svg", attio: "/provider-logos/attio.svg", pipedrive: "/provider-logos/pipedrive.svg",
  revgraph: "/root-mark.svg", root: "/root-mark.svg", gmail: "/provider-logos/gmail.svg",
  slack: "/provider-logos/slack.svg", posthog: "/provider-logos/posthog.svg", reddit: null, granola: "/provider-logos/granola.svg",
  // Outside data (GET-1480).
  // The data vendors behind the find steps (search, people, email) never show: those cards carry a
  // plain glyph, so a Play never tells a customer which providers we buy data from.
  linkedin: "/provider-logos/linkedin.png",
} as const;
/** The line under an AI step's card. */
export const AI_SUB = "On your plan";

const CRMS = ["hubspot", "salesforce", "attio", "pipedrive"] as const;
type Crm = (typeof CRMS)[number];
const CRM_NAME: Record<Crm, string> = { hubspot: "HubSpot", salesforce: "Salesforce", attio: "Attio", pipedrive: "Pipedrive" };

/** The CRM a workflow's deals come from: the trigger's tool when it names one, else HubSpot. */
function crmOf(row: WfRow): Crm {
  const tools = Array.isArray(row.trigger_config?.tools) ? (row.trigger_config!.tools as unknown[]).map(str) : [];
  return (tools.find(t => (CRMS as readonly string[]).includes(t)) as Crm | undefined) ?? "hubspot";
}

/** The CRM's logo for a workflow, for its deal cards and run table (GET-1381). */
export const crmLogoOf = (row: WfRow): string | null => LOGOS[crmOf(row)];
export const crmNameOf = (row: WfRow): string => CRM_NAME[crmOf(row)];

/** The trigger card's title: "Deal closed", "1st of each quarter, 08:00", "Run once". */
export function triggerTitle(row: WfRow): string {
  const k = row.when;
  // When a clock runs, exactly (GET-1381): "1st of each quarter, 08:00 (Berlin)".
  if (k === "clock") return clockWords(row);
  if (k === "deal_closed_won" || k === "deal_closed_lost") return triggerWords(row) === "After a deal closes" ? "Deal closed" : k === "deal_closed_won" ? "Deal won" : "Deal lost";
  return ({
    manual: "Run once", call_ended: "Call ended", before_meeting: "Before a meeting", deal_stage_changed: "Deal stage changed", deal_created: "Deal created",
    deal_stalled: "Deal stalled", email_received: "Reply came in", account_signal: "Signal landed", record_created: "Record created",
    record_field_changed: "Field changed", webhook_in: "Webhook", monitor: "Monitor found posts", hubspot_field_changed: "HubSpot field changed", posthog_event: "PostHog event",
  } as Record<string, string>)[k] ?? (k ? k.replace(/_/g, " ").replace(/^./, c => c.toUpperCase()) : "Start");
}

/** A short title for an AI step that has none: from the job, else a few telling words of its prompt's intent. */
export function aiTitle(c: Record<string, unknown>): string {
  const named = str(c.label) || str(c.step_name) || str(c.name);
  if (named) return named.length > 32 ? `${named.slice(0, 31).trimEnd()}…` : named;
  if (c.mode === "pick" && JOB_TITLES[str(c.job)]) return JOB_TITLES[str(c.job)];
  const p = str(c.prompt).toLowerCase();
  if (/win\/?loss|why we (won|lost)/.test(p)) return /report/.test(p) ? "Write the report" : "Find the reasons";
  if (/report/.test(p)) return "Write the report";
  if (/forecast/.test(p)) return "Forecast the quarter";
  if (/pipeline/.test(p)) return "Review the pipeline";
  if (/follow.?up|email|draft/.test(p)) return "Draft a follow-up";
  if (/summar/.test(p)) return "Summarise";
  if (/brief/.test(p)) return "Write a brief";
  if (/score|rate/.test(p)) return "Score it";
  if (/coach/.test(p)) return "Coach the rep";
  if (/find|list|pick/.test(p)) return "Find the matches";
  return "Root analysis";
}

/**
 * The memory step a later AI step reads, when only non-AI steps sit between them (the engine's
 * memoryAbove). Such a memory step is not a card of its own (GET-1381). Pure.
 */
function feedsAi(steps: WfStep[], i: number): number {
  if (steps[i]?.type !== "memory") return -1;
  for (let j = i + 1; j < steps.length; j++) {
    if (steps[j]?.type === "agent") return j;
    if (steps[j]?.type === "memory") return -1;
  }
  return -1;
}

const isReport = (s: WfStep) => s.type === "agent" && s.config?.mode === "pick" && s.config?.job === "win_loss_report";

/**
 * The diagram's cards, top to bottom. Pure.
 *
 * Short on purpose (GET-1381): a memory step that only feeds the next AI step is folded into it (a
 * memory step that reads a period's deals becomes the CRM's "Closed deals" card, its counts on the
 * edge into the AI step); a step and what it makes are one card ("Win/loss table", "Dashboard"); a
 * report's AI step is its page. Win/loss reads: trigger, Closed deals, Find the reasons, Win/loss
 * table, Write the report, Win/loss dashboard.
 */
export function diagramNodes(row: WfRow, { aiSub = AI_SUB, tableLabel }: { aiSub?: string; tableLabel?: (t: string) => string } = {}): DiagramNode[] {
  const steps = stepsOf(row);
  const crm = crmOf(row);
  const nodes: DiagramNode[] = [];
  const k = row.when;
  nodes.push({ key: "trigger", kind: "trigger", title: triggerTitle(row), logo: null,
    glyph: k === "clock" ? "clock" : k === "manual" ? "play" : "bolt", sub: null });
  // A deal trigger's deal comes from the CRM: its own card.
  if (k.startsWith("deal_") || k === "hubspot_field_changed") nodes.push({ key: "source", kind: "source", title: `${CRM_NAME[crm]} deal`, logo: LOGOS[crm], glyph: "record" });
  const folded = new Map<number, number>();   // AI step → the memory step folded into it
  steps.forEach((s, i) => {
    const c = s.config ?? {};
    if (s.type === "memory") {
      const ai = feedsAi(steps, i);
      if (ai >= 0) {
        folded.set(ai, i);
        // Reading a period's deals: the deals come from the CRM, one card, the counts on its edge.
        if (c.deals) nodes.push({ key: `src-${i}`, kind: "source", title: "Closed deals", logo: LOGOS[crm], glyph: "record", step: i });
        return;
      }
    }
    const node = stepNode(s, i, aiSub, tableLabel);
    if (s.type === "agent" && folded.has(i)) {
      const m = folded.get(i)!;
      // The memory step's counts go on the edge into this card, unless its own card carries them.
      if (!steps[m]?.config?.deals) node.feed = m;
    }
    nodes.push(node);
  });
  return nodes;
}

const creatorsLine = (c: Record<string, unknown>) => { const n = Array.isArray(c.creators) ? c.creators.length : 0; return n ? `${n} creator${n === 1 ? "" : "s"}, last ${str(c.posted) || "week"}` : null; };
const ACCOUNTS_WORD: Record<string, string> = { all: "All accounts", closed_lost: "Closed-lost accounts", customers: "Customers", open: "Open deals", rows: "The companies found" };
const accountsLine = (c: Record<string, unknown>) => `${ACCOUNTS_WORD[str(c.accounts) || "all"] ?? "Your accounts"}, last ${Number(c.days) || 30} days`;

function stepNode(s: WfStep, i: number, aiSub: string, tableLabel?: (t: string) => string): DiagramNode {
  const c = s.config ?? {};
  const base = { key: `step-${i}`, kind: "step" as const, step: i };
  switch (s.type) {
    case "memory": return { ...base, title: "Root memory", logo: LOGOS.root, glyph: "ai", sub: null };
    // Never a model vendor's logo (GET-1381): Root's, and who answers it.
    case "agent": return { ...base, title: aiTitle(c), logo: LOGOS.root, glyph: "ai", sub: aiSub, ...(isReport(s) ? { page: true } : {}) };
    case "save_rows": {
      const t = str(c.table);
      const label = t ? tableLabel?.(t) || str(c.table_label) || t : "";
      return { ...base, title: label ? `${label} table` : "Save rows", logo: null, glyph: "table", ...(t ? { table: t } : {}) };
    }
    case "document": return { ...base, title: str(c.title) || "Page", logo: null, glyph: "page", page: true };
    case "save_dashboard": return { ...base, title: `${str(c.title) || (c.template === "pipeline" ? "Pipeline" : c.template === "win_loss" ? "Win/loss" : "Live")} dashboard`, logo: null, glyph: "dashboard" };
    case "gmail": case "email": return { ...base, title: c.mode === "send" ? "Send an email" : "Draft an email", logo: LOGOS.gmail, glyph: "check" };
    case "slack": { const ch = str(c.channel).replace(/^#/, ""); return { ...base, title: ch ? `Post to #${ch}` : "Post to Slack", logo: LOGOS.slack, glyph: "check" }; }
    case "hubspot": return { ...base, title: stepTitle(s), logo: LOGOS.hubspot, glyph: "record" };
    case "webhook": return { ...base, title: "Send a webhook", logo: null, glyph: "webhook" };
    case "only_if": return { ...base, title: "Only if", logo: null, glyph: "branch" };
    case "wait": return { ...base, title: stepTitle(s), logo: null, glyph: "wait" };
    case "approval": return { ...base, title: "Wait for approval", logo: null, glyph: "check" };
    case "pick_posts": return { ...base, title: "Pick posts", logo: null, glyph: "filter" };
    // Outside data (GET-1480): what it looks at. A plain glyph, never the data vendor's logo.
    case "linkedin_posts": case "linkedin_engagers": return { ...base, title: stepTitle(s), logo: LOGOS.linkedin, glyph: "record", sub: s.type === "linkedin_posts" ? creatorsLine(c) : "Comments on those posts" };
    case "find_companies": case "company_signals": return { ...base, title: stepTitle(s), logo: null, glyph: "search", sub: s.type === "company_signals" ? accountsLine(c) : str(c.query) || null };
    case "find_people": return { ...base, title: stepTitle(s), logo: null, glyph: "people", sub: Array.isArray(c.titles) ? (c.titles as unknown[]).map(str).filter(Boolean).slice(0, 3).join(", ") : null };
    case "find_email": return { ...base, title: stepTitle(s), logo: null, glyph: "mail", sub: "Verified" };
    case "icp_check": return { ...base, title: stepTitle(s), logo: LOGOS.root, glyph: "filter", sub: "Misfits and your CRM left out" };
    default: return { ...base, title: stepTitle(s), logo: null, glyph: "record" };
  }
}

/**
 * What a step's latest run says on the edge under it, short: "✓ 14 deals", "✓ 38 calls, 112 emails",
 * "✓ 14 rows", "Running". Pure.
 */
const DATA_STEP_TYPES = new Set(["linkedin_posts", "linkedin_engagers", "find_companies", "company_signals", "find_people", "find_email"]);

export function edgeLabel(type: string | null | undefined, r: StepRun | null | undefined): { tone: "ok" | "failed" | "waiting" | "muted"; text: string; spin?: boolean } | null {
  if (!r) return null;
  const d = str(r.detail).trim();
  if (r.status === "running") return { tone: "waiting", text: "Running", spin: true };
  if (r.status === "waiting") return { tone: "waiting", text: /claude|codex/i.test(d) ? "Waiting for your Claude" : d || "Waiting", spin: true };
  if (r.status === "failed" || r.status === "error") return { tone: "failed", text: "Failed" };
  if (r.status !== "ok") return { tone: "muted", text: r.status === "held" ? "Held" : "Skipped" };
  const n = (re: RegExp) => d.match(re)?.[1];
  let text = "Done";
  if (type === "memory") text = d.split(", ").slice(0, 3).join(", ") || "Read";
  // A living table (GET-1381): "Saved to Win/loss: 4 new, 2 updated" → "4 new, 2 updated".
  else if (type === "save_rows" && /:\s*(\d+ new|\d+ updated|no change)/.test(d)) text = d.split(":").slice(1).join(":").split(", kept")[0].split(", ").filter(x => /new|updated|no change/.test(x)).join(", ").trim();
  else if (type === "save_rows") text = n(/(\d+) rows?/) ? `${n(/(\d+) rows?/)} row${n(/(\d+) rows?/) === "1" ? "" : "s"}` : d.startsWith("Nothing new") ? "Nothing new" : "Saved";
  else if (type === "agent") text = n(/(\d+) deals?/) ? `${n(/(\d+) deals?/)} deal${n(/(\d+) deals?/) === "1" ? "" : "s"}` : /too few/.test(d) ? "Too few deals" : "Written";
  else if (type === "document" || type === "save_dashboard") text = "Saved";
  else if (type === "gmail" || type === "email") text = /draft/i.test(d) ? "Drafted" : "Sent";
  else if (type === "slack") text = "Posted";
  else if (type === "only_if") text = "Matched";
  // Outside data (GET-1556): the step's own result on its line. "Found 58 people, 41 with their
  // company looked up" -> "58 people"; the ICP check's "7 fit the ICP, 51 didn't" -> "7 of 58 fit".
  else if (type === "icp_check") { const fit = n(/^(\d+) fit/); text = fit != null ? `${fit} of ${Number(fit) + Number(n(/(\d+) didn't/) ?? 0)} fit` : "Checked"; }
  else if (type && DATA_STEP_TYPES.has(type)) text = d.match(/^Found (\d+ [^,:;(]+)/)?.[1]?.trim() ?? "Done";
  return { tone: "ok", text: `✓ ${text}` };
}

// ── A run's outputs (GET-1379) ─────────────────────────────────────────────
// A run can make several things: rows in a table, pages, a dashboard. The Output panel shows them all,
// grouped by type, newest first (a later step wrote it later), each linking to the item itself.

export type OutputItem = { key: string; step: number; title: string; href: string | null; count?: number | null; held?: boolean; table?: string; recordIds?: string[]; docId?: string };
export type OutputGroups = { tables: OutputItem[]; pages: OutputItem[]; dashboards: OutputItem[] };

/**
 * A run's outputs by type, newest first. Pages are the Wiki files a document step kept and the pages
 * an AI step wrote (both open inside Artifacts); `run.document_id` is the run's own page when the log
 * names none. `tableHref` turns a table key into its address (null when the table is gone). Pure.
 */
export function outputGroups(
  log: (LoggedStep & { output?: { title?: string | null } | null })[] | null | undefined,
  run: { document_id?: string | null; document_title?: string | null } | null | undefined,
  tableHref: (table: string) => string | null = (t) => `/objects/${encodeURIComponent(t)}`,
): OutputGroups {
  const steps = log ?? [];
  const newest = (a: OutputItem, b: OutputItem) => b.step - a.step;
  const { rows, dashboards } = runOutputs(steps);
  const tables = rows.map(r => ({ key: `t-${r.step}`, step: r.step, title: r.label, href: tableHref(r.table), count: r.count, held: r.held, table: r.table, recordIds: r.recordIds }));
  const seen = new Set<string>();
  const pages: OutputItem[] = [];
  for (const x of steps) {
    if (x.file_id && !seen.has(`f:${x.file_id}`)) { seen.add(`f:${x.file_id}`); pages.push({ key: `f-${x.file_id}`, step: x.step, title: x.file_title || "Page", href: fileHref(String(x.file_id)) }); }
    // The page's own title (GET-1382): the run's when it is the run's page, then what the step logged.
    // The step's name ("Write the report") is the last resort, never the page's name.
    if (x.document_id && !seen.has(`d:${x.document_id}`)) {
      seen.add(`d:${x.document_id}`);
      const own = run?.document_id === x.document_id ? run.document_title : null;
      pages.push({ key: `d-${x.document_id}`, step: x.step, title: own || x.output?.title || x.name || "Page", href: pageHref(String(x.document_id)), docId: String(x.document_id) });
    }
  }
  if (run?.document_id && !seen.has(`d:${run.document_id}`)) pages.push({ key: `d-${run.document_id}`, step: 0, title: run.document_title || "Page", href: pageHref(run.document_id), docId: run.document_id });
  return {
    tables: tables.sort(newest),
    pages: pages.sort(newest),
    dashboards: dashboards.map(d => ({ key: `b-${d.step}`, step: d.step, title: d.title, href: d.id ? `/dashboards/${encodeURIComponent(d.id)}` : null })).sort(newest),
  };
}

/** The line under a card: done (green), running (blue), failed (red), waiting (amber) or not run (grey). */
export type EdgeTone = "done" | "running" | "failed" | "waiting" | "idle";

/**
 * Every connector's colour and the result beside it, top to bottom (one fewer than the cards). A step's
 * line says what it did in the run; a trigger's line is done once the run started. A memory step folded
 * into the card below (`feed`) puts its counts on the line into it, and shows there while it runs or
 * when it failed. Pure.
 */
export function diagramEdges(
  nodes: DiagramNode[],
  steps: WfStep[],
  results: StepRun[] | null | undefined,
  { current = -1, started = false }: { current?: number; started?: boolean } = {},
): { tone: EdgeTone; label: ReturnType<typeof edgeLabel> }[] {
  const resultOf = (i: number) => results?.find(r => r.step === i + 1) ?? null;
  const toneOf = (l: ReturnType<typeof edgeLabel>): EdgeTone =>
    !l ? "idle" : l.spin ? (l.tone === "waiting" && l.text !== "Running" ? "waiting" : "running") : l.tone === "ok" ? "done" : l.tone === "failed" ? "failed" : "idle";
  const labelOf = (i: number) => {
    const r = resultOf(i);
    return r ? edgeLabel(steps[i]?.type, r) : i === current ? edgeLabel(steps[i]?.type, { step: i + 1, status: "running" }) : null;
  };
  const out: { tone: EdgeTone; label: ReturnType<typeof edgeLabel> }[] = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    const n = nodes[i];
    const next = nodes[i + 1];
    let label = n.step != null ? labelOf(n.step) : null;
    const fed = next.feed != null ? labelOf(next.feed) : null;
    // The folded memory step speaks on this line when the card above has nothing to say, or while
    // it runs, or when it failed.
    if (fed && (!label || fed.spin || fed.tone === "failed")) label = fed;
    const tone = label ? toneOf(label) : n.step == null && started ? "done" : "idle";
    out.push({ tone, label });
  }
  return out;
}

// ── The run table (GET-1381) ───────────────────────────────────────────────
// Deepline's live table: while a run goes, the Output panel's top is the output table filling in. One
// row per record the run found (a deal from the CRM), then the columns the later steps fill (Evidence,
// Main reason, Confidence), a spinner where a step is running, a check once the row is saved. For
// win/loss the columns are the Win/loss table's own, and the saved rows ARE that table's rows. A
// workflow with no table output shows the same rows as its run's progress.

export type CellSource = "crm" | "root" | "ai";
export type RunColumn = { key: string; label: string; source: CellSource };
export type RunCell = { text: string; spin?: false } | { text: ""; spin: true } | null;
export type RunRowState = "found" | "running" | "saved" | "updated" | "unchanged" | "edited" | "held" | "reading" | "failed" | "done";
export type RunRow = {
  key: string; name: string; dealId: string | null; accountId: string | null; url: string | null;
  cells: Record<string, RunCell>; state: RunRowState; note: string | null; recordId: string | null;
};
export type RunTable = {
  columns: RunColumn[]; rows: RunRow[];
  /** The step that finds the rows is still looking: say "Finding deals". */
  finding: boolean;
  /** The table the rows are saved to, when the workflow saves them. */
  table: string | null; tableLabel: string | null;
  /** Rows the run held back or had no room for, said under the table. */
  more: number;
};

export const WIN_LOSS_COLUMNS: RunColumn[] = [
  { key: "won_lost", label: "Won/lost", source: "crm" },
  { key: "amount", label: "Amount", source: "crm" },
  { key: "closed", label: "Closed", source: "crm" },
  { key: "evidence", label: "Evidence", source: "root" },
  { key: "main_reason", label: "Main reason", source: "ai" },
  { key: "confidence", label: "Confidence", source: "ai" },
  { key: "crm_reason", label: "CRM reason", source: "crm" },
  { key: "agrees_with_crm", label: "Agrees with CRM", source: "ai" },
];

const norm = (s: unknown) => str(s).replace(/\s+/g, " ").trim().toLowerCase();

/** An amount as a person reads it: "$48,000", "€12,500". */
export function money(v: unknown, currency?: string | null): string {
  const n = Number(String(v ?? "").replace(/[^0-9.-]/g, ""));
  if (v == null || v === "" || !Number.isFinite(n)) return "";
  const sym = !currency || currency === "$" || currency === "USD" ? "$" : currency === "EUR" ? "€" : currency === "GBP" ? "£" : `${currency} `;
  return `${sym}${Math.round(n).toLocaleString("en-US")}`;
}

/** "2026-09-12" → "12 Sep 2026". */
export function shortDate(d: unknown): string {
  const t = Date.parse(str(d));
  if (!Number.isFinite(t)) return str(d);
  const x = new Date(t);
  return `${x.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][x.getUTCMonth()]} ${x.getUTCFullYear()}`;
}

/**
 * The run as a table. `current`: the step the run is on now (-1 when it isn't running). Null when
 * the run found no list of records (a workflow on one call, say). Pure.
 */
export function runTable(steps: WfStep[], log: LoggedStep[] | null | undefined, { current = -1, tableLabel }: { current?: number; tableLabel?: (t: string) => string } = {}): RunTable | null {
  const lines = log ?? [];
  const lineOf = (i: number) => lines.find(l => l.step === i + 1) ?? null;
  // The step that finds the rows: a memory step that reads deals (or the run's deal), else any step
  // whose line carries items.
  const finder = steps.findIndex((s, i) => s.type === "memory" || !!lineOf(i)?.items?.length);
  const reasonAt = steps.findIndex(s => s.type === "agent" && s.config?.mode === "pick" && s.config?.job === "win_loss_reason");
  const saveAt = steps.findIndex(s => s.type === "save_rows");
  const found = finder >= 0 ? lineOf(finder) : null;
  const items = found?.items ?? [];
  if (finder < 0 || (!items.length && current !== finder)) return null;
  const winLoss = reasonAt >= 0;
  const reasonLine = reasonAt >= 0 ? lineOf(reasonAt) : null;
  const saveLine = saveAt >= 0 ? lineOf(saveAt) : null;
  const table = saveAt >= 0 ? str(steps[saveAt].config?.table) || null : null;

  const columns: RunColumn[] = winLoss ? WIN_LOSS_COLUMNS : [
    ...(items.some(x => x.stage) ? [{ key: "stage", label: "Stage", source: "crm" as const }] : []),
    ...(items.some(x => x.amount != null && x.amount !== "") ? [{ key: "amount", label: "Amount", source: "crm" as const }] : []),
    ...(items.some(x => x.closed) ? [{ key: "closed", label: "Closed", source: "crm" as const }] : []),
    ...(items.some(x => x.owner) ? [{ key: "owner", label: "Owner", source: "crm" as const }] : []),
    ...(items.some(x => x.evidence) ? [{ key: "evidence", label: "Evidence", source: "root" as const }] : []),
  ];
  const results = new Map<string, ItemResult>();
  for (const r of reasonLine?.item_results ?? []) { results.set(norm(r.key || r.name), r); results.set(norm(r.name), r); }
  const saved = new Map<string, SavedRow>();
  for (const r of saveLine?.saved ?? []) { if (r.key) saved.set(norm(r.key), r); saved.set(norm(r.name), r); }
  const reasonRunning = reasonAt >= 0 && current === reasonAt;
  const saveRunning = saveAt >= 0 && current === saveAt;
  const held = saveLine?.status === "held" || !!saveLine?.held;

  const rows: RunRow[] = items.map((it) => {
    const res = results.get(norm(it.key)) ?? results.get(norm(it.name)) ?? null;
    const sv = saved.get(norm(it.key)) ?? saved.get(norm(it.name)) ?? null;
    const reading = it.history === "reading";
    const failed = it.status === "failed" || res?.status === "failed";
    const ai = (v: unknown): RunCell => (reading || failed ? null : res ? (str(v) ? { text: str(v) } : null) : reasonRunning ? { text: "", spin: true } : null);
    const crm: Record<string, RunCell> = {
      won_lost: it.outcome ? { text: /^w/i.test(it.outcome) ? "Won" : "Lost" } : null,
      stage: it.stage ? { text: it.stage } : null,
      amount: money(it.amount, it.currency) ? { text: money(it.amount, it.currency) } : null,
      closed: it.closed ? { text: shortDate(it.closed) } : null,
      owner: it.owner ? { text: it.owner } : null,
      evidence: it.evidence ? { text: it.evidence } : null,
      crm_reason: (res?.status !== "failed" && str(it.crm_reason)) ? { text: str(it.crm_reason) } : null,
    };
    const cells: Record<string, RunCell> = {
      ...crm,
      main_reason: reading ? { text: "Reading history" } : failed ? { text: str(res?.why || it.why) || "Failed" }
        : res?.status === "no_evidence" ? { text: "Not enough evidence" } : ai(res?.main_reason),
      confidence: ai(res?.confidence),
      agrees_with_crm: ai(res?.agrees_with_crm),
    };
    const edited = !!sv?.edited?.length;
    const state: RunRowState = failed ? "failed" : reading ? "reading"
      : sv ? (edited ? "edited" : sv.state === "updated" ? "updated" : sv.state === "unchanged" ? "unchanged" : "saved")
      : held && (res || !winLoss) ? "held"
      : (reasonRunning && !res) || (saveRunning && !sv) || (current === finder) ? "running"
      : res || (!winLoss && saveAt < 0 && found?.status === "ok") ? "done" : "found";
    const note = failed ? str(res?.why || it.why) || "Failed"
      : reading ? "Reading its history first. It is read on the next run."
      : edited ? `Kept your edits: ${sv!.edited!.join(", ")}` : null;
    return { key: it.key, name: it.name, dealId: it.deal_id ?? null, accountId: it.account_id ?? null, url: it.url ?? null, cells, state, note, recordId: sv?.id ?? null };
  });
  const more = Number(found?.more) || 0;
  return {
    columns, rows, finding: current === finder && found?.status !== "ok", table,
    tableLabel: table ? tableLabel?.(table) || str(steps[saveAt].config?.table_label) || table : null, more,
  };
}

/** A row's state as a word, for its tooltip and the Edited marker. */
export const ROW_WORD: Record<RunRowState, string> = {
  found: "Found", running: "Running", saved: "Saved", updated: "Updated", unchanged: "No change", edited: "Edited",
  held: "Would save", reading: "Reading history", failed: "Failed", done: "Done",
};

/** A run's written answer is only data (a JSON list or object, GET-1474): never shown as a report. Pure. */
export function isDataOnly(md: string | null | undefined): boolean {
  // A heading over the data ("## Summary" then "[]") is still only data (GET-1481).
  const t = String(md ?? "").split("\n").filter(l => !/^\s*(#{1,6}\s|\*\*[^*]+\*\*\s*$)/.test(l)).join("\n")
    .trim().replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  if (!t || !/^[[{]/.test(t)) return false;
  try { JSON.parse(t); return true; } catch { return false; }
}


/** A report as a table (GET-1477): the summary above it and its columns and rows. */
/** An entity as the docs API labels it. */
export type RecordEntity = { id: string; type: "person" | "company" | "deal" | "workspace"; name: string | null; domain: string | null; email: string | null; title: string | null; linkedin?: string | null };
/** A person a run touched, with the company they belong to (GET-1511). */
export type OutputRecord = { id: string; person: RecordEntity | null; company: RecordEntity | null };

const cleanHost = (d: string) => d.trim().toLowerCase().replace(/^www\./, "");

/** One row per person a page is about, each with its company; a page about a company alone is one
 *  row with no person. The page a draft Play writes is how the Gmail step gets its subject and body,
 *  so it stays on file - it is simply not what belongs on screen. Pure. */
export function outputRecords(subject: RecordEntity | null, mentions: RecordEntity[] = []): OutputRecord[] {
  const seen = new Set<string>();
  const uniq = [subject, ...mentions].filter((e): e is RecordEntity => !!e?.name && !seen.has(e.id) && (seen.add(e.id), true));
  const people = uniq.filter(e => e.type === "person");
  const companies = uniq.filter(e => e.type === "company");
  const companyFor = (p: RecordEntity) =>
    companies.find(c => c.domain && p.domain && cleanHost(c.domain) === cleanHost(p.domain)) ?? companies[0] ?? null;
  if (people.length) return people.map(p => ({ id: p.id, person: p, company: companyFor(p) }));
  return companies.map(c => ({ id: c.id, person: null, company: c }));
}

/** The handle a LinkedIn URL is worth showing: "in/marcusdelgado", not the whole href (GET-1512).
 *  null when it is not LinkedIn, or is the ACoA member-URN form, which opens nothing. Pure. */
export function linkedInHandle(url: string | null | undefined): string | null {
  const v = String(url ?? "").trim();
  if (!v || /\/ACoA/i.test(v)) return null;
  const m = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?linkedin\.com\/(in|company|school)\/([^/?#]+)/i.exec(v);
  return m ? `${m[1].toLowerCase()}/${decodeURIComponent(m[2])}` : null;
}

/** A Play whose deliverable is a draft: its page is plumbing, so Output shows the records instead. */
export function deliversDraft(steps: WfStep[]): boolean {
  return steps.some(s => s?.type === "gmail" || s?.type === "email")
    || steps.some(s => s?.type === "agent" && s.config?.job === "follow_up");
}

export type ReportColumnKind = "text" | "email" | "url" | "number" | "date";
export type ReportTable = { summary: string | null; columns: string[]; kinds: ReportColumnKind[]; rows: string[][]; after: string | null;
  /** Set when the Account column was prepended (GET-1510), so cell 0 can link to it. */
  accountHref?: string | null };

/** The account a report is about, when the page has one. */
export type ReportAccountRef = { name: string | null; href: string | null };

/** A column that already anchors its row on an account; a report with one is left alone. */
const ACCOUNT_ANCHORS = new Set(["account", "company", "organisation", "organization"]);

/** The envelope a built-in job wraps its answer in; not a column anyone wants to read (GET-1509). */
const ENVELOPE_KEYS = new Set(["kind", "id", "title", "entity_id", "account_id"]);

/** What a column holds, from its name and its values, so the header can carry the right glyph. */
export function columnKind(key: string, values: string[]): ReportColumnKind {
  const k = key.trim().toLowerCase();
  const seen = values.filter(Boolean);
  if (/^(e?mail|email_address|to|cc|bcc|recipient)$/.test(k) || (seen.length > 0 && seen.every(v => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)))) return "email";
  if (/(^|_)(url|link|website|domain|linkedin)$/.test(k) || (seen.length > 0 && seen.every(v => /^https?:\/\//i.test(v)))) return "url";
  if (/(^|_)(date|day|when|closed|started|due)$/.test(k)) return "date";
  if (seen.length > 0 && seen.every(v => /^-?[\d,.]+%?$/.test(v))) return "number";
  return "text";
}

/** The columns' kinds for a table whose cells are already strings. */
const kindsFor = (columns: string[], rows: string[][]): ReportColumnKind[] =>
  columns.map((c, i) => columnKind(c, rows.map(r => r[i] ?? "")));

const cellOf = (v: unknown): string =>
  v == null ? "" : Array.isArray(v) ? v.map(cellOf).filter(Boolean).join(", ") : typeof v === "object" ? Object.values(v as Record<string, unknown>).map(cellOf).filter(Boolean).join(" · ") : String(v);
/**
 * A column header, from the key the model returned (GET-1490). Headers are one word where a word
 * will do, two at most: `your_calls` is "Calls", `icp_fit` is "ICP". Only the long GTM phrases that
 * keep coming back are mapped; anything unknown keeps its own wording, because truncating a header
 * nobody anticipated turns a clear column into a wrong one.
 */
const LONG_LABELS: Record<string, string> = {
  waiting_on_you: "Waiting", waiting_on_them: "Waiting", waiting_for_reply: "Waiting",
  icp_fit: "ICP", icp_score: "ICP", icp_tier: "Tier", fit_score: "Fit",
  days_since_last_contact: "Quiet", days_quiet: "Quiet", last_contacted: "Last touch",
  last_activity_date: "Last touch", next_step_due: "Due", reason_to_reach_out: "Why now",
  why_now_reason: "Why now", recommended_action: "Action", suggested_next_step: "Next step",
};
/** Written in capitals when a header word is one of these. */
const ACRONYMS = new Set(["icp", "mrr", "arr", "crm", "sla", "roi", "api", "ceo", "cto", "cfo", "vp"]);

const labelOf = (k: string) => {
  const key = k.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/_+/g, "_");
  const mapped = LONG_LABELS[key];
  if (mapped) return mapped;
  const words = key.replace(/^(your|our|their|the|a)_/, "").split("_").filter(Boolean);
  if (!words.length) return k.trim();
  const t = words.map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w)).join(" ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const plainLine = (s: string) => s.replace(/\*\*|__|`/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim();

/**
 * What a Play's report shows as a table. JSON rows (a list of objects, or an object holding one) are
 * the table; markdown with a table is its first table, with the text above as the summary; a report of
 * ## sections is one row per section. Anything else: null (shown as text). Pure.
 */
export function reportTable(md: string | null | undefined, { account }: { account?: ReportAccountRef | null } = {}): ReportTable | null {
  const t = buildReportTable(md);
  return t ? withAccount(t, account) : t;
}

/** A report about ONE account leads with it, the way every other list in the app does (GET-1510).
 *  A report whose rows each carry their own account is left alone: one name down that column
 *  would be a lie. */
function withAccount(t: ReportTable, account?: ReportAccountRef | null): ReportTable {
  const name = account?.name?.trim();
  if (!name) return t;
  if (t.columns.some((c) => ACCOUNT_ANCHORS.has(c.trim().toLowerCase()))) return t;
  return {
    ...t,
    columns: ["Account", ...t.columns],
    kinds: ["text", ...t.kinds],
    rows: t.rows.map((r) => [name, ...r]),
    accountHref: account?.href ?? null,
  };
}

function buildReportTable(md: string | null | undefined): ReportTable | null {
  const raw = String(md ?? "").trim();
  const json = raw.split("\n").filter(l => !/^\s*(#{1,6}\s|\*\*[^*]+\*\*\s*$)/.test(l)).join("\n").trim().replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  if (/^[[{]/.test(json)) {
    try {
      const v = JSON.parse(json);
      // A lone object is one record, so it is a one-row table of its own fields (GET-1509). Without
      // this it fell through to the "Section / Detail" tier below, which puts a whole email in one
      // cell — a table that is not a table. Built-in jobs that answer with a single object
      // (follow_up, call_summary) are the common case.
      const lone = v && typeof v === "object" && !Array.isArray(v)
        && !Object.values(v).some(Array.isArray)
        && Object.keys(v).some((k) => !ENVELOPE_KEYS.has(k.trim().toLowerCase()));
      const list = Array.isArray(v) ? v : lone ? [v] : Object.values(v ?? {}).find(Array.isArray) ?? null;
      if (Array.isArray(list) && list.length && list.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
        const keys = [...new Set(list.flatMap((r) => Object.keys(r)))]
          .filter((k) => !ENVELOPE_KEYS.has(k.trim().toLowerCase()))
          .slice(0, 8);
        if (keys.length) {
          const summary = !Array.isArray(v) && !lone && typeof v?.summary === "string" ? v.summary : null;
          const rows = list.map((r) => keys.map((k) => cellOf(r[k])));
          return { summary, columns: keys.map(labelOf), kinds: kindsFor(keys, rows), rows, after: null };
        }
      }
    } catch { /* not JSON */ }
  }
  const lines = raw.split("\n");
  const isRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
  const isRule = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const start = lines.findIndex((l, i) => isRow(l) && isRule(lines[i + 1] ?? ""));
  if (start >= 0) {
    let end = start + 2;
    while (end < lines.length && isRow(lines[end])) end++;
    const split = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => plainLine(c));
    const before = lines.slice(0, start).filter((l) => !/^#{1,6}\s/.test(l)).join("\n").trim();
    const after = lines.slice(end).join("\n").trim();
    const cols = split(lines[start]);
    const body = lines.slice(start + 2, end).map(split);
    return { summary: before || null, columns: cols, kinds: kindsFor(cols, body), rows: body, after: after || null };
  }
  const parts = raw.split(/^##\s+/m);
  // One "## " section is enough (GET-1496): a lone section used to fall through to a prose card,
  // so the same report came out as a table or as a card depending on how many headings it had.
  // A heading over raw data stays hidden either way (GET-1481) — that is data, not a report.
  if (parts.length >= 2 && !isDataOnly(raw)) {
    const summary = parts[0].replace(/^#\s.*$/m, "").trim() || null;
    const rows = parts.slice(1).map((p) => {
      const [head, ...body] = p.split("\n");
      const text = body.map((l) => plainLine(l.replace(/^\s*[-*]\s+/, ""))).filter(Boolean).join(" · ");
      return [plainLine(head), text];
    });
    return { summary, columns: ["Section", "Detail"], kinds: ["text", "text"], rows, after: null };
  }
  return null;
}
