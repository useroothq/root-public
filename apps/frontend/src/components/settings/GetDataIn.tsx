// Settings → Instance setup → "Backfill" (self-host, GET-848, GET-851). Self-host has no setup
// pop-up, so this is where an operator is walked through what fills the graph, in the order that
// works best: the CRM first (its records import when it connects, and conversations are filed onto
// its accounts), then email and meeting notes, then the revenue backfill, which reads their
// history with the install's own AI models. The CRM is recommended, not required: the backfill
// runs on email and meeting notes alone. What it reads is exactly BACKFILL_SOURCES. Everything is
// read live from
// /api/onboarding/checklist and /api/backfill/preview, the same reads the Cloud pop-up used.
import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOnboardingChecklist } from "@/hooks/useOnboardingChecklist";
import { useBackfillPreview, Bar } from "@/pages/GetStarted";
import { SettingsGroup } from "@/components/settings/SettingsKit";
import { backfillCount, notInCrmLine, providerPauseLine, toolName } from "@/lib/getStarted";
import { toolLogo } from "@/lib/toolLogo";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { useT, type TFn } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const num = (n: number) => n.toLocaleString(appLocale("en-US"));

// The tools the backfill reads history from (contactHistoryEnricher on the worker). Granola joined
// in GET-854; Fellow and RingCentral are live only.
const BACKFILL_SOURCES = new Set(["gmail", "gmail_oauth", "google_calendar", "fireflies", "fathom", "granola", "wispr", "calendly", "cal_com", "slack", "linkedin", "instantly"]);

type Job = { tier: string; model: string; route: "anthropic" | "openai_compatible" };

/** "312 meetings, 1,840 email threads and 40 calls", from the preview's counts. */
function foundLine(t: TFn, conv: Record<string, number> | undefined): string | null {
  const c = conv ?? {};
  // `count` picks the plural; the shown figure is grouped by num().
  const parts = [
    c.meeting ? t("settings.getDataIn.meetings", { count: c.meeting }).replace(String(c.meeting), num(c.meeting)) : null,
    c.email_thread ? t("settings.getDataIn.threads", { count: c.email_thread }).replace(String(c.email_thread), num(c.email_thread)) : null,
    c.call ? t("settings.getDataIn.calls", { count: c.call }).replace(String(c.call), num(c.call)) : null,
  ].filter(Boolean) as string[];
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0] : t("settings.getDataIn.listAnd", { list: parts.slice(0, -1).join(", "), last: parts[parts.length - 1] });
}

/** "DeepSeek v4.1 Flash and GLM 5.2 on OpenRouter", from the jobs Instance setup reads. */
function modelsLine(t: TFn, jobs: Job[], providerLabel: string): string {
  const pretty = (m: string) => m.replace(/^[a-z0-9-]+\//, "");
  const reading = jobs.find((j) => j.tier === "extraction"), writing = jobs.find((j) => j.tier === "writing");
  const names = [...new Set([reading?.model, writing?.model].filter(Boolean) as string[])].map(pretty);
  const where = [reading, writing].some((j) => j?.route === "openai_compatible") ? providerLabel : "Anthropic";
  return t("settings.getDataIn.onProvider", { models: names.join(t("settings.getDataIn.modelsAnd")), provider: where });
}

/** The connected tools' logos beside a step's title (GET-867). Tools with no logo are left out. */
function ToolLogos({ ids }: { ids: string[] }) {
  const logos = [...new Set(ids)].map((id) => ({ id, src: toolLogo(id) })).filter((l) => l.src);
  if (!logos.length) return null;
  return (
    <span className="inline-flex items-center gap-1">
      {logos.map((l) => (
        <span key={l.id} title={toolName(l.id)} className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-[5px] border border-hairline bg-card">
          <img src={l.src!} alt={toolName(l.id)} className="h-3 w-3 object-contain" />
        </span>
      ))}
    </span>
  );
}

function Step({ n, done, title, logos = [], children, action }: { n: number; done: boolean; title: string; logos?: string[]; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-lg px-2 py-2.5">
      <span className={cn(
        "mt-px inline-flex h-5 w-5 flex-none items-center justify-center rounded-full text-[11px] font-medium",
        done ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : "border border-border text-muted-foreground",
      )}>
        {done ? <Check className="h-3 w-3" strokeWidth={2.6} /> : n}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-[13px] text-foreground">{title}<ToolLogos ids={logos} /></p>
        {children && <div className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">{children}</div>}
      </div>
      {action && <div className="flex-none">{action}</div>}
    </div>
  );
}

const btn = "inline-flex h-7 items-center rounded-lg border border-border bg-card px-2.5 text-[12.5px] font-medium text-foreground hover:bg-hover";
const primary = "inline-flex h-7 items-center gap-1.5 rounded-lg bg-foreground px-3 text-[12.5px] font-medium text-background hover:opacity-90 disabled:opacity-50";

export function GetDataIn({ jobs, providerLabel }: { jobs: Job[]; providerLabel: string }) {
  const t = useT();
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  const { checklist: c, reload } = useOnboardingChecklist(5_000);
  const { p, load } = useBackfillPreview(5_000);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  if (!c) return null;
  const crmName = c.crm.provider ? toolName(c.crm.provider) : t("settings.getDataIn.crm");
  const sources = [...(c.mail.providers ?? []), ...(c.notes.providers ?? [])].map(toolName);
  const state = p?.state ?? (c.backfill.state === "running" ? "running" : c.backfill.state === "done" ? "done" : "none");
  const providerIds = [...(c.mail.providers ?? []), ...(c.notes.providers ?? [])];
  const readable = providerIds.filter((id) => BACKFILL_SOURCES.has(id));
  // A finished backfill and a new one waiting: a tool was connected since, and its history is unread.
  const newSource = !!p?.ran_before && (p?.state === "awaiting_confirmation" || p?.state === "over_allowance");
  const windowDays = p?.window_days ?? 90;
  const running = state === "running", done = state === "done" && !newSource;
  const paused = state === "paused_provider";
  const importState = c.crm.import?.state ?? (c.crm.imported ? "done" : "none");
  const found = foundLine(t, p?.estimate?.conversations);
  const { read, of, pct } = backfillCount(p);

  const start = async () => {
    setBusy(true); setError(null);
    try {
      const r = await fetch(`${apiUrl}/api/backfill/confirm`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.message || body?.error || t("settings.getDataIn.startFailed"));
      setConfirming(false); load(); reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("settings.getDataIn.startFailed"));
    }
    setBusy(false);
  };

  // Run the CRM import again after it failed or was interrupted (GET-853).
  const retryImport = async () => {
    setRetrying(true); setRetryError(null);
    try {
      const r = await fetch(`${apiUrl}/api/crm/import/retry`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.message || body?.error || t("settings.getDataIn.retryFailed"));
      reload();
    } catch (e) {
      setRetryError(e instanceof Error ? e.message : t("settings.getDataIn.retryFailed"));
    }
    setRetrying(false);
  };

  // Ask the worker to try the provider now rather than at its next 5-minute probe (GET-852).
  const resume = async () => {
    setBusy(true); setError(null);
    try {
      const r = await fetch(`${apiUrl}/api/backfill/resume`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.message || body?.error || t("settings.getDataIn.resumeFailed"));
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("settings.getDataIn.resumeFailed"));
    }
    setBusy(false);
  };

  return (
    <SettingsGroup title={t("settings.getDataIn.title")}>
      <Step n={1} logos={c.crm.done && c.crm.provider ? [c.crm.provider] : []} done={c.crm.done && importState !== "failed"} title={c.crm.done ? t("settings.getDataIn.crmConnected", { crm: crmName }) : t("settings.getDataIn.connectCrm")}
        action={!c.crm.done ? <Link to="/company-sources" className={btn}>{t("settings.getDataIn.connect")}</Link>
          : importState === "failed" && (
            <button type="button" className={btn} disabled={retrying} onClick={retryImport}>
              {retrying && <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />}{t("settings.getDataIn.retryImport")}
            </button>
          )}>
        {c.crm.done
          ? (importState === "failed" ? (
              <span className="block space-y-0.5">
                <span className="block text-destructive">{c.crm.accounts ? t("settings.getDataIn.importFailedSoFar", { n: num(c.crm.accounts) }) : t("settings.getDataIn.importFailed")}</span>
                {c.crm.import?.error && <span className="block break-words">{c.crm.import.error}</span>}
                {retryError && <span className="block text-destructive">{retryError}</span>}
              </span>
            )
            : importState === "running" || !c.crm.imported ? (
              <span className="inline-flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" />
                {t("settings.getDataIn.importing")}{c.crm.accounts ? t("settings.getDataIn.soFar", { n: num(c.crm.accounts) }) : ""}
              </span>
            )
            : `${t("settings.getDataIn.imported", { n: num(c.crm.accounts) })}${c.crm.import?.partial ? t("settings.getDataIn.partial") : ""}`)
          : t("settings.getDataIn.crmHint")}
      </Step>

      <Step n={2} logos={providerIds} done={c.mail.done && c.notes.done} title={t("settings.getDataIn.connectMail")}
        action={!(c.mail.done && c.notes.done) && <Link to="/integrations" className={btn}>{t("settings.getDataIn.connect")}</Link>}>
        {sources.length ? t("settings.getDataIn.sourcesConnected", { list: sources.join(", ") }) : t("settings.getDataIn.mailHint")}
        {providerIds.some((id) => ["granola", "fireflies", "fathom", "wispr"].includes(id)) && <>{t("settings.getDataIn.newMeetings")}</>}
      </Step>

      <Step n={3} done={done} title={newSource ? t("settings.getDataIn.runForNew") : t("settings.getDataIn.runRevenue")}
        action={paused ? (
          <button type="button" className={btn} disabled={busy || p?.resume_requested} onClick={resume}>
            {(busy || p?.resume_requested) && <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />}{t("settings.getDataIn.resumeNow")}
          </button>
        ) : !running && !done && !confirming && (
          <button type="button" className={primary} disabled={readable.length === 0} onClick={() => setConfirming(true)}>
            {newSource ? t("settings.getDataIn.runAgain") : t("settings.getDataIn.runBackfill")}
          </button>
        )}>
        {done ? t("settings.getDataIn.doneLine")
          : paused ? (
            <div className="mt-1 space-y-1">
              <p className="text-foreground">{t("settings.getDataIn.paused")} {providerPauseLine(p?.provider_error)}</p>
              {p?.provider_error?.message && <p className="break-words font-mono text-[11px]">{p.provider_error.message}</p>}
              {error && <p className="text-destructive">{error}</p>}
            </div>
          )
          : running ? (
            <div className="mt-1.5 max-w-[360px] space-y-1.5">
              <Bar pct={pct} />
              <span className="flex items-baseline justify-between gap-3">
                <span>
                  {p?.progress?.phase === "filing" ? t("settings.getDataIn.finding") : t("settings.getDataIn.reading")}{" "}
                  {of ? t("settings.getDataIn.readOf", { read: num(read), of: num(of) }) : read ? t("settings.getDataIn.readN", { read: num(read) }) : ""}
                </span>
                <span className="tabular-nums text-foreground">{Math.round(pct)}%</span>
              </span>
            </div>
          )
          : readable.length === 0 ? t("settings.getDataIn.needSource")
          : confirming ? (
            <div className="mt-1.5 space-y-2 rounded-lg border border-border/70 bg-background p-3 text-[12.5px] text-foreground">
              <p>{found ? t("settings.getDataIn.found", { found }) : t("settings.getDataIn.readsHistory")}{c.crm.done && c.crm.accounts ? t("settings.getDataIn.filedOnto", { n: num(c.crm.accounts), crm: crmName }) : ""}</p>
              <p className="text-muted-foreground">
                {notInCrmLine(p?.estimate?.discovered)
                  ?? (c.crm.done
                    ? t("settings.getDataIn.addedNotInCrm", { crm: crmName })
                    : t("settings.getDataIn.createdFromConv"))}
              </p>
              <p className="text-muted-foreground">
                {t("settings.getDataIn.window", { days: windowDays })}
              </p>
              <p className="text-muted-foreground">
                {t("settings.getDataIn.modelsNote", { models: modelsLine(t, jobs, providerLabel) })}
              </p>
              {error && <p className="text-destructive">{error}</p>}
              <div className="flex gap-2 pt-0.5">
                <button type="button" className={primary} disabled={busy} onClick={start}>
                  {busy && <Loader2 className="h-3 w-3 animate-spin" />}{t("settings.getDataIn.startBackfill")}
                </button>
                <button type="button" className={btn} disabled={busy} onClick={() => setConfirming(false)}>{t("common.cancel")}</button>
              </div>
            </div>
          )
          : newSource ? t("settings.getDataIn.newToolLine", { tools: readable.map(toolName).join(", ") })
          : `${t("settings.getDataIn.readsLine", { tools: readable.map(toolName).join(", "), days: windowDays })}${c.crm.done ? "" : t("settings.getDataIn.tipCrm")}`}
      </Step>
    </SettingsGroup>
  );
}
