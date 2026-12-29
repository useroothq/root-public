// Which onboarding steps are done (GET-517), from /api/onboarding/checklist. `complete` is every
// step: CRM, email and meeting notes, the backfill started, an API key, and an agent connected. Once it is,
// the Get started page and its sidebar link go away.
import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

export type OnboardingChecklist = {
  crm: {
    done: boolean; provider: string | null; imported: boolean; accounts: number;
    /** The connect-time import as a job (GET-853): running, failed with why, or done. */
    import?: { state: "none" | "running" | "failed" | "done"; at: string | null; error: string | null; partial?: boolean } | null;
  };
  /** `accounts`: this person's inbox addresses, oldest first (GET-1204). */
  mail: { done: boolean; providers?: string[]; accounts?: string[] };
  /** Asked in the same first step as email (GET-1087). */
  calendar?: { done: boolean; providers?: string[] };
  notes: { done: boolean; providers?: string[] };
  backfill: { state: "none" | "waiting" | "running" | "done"; started: boolean; start_on_payment?: boolean };
  /** live = may backfill (paid or comped); free = on the Free plan (GET-682). */
  plan?: { live: boolean; free?: boolean };
  /** An invited member onboards their own sources and backfill, not the CRM (GET-571). */
  seat?: "founder" | "member";
  api_key: { created: boolean; used: boolean };
  /** This person has connected a runner: reading on their AI subscription (GET-1323). */
  ai?: { done: boolean };
  /** 'sync' files history by itself; 'backfill' asks first (GET-1087). */
  flow?: "sync" | "backfill";
  sync?: SyncStatus | null;
  /** This person's history read since the latest sync (GET-1205): `root backfill` or one we run. */
  history_read?: {
    state: "none" | "running" | "paused" | "done";
    /** While an own-plan read runs (GET-1208): how far, from the worker's count. */
    progress?: BackfillProgress | null;
    /** A finished own-plan read's Intelligence report (GET-1199), until it has been opened. */
    report?: { job_id: string; seen: boolean; artifact_id?: string | null } | null;
    /** While it runs (GET-1211): what it has filed so far for this person. Null when it cannot say. */
    counts?: BackfillCounts | null;
    /** How far back it reads: the workspace's Historical backfill, in days. */
    days?: number;
  };
  /**
   * GET-1752: the calls and threads in the history window, by how reading stands, and whether a runner
   * (Codex, or people's own plans) is what they wait on. Null when the server couldn't count.
   */
  reading_queue?: { read: number; waiting: number; failed: number; on_runner: boolean } | null;
};

/** What a running backfill has filed so far (GET-1211): facts, the buying signals among them, open commitments. */
export type BackfillCounts = { facts: number; signals: number; commitments: number };

/** How far `root backfill` is (GET-1208). percent is null until every phase has a size; eta_seconds until the rate is known. */
export type BackfillProgress = {
  percent: number | null;
  done: number;
  total: number | null;
  unit: string;
  eta_seconds: number | null;
};

export type SyncProgress = {
  queued: boolean;
  started_at: string | null;
  email_threads: number;
  meetings: number;
  sources: { tool: string; account: string | null }[];
  /** Sources this run has finished, of the ones it reads. Kept for older APIs; the bar is `percent`. */
  finished?: { done: number; total: number } | null;
  /** How far the run is, 0 to 99 (GET-1196). Null while it waits or has nothing to count. */
  percent?: number | null;
  /** The running source's own count: `done` of `total` `unit` (emails, calendar events, meetings…). */
  done?: number | null;
  total?: number | null;
  unit?: string | null;
  source?: string | null;
  read_from?: string | null;
  window_days?: number | null;
};

/** The history sync (GET-1087): the top-right button and the Sync done pop-up. */
export type SyncStatus = {
  state: "none" | "running" | "done" | "failed" | "stopped";
  counts: { accounts: number; people: number; conversations: number } | null;
  seen: boolean;
  finished_at: string | null;
  /** A later connection (GET-1087): which tools, and what they brought. Null on the first sync. */
  latest?: { tools: string[]; new_conversations: number } | null;
  /** While it runs: what the Syncing… button opens. */
  progress?: SyncProgress | null;
};

export function checklistComplete(c: OnboardingChecklist | null): boolean {
  // A partial answer (an older API, the preview's fixture) is not complete, and never throws.
  return !!c && (c.seat === "member" || !!c.crm?.done) && !!c.mail?.done && !!c.notes?.done
    && (c.backfill?.state === "running" || c.backfill?.state === "done") && !!c.api_key?.used;
}

export function useOnboardingChecklist(pollMs = 0) {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const [checklist, setChecklist] = useState<OnboardingChecklist | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!token || !workspaceId) return;
    let alive = true;
    fetch(`${apiUrl}/api/onboarding/checklist?workspaceId=${encodeURIComponent(workspaceId)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) { if (d) setChecklist(d); setLoaded(true); } })
      .catch(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [token, workspaceId, tick]);

  useEffect(() => {
    if (!pollMs) return;
    const t = setInterval(() => setTick((n) => n + 1), pollMs);
    return () => clearInterval(t);
  }, [pollMs]);

  return { checklist, loaded, complete: checklistComplete(checklist), reload: () => setTick((n) => n + 1) };
}
