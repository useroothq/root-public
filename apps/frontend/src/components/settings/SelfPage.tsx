// Who we are, in Settings (GET-1174): the pages Root keeps about the workspace's company
// (Intelligence → Company) and about you (Profile → About you, private to you). Laid out like a
// record: the left pane stays put (who it is, its fields, the page's sections), the right pane is the
// file itself as the Wiki shows it (bar with History and Edit, title, body), scrolling on its own.
// Each page is a context file underneath, with its versions. Root writes and keeps it; reviewing
// or editing is optional, never required for it to be used.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { EntityAvatar } from "@/components/EntityAvatar";
import { ContextDocPage } from "@/components/knowledge/ContextDocSheet";
import { PaneSection, PropRow } from "@/components/record/RecordLayout";
import { knowledgeKey, knowledgeRequest, SELF_PAGE_FOLDER, type ContextLibraryData, type LibraryFile } from "@/lib/knowledge";
import { faviconUrl } from "@/lib/externalImages";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { t as tr, useT } from "@/i18n";

const DRAFT_MARK = "<!-- root:draft -->";
export const isNewPage = (body?: string | null) => String(body ?? "").trimStart().startsWith(DRAFT_MARK);
export const pageBody = (body: string) => body.replace(DRAFT_MARK, "").replace(/^\s*>\s*Draft[^\n]*\n+/m, "").trimStart();
export const sourceOf = (body: string) => /^\s*>\s*Draft by (?:Root|Root):\s*written from (.+?)\.(?:\s|$)/m.exec(body)?.[1] ?? null;
/** The page's first paragraph under its title: the one-line who-or-what. */
export const introOf = (body: string) => pageBody(body).replace(/^#\s+.+\n+/, "").split(/\n\s*\n|\n##/)[0]?.trim() ?? "";

const EMPTY = { company: "settings.selfPage.emptyCompany", person: "settings.selfPage.emptyPerson" } as const;
export const ago = (iso?: string | null) => {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return "";
  const m = Math.round((Date.now() - t) / 60_000);
  return m < 1 ? tr("settings.selfPage.justNow") : m < 60 ? tr("settings.selfPage.minAgo", { n: m }) : m < 1440 ? tr("settings.selfPage.hAgo", { n: Math.round(m / 60) }) : tr("settings.selfPage.dAgo", { n: Math.round(m / 1440) });
};
export const day = (d: string) => { const t = Date.parse(d); return Number.isFinite(t) ? new Date(t).toLocaleDateString(appLocale("en-US"), { month: "short", day: "numeric", year: "numeric" }) : d; };

type Me = { user?: { id?: string; name?: string | null; email?: string | null; profile_picture_url?: string | null }; workspace?: { id?: string; name?: string | null; website?: string | null } };

export function SelfPage({ which }: { which: "company" | "person" }) {
  const t = useT();
  const { session, userData } = useAuth();
  const me = (userData ?? {}) as Me;
  const ws = me.workspace?.id ?? "";
  const token = session?.access_token ?? "";
  const cache = useQueryClient();
  const key = knowledgeKey(ws);
  const lib = useQuery({ queryKey: key, enabled: !!ws && !!token, queryFn: () => knowledgeRequest<ContextLibraryData>(ws, token, "/library") });
  const file: LibraryFile | undefined = which === "company"
    ? lib.data?.files.find((f) => f.kind === "about")
    : lib.data?.files.find((f) => f.folder === SELF_PAGE_FOLDER && (f.shared_user_ids ?? []).includes(me.user?.id ?? ""));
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

  const fresh = isNewPage(file?.body);
  const all = versions.data?.versions ?? [];
  const body = file?.body ?? "";
  const readTo = [...body.matchAll(/\d{4}-\d{2}-\d{2}/g)].map((m) => m[0]).sort().pop() ?? null;
  const source = sourceOf(body) ?? (which === "company" ? t("settings.selfPage.sourceCompany") : t("settings.selfPage.sourcePerson"));
  // The company's logo and website are General's: the same tile, from the same website.
  const site = String(me.workspace?.website ?? "").trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0];
  const logo = which === "company" ? faviconUrl(site || (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(source) ? source : null)) : null;
  const name = which === "company"
    ? file?.title.replace(/^About\s+/i, "") || me.workspace?.name || t("settings.selfPage.yourCompany")
    : me.user?.name || me.user?.email || t("settings.selfPage.you");

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden bg-background lg:overflow-hidden">
      <div className="flex min-h-full min-w-0 flex-col lg:h-full lg:min-h-0 lg:flex-row">
        {/* LEFT — who it is and its fields. Stays in place while the page scrolls. */}
        <aside aria-label={t("settings.selfPage.pageDetails")} className="w-full min-w-0 flex-shrink-0 border-b border-hairline pb-3 lg:h-full lg:w-[320px] lg:overflow-y-auto lg:overscroll-contain lg:border-b-0 lg:border-r">
          <div className="px-5 pb-4 pt-6">
            {which === "company" ? (
              <span className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl bg-card text-[15px] font-medium text-muted-foreground/80 shadow-[inset_0_0_0_1px_hsl(var(--border)/0.6)]">
                {logo ? <img src={logo} alt="" className="h-7 w-7 object-contain" /> : name.charAt(0).toUpperCase()}
              </span>
            ) : (
              <EntityAvatar kind="person" name={name} email={me.user?.email} photoUrl={me.user?.profile_picture_url}
                className="h-12 w-12 rounded-full" textClassName="text-[15px] font-medium" />
            )}
            <h1 className="mt-3 break-words text-[18px] font-semibold leading-tight tracking-[-0.01em] text-foreground">{name}</h1>
            {file && introOf(body) && <p className="mt-1.5 line-clamp-4 text-[13px] leading-relaxed text-muted-foreground">{introOf(body)}</p>}
          </div>

          {file && (
            <PaneSection title={t("settings.selfPage.fields")}>
              <PropRow label={t("settings.selfPage.status")}>
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn("h-1.5 w-1.5 rounded-full", fresh ? "bg-amber-500" : "bg-emerald-500")} />
                  {fresh ? t("settings.selfPage.notReviewed") : t("settings.selfPage.reviewed")}
                </span>
              </PropRow>
              <PropRow label={t("settings.selfPage.updated")}>{ago(file.updated_at)}</PropRow>
              {all[0]?.changelog && <PropRow label={t("settings.selfPage.lastChange")}>{all[0].changelog}</PropRow>}
              <PropRow label={t("settings.selfPage.readTo")} empty={!readTo}>{readTo ? day(readTo) : null}</PropRow>
              <PropRow label={t("settings.selfPage.source")}>{source.charAt(0).toUpperCase() + source.slice(1)}</PropRow>
              <PropRow label={t("settings.selfPage.visibleTo")}>{which === "person" ? t("settings.selfPage.onlyYou") : t("settings.selfPage.everyone")}</PropRow>
              {fresh && file.can_edit && (
                <div className="px-2 pt-2">
                  <Button size="sm" variant="outline" className="w-full"
                    onClick={() => void patch({ body: pageBody(file.body), changelog: "Reviewed" }, t("settings.selfPage.markedReviewed"))}>{t("settings.selfPage.looksRight")}</Button>
                </div>
              )}
            </PaneSection>
          )}

        </aside>

        {/* RIGHT — the file, as the Wiki shows it. */}
        <section className="flex min-h-[70vh] min-w-0 flex-1 flex-col lg:h-full lg:min-h-0">
          {lib.isLoading ? <p className="px-6 pt-8 text-[13px] text-muted-foreground">{t("common.loading")}</p>
            : !file ? <p className="max-w-xl px-6 pt-8 text-[13px] leading-relaxed text-muted-foreground">{t(EMPTY[which])}</p>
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
