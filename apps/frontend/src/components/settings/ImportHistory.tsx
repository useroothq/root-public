import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Clock, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { Switch } from "@/components/ui/switch";
import { SettingsBadge, SettingsGroup, SettingsRow, smallSwitchCls } from "./SettingsKit";

const groups = [
  ["mail", "Email", "Gmail and IMAP mailboxes", ["gmail_oauth", "gmail", "smtp"]],
  ["calendar", "Calendar", "Google Calendar events and attendees", ["google_calendar"]],
  ["meetings", "Meeting notes", "Granola, Fathom, Fireflies, Fellow and Wispr", ["granola", "fathom", "fireflies", "fellow", "wispr"]],
  ["communication", "Communication", "Slack direct messages with known customers", ["slack", "slack_personal", "linkedin"]],
  ["scheduling", "Scheduling", "Cal.com and Calendly bookings for known contacts", ["cal_com", "calendly"]],
] as const;

const names: Record<string, string> = {
  gmail_oauth: "Gmail", gmail: "Gmail", smtp: "IMAP", google_calendar: "Google Calendar",
  granola: "Granola", fathom: "Fathom", fireflies: "Fireflies", fellow: "Fellow", wispr: "Wispr Flow",
  slack_personal: "Slack", linkedin: "LinkedIn", cal_com: "Cal.com", calendly: "Calendly",
};

type Quote = {
  providers: string[];
  id: string; expires: string; start: string; end: string;
  estimate: { emails: number; threads: number; meetings: number; events: number; bookings: number; conversations: number; people: number; usd: number; relationshipEmails?: number; relationshipMeetings?: number };
};
type EstimateProgress = {
  done: number;
  total: number;
  pct: number;
  completed: string[];
  pending: string[];
  counts: { emails: number; threads: number; meetings: number; events: number; bookings: number; conversations: number; people: number };
};
type HistoryJob = {
  sources: { name: string; status: string; done?: number; total?: number; unit?: string }[];
  source: string;
  status: string;
  date: string;
};
type HistoryData = {
  admin: boolean;
  window: { readFrom: string; earliest: string; start: string };
  pending: string[];
  google: boolean;
  settings: Record<string, boolean | string | null>;
  sources: string[];
  relationships: null | { status: string; contacts: number; meetings: number; updated_at: string };
  quote?: Quote | null;
  estimating?: boolean;
  estimateError?: string | null;
  estimateProgress?: EstimateProgress | null;
  jobs: HistoryJob[];
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const stamp = (date: string) => new Date(date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const isCompletedStatus = (s: string) => /^(done|completed|finished|succeeded)$/i.test(String(s || "").trim());

export function ImportHistory() {
  const { userData, session } = useAuth();
  const workspace = userData?.workspace?.id;
  const token = session?.access_token;
  return workspace && token ? <HistoryPanel key={workspace} workspace={workspace} token={token} /> : null;
}

function HistoryPanel({ workspace, token }: { workspace: string; token: string }) {
  const [data, setData] = useState<HistoryData>();
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [quote, setQuote] = useState<Quote>();
  const [estimating, setEstimating] = useState(false);
  const [progress, setProgress] = useState<EstimateProgress | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<"estimate" | "start">();
  const [retry, setRetry] = useState(0);
  const [showScope, setShowScope] = useState(false);
  const autoEstimatedKeyRef = useRef<string | null>(null);

  const url = (import.meta.env.VITE_API_URL ?? "") + "/api/me/import-history?workspaceId=" + encodeURIComponent(workspace);

  const applyHistoryData = (next: HistoryData) => {
    setData(next);
    setError(false);
    setEstimating(!!next.estimating);
    setProgress(next.estimateProgress ?? null);
    if (next.quote) {
      setQuote(next.quote);
      setProgress(null);
      setNotice("");
    } else if (next.estimateError) {
      setQuote(undefined);
      setProgress(null);
      setNotice(next.estimateError);
    }
  };

  const activeJob = data?.jobs?.find((j) => j.status === "pending" || j.status === "running") ?? null;

  useEffect(() => {
    const controller = new AbortController();
    if (saving) return;
    const refresh = async () => {
      try {
        const response = await fetch(url, { headers: { Authorization: "Bearer " + token }, signal: controller.signal });
        if (!response.ok) throw Error();
        const next: HistoryData = await response.json();
        if (!controller.signal.aborted) applyHistoryData(next);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    };
    void refresh();
    const timer = setInterval(refresh, estimating ? 3000 : activeJob ? 5000 : 30000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [url, token, retry, saving, estimating, !!activeJob]);

  useEffect(() => {
    if (!quote) return;
    const timer = setTimeout(() => {
      setQuote(undefined);
      autoEstimatedKeyRef.current = null;
      setNotice("Estimate expired. Refreshing…");
    }, Math.max(0, Date.parse(quote.expires) - Date.now()));
    return () => clearTimeout(timer);
  }, [quote]);

  async function run(action: "estimate" | "start") {
    if (busy || saving || (action === "start" && !quote)) return;
    setNotice("");
    setBusy(action);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: quote?.id }),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.message || "Check the source connections and try again.");
      if (action === "estimate") {
        if (response.status === 202 || result?.status === "estimating") {
          setEstimating(true);
          if (result?.progress) setProgress(result.progress);
        } else {
          setEstimating(false);
          setProgress(null);
          setQuote(result);
        }
      } else {
        setQuote(undefined);
        setEstimating(false);
        setNotice("Import queued. Follow live progress above.");
        setRetry((n) => n + 1);
      }
    } catch (e) {
      setQuote(undefined);
      setEstimating(false);
      setNotice(e instanceof Error ? e.message : "Couldn’t verify import status.");
    } finally {
      setBusy(undefined);
    }
  }

  async function save(key: string, value: string | boolean | null) {
    setQuote(undefined);
    setEstimating(false);
    autoEstimatedKeyRef.current = null;
    setNotice("");
    setSaving(true);
    setError(false);
    try {
      const response = await fetch(url, {
        method: "PATCH",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ key, value }),
      });
      if (!response.ok) throw Error();
      applyHistoryData(await response.json());
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  // Track which providers already finished a backfill so users only import newly connected tools.
  const completedJobs = useMemo(
    () => (data?.jobs ?? []).filter((j) => isCompletedStatus(j.status)),
    [data?.jobs],
  );
  const completedSourceKeys = useMemo(() => {
    const s = new Set<string>();
    for (const job of completedJobs) {
      if (job.source && job.source !== "all" && job.source !== "workspace") s.add(job.source.toLowerCase());
      for (const src of job.sources ?? []) {
        if (isCompletedStatus(src.status) && src.name) s.add(src.name.toLowerCase());
      }
    }
    return s;
  }, [completedJobs]);

  const rawPending = quote?.providers ?? data?.pending ?? [];
  const newPendingProviders = rawPending.filter((p) => !completedSourceKeys.has(p.toLowerCase()));
  const ready = newPendingProviders.length > 0 || data?.relationships?.status === "selected";

  const scopeKey = data
    ? JSON.stringify([
        data.window.start,
        newPendingProviders,
        data.relationships?.status ?? null,
        ...groups.map(([k]) => data.settings[k] !== false),
      ])
    : null;

  useEffect(() => {
    if (!data || !scopeKey || !ready || activeJob || quote || estimating || data.estimateError || busy || saving || error) return;
    if (autoEstimatedKeyRef.current === scopeKey) return;
    autoEstimatedKeyRef.current = scopeKey;
    void run("estimate");
  }, [data, scopeKey, ready, !!activeJob, quote, estimating, busy, saving, error]);

  const today = new Date();
  const rel = data?.relationships;
  const e = quote?.estimate;
  const empty = e && !e.emails && !e.meetings && !e.events && !e.bookings && !e.conversations && e.relationshipEmails === undefined;
  const counting = !activeJob && (busy === "estimate" || estimating);
  const disabled = saving || !!busy || estimating || !!activeJob;

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="text-[13px] text-destructive">
          Couldn’t load import history.{" "}
          <button className="underline" onClick={() => { setError(false); setRetry((n) => n + 1); }}>
            Retry
          </button>
        </div>
      )}
      {!data && !error && (
        <div role="status" className="flex items-center gap-2 py-4 text-[13px] text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          Loading import history…
        </div>
      )}

      {data && (
        <>
          {/* 1. Active backfill OR newly connected tool ready to backfill OR all-done status */}
          {activeJob ? (
            <SettingsGroup title="Import in progress" description="Running in the background — safe to leave this page.">
              <div className="space-y-3 px-4 py-3.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[13.5px] font-medium text-foreground">
                    {activeJob.status === "pending" ? "Import queued…" : "Importing history…"}
                  </span>
                  <SettingsBadge tone="muted">
                    <span className="mr-1.5 inline-block size-1.5 animate-pulse rounded-full bg-emerald-500" />
                    {activeJob.status}
                  </SettingsBadge>
                </div>
                {activeJob.sources.length > 0 && (
                  <div className="space-y-1.5 text-[12px] text-muted-foreground">
                    {activeJob.sources.map((s) => (
                      <div key={s.name} className="flex items-center justify-between gap-2">
                        <span className="capitalize text-foreground/90">{names[s.name] ?? s.name.replace(/_/g, " ")}</span>
                        <span className="tabular-nums capitalize">
                          {s.status}
                          {s.total ? ` · ${s.done ?? 0}/${s.total}${s.unit ? ` ${s.unit}` : ""}` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </SettingsGroup>
          ) : ready ? (
            <SettingsGroup
              title="New tool ready to import"
              description="Only newly connected tools that haven’t run a backfill yet are included."
            >
              {newPendingProviders.length > 0 && (
                <SettingsRow
                  label="Tool to import"
                  hint={newPendingProviders.map((p) => names[p] ?? p).join(", ")}
                >
                  <SettingsBadge tone="muted">New</SettingsBadge>
                </SettingsRow>
              )}

              {e && quote ? (
                <>
                  <div className="grid grid-cols-2 gap-4 px-4 py-4 sm:grid-cols-4">
                    {([["Emails", e.emails], ["Meetings", e.meetings], ["Events", e.events], ["Bookings", e.bookings]] as const).map(([label, count]) => (
                      <div key={label}>
                        <div className="text-[11.5px] text-muted-foreground">{label}</div>
                        <div className="mt-0.5 text-[18px] font-semibold tabular-nums text-foreground">{count.toLocaleString()}</div>
                      </div>
                    ))}
                  </div>
                  <SettingsRow
                    label="Import window"
                    hint={`${quote.start.slice(0, 10)} – ${quote.end.slice(0, 10)} · ${e.threads.toLocaleString()} email threads`}
                  >
                    <button
                      type="button"
                      disabled={!quote || disabled || empty || error}
                      onClick={() => void run("start")}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full bg-foreground px-4 text-[12.5px] font-medium text-background disabled:opacity-40"
                    >
                      {busy === "start" ? "Starting…" : "Start import"}
                    </button>
                  </SettingsRow>
                </>
              ) : counting ? (
                <div className="space-y-2.5 px-4 py-3.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[13px] font-medium text-foreground">Counting new items…</span>
                    <span className="text-[12px] tabular-nums text-muted-foreground">
                      {progress && progress.total > 0 ? `${progress.pct}% (${progress.done}/${progress.total})` : "Starting…"}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-foreground/75 transition-all duration-500"
                      style={{ width: `${Math.max(8, progress?.pct ?? 10)}%` }}
                    />
                  </div>
                </div>
              ) : (
                <SettingsRow label="Ready to estimate" hint="Check metadata before importing history.">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void run("estimate")}
                    className="inline-flex h-8 items-center rounded-full border border-border/60 bg-background px-3 text-[12.5px] font-medium text-foreground hover:bg-hover disabled:opacity-40"
                  >
                    Estimate import
                  </button>
                </SettingsRow>
              )}

              {(notice || empty) && (
                <p role="status" className="px-4 py-2.5 text-[12.5px] text-muted-foreground">
                  {notice || "No items found for this window."}
                </p>
              )}
            </SettingsGroup>
          ) : (
            <SettingsGroup
              title="Backfill status"
              description="Each connected tool only needs one historical import."
            >
              <SettingsRow
                label="All connected tools are already imported"
                hint="Connect a new tool in Connections to run a backfill for that tool."
              >
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="size-3.5" />
                  Up to date
                </span>
              </SettingsRow>
            </SettingsGroup>
          )}

          {/* 2. Completed imports with exact results (read-only, cannot be re-run) */}
          <SettingsGroup title="Completed imports" description="Past historical imports and their results.">
            {data.jobs.length > 0 ? (
              data.jobs.map((j, index) => {
                const done = isCompletedStatus(j.status);
                const summaryParts = (j.sources ?? []).map((s) => {
                  const label = names[s.name] ?? s.name.replace(/_/g, " ");
                  if (s.done != null || s.total != null) {
                    return `${label}: ${(s.done ?? s.total ?? 0).toLocaleString()}${s.unit ? ` ${s.unit}` : ""}`;
                  }
                  return `${label} (${s.status})`;
                });
                return (
                  <SettingsRow
                    key={`${j.source}-${j.date}-${index}`}
                    label={<span className="capitalize">{names[j.source] ?? j.source.replace(/_/g, " ")}</span>}
                    hint={
                      <span>
                        {stamp(j.date)}
                        {summaryParts.length > 0 ? ` · ${summaryParts.join(" · ")}` : ""}
                      </span>
                    }
                  >
                    {done ? (
                      <SettingsBadge tone="positive">Imported</SettingsBadge>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[12px] capitalize text-muted-foreground">
                        <Clock className="size-3" />
                        {j.status.replace(/_/g, " ")}
                      </span>
                    )}
                  </SettingsRow>
                );
              })
            ) : (
              <SettingsRow
                label="No completed imports yet"
                hint="Import results will appear here once a backfill finishes."
              />
            )}
          </SettingsGroup>

          {/* 3. Collapsible import window & category scope */}
          <div>
            <button
              type="button"
              onClick={() => setShowScope((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground hover:text-foreground"
            >
              {showScope ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              Import window & categories
            </button>

            {showScope && (
              <div className="mt-2.5 space-y-5">
                <SettingsGroup>
                  <SettingsRow
                    label="Read from"
                    hint={data.admin ? "Start date for newly connected tools (up to 1 year back)." : "Only a workspace admin can change this date."}
                  >
                    <input
                      aria-label="Read from"
                      type="date"
                      className="h-8 rounded-lg border border-border/60 bg-background px-2.5 text-[12.5px]"
                      min={data.window.earliest}
                      max={iso(today)}
                      disabled={!data.admin || disabled}
                      value={data.window.start}
                      onChange={(ev) => {
                        if (ev.target.validity.valid) void save("read_from", ev.target.value || null);
                      }}
                    />
                  </SettingsRow>
                  {groups.map(([key, label, hint, groupProviders]) => (
                    <SettingsRow key={key} label={label} hint={hint}>
                      <div className="flex items-center gap-3">
                        {groupProviders.some((p) => data.sources.includes(p)) && (
                          <span className="text-[11.5px] text-muted-foreground">Connected</span>
                        )}
                        <Switch
                          className={smallSwitchCls}
                          aria-label={label}
                          checked={data.settings[key] !== false}
                          disabled={!data.admin || disabled}
                          onCheckedChange={(on) => void save(key, on)}
                        />
                      </div>
                    </SettingsRow>
                  ))}
                  <SettingsRow
                    label="Five-year relationship count"
                    hint={
                      rel
                        ? `${rel.status === "done" ? `${rel.contacts} contacts · ${rel.meetings} meetings` : rel.status} · ${stamp(rel.updated_at)}`
                        : data.google
                          ? "Privately count past Google contacts without reading bodies."
                          : "Connect Gmail or Google Calendar first."
                    }
                  >
                    <Switch
                      aria-label="Count my relationships"
                      className={smallSwitchCls}
                      disabled={disabled || (!data.google && !rel)}
                      checked={!!rel}
                      onCheckedChange={(on) => void save("relationships", on)}
                    />
                  </SettingsRow>
                </SettingsGroup>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
