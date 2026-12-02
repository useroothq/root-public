// The GTM Brain's own sidebar (GET-1410, GET-1416): a second panel next to the main rail while you are
// in /brain, like Swan's Brain panel, in Root's kit. Search and collapse on top, Overview and
// Changelog (GET-1423: every change to the brain, its own page), then
// Files: the top files listed directly (COMPANY.md, VALUE-PROP.md, HOW-WE-SELL.md, VOICE.md, MARKET.md)
// and the four folders (ICP, Personas, Competitors, Objections), each collapsible with its files. A dot
// where a suggested update waits. Files are named by their file name, ".md" muted, everywhere.
// BRAIN.md and each member's own instructions are not shown here (Bennet, 2026-11-18).
import { useState } from "react";
import { Brain, ChevronRight, FileText, Folder, FolderOpen, History, LayoutGrid, PanelLeftClose, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { fileName, filterFiles, filterTree, readFolded, shownFiles, shownFolders, toggleFold, writeFolded, type BrainFileRow, type BrainFolder, type BrainView } from "@/lib/brain";

const row = "flex w-full items-center gap-2 rounded-md px-2 py-[5px] text-left text-[13px] transition-colors";
const dot = <span aria-label="Suggested update" className="size-1.5 flex-shrink-0 rounded-full bg-amber-500" />;

/** A file's name, ".md" muted. */
export function FileName({ f, className }: { f: { name?: string; path: string }; className?: string }) {
  const n = fileName(f);
  return <span className={cn("truncate", className)}>{n.stem}<span className="text-muted-foreground/60">{n.ext}</span></span>;
}

export function BrainPanel({ files, folders, proposed, view, onOverview, onChangelog, onFolder, onFile, onSearch, onCollapse }: {
  files: BrainFileRow[]; folders: BrainFolder[]; proposed: number; view: BrainView;
  onOverview: () => void; onChangelog: () => void; onFolder: (key: string) => void; onFile: (path: string) => void; onSearch: (q: string) => void; onCollapse: () => void;
}) {
  const [folded, setFolded] = useState<string[]>(() => readFolded());
  const [q, setQ] = useState(view.kind === "search" ? view.q : "");
  const fold = (key: string) => setFolded((f) => { const next = toggleFold(f, key); writeFolded(next); return next; });
  const tree = filterTree(shownFolders(folders), q);
  const top = filterFiles(shownFiles(files), q);
  const openPath = view.kind === "file" ? view.path : null;
  const fileRow = (x: BrainFileRow, nested = false) => (
    <li key={x.path}>
      <button type="button" onClick={() => onFile(x.path)} aria-current={openPath === x.path ? "page" : undefined} title={x.title}
        className={cn(row, nested && "py-[4px]", openPath === x.path ? "bg-hover text-foreground" : "text-ink-2 hover:bg-hover/60")}>
        <FileText className="size-3.5 flex-shrink-0 text-muted-foreground/80" />
        <FileName f={x} className="flex-1" />
        {(x.proposed ?? 0) > 0 && dot}
      </button>
    </li>
  );
  return (
    <aside aria-label="Brain" className="flex h-full w-[248px] flex-shrink-0 flex-col border-r border-hairline bg-rail">
      <div className="flex h-12 items-center gap-1 px-3">
        <span className="flex flex-1 items-center gap-2 px-1 text-[13px] font-medium text-foreground">
          <Brain className="size-4 text-muted-foreground" strokeWidth={1.6} aria-hidden />Brain
        </span>
        <button type="button" onClick={onCollapse} aria-label="Collapse the Brain panel"
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
          <PanelLeftClose className="size-4" />
        </button>
      </div>
      <form className="px-3 pb-2" onSubmit={(e) => { e.preventDefault(); onSearch(q); }}>
        <label className="flex h-8 items-center gap-2 rounded-md border border-border/70 bg-background px-2 text-[13px] focus-within:border-foreground/30">
          <Search className="size-3.5 flex-shrink-0 text-muted-foreground" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search the brain"
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70" />
        </label>
      </form>
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        <button type="button" onClick={onOverview} aria-current={view.kind === "overview" ? "page" : undefined}
          className={cn(row, view.kind === "overview" ? "bg-hover text-foreground" : "text-ink-2 hover:bg-hover/60")}>
          <LayoutGrid className="size-3.5 flex-shrink-0 text-muted-foreground" />
          <span className="flex-1 truncate">Overview</span>
          {proposed > 0 && <span className="text-[12px] tabular-nums text-muted-foreground">{proposed}</span>}
        </button>
        <button type="button" onClick={onChangelog} aria-current={view.kind === "changelog" ? "page" : undefined}
          className={cn(row, view.kind === "changelog" ? "bg-hover text-foreground" : "text-ink-2 hover:bg-hover/60")}>
          <History className="size-3.5 flex-shrink-0 text-muted-foreground" />
          <span className="flex-1 truncate">Changelog</span>
        </button>
        <p className="px-2 pb-1 pt-4 text-[11.5px] font-medium text-muted-foreground">Files</p>
        <ul className="flex flex-col gap-px">
          {top.map((x) => fileRow(x))}
          {tree.map((f) => {
            const open = !folded.includes(f.key) || !!q.trim();
            const active = view.kind === "folder" && view.key === f.key;
            const Icon = open ? FolderOpen : Folder;
            return (
              <li key={f.key}>
                <div className={cn("group flex items-center rounded-md", active ? "bg-hover" : "hover:bg-hover/60")}>
                  <button type="button" onClick={() => fold(f.key)} aria-label={open ? `Fold ${f.label}` : `Open ${f.label}`} aria-expanded={open}
                    className="inline-flex size-6 flex-shrink-0 items-center justify-center text-muted-foreground">
                    <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
                  </button>
                  <button type="button" onClick={() => onFolder(f.key)} className={cn(row, "px-1 hover:bg-transparent", active ? "text-foreground" : "text-ink-2")}>
                    <Icon className="size-3.5 flex-shrink-0 text-muted-foreground" />
                    <span className="flex-1 truncate">{f.label}</span>
                    {f.proposed > 0 && dot}
                    <span className="text-[12px] tabular-nums text-muted-foreground">{f.count}</span>
                  </button>
                </div>
                {open && f.files.length > 0 && (
                  <ul className="ml-[22px] flex flex-col gap-px border-l border-hairline pl-1.5">
                    {f.files.map((x) => fileRow(x, true))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>
    </aside>
  );
}
