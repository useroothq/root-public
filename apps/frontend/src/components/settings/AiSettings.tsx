// Settings → AI (GET-1447, was AI subscription, GET-1294). Two questions:
//   who runs the AI for the workspace: our models (paid from usage) or a connected subscription
//     (each person's own Claude or Codex, through `root runner`: runs use no usage);
//   is your own subscription connected: a Connect card per provider, the command that installs the
//     runner, then each runner.
// Reads /api/reading (runners, unread) and /api/billing/state (aiSource). The choice writes the two
// switches it always was: PUT /api/reading { mode } and PUT /api/reading/workflows { ai_source }.
// Connecting a runner still switches reading to people's plans by itself (GET-1301).
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Server, Trash2, Workflow, Inbox } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { cn } from "@/lib/utils";
import { when } from "@/lib/format";
import { useT } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import { CodeSnippet } from "@/components/connect/shared";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useBillingState } from "@/hooks/useBilling";
import { billingOff } from "@/lib/billingModel";
import { runnerCommand } from "@/lib/getStarted";
import { apiBaseUrl } from "@/config/agentEndpoints";
import {
  SettingsBadge, SettingsChoice, SettingsGroup, SettingsRow, sectionHintCls, sectionTitleCls,
  settingsTableCls, settingsTdCls, settingsThCls, settingsTrCls, smallSwitchCls,
} from "@/components/settings/SettingsKit";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

type Agent = "claude" | "codex";
/** What a runner reads on (GET-1310): the person's plan, or their own API key. */
type Auth = "plan" | "api_key";
type Mode = "hosted" | "own_plan";
type Runner = { id: string; mine: boolean; host: string; agent: Agent; auth?: Auth; version: string | null; last_seen_at: string; online: boolean; limited_until: string | null; limit_reason: "limit" | "signed_out" | "outage" | null; answered: number; removing?: boolean };
type Status = {
  reading: { mode: Mode; fallback_after_hours: number | null };
  /** You turned reading on your plan off (GET-1356). */
  reading_off?: boolean;
  workflow_ai_source?: "own_plan" | "credits";
  /** All of the workspace's AI on a Codex runner (GET-1740). */
  ai_runs_on?: "ours" | "codex";
  /** Set for the whole server in root.env (no model key): on, and not switchable here. */
  ai_runs_on_instance?: boolean;
  runners: Runner[];
  unread: { email_thread: number; meeting: number };
  last_read_at: string | null;
  is_admin: boolean;
};
type Source = "ours" | "subscription";

const LOGO: Record<Agent, string> = { claude: "/provider-logos/claude.svg", codex: "/provider-logos/codex.png" };
const AGENT_NAME: Record<Agent, string> = { claude: "Claude", codex: "Codex" };

/** The command the page hands out: installs the runner for this workspace. Pure. */
/** Always the person's own plan: Root never asks for an API key. */
export function installCommand(agent: Agent, workspaceId: string, apiBase?: string) {
  return runnerCommand(workspaceId, agent, apiBase);
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await freshAccessToken();
  const res = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body?.message || body?.error || res.statusText), { code: body?.error });
  return body as T;
}

export function AiSettings() {
  const t = useT();
  const { userData } = useAuth();
  const ws = userData?.workspace?.id ?? "";
  const qc = useQueryClient();
  const [open, setOpen] = useState<Agent | null>(null);
  // Picked "A connected subscription" before one is connected: show the Connect cards; the switch
  // is saved once a runner checks in (the effect below).
  const [want, setWant] = useState<Source | null>(null);
  const key = ["reading", ws];
  const q = (p: string) => `${p}${p.includes("?") ? "&" : "?"}workspaceId=${encodeURIComponent(ws)}`;
  // Self-host bills nothing, so there is no "our models" to choose: no billing state, no choice.
  const state = useBillingState().data;
  const billing = state && !billingOff(state) ? state : null;

  const status = useQuery({
    queryKey: key,
    enabled: !!ws,
    queryFn: () => call<Status>(q("/api/reading")),
    // Live while a Connect card waits for its runner's first heartbeat, calm after.
    // GET-1464: also every 5s while you have no runner at all (the command may be running in a
    // terminal right now), and again when you come back to the tab.
    refetchInterval: (query) => {
      const runners = (query.state.data as Status | undefined)?.runners ?? [];
      if (open && !runners.some((r) => r.mine && r.agent === open && r.online)) return 3_000;
      return runners.some((r) => r.mine) ? 30_000 : 5_000;
    },
    refetchOnWindowFocus: true,
  });
  const remove = useMutation({
    mutationFn: (id: string) => call(q(`/api/reading/runners/${id}`), { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  // Reading on your plan, on or off (GET-1356). Off: your runner takes nothing; what's new waits.
  const toggle = useMutation({
    mutationFn: (off: boolean) => call(q("/api/reading/me"), { method: "PUT", body: JSON.stringify({ off }) }),
    onMutate: (off) => qc.setQueryData<Status>(key, (d) => (d ? { ...d, reading_off: off } : d)),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  // Who runs the AI: reading and workflow steps move together.
  const choose = useMutation({
    mutationFn: async (source: Source) => {
      const own = source === "subscription";
      await call(q("/api/reading"), { method: "PUT", body: JSON.stringify({ mode: own ? "own_plan" : "hosted", fallback_after_hours: null }) });
      await call(q("/api/reading/workflows"), { method: "PUT", body: JSON.stringify({ ai_source: own ? "own_plan" : "credits" }) });
    },
    onSuccess: () => toast.success(t("settings.ai.saved")),
    onError: (e: Error & { code?: string }) => toast.error(e.code === "no_runner" ? t("settings.ai.needsRunner") : t("settings.ai.failed")),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ["billing-state", ws] });
    },
  });

  // All AI on Codex (GET-1740): every model call the workspace makes waits for a Codex runner.
  const allOnCodex = useMutation({
    mutationFn: (on: boolean) => call(q("/api/reading/ai"), { method: "PUT", body: JSON.stringify({ ai_runs_on: on ? "codex" : "ours" }) }),
    onMutate: (on) => qc.setQueryData<Status>(key, (d) => (d ? { ...d, ai_runs_on: on ? "codex" : "ours" } : d)),
    onSuccess: (_d, on) => toast.success(on ? t("settings.ai.allOnCodexOn") : t("settings.ai.allOnCodexOff")),
    onError: (e: Error & { code?: string }) => toast.error(e.code === "no_codex_runner" ? t("settings.ai.allOnCodexNeedsRunner") : t("settings.ai.failed")),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  // Once a runner checks in after "A connected subscription" was picked, save the switch.
  const ready = !!status.data?.runners.length && !!status.data?.is_admin;
  useEffect(() => {
    if (want === "subscription" && ready && !choose.isPending) { setWant(null); choose.mutate("subscription"); }
  }, [want, ready, choose]);

  const s = status.data;
  if (!s) {
    return <div className="flex items-center gap-2 text-[13px] text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t("settings.yourPlan.loading")}</div>;
  }
  const mine = s.runners.filter((r) => r.mine);
  const source: Source = choose.isPending && choose.variables ? choose.variables
    : billing?.aiSource ?? (s.reading.mode === "own_plan" ? "subscription" : "ours");
  const anyRunner = s.runners.length > 0;
  // Self-host has no "our models": always the subscription view.
  const view: Source = !billing ? "subscription" : want ?? source;

  return (
    <>
      {billing && (
        <SettingsGroup title={t("settings.ai.source")} description={s.is_admin ? t("settings.ai.sourceHint") : t("settings.ai.adminOnly")}>
          <SettingsChoice<Source> label={t("settings.ai.source")} value={source} disabled={!s.is_admin || choose.isPending}
            onChange={(v) => {
              if (v === "subscription" && !anyRunner) { setWant("subscription"); return; }
              setWant(null);
              if (v !== source) choose.mutate(v);
            }}
            options={[
              { value: "ours", label: t("settings.ai.ours"), hint: t("settings.ai.oursHint"), icon: <Server /> },
              { value: "subscription", label: t("settings.ai.subscription"), hint: t("settings.ai.subscriptionHint"),
                icon: <span className="flex -space-x-1"><img src={LOGO.claude} alt="" className="h-4 w-4" /><img src={LOGO.codex} alt="" className="h-4 w-4 rounded-[3px]" /></span> },
            ]} />
        </SettingsGroup>
      )}

      {view === "ours" && (
        <SettingsGroup title={t("settings.ai.oursTitle")} description={t("settings.ai.oursLine")}>
          <SettingsRow icon={<Inbox />} label={t("settings.ai.oursReading")} hint={t("settings.ai.oursReadingHint")} />
          <SettingsRow icon={<Workflow />} label={t("settings.ai.oursWorkflows")} hint={t("settings.ai.oursWorkflowsHint")} />
          <SettingsRow label={t("settings.ai.seeUsage")}>
            <Button asChild variant="outline" size="sm" className="h-8 text-[12.5px]"><Link to="/settings?section=usage">{t("settings.ai.openUsage")}</Link></Button>
          </SettingsRow>
        </SettingsGroup>
      )}

      {/* Your own subscriptions as cards (opencompany's Inference page as the reference). Only when
          the workspace runs on subscriptions: on our models there is nothing to connect. */}
      {view === "subscription" && <>
      <section className="mb-11">
        <div className="mb-4">
          <h2 className={sectionTitleCls}>{t("settings.ai.yours")}</h2>
          <p className={sectionHintCls}>{want === "subscription" && !anyRunner ? t("settings.ai.switchesOnConnect") : t("settings.ai.yoursHint")}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {(["claude", "codex"] as Agent[]).map((agent) => {
            const runners = mine.filter((r) => r.agent === agent);
            const online = runners.some((r) => r.online);
            return (
              <div key={agent} className="flex flex-col rounded-xl border border-border/70 bg-card p-5">
                <div className="flex items-center justify-between gap-3">
                  <img src={LOGO[agent]} alt="" className={cn("h-9 w-9", agent === "codex" && "rounded-[8px]")} />
                  {online ? <SettingsBadge tone="positive">{t("settings.ai.connected")}</SettingsBadge>
                    : runners.length > 0 ? <SettingsBadge>{t("settings.yourPlan.offline")}</SettingsBadge> : null}
                </div>
                <p className="mt-4 text-[14px] font-medium text-foreground">{AGENT_NAME[agent]}</p>
                <p className="mt-1 text-[12.5px] text-muted-foreground">{agent === "claude" ? t("settings.ai.claudeLine") : t("settings.ai.codexLine")}</p>
                <div className="mt-5">
                  <Button variant={online ? "outline" : "default"} size="sm" className="h-8 text-[12.5px]"
                    onClick={() => setOpen(open === agent ? null : agent)}>
                    {open === agent ? t("settings.ai.done") : t("settings.ai.connect")}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
        {open && (
          <div className="mt-3 rounded-xl border border-border/70 bg-card px-5 py-4">
            <p className="mb-2.5 text-[12.5px] text-muted-foreground">{t("settings.ai.runOnce")}</p>
            <CodeSnippet code={installCommand(open, ws, apiBaseUrl())} />
            {!mine.some((r) => r.agent === open && r.online) && (
              <p className="mt-3 flex items-center gap-2 text-[12.5px] text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />{t("settings.yourPlan.waiting")}
              </p>
            )}
          </div>
        )}
        {mine.length > 0 && (
          <div className="mt-3 overflow-hidden rounded-xl border border-border/70 bg-card">
            <SettingsRow label={t("settings.yourPlan.reading")} htmlFor="own-reading">
              <Switch id="own-reading" className={smallSwitchCls} checked={!s.reading_off}
                onCheckedChange={(on) => toggle.mutate(!on)} disabled={toggle.isPending} />
            </SettingsRow>
          </div>
        )}
      </section>

      {(s.is_admin || s.ai_runs_on_instance) && (
        <SettingsGroup title={t("settings.ai.allOnCodex")} description={t("settings.ai.allOnCodexHint")}>
          <SettingsRow icon={<img src={LOGO.codex} alt="" className="h-4 w-4 rounded-[3px]" />} label={t("settings.ai.allOnCodex")}
            hint={!s.runners.some((r) => r.agent === "codex") ? t("settings.ai.allOnCodexNeedsRunner")
              : s.ai_runs_on_instance ? t("settings.ai.allOnCodexInstance") : undefined} htmlFor="all-on-codex">
            <Switch id="all-on-codex" className={smallSwitchCls} checked={s.ai_runs_on === "codex"}
              disabled={allOnCodex.isPending || !!s.ai_runs_on_instance || (s.ai_runs_on !== "codex" && !s.runners.some((r) => r.agent === "codex"))}
              onCheckedChange={(on) => allOnCodex.mutate(on)} />
          </SettingsRow>
        </SettingsGroup>
      )}

      {s.runners.length > 0 && (
        <SettingsGroup title={t("settings.yourPlan.runners")} description={t("settings.ai.runnersHint")} bodyClassName="overflow-x-auto">
          <table className={settingsTableCls}>
            <thead>
              <tr>
                <th className={settingsThCls}>{t("settings.yourPlan.machine")}</th>
                <th className={settingsThCls}>{t("settings.yourPlan.status")}</th>
                <th className={settingsThCls}>{t("settings.yourPlan.lastSeen")}</th>
                <th className={settingsThCls} aria-label={t("settings.yourPlan.remove")} />
              </tr>
            </thead>
            <tbody>
              {s.runners.map((r) => (
                <tr key={r.id} className={settingsTrCls}>
                  <td className={settingsTdCls}>
                    <span className="flex items-center gap-2.5">
                      <img src={LOGO[r.agent]} alt={AGENT_NAME[r.agent]} className={cn("h-4 w-4", r.agent === "codex" && "rounded-[3px]")} />
                      <span className="font-medium text-foreground">{r.host}</span>
                      {r.mine && <SettingsBadge>{t("settings.ai.you")}</SettingsBadge>}
                      {r.auth === "api_key" && <span className="text-muted-foreground">{t("settings.yourPlan.apiKey")}</span>}
                    </span>
                  </td>
                  <td className={settingsTdCls}><RunnerState r={r} /></td>
                  <td className={cn(settingsTdCls, "text-muted-foreground")}>{when(r.last_seen_at)}</td>
                  <td className={cn(settingsTdCls, "w-12 text-right")}>
                    {r.mine && !r.removing && (
                      <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t("settings.yourPlan.remove")}
                        onClick={() => remove.mutate(r.id)} disabled={remove.isPending}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {mine.some((r) => r.limit_reason === "signed_out") && (
            <p className="border-t border-border/60 px-5 py-3 text-[12.5px] text-muted-foreground">
              {t("settings.yourPlan.signInAgain", { command: mine.find((r) => r.limit_reason === "signed_out")?.agent === "codex" ? "codex login" : "claude" })}
            </p>
          )}
        </SettingsGroup>
      )}
      </>}
    </>
  );
}

function RunnerState({ r }: { r: Runner }) {
  const t = useT();
  // When it reads again (GET-1303): today as a time, later with the day.
  const until = r.limited_until ? new Date(r.limited_until) : null;
  const time = until ? until.toLocaleString([], until.getTime() - Date.now() > 20 * 3_600_000
    ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" }) : "";
  const [label, tone]: [string, "muted" | "positive" | "warning"] = r.removing ? [t("settings.yourPlan.removing"), "muted"]
    : r.limit_reason === "signed_out" ? [t("settings.yourPlan.signedOut"), "warning"]
    : r.limit_reason === "outage" ? [t("settings.yourPlan.unavailable"), "warning"]
    : until ? [t("settings.yourPlan.atLimit", { time }), "warning"]
    : r.online ? [t("settings.yourPlan.online"), "positive"] : [t("settings.yourPlan.offline"), "muted"];
  return (
    <SettingsBadge tone={tone}>
      <span className={cn("h-1.5 w-1.5 rounded-full", tone === "positive" ? "bg-emerald-500" : tone === "warning" ? "bg-amber-500" : "bg-muted-foreground/50")} />
      {label}
    </SettingsBadge>
  );
}
