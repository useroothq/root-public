// The top bar's status button (GET-1205), in the file that held Get started (GET-517, GET-549, GET-622,
// GET-1087). Get started is gone: the first run at /welcome connects email, calendar and a notetaker,
// and the Sync done pop-up says what comes next. What is left is one button that says where the
// history is (lib/getStarted.ts topButton decides which):
//
//   Syncing…          while the sync files the last 12 months. Opens where it has got to.
//   (Sync done is gone since GET-1464: its pop-up opens once by itself; Settings › Inference after.)
//   Backfilling 34%   while that read runs (GET-1208): opens the same pop-up as Syncing (GET-1211):
//                     conversations read of the total, Facts, Signals and Commitments filed so far,
//                     what it reads, and the time left from the real read rate (history_read).
//   Backfill done     once it has been read, until its Intelligence report has been opened (GET-1199).
//   (nothing)         after that.
//
// The Sync done pop-up still opens by itself once per sync, and ?syncdone=1 (Settings) reopens it.
// Old ?getstarted=1 links (Stripe's return, /get-started, /install) open nothing; with &step=agent
// they open Sync done on Connect Claude when there is a finished sync to show.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Check, Loader2 } from "lucide-react";
import { usePlan } from "@/hooks/usePlan";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { useOnboardingChecklist, type OnboardingChecklist, type SyncStatus } from "@/hooks/useOnboardingChecklist";
import { when } from "@/lib/format";
import { useBillingState } from "@/hooks/useBilling";
import { trialEnded } from "@/lib/billingModel";
import { SyncDoneDialog } from "@/components/SyncDoneDialog";
import { isWorkspaceAdmin } from "@/lib/roles";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Logo } from "@/components/connect/ToolRow";
import { backfillCountLine, backfillNote, backfillPercent, backfillSources, backfillStats, keepMax, readingQueuePercent, syncCountLine, syncPercent, syncDoneMayOpen, toolName, topButton, type BackfillPreview } from "@/lib/getStarted";
import { appLocale } from "@/i18n/languages";

export type { BackfillPreview } from "@/lib/getStarted";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

const num = (n: number) => n.toLocaleString(appLocale("en-US"));

export function useBackfillPreview(pollMs: number) {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const [p, setP] = useState<BackfillPreview | null>(null);
  const load = useCallback(() => {
    if (!token || !workspaceId) return;
    fetch(`${apiUrl}/api/backfill/preview?workspaceId=${encodeURIComponent(workspaceId)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null)).then((d) => d && setP(d)).catch(() => {});
  }, [token, workspaceId]);
  useEffect(() => {
    load();
    if (!pollMs) return;
    const t = setInterval(load, pollMs);
    return () => clearInterval(t);
  }, [load, pollMs]);
  return { p, load, token, workspaceId };
}

export function Bar({ pct }: { pct: number }) {
  return (
    <div className="h-1 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full bg-foreground/80 transition-all duration-700" style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
    </div>
  );
}

/**
 * How far the sync is, as the bar shows it (GET-1196): the API's percent, never lower than the most
 * this session has seen for the same run. Null while it waits or has nothing to count.
 */
function useSyncPercent(sync: SyncStatus | null | undefined): number | null {
  const seen = useRef<{ run: string; pct: number | null } | null>(null);
  const p = sync?.state === "running" ? sync.progress : null;
  if (!p) { seen.current = null; return null; }
  if (p.queued) return null;
  seen.current = keepMax(seen.current, p.started_at ?? "", syncPercent(p));
  return seen.current.pct;
}

/**
 * The one pop-up both running buttons open (GET-1193, GET-1211): a title and its percent, the bar,
 * a count, a note, three counts of what is on file so far, and the sources it reads.
 */
function ProgressDetails({ title, pct, count, note, stats, sources }: {
  title: string; pct: number | null; count: string | null; note: ReactNode;
  stats: [string, number][] | null; sources: { tool: string; account: string | null }[];
}) {
  return (
    <>
      <div className="px-4 pt-4">
        <div className="flex items-baseline justify-between gap-3">
          <div className="text-[13.5px] font-semibold tracking-[-0.01em]">{title}</div>
          {pct != null && <div className="text-[12px] font-medium tabular-nums text-muted-foreground">{pct}%</div>}
        </div>
        <div className="mt-3"><SyncBar pct={pct} /></div>
        {count && <div className="mt-1.5 text-[11.5px] tabular-nums text-muted-foreground">{count}</div>}
        <div className="mt-2.5 text-[12px] text-muted-foreground">{note}</div>
        {stats && (
          <div className="mt-4 flex">
            {stats.map(([label, n], i) => (
              <div key={label} className={cn("min-w-0 flex-1", i > 0 && "border-l border-hairline pl-3")}>
                <div className="text-[17px] font-semibold leading-none tracking-[-0.02em] tabular-nums">{num(n)}</div>
                <div className="mt-1.5 text-[11px] text-muted-foreground">{label}</div>
              </div>
            ))}
          </div>
        )}
      </div>
      {sources.length ? (
        <div className="mt-4 flex flex-col gap-2 border-t border-hairline px-4 py-3">
          {sources.map((s, i) => (
            <div key={`${s.tool}-${s.account ?? i}`} className="flex items-center gap-2.5 text-[12.5px]">
              <Logo id={s.tool} />
              <span className="min-w-0 flex-1 truncate text-foreground/90">{s.account ?? toolName(s.tool)}</span>
            </div>
          ))}
        </div>
      ) : <div className="pb-4" />}
    </>
  );
}

/** What the Syncing… button opens: where the sync has got to, from the graph, live (GET-1193). */
export const monthsOf = (days: number | undefined) => Math.max(1, Math.round((days ?? 90) / 30));

function SyncDetails({ sync, share, backfillDays }: { sync: SyncStatus; share: number | null; backfillDays?: number }) {
  const p = sync.progress;
  const queued = !!p?.queued;
  const started = queued ? "You're next in line. It starts on its own." : p?.started_at ? `Started ${when(p.started_at)}.` : null;
  return (
    <ProgressDetails
      title={queued ? "Waiting to start" : "Sync · 12 months"}
      pct={queued ? null : share}
      count={queued ? null : syncCountLine(p)}
      note={<>{started && <div>{started}</div>}<div>Next: Backfill · {monthsOf(backfillDays)} months, on your AI plan.</div></>}
      stats={[["Accounts", sync.counts?.accounts ?? 0], ["People", sync.counts?.people ?? 0], ["Conversations", sync.counts?.conversations ?? 0]]}
      sources={p?.sources ?? []}
    />
  );
}

/** The sync's bar: fills to how far the sync is, or moves softly while there's nothing to count yet. */
function SyncBar({ pct, className }: { pct: number | null; className?: string }) {
  return (
    <div className={cn("relative h-1.5 overflow-hidden rounded-full bg-muted", className)} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
      {pct == null
        ? <div className="absolute inset-y-0 left-0 w-2/5 rounded-full bg-foreground/70 animate-indeterminate motion-reduce:animate-none motion-reduce:w-full motion-reduce:opacity-30" />
        : <div className="h-full rounded-full bg-foreground transition-[width] duration-700 ease-out" style={{ width: `${Math.max(3, Math.min(100, pct))}%` }} />}
    </div>
  );
}

/**
 * What the Backfilling button opens (GET-1208, GET-1211): the same pop-up as Syncing. Read of the
 * total, what it has filed so far, what it reads, and the time left once the rate is known.
 */
function BackfillDetails({ c }: { c: OnboardingChecklist }) {
  const p = c.history_read?.progress;
  const [eta, report] = backfillNote(p?.eta_seconds);
  return (
    <ProgressDetails
      title={`Backfill · ${monthsOf(c.history_read?.days)} months`}
      pct={backfillPercent(p)}
      count={backfillCountLine(p)}
      note={<><div>{eta}</div><div>{report}</div></>}
      stats={backfillStats(c.history_read?.counts)}
      sources={backfillSources(c)}
    />
  );
}

/**
 * What the Reading button opens (GET-1752): the window's calls and threads, read / waiting / failed,
 * what they wait on, and the way to the run log.
 */
function ReadingQueueDetails({ q }: { q: NonNullable<OnboardingChecklist["reading_queue"]> }) {
  const total = q.read + q.waiting + q.failed;
  return (
    <ProgressDetails
      title="Reading your calls and email"
      pct={readingQueuePercent(q)}
      count={`${num(q.read)} of ${num(total)} read`}
      note={<>
        <div>{q.on_runner
          ? "They wait on your runner: Root's AI runs on Codex or on people's own plans. If the count doesn't move, check that the runner is running."
          : "Root reads them on the server, a few at a time."}</div>
        <Link to="/settings?section=inference-logs" className="mt-1.5 inline-block font-medium text-foreground underline underline-offset-4 hover:text-foreground/80">See every model run in Logs</Link>
      </>}
      stats={[["Read", q.read], ["Waiting", q.waiting], ["Failed", q.failed]]}
      sources={[]}
    />
  );
}

export function SyncStatusButton() {
  // One button on Cloud and self-host alike (GET-1737): the self-host owner goes through the same first
  // pages and gets the same Sync done pop-up, which starts the history read.
  return <CloudSyncButton />;
}
/** The old name, for anything still importing it. */
export const GetStartedButton = SyncStatusButton;

/** Syncing's and Backfilling's pop-up: one size, one shadow (GET-1211). */
const popover = "w-[320px] overflow-hidden rounded-xl p-0 shadow-[0_0_0_1px_rgba(20,20,18,0.06),0_16px_40px_-12px_rgba(20,20,18,0.25)]";
const pill = "inline-flex h-7 shrink-0 items-center gap-[7px] whitespace-nowrap rounded-lg border border-border bg-card px-2 text-[12.5px] font-medium text-foreground shadow-[0_1px_0_rgba(20,20,18,0.04)] sm:px-2.5";

function CloudSyncButton() {
  const { checklist: c, loaded, reload } = useOnboardingChecklist(5_000);
  const { session, userData } = useAuth();
  const workspaceId = userData?.workspace?.id ?? "";
  const token = session?.access_token ?? "";
  const { selfHosted } = usePlan();
  const ended = trialEnded(useBillingState(!selfHosted).data);
  const [params, setParams] = useSearchParams();
  const [syncDoneOpen, setSyncDoneOpen] = useState(false);
  const [startAt, setStartAt] = useState<"agent" | null>(null);
  const navigate = useNavigate();

  // Old Get started links (Stripe's return, /get-started, Sync done's old Connect Claude): the panel
  // is gone. &step=agent opens Sync done on Connect Claude when there is a finished sync to show;
  // anything else just drops the parameters.
  useEffect(() => {
    if (!loaded || params.get("getstarted") !== "1") return;
    if (params.get("step") === "agent" && c?.sync?.state === "done") { setStartAt("agent"); setSyncDoneOpen(true); }
    params.delete("getstarted"); params.delete("paid"); params.delete("step");
    setParams(params, { replace: true });
  }, [loaded, params]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync done: once by itself per sync, not mid-connect; Settings and this button reopen it.
  const due = !!c && syncDoneMayOpen(c, { panelOpen: false, connecting: false });
  const share = useSyncPercent(c?.sync);
  useEffect(() => {
    if (params.get("syncdone") === "1") {
      setStartAt(null); setSyncDoneOpen(true);
      params.delete("syncdone"); setParams(params, { replace: true });
    } else if (due) setSyncDoneOpen(true);
  }, [due, params]); // eslint-disable-line react-hooks/exhaustive-deps
  const closeSyncDone = () => {
    setSyncDoneOpen(false);
    fetch(`${apiUrl}/api/onboarding/sync-seen`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: "{}",
    }).then(reload).catch(() => {});
  };

  if (!loaded || !c || ended) return null;
  const syncDone = <SyncDoneDialog open={syncDoneOpen} onClose={closeSyncDone} sync={c.sync} token={token} startAt={startAt}
    runnerConnected={!!c.ai?.done} backfillDays={c.history_read?.days}
    isAdmin={isWorkspaceAdmin(userData)} workspaceId={workspaceId} />;
  const button = topButton(c);
  const readPct = backfillPercent(c.history_read?.progress);

  return (
    <>
      {syncDone}
      {button === "syncing" && (
        <Popover>
          <PopoverTrigger asChild>
            <button aria-label="Syncing. See progress" className={cn(pill, "transition-colors duration-fast hover:bg-hover")}>
              <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" aria-hidden />Syncing…
              {/* The bar is how far the run is, of what its sources listed (GET-1196). */}
              <SyncBar pct={c.sync?.progress?.queued ? null : share} className="ml-0.5 h-1 w-10" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={8} className={popover}>
            {c.sync && <SyncDetails sync={c.sync} share={share} backfillDays={c.history_read?.days} />}
          </PopoverContent>
        </Popover>
      )}
      {button === "reading" && (
        <Popover>
          <PopoverTrigger asChild>
            <button aria-label="Backfilling. See progress" className={cn(pill, "transition-colors duration-fast hover:bg-hover")}>
              <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" aria-hidden />Backfilling
              {/* The same mini bar as Syncing (GET-1211), with the percent beside it once there is one. */}
              <SyncBar pct={readPct} className="ml-0.5 h-1 w-10" />
              {readPct != null && <span className="tabular-nums text-muted-foreground">{readPct}%</span>}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={8} className={popover}>
            <BackfillDetails c={c} />
          </PopoverContent>
        </Popover>
      )}
      {button === "queue" && c.reading_queue && (
        <Popover>
          <PopoverTrigger asChild>
            <button aria-label="Reading. See what waits" className={cn(pill, "transition-colors duration-fast hover:bg-hover")}>
              <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" aria-hidden />Reading
              <SyncBar pct={readingQueuePercent(c.reading_queue)} className="ml-0.5 h-1 w-10" />
              <span className="tabular-nums text-muted-foreground">{num(c.reading_queue.waiting)} waiting</span>
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={8} className={popover}>
            <ReadingQueueDetails q={c.reading_queue} />
          </PopoverContent>
        </Popover>
      )}
      {button === "backfill_done" && (
        // Stays until the report has been opened once; opening it marks it seen.
        // The backfill report under Artifacts (GET-1340) when the read wrote one; else the older page.
        <button onClick={() => {
          const r = c.history_read?.report;
          if (!r?.artifact_id) { navigate(`/report?job=${encodeURIComponent(r?.job_id ?? "")}`); return; }
          fetch(`${apiUrl}/api/reports/seen`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ workspaceId, job_id: r.job_id }) }).then(() => reload?.(), () => {});
          navigate(`/dashboards/${encodeURIComponent(r.artifact_id)}`);
        }}
          aria-label="Backfill done. Open your backfill report" className={cn(pill, "transition-colors duration-fast hover:bg-hover")}>
          <Check className="h-3.5 w-3.5 text-positive" strokeWidth={2.6} aria-hidden />Backfill done
        </button>
      )}
    </>
  );
}
