// The Logs drawer's Agent tab: every call the workspace's agents and scripts made to the API and
// MCP, newest first. Drawn like the drawer's Events tab: just the table, with its three filters
// (time, status, key) on their own headings (GET-1311). Settings' Agent activity page (ApiActivity) keeps the cards
// and the chart; the drawer is the list. Reads GET /api/usage/activity (the filter menus and the
// key menu) and GET /api/usage/activity/calls (the rows).
import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Calendar, CircleDot, FileText, KeyRound, Lock, Plug, Timer, Wrench } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { cn } from "@/lib/utils";
import {
  ACTIVITY_WINDOWS, HttpError, activityGet, callsQuery, clientLabel, isError, keyLabel, ms,
  type Activity, type ActivityWindow, type CallFilters, type CallsPage,
} from "@/lib/apiActivity";
import { AboutCell, SurfaceTag } from "@/components/settings/ApiActivity";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";
import { Grid, td, when } from "./table";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const buttonCls = "inline-flex h-7 items-center gap-1 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover disabled:opacity-50";

const get = <T,>(path: string, ws: string) =>
  activityGet<T>(`${apiUrl}${path}${path.includes("?") ? "&" : "?"}workspaceId=${encodeURIComponent(ws)}`, freshAccessToken);
const retry = (n: number, err: unknown) => !(err instanceof HttpError && err.status >= 400 && err.status < 500) && n < 2;

export function AgentTab() {
  const t = useT();
  const { session, userData } = useAuth();
  const ws = userData?.workspace?.id ?? "";
  const on = !!session && !!ws;
  const [range, setRange] = useState<ActivityWindow>("7d");
  const [filters, setFilters] = useState<CallFilters>({});
  const set = (patch: CallFilters) => setFilters((f) => ({ ...f, ...patch }));

  // The key list for the Key heading's menu.
  const summary = useQuery({
    queryKey: ["api-activity", ws, range], enabled: on, staleTime: 30_000, retry,
    queryFn: () => get<Activity>(`/api/usage/activity?window=${range}`, ws),
  });
  const calls = useInfiniteQuery({
    queryKey: ["api-activity-calls", ws, range, filters], enabled: on, retry,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => get<CallsPage>(`/api/usage/activity/calls?${callsQuery(range, filters, pageParam)}`, ws),
    getNextPageParam: (last) => last.next_before ?? undefined,
  });
  const rows = calls.data?.pages.flatMap((p) => p.calls) ?? [];
  const forbidden = [summary.error, calls.error].some((e) => e instanceof HttpError && e.status === 403);
  const filtered = !!(filters.status || filters.key);
  const ALL = "all";

  if (forbidden) {
    return <div className="flex items-center gap-2 px-5 py-4 text-[13px] text-muted-foreground"><Lock className="h-3.5 w-3.5" />{t("settings.activity.adminsOnly")}</div>;
  }

  // Three filters, on their own headings (GET-1311): when, whether it worked, and which key. Drawn
  // like the drawer's Events tab: the table and nothing above it.
  return (
    <div>
      <Grid resizeKey="agent" minWidth={760} loading={calls.isLoading}
        empty={calls.isError ? t("settings.activity.couldNotLoad", { what: t("settings.activity.theList") }) : filtered ? t("settings.activity.noMatch") : t("settings.activity.empty")}
        cols={[
          { label: t("settings.activity.time"), icon: Calendar, w: 150,
            filter: { value: range, onChange: (v) => setRange(v as ActivityWindow), options: ACTIVITY_WINDOWS.map((w) => ({ value: w.value, label: w.label })) } },
          { label: t("settings.activity.toolOrRoute"), icon: Wrench, w: 220 },
          { label: t("settings.activity.about"), icon: FileText },
          { label: t("settings.activity.status"), icon: CircleDot, w: 110,
            filter: { all: ALL, value: filters.status ?? ALL, onChange: (v) => set({ status: v === ALL ? null : (v as "ok" | "error") }),
              options: [{ value: ALL, label: t("settings.activity.anyStatus") }, { value: "ok", label: t("settings.activity.ok") }, { value: "error", label: t("settings.activity.errorsFilter") }] } },
          { label: t("settings.activity.latencyCol"), icon: Timer, w: 90 },
          { label: t("settings.activity.key"), icon: KeyRound, w: 170,
            filter: { all: ALL, value: filters.key ?? ALL, onChange: (v) => set({ key: v === ALL ? null : v }),
              options: [{ value: ALL, label: t("settings.activity.everyKey") }, ...(summary.data?.by_key ?? []).map((k) => ({ value: k.api_key_id, label: keyLabel(k.name, k.api_key_id) }))] } },
          { label: t("settings.activity.client"), icon: Plug, w: 140 },
        ]}>
        {rows.map((c) => (
          <tr key={c.id} className="hover:bg-hover">
            <td className={cn(td, "tabular-nums text-muted-foreground/80")} title={new Date(c.at).toLocaleString(appLocale())}>{when(c.at)}</td>
            <td className={td}><span className="flex min-w-0 items-center gap-1.5"><SurfaceTag s={c.surface} /><span className="truncate font-mono text-[12px]">{c.route}</span></span></td>
            <td className={td}><AboutCell about={c.about} target={c.target} /></td>
            <td className={cn(td, "tabular-nums", isError(c.status) ? "text-risk" : "text-muted-foreground")}>{c.status}</td>
            <td className={cn(td, "tabular-nums text-muted-foreground")}>{ms(c.latency_ms)}</td>
            <td className={td}>{keyLabel(c.key.name, c.key.id)}</td>
            <td className={cn(td, "text-muted-foreground")} title={c.client ?? undefined}>{clientLabel(c.client)}</td>
          </tr>
        ))}
      </Grid>
      {calls.hasNextPage && (
        <div className="px-3 py-2">
          <button type="button" onClick={() => calls.fetchNextPage()} disabled={calls.isFetchingNextPage} className={buttonCls}>{t("settings.activity.loadMore")}</button>
        </div>
      )}
    </div>
  );
}
