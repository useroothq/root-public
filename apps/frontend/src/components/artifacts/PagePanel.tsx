// Artifacts > Pages (GET-1386): a page opens like a skill, in the same side panel (inbox/SidePanel, the
// one Skills uses) over the list: the page as a plain document (Markdown, its sources at the end), expand
// to full width, Edit (the whole page as Markdown, saved as a new version) and Remove. A report is not a
// page: it opens in the report view (pages/DocPage.tsx).
import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Prose } from "@/components/AgentMarkdown";
import { PanelSection, SidePanel } from "@/components/inbox/SidePanel";
import { fmtDay, docDate, useDoc, useDocMutations } from "@/components/docs/api";
import { useDocCitations } from "@/components/docs/citations";
import { DocSources } from "@/components/docs/DocSources";
import { fieldCls } from "@/components/settings/SettingsKit";
import { isReportDoc, pageHref, pageKindLabel } from "@/lib/pageLinks";
import { cn } from "@/lib/utils";

/** The page as one Markdown text: its sections, each a ## heading, as an edit starts from. Pure. */
export const pageMarkdown = (sections: { label?: string | null; body?: string | null }[]) =>
  sections.map(s => [s.label ? `## ${s.label}` : "", String(s.body ?? "").trim()].filter(Boolean).join("\n\n")).filter(Boolean).join("\n\n");

/** `readOnly`: the reader only, no Edit or Remove (an old Pages link, GET-1416). */
export function PagePanel({ id, onClose, readOnly = false }: { id: string; onClose: () => void; readOnly?: boolean }) {
  const { data: detail, isLoading, error, refetch } = useDoc(id);
  const { remove, revise } = useDocMutations();
  const { sections, cited, indexOf } = useDocCitations(detail);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft(null); }, [id]);
  const doc = detail?.document ?? null;

  if (isLoading) return <SidePanel icon={FileText} title="Page" onClose={onClose}><div className="flex justify-center p-8"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div></SidePanel>;
  if (error || !doc) return <SidePanel icon={FileText} title="Page" onClose={onClose}><p role="alert" className="p-6 text-[13px] text-muted-foreground">That page is not here.</p></SidePanel>;
  // A report keeps its own view (stat tiles, charts), under Reports.
  if (isReportDoc(doc)) return <Navigate to={pageHref(doc.id)} replace />;

  const canManage = !readOnly && detail?.can_manage !== false;
  async function save(text: string) {
    setBusy(true);
    try { await revise(doc!.id, text); await refetch(); setDraft(null); toast.success("Saved. Agents read the new version from now on."); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }
  async function drop() {
    if (!window.confirm(`Remove "${doc!.title}"?`)) return;
    setBusy(true);
    try { await remove(doc!.id); toast.success(`Removed "${doc!.title}".`); onClose(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }

  if (draft !== null) {
    return <SidePanel icon={FileText} title={`Edit ${doc.title}`} onClose={() => setDraft(null)}
      footer={<>
        <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
        <Button size="sm" disabled={busy || !draft.trim()} onClick={() => void save(draft)}>Save</Button>
      </>}>
      <div className="px-4 py-4">
        <textarea aria-label="Page" className={`${fieldCls} min-h-[520px] !w-full !max-w-none py-2 font-mono text-[12.5px] leading-relaxed`} value={draft} onChange={e => setDraft(e.target.value)} autoFocus />
      </div>
    </SidePanel>;
  }

  const updated = fmtDay(docDate(doc));
  return <SidePanel key={doc.id} icon={FileText} title={doc.title} onClose={onClose}
    footer={canManage ? <>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void drop()}>Remove</Button>
      <Button size="sm" disabled={busy} onClick={() => setDraft(pageMarkdown(sections))}>Edit</Button>
    </> : undefined}>
    <div className="px-4 pb-1 pt-3 text-[12px] text-muted-foreground">{[pageKindLabel(doc), updated ? `Updated ${updated}` : null, doc.version > 1 ? `Version ${doc.version}` : null].filter(Boolean).join(" · ")}</div>
    <article className={cn("px-4 pb-6 pt-2 text-[14px]",
      // Quotes as the report view sets them: no added quote marks, the source under the quote.
      "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-foreground/20 [&_blockquote]:pl-4",
      "[&_blockquote_p::before]:content-none [&_blockquote_p::after]:content-none [&_blockquote_p]:my-0",
      "[&_blockquote_em]:mt-1 [&_blockquote_em]:block [&_blockquote_em]:text-[12.5px] [&_blockquote_em]:not-italic [&_blockquote_em]:text-muted-foreground")}>
      {doc.headline && <p className="mb-3 text-[15px] font-medium leading-snug text-foreground">{doc.headline}</p>}
      {sections.map((sec, i) => <section key={i} className="mb-4">
        {sec.label && <h2 className="mb-1.5 text-[14px] font-semibold text-foreground">{sec.label}</h2>}
        <Prose text={String(sec.body ?? "")} citeIndex={indexOf} doc />
      </section>)}
      {!sections.length && doc.body_md && <Prose text={doc.body_md} doc />}
    </article>
    {cited.length > 0 && <PanelSection title="Sources"><DocSources cited={cited} /></PanelSection>}
  </SidePanel>;
}
