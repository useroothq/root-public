// One page an agent or a workflow wrote, read inside Artifacts at /artifacts/pages/:id (GET-426,
// GET-1379; it was /pages/:id and old links redirect here).
//
// The same shell as a dashboard or a report artifact (GET-1382, see pages/Dashboard.tsx): the top
// bar says "Artifacts / <title>", the toolbar row carries the icon, the title, the ··· menu, copy link
// and Download, and the row under it says what the page is, who it is about and when it was updated.
// The body uses the artifact tile kit's look (lib/artifactStyles.ts): the headline sentence, stat
// tiles for a report's numbers, then each section as a card. Drawn here rather than in the sandboxed
// frame so citations link, sections stay editable, and it follows the app's light and dark theme.
import { useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { Download, FileText, Link2, Loader2, MoreHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { EntityAvatar } from "@/components/EntityAvatar";
import { fmtDay, useDoc, useDocMutations, docDate } from "@/components/docs/api";
import type { ReportBlock, ReportSection } from "@/components/ReportBlocks";
import { EditableSection } from "@/components/docs/EditableSection";
import { useDocCitations } from "@/components/docs/citations";
import { DocSources } from "@/components/docs/DocSources";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PageToolbar } from "@/components/ui/page-top-bar";
import { cn } from "@/lib/utils";
import { PAGES_LIST, isReportDoc, pageKindLabel, pagePanelHref } from "@/lib/pageLinks";
import { useTopBarCrumbs } from "@/components/shell/topBar";

/** A report lives under Artifacts > Reports (GET-1386). */
const REPORTS_LIST = "/artifacts?tab=reports";

const iconBtn = "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30";

/** The tile kit's title: the dotted marker, then the name (ownable-tile-title). */
function TileTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-3 flex items-center gap-2 text-[13px] font-normal leading-[1.3] text-foreground/90">
      <span aria-hidden className="h-[10px] w-[6px] shrink-0 opacity-70"
        style={{ background: "radial-gradient(circle, hsl(var(--muted-foreground)) 0.9px, transparent 1.2px) 0 0 / 3px 3.4px" }} />
      {children}
    </h2>
  );
}

const tile = "min-w-0 rounded-lg border border-hairline bg-card px-4 pb-4 pt-3.5";

type Metric = Extract<ReportBlock, { type: "metrics" }>["items"][number];
const TONE: Record<string, string> = { good: "text-emerald-600 dark:text-emerald-400", bad: "text-red-600 dark:text-red-400", risk: "text-amber-600 dark:text-amber-400" };
function metricValue(m: Metric): string {
  if (typeof m.value !== "number") return String(m.text ?? m.value ?? "");
  if (m.unit === "pct") return `${Math.round(m.value * 10) / 10}%`;
  if (m.unit === "usd") {
    const big = Math.abs(m.value) >= 100_000;
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: big ? "compact" : "standard", maximumFractionDigits: big ? 1 : 0 }).format(m.value);
  }
  return m.value.toLocaleString("en-US");
}

/** A report's numbers as stat tiles (ownable-stat): the name, the figure centred, a note under it. */
function StatTiles({ items }: { items: Metric[] }) {
  const shown = items.slice(0, 4);
  return (
    <div className={cn("grid grid-cols-1 gap-3 sm:grid-cols-2", shown.length >= 4 ? "lg:grid-cols-4" : shown.length === 3 ? "lg:grid-cols-3" : "")}>
      {shown.map((m, i) => (
        <section key={i} className={cn(tile, "flex flex-col")}>
          <TileTitle>{m.label}</TileTitle>
          <div className="flex min-h-[104px] flex-1 flex-col items-center justify-center text-center">
            <div className="text-[24px] font-medium leading-[1.15] tracking-[-0.015em] text-foreground tabular-nums">{metricValue(m)}</div>
            {m.note && <div className={cn("mt-1.5 text-[12.5px] text-muted-foreground", m.tone && TONE[m.tone])}>{m.note}</div>}
          </div>
        </section>
      ))}
    </div>
  );
}

/** Prose in the artifact's measure: 14px, quotes set off with their source under them. */
const proseCls = cn(
  "max-w-[76ch] text-[14px]",
  "[&_.prose]:text-[14px] [&_.prose]:leading-[1.65]",
  "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-foreground/20 [&_blockquote]:pl-4 [&_blockquote]:text-foreground/90",
  "[&_blockquote_p::before]:content-none [&_blockquote_p::after]:content-none [&_blockquote_p]:my-0",
  "[&_blockquote_em]:mt-1 [&_blockquote_em]:block [&_blockquote_em]:text-[12.5px] [&_blockquote_em]:not-italic [&_blockquote_em]:text-muted-foreground",
);

const onlyMetrics = (sec: ReportSection) => Array.isArray(sec.blocks) && sec.blocks.length > 0 && sec.blocks.every(b => b?.type === "metrics");

export default function DocPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { data: detail, isLoading, error, refetch } = useDoc(id ?? null);
  const { remove, editSection } = useDocMutations();
  const [confirm, setConfirm] = useState(false);

  const doc = detail?.document ?? null;
  // Same breadcrumb as a dashboard or report: Artifacts / <title>.
  useTopBarCrumbs(doc ? [{ label: "Artifacts", href: REPORTS_LIST }, { label: doc.title || "Page" }] : null);
  // Citations, resolved the one way every surface resolves them. The markers the writer
  // emitted become links to the call or thread the claim came from.
  const { sections, cited, indexOf } = useDocCitations(detail);

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (error || !doc) {
    return (
      <div className="p-8 text-sm">
        <p role="alert" className="mb-4 text-muted-foreground">That page is not here.</p>
        <button onClick={() => navigate(PAGES_LIST)} className="underline">Back to Artifacts</button>
      </div>
    );
  }

  // Only a report reads here (GET-1386). Any other page opens in Artifacts > Pages' side panel, so an
  // old /pages/:id link, a workflow's output card or a save_page link lands on the right view.
  if (!isReportDoc(doc)) return <Navigate to={pagePanelHref(doc.id)} replace />;

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(window.location.href); toast.success("Link copied."); }
    catch { toast.error("Clipboard unavailable."); }
  };
  // The page as a Markdown file: its title, then the text the agent reads (cite tokens dropped).
  const download = () => {
    const text = `# ${doc.title}\n\n${String(doc.body_md ?? "").replace(/\s*\[c[0-9a-z]{4}\]/g, "")}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url; a.download = `${doc.title.replace(/[^\w\- ]+/g, "").trim() || "page"}.md`;
    a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const del = async () => { await remove(doc.id); navigate(REPORTS_LIST); };

  const subject = detail?.subject ?? null;
  const updated = fmtDay(docDate(doc));
  const tiles = sections.filter(onlyMetrics).flatMap(s => (s.blocks ?? []).flatMap(b => (b.type === "metrics" ? b.items : [])));
  const cards = sections.map((sec, i) => ({ sec, i })).filter(({ sec }) => !onlyMetrics(sec));

  return (
    <div className="flex min-h-full flex-col bg-background">
      <PageToolbar className="h-12 flex-nowrap py-0">
        <FileText className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} />
        <h1 className="min-w-0 truncate text-[13.5px] font-medium text-foreground">{doc.title}</h1>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><button aria-label="More" className={cn(iconBtn, "px-1.5")}><MoreHorizontal className="size-4" /></button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-[200px]">
            <DropdownMenuItem onSelect={copyLink}><Link2 className="size-3.5" />Copy link</DropdownMenuItem>
            <DropdownMenuItem onSelect={download}><Download className="size-3.5" />Download</DropdownMenuItem>
            {detail?.can_manage !== false && <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setConfirm(true)} className="text-destructive focus:text-destructive"><Trash2 className="size-3.5" />Delete</DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="flex-1" />
        <button onClick={copyLink} aria-label="Copy link" title="Copy link" className={cn(iconBtn, "px-1.5")}><Link2 className="size-4" /></button>
        <button onClick={download} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2.5 text-[12.5px] text-foreground transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"><Download className="size-3.5" />Download</button>
      </PageToolbar>
      {/* What it is, who it is about, when: the row a dashboard keeps for its Filter. */}
      <PageToolbar className="h-11 flex-nowrap py-0">
        <span className="-ml-1 inline-flex h-7 items-center rounded-md px-2 text-[12.5px] text-muted-foreground">{pageKindLabel(doc)}</span>
        {subject && (
          <button onClick={() => navigate(subject.type === "person" ? `/contacts/${subject.id}` : `/companies/${subject.id}`)} title={`Open ${subject.name ?? "the account"}`} className={iconBtn}>
            <EntityAvatar kind={subject.type === "person" ? "person" : "company"} name={subject.name} domain={subject.domain} photoUrl={subject.photo_url}
              className="h-[16px] w-[16px] rounded-[4px]" textClassName="text-[7px] font-semibold" />
            <span className="text-foreground">{subject.name}</span>
          </button>
        )}
        <span className="flex-1" />
        {updated && <span className="text-[12.5px] text-muted-foreground">Updated {updated}</span>}
      </PageToolbar>

      <article className="flex flex-col gap-3 px-4 pb-24 pt-4">
        {doc.headline && (
          <p className="mb-1 mt-1 max-w-[90ch] text-[19px] font-medium leading-[1.35] tracking-[-0.011em] text-foreground">{doc.headline}</p>
        )}
        {tiles.length > 0 && <StatTiles items={tiles} />}
        {cards.map(({ sec, i }) => (
          <section key={i} className={tile}>
            {sec.label && <TileTitle>{sec.label}</TileTitle>}
            <div className={proseCls}>
              {/* Prose stays editable (double-click); a section built from blocks renders as it is. */}
              <EditableSection sec={sec} citeIndex={indexOf} onSave={async body => { await editSection(doc.id, i, body); await refetch(); }} />
            </div>
          </section>
        ))}
        {!sections.length && doc.body_md && (
          <section className={tile}><div className="max-w-[76ch] whitespace-pre-wrap text-[14px] leading-[1.65] text-foreground/85">{doc.body_md}</div></section>
        )}
        {cited.length > 0 && <section className={tile}><DocSources cited={cited} /></section>}
      </article>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this page?</AlertDialogTitle>
            <AlertDialogDescription>{doc.title}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={del}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
