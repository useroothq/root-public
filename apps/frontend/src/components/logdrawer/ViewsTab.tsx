// The Logs drawer's Views tab (GET-1220): who opened which record, page or document, when, and
// from where (the app, the API, MCP or the in-app agent). Owners and admins only: the drawer hides
// the tab from everyone else and the API refuses them. A teammate's private record reads as
// "A private record". Filter by person, record and source; export what the filters show as CSV.
import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Bot, Calendar, Download, FileText, Hash, KeyRound, Lock, Plug, User, X } from "lucide-react";
import { MemberAvatar } from "@/components/ui/member-avatar";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { cn } from "@/lib/utils";
import {
  SURFACES, actorLabel, canFilterTarget, kindLabel, surfaceLabel, targetLabel, viewsQuery,
  type ViewFilters, type ViewRow, type ViewsPage,
} from "@/lib/viewsLog";
import { Chip, Grid, td, when } from "./table";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const selectCls = "h-7 max-w-[200px] rounded-md border border-border/70 bg-card px-1.5 text-[12px] text-foreground";
const buttonCls = "inline-flex h-7 items-center gap-1 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover disabled:opacity-50";

class HttpError extends Error {
  status: number;
  constructor(status: number, code: string) { super(code); this.status = status; }
}

export function ViewsTab() {
  const { session, userData } = useAuth();
  const t = useT();
  const ws = (userData as { workspace?: { id?: string } } | null)?.workspace?.id;
  const [filters, setFilters] = useState<ViewFilters>({});
  const [targetName, setTargetName] = useState("");
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");

  const get = async (query: string) => {
    const token = (await freshAccessToken()) ?? session?.access_token ?? "";
    const r = await fetch(`${apiUrl}/api/usage/views?${query}${query ? "&" : ""}workspaceId=${encodeURIComponent(ws ?? "")}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new HttpError(r.status, body.error || String(r.status));
    }
    return r;
  };

  const q = useInfiniteQuery({
    queryKey: ["logs-views", ws, filters],
    enabled: !!ws,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => (await get(viewsQuery(filters, pageParam))).json() as Promise<ViewsPage>,
    getNextPageParam: last => last.next_before,
    retry: (n, e) => !(e instanceof HttpError && e.status < 500) && n < 2,
  });
  const first = q.data?.pages[0];
  const rows = q.data?.pages.flatMap(p => p.views) ?? [];
  const forbidden = q.error instanceof HttpError && q.error.status === 403;

  const set = (patch: ViewFilters) => setFilters(f => ({ ...f, ...patch }));
  const pickTarget = (v: ViewRow) => { if (!canFilterTarget(v)) return; setTargetName(targetLabel(v)); set({ target: v.target.id ?? undefined }); };

  const exportCsv = async () => {
    setError(""); setExporting(true);
    try {
      const blob = await (await get(viewsQuery(filters, null, true))).blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "views.csv";
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError(t("logs.views.couldNotExport"));
    }
    setExporting(false);
  };

  if (forbidden) {
    return <div className="flex items-center gap-2 px-5 py-4 text-[13px] text-muted-foreground"><Lock className="h-3.5 w-3.5" />{t("logs.views.ownersOnly")}</div>;
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
        <select aria-label={t("logs.views.person")} value={filters.actor ?? ""} onChange={e => set({ actor: e.target.value || undefined })} className={selectCls}>
          <option value="">{t("logs.views.everyone")}</option>
          {(first?.people ?? []).map(p => <option key={p.id} value={`user:${p.id}`}>{p.name ?? t("logs.views.unnamed")}</option>)}
          {(first?.keys ?? []).length > 0 && (
            <optgroup label={t("logs.views.keys")}>
              {(first?.keys ?? []).map(k => <option key={k.id} value={`key:${k.id}`}>{k.name ?? t("logs.views.key")}</option>)}
            </optgroup>
          )}
        </select>
        <select aria-label={t("logs.views.source")} value={filters.surface ?? ""} onChange={e => set({ surface: e.target.value || undefined })} className={selectCls}>
          <option value="">{t("logs.views.allSources")}</option>
          {SURFACES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        {filters.target && (
          <span className="inline-flex h-7 items-center gap-1 rounded-md bg-muted px-2 text-[12px]">
            <span className="max-w-[220px] truncate">{targetName || t("logs.views.record")}</span>
            <button type="button" aria-label={t("logs.views.clearRecord")} onClick={() => { setTargetName(""); set({ target: undefined }); }}
              className="text-muted-foreground hover:text-foreground"><X className="h-3 w-3" /></button>
          </span>
        )}
        <span className="ml-auto inline-flex items-center gap-2">
          {error && <span role="alert" className="text-[12px] text-destructive">{error}</span>}
          <button type="button" onClick={exportCsv} disabled={exporting || !rows.length} className={buttonCls}>
            <Download className="h-3.5 w-3.5" />{t("logs.views.export")}
          </button>
        </span>
      </div>
      <Grid resizeKey="views" loading={q.isLoading} empty={q.isError ? t("logs.views.couldNotLoad") : t("logs.views.empty")}
        cols={[{ label: t("logs.views.colDate"), icon: Calendar, w: 120 }, { label: t("logs.views.colWho"), icon: User, w: 200 }, { label: t("logs.views.colOpened"), icon: FileText }, { label: t("logs.views.colKind"), icon: Hash, w: 120 }, { label: t("logs.views.colSource"), icon: Plug, w: 100 }]}>
        {rows.map(v => (
          <tr key={v.id} className="hover:bg-hover">
            <td className={cn(td, "tabular-nums text-muted-foreground/80")}>{when(v.at)}</td>
            <td className={td}>
              {/* Who, with their face (a teammate's photo or character), as everywhere else in the app. */}
              <span className="flex min-w-0 items-center gap-2">
                {v.actor.kind === "agent"
                  ? <Bot className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  : v.actor.user_id
                    ? <MemberAvatar id={v.actor.user_id} name={v.actor.name} size={18} />
                    : <KeyRound className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                <span className="truncate">{actorLabel(v.actor)}</span>
              </span>
            </td>
            <td className={cn(td, v.target.private && "text-muted-foreground")}>
              {canFilterTarget(v)
                ? <button type="button" onClick={() => pickTarget(v)} title={t("logs.views.showOnlyThis")} className="max-w-full truncate text-left hover:underline">{targetLabel(v)}</button>
                : targetLabel(v)}
            </td>
            <td className={cn(td, "text-muted-foreground")}>{kindLabel(v.target.kind)}</td>
            <td className={td}><Chip>{surfaceLabel(v.surface)}</Chip></td>
          </tr>
        ))}
      </Grid>
      {q.hasNextPage && (
        <div className="px-3 py-2">
          <button type="button" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage} className={buttonCls}>{t("logs.views.loadMore")}</button>
        </div>
      )}
    </div>
  );
}
