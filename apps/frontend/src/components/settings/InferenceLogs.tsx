// Settings → Inference → Logs (GET-1752): every model run in the workspace, newest first. What it was
// for, where it ran (Root's model on the server, or a person's Codex or Claude runner), how it went,
// how long it took or has waited, and the error. A call waiting on a runner far too long is Stuck.
// Reads GET /api/reading/logs every 10 seconds. Never a prompt or an answer.
import { useQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { freshAccessToken } from "@/lib/freshToken";
import { when } from "@/lib/format";
import { useT } from "@/i18n";
import {
  SettingsBadge, SettingsEmpty, SettingsGroup, settingsTableCls, settingsTdCls, settingsThCls, settingsTrCls,
} from "@/components/settings/SettingsKit";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

type RanOn = "server" | "codex" | "claude" | "runner";
type RunStatus = "waiting" | "running" | "done" | "failed";
export type ModelRun = {
  id: string; feature: string; purpose: string; ran_on: RanOn; runner_host: string | null; model: string | null;
  status: RunStatus; stuck: boolean; error: string | null; started_at: string; finished_at: string | null; duration_ms: number | null;
};
type Logs = {
  runs: ModelRun[]; waiting: number; running: number; stuck: number;
  conversations: { read: number; waiting: number; failed: number };
};

/** A run's time in words: 850ms, 12s, 3m 4s, 1h 5m. Pure. */
export function took(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

async function fetchLogs(): Promise<Logs> {
  const token = await freshAccessToken();
  const res = await fetch(`${apiUrl}/api/reading/logs`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error(res.statusText);
  return res.json();
}

const TONE: Record<RunStatus, "muted" | "positive" | "warning" | "risk"> = { waiting: "warning", running: "muted", done: "positive", failed: "risk" };

export function InferenceLogs() {
  const t = useT();
  const { data, isLoading } = useQuery({ queryKey: ["inference-logs"], queryFn: fetchLogs, refetchInterval: 10_000 });
  const runs = data?.runs ?? [];
  const c = data?.conversations;
  const summary = data ? [
    t("settings.logs.summary", { waiting: data.waiting, running: data.running, stuck: data.stuck }),
    c ? t("settings.logs.reading", { read: c.read, waiting: c.waiting, failed: c.failed }) : null,
  ].filter(Boolean).join("  ·  ") : null;

  return (
    <SettingsGroup title={t("settings.logs.title")} description={summary ?? t("settings.logs.hint")}>
      {!isLoading && runs.length === 0 ? (
        <SettingsEmpty icon={<ScrollText className="h-4 w-4" />} title={t("settings.logs.empty")} />
      ) : (
        <div className="overflow-x-auto">
          <table className={settingsTableCls}>
            <thead>
              <tr>
                <th className={settingsThCls}>{t("settings.logs.when")}</th>
                <th className={settingsThCls}>{t("settings.logs.what")}</th>
                <th className={settingsThCls}>{t("settings.logs.where")}</th>
                <th className={settingsThCls}>{t("settings.logs.status")}</th>
                <th className={settingsThCls}>{t("settings.logs.took")}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const open = r.status === "waiting" || r.status === "running";
                return (
                  <tr key={r.id} className={settingsTrCls}>
                    <td className={`${settingsTdCls} whitespace-nowrap text-muted-foreground`} title={r.finished_at ?? r.started_at}>{when(r.finished_at ?? r.started_at)}</td>
                    <td className={settingsTdCls}>
                      <div className="font-medium capitalize text-foreground">{r.purpose}</div>
                      {r.error && <div className="mt-0.5 max-w-[420px] truncate text-[12px] text-risk" title={r.error}>{r.error}</div>}
                    </td>
                    <td className={settingsTdCls}>
                      <div>{t(`settings.logs.${r.ran_on}` as never)}</div>
                      {(r.runner_host || r.model) && <div className="mt-0.5 text-[12px] text-muted-foreground">{r.runner_host ?? r.model}</div>}
                    </td>
                    <td className={settingsTdCls}>
                      <div className="flex items-center gap-1.5">
                        <SettingsBadge tone={TONE[r.status]}>{t(`settings.logs.${r.status}` as never)}</SettingsBadge>
                        {r.stuck && <span title={t("settings.logs.stuckHint")}><SettingsBadge tone="risk">{t("settings.logs.stuck")}</SettingsBadge></span>}
                      </div>
                    </td>
                    <td className={`${settingsTdCls} whitespace-nowrap tabular-nums`}>
                      {open ? t("settings.logs.waited", { t: took(r.duration_ms) }) : took(r.duration_ms)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </SettingsGroup>
  );
}
