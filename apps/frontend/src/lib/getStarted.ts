// The Get started stepper's steps (GET-622), from what is true of the workspace: the onboarding
// checklist (/api/onboarding/checklist) and the backfill preview (/api/backfill/preview). Pure, so
// tests/getStarted.test.ts pins the step set (founder vs invited member), what counts as done, and
// the one-line status under each step in the rail.

import type { BackfillCounts, BackfillProgress, OnboardingChecklist } from "@/hooks/useOnboardingChecklist";
import { num } from "./format.ts";

/** What the backfill step needs from /api/backfill/preview. */
export type BackfillPreview = {
  state: "none" | "awaiting_confirmation" | "over_allowance" | "needs_support" | "running" | "done" | "dismissed" | "paused_provider";
  /** A backfill already finished here: a new waiting one is for a tool connected since (GET-851). */
  ran_before?: boolean;
  /** Paused because the AI provider kept failing (GET-852): what it said. The worker asks again
   *  every few minutes and continues from where it stopped. */
  provider_error?: { reason: "credit" | "auth" | "rate_limit" | "outage"; message: string; provider?: string; phase?: string | null; at?: string } | null;
  last_probe_at?: string | null;
  resume_requested?: boolean;
  plan_live?: boolean;
  /** Credits a month the paid plan includes; null on Free, unpaid or unlimited (GET-682). */
  plan_credits?: number | null;
  /** On the Free plan: the step offers starting free beside paying now (GET-682). */
  on_free?: boolean;
  start_on_payment?: boolean;
  window_days?: number | null;
  finished_at?: string | null;
  estimate?: {
    credits: number; allowance: number | null; conversations: Record<string, number>;
    monthly?: { credits: number; counts: Record<string, number> } | null;
    /** Outside people (and their companies) the note-taker's meetings add that the graph does not
     *  hold yet: the backfill creates them, tagged Not in CRM (GET-788). */
    discovered?: { people: number; accounts: number } | null;
  } | null;
  accounts?: number;
  estimate_30?: { credits: number } | null;
  progress?: { pct: number; read: number | null; phase?: "filing" | "reading" | "done"; to_read?: number | null; reading_done?: number | null };
};

/** "12 people and 4 companies from your meeting notes aren't in your CRM…", or null when none (GET-788). */
export function notInCrmLine(d: { people: number; accounts: number } | null | undefined): string | null {
  if (!d?.people) return null;
  const people = `${num(d.people)} ${d.people === 1 ? "person" : "people"}`;
  const companies = d.accounts ? ` and ${num(d.accounts)} ${d.accounts === 1 ? "company" : "companies"}` : "";
  const one = d.people === 1 && !d.accounts;
  return `${people}${companies} from your meeting notes ${one ? "isn't" : "aren't"} in your CRM. They're added too, tagged Not in CRM.`;
}

export type StepKey = "crm" | "tools" | "backfill" | "agent" | "email" | "notes";
export type SetupStep = { key: StepKey; title: string; done: boolean };

export const CRMS = [["hubspot", "HubSpot"]] as const;
export const MAIL = [["gmail_oauth", "Gmail"]] as const;
export const NOTES = [["fireflies", "Fireflies"], ["granola", "Granola"], ["fathom", "Fathom"], ["wispr", "Wispr Flow"]] as const;
export const CALENDAR = [["google_calendar", "Google Calendar"]] as const;
export const TOOL_NAME: Record<string, string> = Object.fromEntries([
  ...CRMS, ...MAIL, ...NOTES, ...CALENDAR, ["gmail", "Gmail"], ["otter", "Otter"], ["zoom", "Zoom"],
  ["cal_com", "Cal.com"], ["calendly", "Calendly"], ["slack", "Slack"], ["slack_personal", "Slack"], ["smtp", "Email"], ["fellow", "Fellow"],
]);
/** A tool's name from its id. An id we have no name for reads as words, never "google_calendar". Pure. */
export const toolName = (id: string) => TOOL_NAME[id]
  ?? String(id ?? "").split("_").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

/** The sync bar's share, or null when the run has nothing to count. Pure. */
export function syncShare(f: { done: number; total: number } | null | undefined): number | null {
  if (!f || !(f.total > 0)) return null;
  return Math.round((Math.min(f.done, f.total) / f.total) * 100);
}

type SyncBarInput = {
  queued?: boolean;
  percent?: number | null;
  done?: number | null;
  total?: number | null;
  unit?: string | null;
  finished?: { done: number; total: number } | null;
} | null | undefined;

/**
 * How far the sync is, 0 to 99, or null while it waits or has nothing to count (GET-1196). The API's
 * percent; an older API's finished sources otherwise. 100 is the Sync done pop-up's to say. Pure.
 */
export function syncPercent(p: SyncBarInput): number | null {
  if (!p || p.queued) return null;
  const pct = typeof p.percent === "number" && Number.isFinite(p.percent) ? p.percent : syncShare(p.finished);
  return pct == null ? null : Math.max(0, Math.min(99, Math.floor(pct)));
}

/**
 * The bar never goes back (GET-1196): the most seen for this run. A new run (another start) starts
 * over; a poll with no number keeps the last one. Pure.
 */
export function keepMax(prev: { run: string; pct: number | null } | null, run: string, pct: number | null): { run: string; pct: number | null } {
  if (!prev || prev.run !== run) return { run, pct };
  if (pct == null) return prev;
  return prev.pct != null && prev.pct >= pct ? prev : { run, pct };
}

const UNIT: Record<string, [string, string]> = {
  emails: ["email", "emails"], conversations: ["conversation", "conversations"],
  events: ["calendar event", "calendar events"], meetings: ["meeting", "meetings"], people: ["person", "people"],
};

/** "120 of 480 emails": what the running source has filed of what it listed. Null without a total. Pure. */
export function syncCountLine(p: SyncBarInput): string | null {
  if (!p || p.queued || !(Number(p.total) > 0) || p.done == null) return null;
  const total = Number(p.total);
  const [one, many] = UNIT[p.unit ?? ""] ?? ["item", "items"];
  return `${num(Math.min(Number(p.done), total))} of ${num(total)} ${total === 1 ? one : many}`;
}

/**
 * DOES THE PLAN FIT A MONTH LIKE THEIR LAST ONE? (GET-682) The backfill draws on its own pool, so
 * this is not about the backfill: it is about the months after it. Null when there is nothing to
 * compare or the plan covers it; otherwise what they'll use and the smallest bundle that covers it.
 */
export function planFit(
  monthly: number | null | undefined, planCredits: number | null | undefined,
  tiers: readonly { credits: number; priceUsd: number }[],
): { monthly: number; plan: number; rec: { credits: number; priceUsd: number } } | null {
  if (!monthly || !planCredits || monthly <= planCredits) return null;
  const rec = tiers.find((t) => t.credits >= monthly) ?? tiers[tiers.length - 1];
  return rec.credits > planCredits ? { monthly, plan: planCredits, rec } : null;
}

/** On Free and chose to start free: the backfill is parked until they upgrade (GET-682). */
export const backfillDeferred = (c: OnboardingChecklist) =>
  !!c.plan?.free && !!c.backfill.start_on_payment && c.backfill.state === "waiting";

/** The step is settled — running, done, or parked for the upgrade — so onboarding can move on. */
export const backfillStarted = (c: OnboardingChecklist) =>
  c.backfill.state === "running" || c.backfill.state === "done" || backfillDeferred(c);

/**
 * The dialog locks only when there is nothing behind it: a founder's workspace that has not paid
 * and not started reading. An invited member joins a workspace that already has records, and a
 * paid workspace has its plan, so neither is ever trapped on a step they may not be able to finish.
 */
export const setupLocked = (c: OnboardingChecklist) => c.flow !== "sync" && !backfillStarted(c) && c.seat !== "member" && !c.plan?.live;

/**
 * The steps, in order. An invited member joins records the founder's CRM already made (GET-571),
 * so has no CRM step. The agent step is done when a key has made its first call — the same
 * condition checklistComplete() ends onboarding on.
 */
export function setupSteps(c: OnboardingChecklist, skipped: ReadonlySet<StepKey> = NOTHING): SetupStep[] {
  // The sync flow (GET-1087): email, notetaker, CRM, agent. A skipped step counts as settled.
  if (c.flow === "sync") {
    return [
      { key: "email", title: "Email and calendar", done: c.mail.done || skipped.has("email") },
      { key: "notes", title: "Connect notetaker", done: c.notes.done || skipped.has("notes") },
      ...(c.seat === "member" ? [] : [{ key: "crm" as const, title: "CRM", done: c.crm.done || skipped.has("crm") }]),
      { key: "agent", title: "Connect your agent", done: c.api_key.used || skipped.has("agent") },
    ];
  }
  return [
    ...(c.seat === "member" ? [] : [{ key: "crm" as const, title: "Connect your CRM", done: c.crm.done }]),
    { key: "tools", title: "Email and meeting notes", done: c.mail.done && c.notes.done },
    { key: "backfill", title: "Revenue Backfill", done: backfillStarted(c) },
    { key: "agent", title: "Connect your agent", done: c.api_key.used },
  ];
}

const NOTHING: ReadonlySet<StepKey> = new Set();

/** Every step settled. */
export const setupDone = (c: OnboardingChecklist, skipped: ReadonlySet<StepKey> = NOTHING) =>
  setupSteps(c, skipped).every((s) => s.done);

/**
 * What the top bar's one status button is (GET-1205; was Get started, GET-1087): Syncing… while the
 * sync runs; once it is done, Sync done until this person's history has been read since (it reopens
 * the Sync done pop-up, whose first step is the backfill command); Backfilling N% while that read
 * runs (GET-1208); Backfill done once it has, until its Intelligence report has been opened once;
 * then gone. A read nobody is answering (paused) has not run, so Sync done stays.
 */
// GET-1464: no Sync done button any more. The pop-up opens once by itself; Settings › Inference after that.
// GET-1752: "queue" (Reading) while calls and threads wait to be read and no backfill runs: before,
// a workspace reading on a runner showed nothing while the runner sat on its calls.
// GET-1766: no Backfill done button either: the app hosts no report to open.
export type TopButton = "syncing" | "reading" | "queue" | "none";
export function topButton(c: OnboardingChecklist): TopButton {
  if (c.sync?.state === "running") return "syncing";
  const read = c.history_read?.state;
  // Backfilling N% while the read runs (GET-1208).
  if (read === "running" && (c.sync?.state === "done" || c.history_read?.progress)) return "reading";
  if ((c.reading_queue?.waiting ?? 0) > 0) return "queue";
  return "none";
}

/** How much of the window's calls and threads have been read, 0 to 100 (GET-1752). Null with nothing to read. Pure. */
export function readingQueuePercent(q: OnboardingChecklist["reading_queue"]): number | null {
  const total = (q?.read ?? 0) + (q?.waiting ?? 0) + (q?.failed ?? 0);
  return q && total > 0 ? Math.floor((q.read / total) * 100) : null;
}

/** How far the backfill is, 0 to 99, or null until every phase has a size (the bar then moves softly). Pure. */
export function backfillPercent(p: BackfillProgress | null | undefined): number | null {
  return typeof p?.percent === "number" && Number.isFinite(p.percent) ? Math.max(0, Math.min(99, Math.floor(p.percent))) : null;
}

/** The pop-up's three counts, as Syncing shows its own (GET-1211): what the read has filed so far. Null hides the row. Pure. */
export function backfillStats(counts: BackfillCounts | null | undefined): [string, number][] | null {
  if (!counts) return null;
  return [["Facts", counts.facts], ["Signals", counts.signals], ["Commitments", counts.commitments]];
}

/** What the backfill reads, as Syncing lists its sources: each inbox by address, then each notetaker. Pure. */
export function backfillSources(c: Pick<OnboardingChecklist, "mail" | "notes">): { tool: string; account: string | null }[] {
  const mailTool = c.mail.providers?.find((p) => p === "gmail_oauth" || p === "gmail") ?? c.mail.providers?.[0] ?? "gmail";
  const inboxes = (c.mail.accounts ?? []).map((account) => ({ tool: mailTool, account }));
  const mail = inboxes.length ? inboxes : (c.mail.providers ?? []).map((tool) => ({ tool, account: null }));
  const seen = new Set<string>();
  const notes = (c.notes.providers ?? []).filter((t) => !seen.has(toolName(t)) && seen.add(toolName(t))).map((tool) => ({ tool, account: null }));
  return [...mail, ...notes];
}

/** The pop-up's last lines (GET-1211): the time left as its own sentence, then when the report comes. Pure. */
export function backfillNote(etaSeconds: number | null | undefined): [string, string] {
  const eta = etaLabel(etaSeconds);
  return [eta ? `${eta}.` : "Working out the time left from how fast it reads.", "Your report is ready when it's done."];
}

/** "1,240 of 3,600 conversations", or "1,240 conversations" while the total is not known. Pure. */
export function backfillCountLine(p: BackfillProgress | null | undefined): string | null {
  if (!p || !(p.done >= 0)) return null;
  const unit = p.unit || "conversations";
  if (!(Number(p.total) > 0)) return p.done > 0 ? `${num(p.done)} ${unit}` : null;
  return `${num(Math.min(p.done, Number(p.total)))} of ${num(Number(p.total))} ${unit}`;
}

/**
 * The time left, rounded the way a person says it: "About 40 minutes left", "About 6 hours left",
 * "About 2 days left". Null without an estimate: the API sends one only from the real read rate. Pure.
 */
export function etaLabel(seconds: number | null | undefined): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return null;
  const min = seconds / 60;
  if (min < 1.5) return "Less than a minute left";
  if (min < 10) return `About ${Math.round(min)} minutes left`;
  if (min < 55) return `About ${Math.round(min / 5) * 5} minutes left`;
  const hours = min / 60;
  if (hours < 1.5) return "About an hour left";
  if (hours < 36) return `About ${Math.round(hours)} hours left`;
  return `About ${Math.round(hours / 24)} days left`;
}

/** A's command: works for anyone, signed in or not, with nothing installed (GET-1087). */
export const BACKFILL_COMMAND = "npx @useroothq/cli@latest backfill";

/** Root Cloud's API, the CLI's default. */
export const CLOUD_API_URL = "https://api.useroothq.com";

/** Every command the app hands out names its server with `--url` (GET-1727, GET-1896). The CLI
 *  remembers the last server it signed in to, so a command without it can land on another Root.
 *  `apiBase` is the app's API origin (agentEndpoints' apiBaseUrl()); on Cloud it's Cloud's API. */
export function cliUrlFlag(apiBase?: string): string {
  if (!apiBase) return "";
  let host: string;
  try { host = new URL(apiBase).hostname; } catch { return ""; }
  // Root Cloud is named too (GET-1896): a CLI last signed in to a self-host would otherwise go there.
  if (host === "useroothq.com" || host.endsWith(".useroothq.com")) return ` --url ${CLOUD_API_URL}`;
  return ` --url ${apiBase.replace(/\/+$/, "")}`;
}

/** The same command, tied to this workspace: a key saved for another one must not answer it. */
export const backfillCommand = (workspaceId?: string, apiBase?: string) =>
  `${BACKFILL_COMMAND}${workspaceId ? ` --workspace ${workspaceId}` : ""}${cliUrlFlag(apiBase)}`;

/** Keeps reading on the person's own plan after the backfill (GET-1294): installs `root runner`. */
export const RUNNER_COMMAND = "npx @useroothq/cli@latest runner install";
export const runnerCommand = (workspaceId?: string, agent?: "claude" | "codex", apiBase?: string) =>
  `${RUNNER_COMMAND}${agent ? ` --agent ${agent}` : ""}${workspaceId ? ` --workspace ${workspaceId}` : ""}${cliUrlFlag(apiBase)}`;

/** "Fireflies synced: 12 new conversations", for a connection after onboarding. Null on the first sync. */
export function syncHeadline(sync: OnboardingChecklist["sync"]): string | null {
  const latest = sync?.latest;
  if (!latest?.tools.length) return null;
  const n = latest.new_conversations;
  return `${latest.tools.map(toolName).join(" and ")} synced: ${num(n)} new conversation${n === 1 ? "" : "s"}`;
}

/** The Sync done pop-up opens by itself once per sync, when it has finished and nobody has seen it. */
export const syncDoneDue = (c: OnboardingChecklist) => c.sync?.state === "done" && !c.sync.seen;

/**
 * May Sync done open now? Not mid-connect, and not over a data step someone is still on. An open
 * agent step does not hold it: that step can wait, and it is the pop-up that says what comes next.
 */
export function syncDoneMayOpen(c: OnboardingChecklist, { panelOpen, connecting, skipped = NOTHING }: {
  panelOpen: boolean; connecting: boolean; skipped?: ReadonlySet<StepKey>;
}): boolean {
  if (!syncDoneDue(c) || connecting) return false;
  return !panelOpen || setupSteps(c, skipped).every((s) => s.done || s.key === "agent");
}

/** What skipping a step costs. Only the two that lose data say so. */
export const SKIP_LOSS: Partial<Record<StepKey, string>> = {
  email: "Without email, your accounts have no conversations and we can't find who you talk to.",
  notes: "Without a notetaker, your calls stay off your accounts.",
};

/** GET /api/billing/plan-fit (GET-1087, GET-1799): conversations a month and the plan that fits. */
export type PlanFit = {
  monthly_conversations: number;
  by_kind?: { email: number; slack: number; meeting: number; call: number };
  sizes: { id: string; name: string; conversations: number | null }[];
  /** level_1 (Starter), level_2 (Team) or white_glove (Managed, set up with us). */
  recommended: string;
  basis?: string;
  months_measured?: number;
};

/** One line under the counts: "About 1,600 conversations a month. Team fits." Null when there is
 *  nothing to say. `level` is what the upgrade passes; Managed is Talk to us. No price, no credits. */
export function planFitLine(fit: PlanFit | null | undefined): { lead: string; rec: string; level: string | null } | null {
  if (!fit || !fit.monthly_conversations) return null;
  const lead = `About ${num(fit.monthly_conversations)} conversations a month.`;
  if (fit.recommended === "white_glove") return { lead, rec: "Managed fits. Talk to us.", level: null };
  const size = fit.sizes.find((s) => s.id === fit.recommended);
  return { lead, rec: `${size?.name ?? "Starter"} fits.`, level: fit.recommended };
}

/** Once history is in, the company brain gets checked against it (GET-1135). brain-health only proposes. */
export const BRAIN_CHECK_PROMPT = "Run brain-health: check our company brain against our real calls and deals.";
export const INSTALL_PROMPT = "Get me started with Root: call my_desk, then read the GTM Brain (brain { action: \"read\" }). If the Brain is empty, run its setup (brain { action: \"setup\" }).";

/** The one grey line under a step's title in the rail. Only what the data says. */
export function stepStatus(key: StepKey, c: OnboardingChecklist, p: BackfillPreview | null): string {
  switch (key) {
    case "email": {
      if (c.mail.done) return [...(c.mail.providers ?? []), ...(c.calendar?.providers ?? [])].map(toolName).join(", ") || "Connected";
      return "Google";
    }
    case "notes": {
      if (c.notes.done) return (c.notes.providers ?? []).map(toolName).join(", ") || "Connected";
      return "Granola, Fireflies or Fathom";
    }
    case "crm": {
      if (!c.crm.done) return "HubSpot";
      const name = c.crm.provider ? toolName(c.crm.provider) : "CRM";
      return c.crm.imported ? `${name} · ${num(c.crm.accounts)} accounts` : `${name} · importing`;
    }
    case "tools": {
      const ids = [...(c.mail.providers ?? []), ...(c.notes.providers ?? [])];
      const names = [...new Set(ids.map(toolName))];
      if (names.length) return names.join(", ");
      return "Gmail and your notetaker";
    }
    case "backfill": {
      if (c.backfill.state === "done" || p?.state === "done") return "Done";
      if (p?.state === "paused_provider") return "Paused: AI provider";
      if (c.backfill.state === "running" || p?.state === "running") {
        const pr = p?.progress;
        if (pr?.to_read) return `${num(pr.read ?? 0)} of ${num(pr.to_read)}`;
        return `${pr?.pct ?? 0}%`;
      }
      if (backfillDeferred(c)) return "Runs when you upgrade";
      return c.backfill.state === "waiting" ? "Waiting to start" : "Not started";
    }
    case "agent":
      return c.api_key.used ? "Connected" : "Claude Code, MCP or API";
  }
}

/** The big number on the running backfill: conversations read, of how many when we know (the
 *  same pair the backfill progress button shows). */
export function backfillCount(p: BackfillPreview | null): { read: number; of: number | null; pct: number } {
  const pr = p?.progress;
  const pct = p?.state === "done" ? 100 : Math.max(0, Math.min(100, pr?.pct ?? 0));
  return { read: pr?.read ?? 0, of: pr?.to_read || null, pct };
}

/** The Backfill card's sentence for a pause on the AI provider (GET-852): what it said, then what to do. */
export function providerPauseLine(e: BackfillPreview["provider_error"]): string {
  const named = e?.provider && e.provider !== "your AI provider" ? e.provider : null;
  const who = named ?? "Your AI provider";
  switch (e?.reason) {
    case "credit": return `${who} says your account is out of credit. Top it up and the backfill continues by itself within about 5 minutes, from where it stopped.`;
    case "auth": return `${who} rejected the API key. Fix the key in root.env (OPENROUTER_API_KEY or LLM_API_KEY) and restart, and the backfill continues from where it stopped.`;
    case "rate_limit": return `${who} is rate-limiting this install. The backfill tries again every 5 minutes and continues from where it stopped.`;
    default: return `${who} is not answering. The backfill tries again every 5 minutes and continues from where it stopped.`;
  }
}
