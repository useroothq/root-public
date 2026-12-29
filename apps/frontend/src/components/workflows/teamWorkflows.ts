// In-app workflows (GET-1438), shown as Plays: the shapes the API returns and the words the list and
// the page show. Pure, no app imports, so it runs under node --test (tests/teamWorkflows.test.ts).
//
// Every plan builds, tests and runs workflows in the app, and so does a self-hosted server (GET-1722).
// With no plan, the read-only Workflows page and the user's own agent over MCP.

export type Visibility = "company" | "personal";
export type CallScope = "all" | "internal" | "external";
export type CallTopic = "product_dev" | "gtm" | "customer" | "hiring" | "ops" | "general";
export type LinearMode = "always" | "product_dev";
export type Trigger = {
  kind: string;
  frequency: string | null;
  at: string | null;
  day_of_week: number | null;
  day_of_month: number | null;
  timezone: string;
  call_scope?: CallScope;
  topics?: CallTopic[];
  tools?: string[];
};
/** The model a Play runs on, named (GET-1517); `source_label` is who pays, `effort` a runner's setting. */
export type ModelRef = { id: string; label: string; vendor: string; logo: string | null; source?: string; source_label?: string; effort?: string | null; configured?: boolean };
export type TeamWorkflow = {
  id: string; name: string; description: string | null; runtime: "team" | "agent";
  status: "live" | "draft"; enabled: boolean; visibility: Visibility;
  owner: { id: string; name: string | null; email?: string | null; profile_picture_url?: string | null } | null; model: ModelRef | null; trigger: Trigger;
  next_run_at: string | null; runs_30d: number; last_run_at: string | null; last_status: string | null; can_edit: boolean;
  /** May remove it from the app, agent-made ones too (GET-1562). */
  can_delete?: boolean;
  /** Distinct records this Play has written in the window; null when it writes none (GET-1516). */
  records_30d?: number | null;
};
export type RunUsage = { model: string; input_tokens: number; output_tokens: number; cost_usd: number | string; billable_usd: number | string };
export type RunDeliveries = {
  email?: { ok: boolean; sent: number; total: number; skipped?: boolean };
  webhook?: { ok: boolean; status: number | null };
};
export type TeamRun = {
  id: string; status: string; error: string | null; trigger: string | null; started_at: string; finished_at: string | null;
  duration_ms: number | null; document_id: string | null; usage: RunUsage | null;
  deliveries?: RunDeliveries;
  /** page: a workspace page (Company). private: on the run, its owner's only (Personal). hidden: someone else's private output. */
  output: "page" | "private" | "hidden" | null;
};
export type LinearChannel = {
  on: boolean;
  mode: LinearMode;
  create_issues: boolean;
  team_id: string | null;
  connected: boolean;
  teams: { id: string; key: string; name: string }[];
};
export type EmailChannel = {
  on: boolean;
  to: string[];
  configured?: boolean;
};
export type WebhookChannel = {
  on: boolean;
  url: string | null;
  configured?: boolean;
};
export type TeamWorkflowDetail = TeamWorkflow & {
  instructions: string;
  channels: {
    slack: { on: boolean; identity_name: string | null; avatar: string | null; connected: boolean };
    linear?: LinearChannel;
    email?: EmailChannel;
    webhook?: WebhookChannel;
  };
  memory: { on: boolean; note: string };
  /** Reads the Brain and may suggest updates to it (default on). */
  brain: { on: boolean };
  runs: TeamRun[];
};
export type ListResponse = {
  workflows: TeamWorkflow[]; counts: { all: number; company: number; personal: number };
  usage: { cap_reached: boolean }; can_build: boolean;
};

/**
 * May this workspace build workflows in the app? Every plan (GET-1445): a level or the trial, and every
 * self-hosted server (GET-1722).
 * No plan, or unknown (still loading), is no: the read-only page is the safe first paint. Pure.
 */
export function canBuildWorkflows({ kind, selfHosted }: { kind: "level" | "trial" | "none" | null | undefined; selfHosted: boolean }): boolean {
  return selfHosted || kind === "level" || kind === "trial";
}

export const MODEL_LOGO: Record<string, string> = {
  // A Play an agent made (GET-1473, GET-1517): the model it really runs on, on any source.
  own: "/provider-logos/claude.svg", anthropic: "/provider-logos/anthropic.svg", root: "/root-mark.svg", openai: "/model-logos/openai.png",
  moonshot: "/model-logos/moonshot.png", deepseek: "/model-logos/deepseek.png", qwen: "/model-logos/alibaba.png",
  zai: "/model-logos/zai.png", meta: "/model-logos/meta.png", minimax: "/model-logos/minimax.png",
};

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
const zone = (tz: string | null | undefined) => (tz && tz !== "UTC" ? ` (${tz.split("/").pop()!.replace(/_/g, " ")})` : "");

export const CALL_TOPIC_LABELS: Record<CallTopic, string> = {
  product_dev: "Product dev",
  gtm: "GTM",
  customer: "Customer",
  hiring: "Hiring",
  ops: "Ops",
  general: "General",
};

/** The trigger in words: "Mondays at 08:00", "After internal calls (Product dev)", "Only when tested". Pure. */
export function triggerWords(t: Trigger | null | undefined): string {
  if (!t || t.kind === "manual") return "Only when tested";
  if (t.kind === "call_ended") {
    const scopeWord = t.call_scope === "internal" ? "internal calls" : t.call_scope === "external" ? "external calls" : "a call";
    const topics = Array.isArray(t.topics) && t.topics.length
      ? ` (${t.topics.map((k) => CALL_TOPIC_LABELS[k] ?? k).join(", ")})`
      : "";
    return `After ${scopeWord}${topics}`;
  }
  if (t.kind === "clock") {
    const at = t.at ?? "08:00";
    const when = t.frequency === "weekly" ? `${DAYS[t.day_of_week ?? 1]}s`
      : t.frequency === "monthly" ? `${ordinal(t.day_of_month ?? 1)} of each month`
      : t.frequency === "quarterly" ? `${ordinal(t.day_of_month ?? 1)} of each quarter`
      : "Every day";
    return `${when} at ${at}${zone(t.timezone)}`;
  }
  return TRIGGER_KIND_WORDS[t.kind] ?? "On an event";
}
const TRIGGER_KIND_WORDS: Record<string, string> = {
  call_ended: "After a call", deal_closed_won: "Deal won", deal_closed_lost: "Deal lost", before_meeting: "Before a meeting",
  email_received: "New email", webhook_in: "Webhook", monitor: "Monitor", deal_stage_changed: "Deal stage changed",
};

/** Dollars for usage: "$0.42", "<$0.01", "$0". Pure. */
export function usd(v: number | string | null | undefined): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n === 0) return "$0";
  if (n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
}

/** Tokens in short: 1,234 → "1.2k". Pure. */
export function tokens(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  return v >= 1000 ? `${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)}k` : String(v);
}

/** How long a run took: "42s", "2m 5s", "Running". Pure. */
export function durationWords(run: Pick<TeamRun, "status" | "duration_ms">): string {
  if (run.status === "running") return "Running";
  const ms = run.duration_ms;
  if (ms == null || ms < 0) return "";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export const RUN_STATUS: Record<string, string> = { ok: "Done", error: "Failed", running: "Running", skipped: "Skipped", waiting: "Waiting" };
export const TRIGGER_WORD: Record<string, string> = { test: "Test", schedule: "Schedule" };

export type Tab = "all" | "company" | "personal";
/** The rows a tab shows. Pure. */
export const rowsForTab = (rows: TeamWorkflow[], tab: Tab) => (tab === "all" ? rows : rows.filter((r) => r.visibility === tab));

/** The one-line confirm before a Personal workflow is shared with the workspace. */
export const SHARE_CONFIRM = "Everyone in the workspace will see this workflow and its results";

/** Parse comma- or newline-separated recipient emails into a clean array. Pure. */
export function parseEmailList(raw: string): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** The dot's tone for a row: live and healthy, failing, or off. Pure. */
export function statusTone(w: Pick<TeamWorkflow, "status" | "last_status">): "ok" | "failing" | "none" {
  if (w.status !== "live") return "none";
  return w.last_status === "error" ? "failing" : "ok";
}

/** A time picked in the app as HH:MM, for the schedule. Pure. */
export const isTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
