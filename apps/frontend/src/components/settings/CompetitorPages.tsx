// Competitors, in Settings → Intelligence (GET-1174): one page per competitor named on the calls about
// this company, written and kept current by Root. Same layout as Company and About you: the list
// and the chosen page's fields on the left, staying put; the page itself on the right, as Documents
// shows it. Each page is a context file (folder "Competitors") with its versions.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { ContextDocPage } from "@/components/knowledge/ContextDocSheet";
import { PaneItem, PaneSection, PropRow } from "@/components/record/RecordLayout";
import { COMPETITOR_FOLDER, knowledgeKey, knowledgeRequest, type ContextLibraryData } from "@/lib/knowledge";
import { cn } from "@/lib/utils";
import { ago, day, introOf, isNewPage, pageBody } from "./SelfPage";
import { useT } from "@/i18n";

const NOT_COMPETITOR_MARK = "<!-- root:not-competitor -->";

export function CompetitorPages() {
  const t = useT();
  const { session, userData } = useAuth();
  const ws = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  const token = session?.access_token ?? "";
  const cache = useQueryClient();
  const key = knowledgeKey(ws);
  const lib = useQuery({ queryKey: key, enabled: !!ws && !!token, queryFn: () => knowledgeRequest<ContextLibraryData>(ws, token, "/library") });
  // A page Root later found to be no competitor stays (with its versions) but is not listed.
  const pages = (lib.data?.files ?? []).filter((f) => f.folder === COMPETITOR_FOLDER && !String(f.body ?? "").trimStart().startsWith(NOT_COMPETITOR_MARK))
    .sort((a, b) => a.title.localeCompare(b.title));
  const [picked, setPicked] = useState<string | null>(null);
  const file = pages.find((f) => f.id === picked) ?? pages[0];
  const versions = useQuery({ queryKey: ["self-page-versions", ws, file?.id, file?.updated_at], enabled: !!file,
    queryFn: () => knowledgeRequest<{ versions: { id: string; author_kind: string; changelog: string | null; created_at: string }[] }>(ws, token, `/files/${file!.id}/versions`) });

  const patch = async (body: Record<string, unknown>, done: string) => {
    if (!file) return false;
    try {
      await knowledgeRequest(ws, token, `/files/${file.id}`, { method: "PATCH", body: JSON.stringify(body) });
      await cache.invalidateQueries({ queryKey: key });
      toast(done);
      return true;
    } catch (e) { toast.error((e as Error).message || t("settings.selfPage.couldNotSave")); return false; }
  };

  const body = file?.body ?? "";
  const dates = [...new Set([...body.matchAll(/\d{4}-\d{2}-\d{2}/g)].map((m) => m[0]))].sort();
  const fresh = isNewPage(body);
  const all = versions.data?.versions ?? [];

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-background lg:overflow-hidden">
      <div className="flex min-h-full min-w-0 flex-col lg:h-full lg:min-h-0 lg:flex-row">
        <aside aria-label={t("settings.competitors.title")} className="w-full min-w-0 flex-shrink-0 border-b border-hairline pb-3 lg:h-full lg:w-[320px] lg:overflow-y-auto lg:overscroll-contain lg:border-b-0 lg:border-r">
          <div className="px-5 pb-3 pt-6">
            <h1 className="text-[18px] font-semibold leading-tight tracking-[-0.01em] text-foreground">{t("settings.competitors.title")}</h1>
          </div>
          <PaneSection>
            {pages.map((f) => (
              <PaneItem key={f.id} onClick={() => setPicked(f.id)} className={cn(f.id === file?.id && "bg-hover")}>
                <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-medium text-muted-foreground">{f.title.charAt(0).toUpperCase()}</span>
                <span className="min-w-0 flex-1 truncate text-foreground">{f.title}</span>
                {isNewPage(f.body) && <span title={t("settings.selfPage.notReviewed")} className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-amber-500" />}
              </PaneItem>
            ))}
          </PaneSection>

          {file && (
            <>
              {introOf(body) && <p className="px-5 pb-2 text-[13px] leading-relaxed text-muted-foreground">{introOf(body)}</p>}
              <PaneSection title={t("settings.selfPage.fields")}>
                <PropRow label={t("settings.selfPage.status")}>
                  <span className="inline-flex items-center gap-1.5">
                    <span className={cn("h-1.5 w-1.5 rounded-full", fresh ? "bg-amber-500" : "bg-emerald-500")} />
                    {fresh ? t("settings.selfPage.notReviewed") : t("settings.selfPage.reviewed")}
                  </span>
                </PropRow>
                <PropRow label={t("settings.selfPage.updated")}>{ago(file.updated_at)}</PropRow>
                {all[0]?.changelog && <PropRow label={t("settings.selfPage.lastChange")}>{all[0].changelog}</PropRow>}
                <PropRow label={t("settings.competitors.heardOn")} empty={!dates.length}>{dates.length ? t("settings.competitors.calls", { count: dates.length }) : null}</PropRow>
                <PropRow label={t("settings.competitors.lastHeard")} empty={!dates.length}>{dates.length ? day(dates[dates.length - 1]) : null}</PropRow>
                <PropRow label={t("settings.selfPage.visibleTo")}>{t("settings.selfPage.everyone")}</PropRow>
                {file.can_edit && (
                  <div className="flex gap-2 px-2 pt-2">
                    {fresh && (
                      <Button size="sm" variant="outline" className="flex-1"
                        onClick={() => void patch({ body: pageBody(file.body), changelog: "Reviewed" }, t("settings.selfPage.markedReviewed"))}>{t("settings.selfPage.looksRight")}</Button>
                    )}
                    <Button size="sm" variant="ghost" className="flex-1 text-muted-foreground"
                      onClick={() => void patch({ body: `${NOT_COMPETITOR_MARK}\n> Not a competitor: set by you\n\n${pageBody(file.body)}`, changelog: "Not a competitor" }, t("settings.competitors.removed"))
                        .then((ok) => { if (ok) setPicked(null); })}>{t("settings.competitors.notCompetitor")}</Button>
                  </div>
                )}
              </PaneSection>
            </>
          )}
        </aside>

        <section className="flex min-h-[70vh] min-w-0 flex-1 flex-col lg:h-full lg:min-h-0">
          {lib.isLoading ? <p className="px-6 pt-8 text-[13px] text-muted-foreground">{t("common.loading")}</p>
            : !file ? <p className="max-w-xl px-6 pt-8 text-[13px] leading-relaxed text-muted-foreground">{t("settings.competitors.empty")}</p>
            : (
              <ContextDocPage
                doc={{ id: file.id, title: file.title, body: pageBody(file.body), kind: file.kind, updatedAt: file.updated_at }}
                canEdit={file.can_edit}
                onSave={({ title, body: next }) => patch({ title, body: next, changelog: "Edited" }, t("settings.selfPage.saved"))}
                history={
                  <ol className="space-y-2 text-[13px]">
                    {all.slice(0, 30).map((v) => (
                      <li key={v.id} className="flex items-center gap-3">
                        <span className="w-[110px] shrink-0 tabular-nums text-muted-foreground/80">{day(v.created_at.slice(0, 10))}</span>
                        <span className="w-20 shrink-0 text-muted-foreground">{v.author_kind === "root" ? "Root" : t("settings.selfPage.authorYou")}</span>
                        <span className="truncate text-foreground">{v.changelog ?? t("settings.selfPage.changed")}</span>
                      </li>
                    ))}
                  </ol>
                } />
            )}
        </section>
      </div>
    </div>
  );
}
