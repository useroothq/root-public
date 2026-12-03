// /brain — the GTM Brain (GET-1400; markdown files since GET-1410; the layout and overview of GET-1416):
// what the company knows about its market, buyers and message, as markdown files that link to each
// other. Swan's brain is the reference.
//
// The Brain panel (components/brain/BrainPanel.tsx) sits next to the main rail: Overview, Changelog, then the top
// files (COMPANY.md, VALUE-PROP.md, HOW-WE-SELL.md, VOICE.md, MARKET.md) and the four folders. The
// middle shows:
//   Overview  just the brain graph, full bleed under the top bar like Pancake's Brain graph (GET-1427):
//             recency rings, a small floating search, zoom stacked bottom right, and a "3 suggested
//             updates" pill that opens them in a drawer (?updates=1) when there are any. Setup, Check
//             for updates, Tidy up (GET-1429) and Sync with GitHub / Open in GitHub (GET-1441) sit in
//             the "…" menu in the top bar.
//   Changelog /brain/changelog (GET-1423; the Inbox table since GET-1436): every change to the brain, live, newest first, grouped by
//             day; a row opens its file at that version, the diff open in Versions. The table fills
//             the area and scrolls inside; the live dot sits by the breadcrumb (GET-1427).
// Addresses are clean, like Swan's (GET-1425): /brain/VALUE-PROP.md, /brain/personas/gtm-engineer.md,
// /brain/personas; the old ?file= / ?folder= links move there. A file that is only a suggested update
// so far opens on that suggestion (Accept / Dismiss); a file that cannot be read says so.
//   a folder  its files; a search, its results;
//   a file    a clean, editable document (rich text over the markdown, front matter hidden) that
//             autosaves: an admin's edit is a version, anyone else's a suggested update. The top bar
//             reads GTM Brain > Folder > NAME.md with Share and the save state on the right; a light,
//             collapsible panel on the right holds the status, Linked from, Links to, Evidence and Versions.
// /api/brain.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Check, ChevronRight, Clock, FileText, Folder, GitCommitHorizontal, Link2, MoreHorizontal, PanelLeftOpen, PanelRightClose, PanelRightOpen, RotateCcw, Search, User, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { BrainPanel, FileName } from "@/components/brain/BrainPanel";
import { BrainMap } from "@/components/brain/BrainMap";
import { RelationshipsMap } from "@/components/brain/RelationshipsMap";
import { BrainChangelog } from "@/components/brain/BrainChangelog";
import { MarkdownEditor } from "@/components/brain/MarkdownEditor";
import { DiffLines, ProposalCard } from "@/components/brain/DiffView";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { Grid, td } from "@/components/logdrawer/table";
import { useOwnTopBarActions, useTopBarActionsSlot, useTopBarCrumbs } from "@/components/shell/topBar";
import { useAuth } from "@/contexts/AuthContext";
import { time, when } from "@/lib/format";
import { cn } from "@/lib/utils";
import { graphFooter, type BrainNode } from "@/lib/brainGraph";
import { brainRepoLink, workspaceRepoKey, type WorkspaceRepo, type WorkspaceRepoState } from "@/lib/workspaceRepo";
import { joinFrontMatter, splitFrontMatter } from "@/lib/markdownDoc";
import {
  BRAIN_CHANGELOG, canArchivePath, brainFileHref, brainLinkTarget, brainUpdatesLine, brainFolderHref, brainVersionHref, byDay, cleanBrainHref, changeStat, changeWhat, changeWhere, changeWho, evidenceChips, folderOfPath, linkedTo, proposalsFor, splitDraft, versionDiff, viewOf,
  type BrainFile, type BrainFileRow, type BrainFolder, type BrainLogEntry, type BrainOverview, type BrainProposal,
} from "@/lib/brain";

const h1 = "text-[18px] font-semibold tracking-[-0.01em] text-foreground";
const h2 = "mb-2 text-[12px] font-medium text-muted-foreground";
const card = "rounded-lg border border-border/70 bg-card";
const PANEL_KEY = "root.brain.panel";
const SIDE_KEY = "root.brain.side";
const stored = (k: string, dflt: string) => { try { return localStorage.getItem(k) ?? dflt; } catch { return dflt; } };
const store = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } };

export default function BrainPage() {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [panel, setPanel] = useState(() => stored(PANEL_KEY, "open") !== "closed");
  const showPanel = (open: boolean) => { setPanel(open); store(PANEL_KEY, open ? "open" : "closed"); };

  // Live: the overview (the panel, the suggested updates) is read again every 15 seconds while the page is open.
  const overview = useQuery({ queryKey: ["brain", ws], enabled: !!ws, refetchInterval: 15_000, queryFn: () => call<BrainOverview>("/api/brain") });
  // The workspace's GitHub repo (GET-1441), for the "…" menu: Open in GitHub, or Sync with GitHub.
  const repo = useQuery({ queryKey: workspaceRepoKey(ws), enabled: !!ws, staleTime: 60_000,
    queryFn: () => call<WorkspaceRepoState>("/api/context/repo").catch(() => ({ repo: null, can_manage: false })) });
  const folders = overview.data?.folders ?? [];
  const view = viewOf(params, folders, pathname);
  const rights = overview.data?.rights ?? { read: true, propose: false, decide: false, write: false };
  const go = (next: { folder?: string; q?: string } = {}) => {
    if (next.folder) navigate(brainFolderHref(next.folder));
    else if (next.q) navigate(`/brain?q=${encodeURIComponent(next.q)}`);
    else navigate("/brain");
  };
  const openFile = (path: string) => navigate(brainFileHref(path));

  // An old address (?file=, ?folder=) moves to the clean one (GET-1425).
  const legacy = cleanBrainHref(params, pathname);
  useEffect(() => { if (legacy) navigate(legacy, { replace: true }); }, [legacy, navigate]);

  // An old link to a competitor page or another brain file (GET-1409) arrives as ?id=<file id>.
  const idParam = params.get("id");
  useEffect(() => {
    if (!idParam || !ws) return;
    call<{ file: BrainFile }>(`/api/brain/file?id=${encodeURIComponent(idParam)}`).then((r) => navigate(brainFileHref(r.file.path), { replace: true }), () => navigate("/brain", { replace: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idParam, ws]);

  const folderKey = view.kind === "folder" ? view.key : view.kind === "file" ? folderOfPath(view.path) : null;
  const folder = folderKey ? folders.find((f) => f.key === folderKey) : null;
  const ownActions = useOwnTopBarActions();
  const [tabsSlot, setTabsSlot] = useState<HTMLElement | null>(null);
  useTopBarCrumbs([
    { label: "Brain", href: "/brain" },
    ...(folder ? [{ label: folder.label, href: brainFolderHref(folder.key) }] : []),
    ...(view.kind === "file" ? [{ label: <FileName f={{ path: view.path }} /> }] : []),
    ...(view.kind === "changelog" ? [{ label: <>Changelog{liveDot}</> }] : []),
  ]);

  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey: ["brain", ws] }),
    cache.invalidateQueries({ queryKey: ["brain-file", ws] }),
    cache.invalidateQueries({ queryKey: ["brain-changelog", ws] }),
  ]);
  const decide = async (p: BrainProposal, decision: "accept" | "dismiss") => {
    try {
      await call(`/api/brain/proposals/${p.id}/${decision}`, { method: "POST", body: "{}" });
      toast(decision === "accept" ? "Accepted" : "Dismissed");
      await refresh();
    } catch { toast.error("Couldn't save"); }
  };
  const [learning, setLearning] = useState(false);
  const learn = async () => {
    setLearning(true);
    try {
      const r = await call<{ proposed: number }>("/api/brain/learn", { method: "POST", body: "{}" });
      toast(r.proposed ? `${r.proposed} new suggested update${r.proposed === 1 ? "" : "s"}` : "Nothing new");
      await refresh();
    } catch { toast.error("Couldn't check"); }
    setLearning(false);
  };
  // Tidy up (GET-1429): files that are the same thing in other words, suggested as merges to accept.
  const [tidying, setTidying] = useState(false);
  const tidy = async () => {
    setTidying(true);
    try {
      const r = await call<{ suggested: number }>("/api/brain/tidy", { method: "POST", body: "{}" });
      toast(r.suggested ? `${r.suggested} suggested merge${r.suggested === 1 ? "" : "s"}` : "Nothing to merge");
      await refresh();
      if (r.suggested) navigate("/brain?updates=1");
    } catch { toast.error("Couldn't tidy up"); }
    setTidying(false);
  };

  return (
    <div className="flex h-full overflow-hidden bg-background">
      {panel && (
        <BrainPanel files={overview.data?.files ?? []} folders={folders} proposed={overview.data?.proposed ?? 0} view={view}
          onOverview={() => go({})} onChangelog={() => navigate(BRAIN_CHANGELOG)} onFolder={(key) => go({ folder: key })} onFile={openFile}
          onSearch={(q) => go(q.trim().length > 1 ? { q: q.trim() } : {})} onCollapse={() => showPanel(false)} />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* No app top bar here (GET-1630): one borderless row, level with the panel's "Brain" header,
            holds the page's own actions (the ⋯ menu, a file's Share) and, on the graph, Files / Relationships. */}
        <div className="flex h-12 flex-shrink-0 items-center gap-1 px-3">
          {!panel && (
            <button type="button" onClick={() => showPanel(true)} aria-label="Open the Brain panel"
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-foreground transition-colors hover:bg-hover">
              <PanelLeftOpen className="size-4 text-muted-foreground" />Brain
            </button>
          )}
          <span className="flex-1" />
          <span ref={ownActions} className="contents" />
          <span ref={setTabsSlot} className="contents" />
        </div>
        <main className="min-h-0 flex-1 overflow-hidden">
          {overview.isLoading ? <p className="px-8 py-8 text-[13px] text-muted-foreground">Loading…</p>
            : overview.error || !overview.data ? <p className="px-8 py-8 text-[13px] text-muted-foreground">Could not load the brain.</p>
            : view.kind === "changelog" ? <BrainChangelog folders={folders} proposals={overview.data.proposals} canDecide={rights.decide} canWrite={rights.write} onDecide={decide} onOpen={openFile} />
            : view.kind === "file" ? <FileView key={view.path} path={view.path} version={params.get("version")} canWrite={rights.write} canPropose={rights.propose} canDecide={rights.decide} onDecide={decide} onOpen={openFile} onSaved={() => cache.invalidateQueries({ queryKey: ["brain", ws] })} />
            : view.kind === "folder" && folder ? <FolderView key={folder.key} label={folder.label} files={folder.files} onOpen={openFile} proposals={proposalsFor(overview.data.proposals, { folder: folder.key })} canDecide={rights.decide} onDecide={decide} />
            : view.kind === "search" ? <SearchView q={view.q} onOpen={openFile} />
            : <Overview tabsSlot={tabsSlot} data={overview.data} canDecide={rights.decide} onDecide={decide} onOpen={openFile} onFolder={(key) => go({ folder: key })} />}
        </main>
        {overview.data && (view.kind === "overview" || view.kind === "changelog") && <BrainMenu repo={repo.data?.repo ?? null} canPropose={rights.propose} learning={learning} onLearn={learn} tidying={tidying} onTidy={tidy} />}
      </div>
    </div>
  );
}

function Scroll({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return <div className="h-full overflow-y-auto"><div className={cn("mx-auto px-6 py-7 md:px-8", wide ? "max-w-[1120px]" : "max-w-[860px]")}>{children}</div></div>;
}

type Decide = (p: BrainProposal, d: "accept" | "dismiss") => Promise<void>;

function Overview({ tabsSlot, data, canDecide, onDecide, onOpen, onFolder }: {
  tabsSlot: HTMLElement | null; data: BrainOverview; canDecide: boolean; onDecide: Decide; onOpen: (path: string) => void; onFolder: (key: string) => void;
}) {
  const { userData } = useAuth();
  const [params, setParams] = useSearchParams();
  const wsInfo = (userData as { workspace?: { name?: string } } | null)?.workspace;
  const company = wsInfo?.name || "Your company";
  // The middle of the graph is a plain dot with the company's name under it, not its logo (GET-1504).
  const proposals = proposalsFor(data.proposals);
  const files = (data.files ?? []).filter((f) => f.id).length + data.folders.reduce((n, f) => n + f.count, 0);
  const [q, setQ] = useState("");
  // The suggested updates open in a drawer over the graph; ?updates=1 keeps it linkable and Back closes it.
  const drawer = params.get("updates") === "1" && proposals.length > 0;
  const showDrawer = (open: boolean) => setParams((p) => { const n = new URLSearchParams(p); if (open) n.set("updates", "1"); else n.delete("updates"); return n; });
  const pick = (n: BrainNode) => {
    if (n.path) onOpen(n.path);
    else if (n.folder) onFolder(n.folder);
  };
  const floating = "rounded-lg border border-border/70 bg-background/90 shadow-[0_1px_2px_rgba(0,0,0,0.05)] backdrop-blur-sm";
  // Top right (GET-1583): Files, the brain's own map, or Relationships, the accounts and people and what
  // connects them. ?map=relationships keeps it linkable; it replaced the floating Graph panel.
  const map = params.get("map") === "relationships" ? "relationships" : "files";
  const setMap = (m: "files" | "relationships") => setParams((p) => { const n = new URLSearchParams(p); if (m === "relationships") n.set("map", m); else n.delete("map"); n.delete("updates"); return n; });
  // In the page's own header row, right of the ⋯ menu (GET-1630), not floating over the graph.
  const tabs = tabsSlot && createPortal(
    <div role="tablist" aria-label="Brain view" className="ml-1 inline-flex h-8 items-center gap-0.5 rounded-lg border border-border/70 p-0.5 text-[12.5px]">
      {(["files", "relationships"] as const).map((m) => (
        <button key={m} type="button" role="tab" aria-selected={map === m} onClick={() => setMap(m)}
          className={cn("h-full rounded-md px-2.5 transition-colors", map === m ? "bg-hover font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
          {m === "files" ? "Files" : "Relationships"}
        </button>
      ))}
    </div>, tabsSlot);
  if (map === "relationships") return <>{tabs}<RelationshipsMap /></>;

  if (files === 0 && !proposals.length) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <div className="flex items-center gap-3 text-[13px]">
          <p className="text-muted-foreground">Your brain is empty.</p>
          <Button size="sm" asChild><Link to="/brain/setup">Set up</Link></Button>
        </div>
      </div>
    );
  }
  return (
    // Pancake's Brain graph: the graph is the page, edge to edge under the top bar; search, the
    // suggested updates and the zoom float over it.
    <section aria-label="Brain graph" className="relative h-full w-full overflow-hidden">
      <BrainMap view="files" overview={data} company={company} query={q} controlsAt="right" onPick={pick} />
      <p className="pointer-events-none absolute bottom-4 left-4 hidden text-[11.5px] text-muted-foreground/80 md:block">{graphFooter("files")}</p>
      <label className={cn(floating, "absolute left-4 top-4 flex h-8 w-[220px] items-center gap-2 px-2 text-[13px] focus-within:border-foreground/30")}>
        <Search className="size-3.5 flex-shrink-0 text-muted-foreground" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the brain" aria-label="Search the brain"
          className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70" />
      </label>
      {tabs}
      {proposals.length > 0 && !drawer && (
        <button type="button" onClick={() => showDrawer(true)}
          className={cn(floating, "absolute right-4 top-4 inline-flex h-8 items-center gap-2 rounded-full px-3 text-[12.5px] text-foreground transition-colors hover:bg-hover")}>
          <span aria-hidden className="size-1.5 rounded-full bg-amber-500" />
          {brainUpdatesLine(proposals.length)}
        </button>
      )}
      {drawer && (
        <aside aria-label="Suggested updates" className="absolute bottom-3 right-3 top-3 flex w-[min(440px,calc(100%-24px))] flex-col overflow-hidden rounded-xl border border-border/70 bg-card shadow-[0_16px_40px_-20px_rgba(20,20,18,0.3)]">
          <div className="flex h-11 flex-shrink-0 items-center gap-2 border-b border-border/60 pl-4 pr-2">
            <span className="flex-1 text-[13px] font-medium text-foreground">Suggested updates</span>
            <span className="text-[12px] tabular-nums text-muted-foreground">{proposals.length}</span>
            <button type="button" onClick={() => showDrawer(false)} aria-label="Close" className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"><X className="size-4" /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <div className="flex flex-col gap-3">{proposals.map((p) => <ProposalCard key={p.id} p={p} compact canDecide={canDecide} onDecide={onDecide} onOpen={onOpen} />)}</div>
          </div>
        </aside>
      )}
    </section>
  );
}

/** The live dot next to the Changelog crumb. */
const liveDot = (
  <span aria-label="Live" title="Live" className="relative ml-1.5 inline-flex size-1.5 align-middle">
    <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500/60 motion-reduce:animate-none" />
    <span className="relative inline-flex size-1.5 rounded-full bg-emerald-500" />
  </span>
);

/** The brain's own menu in the top bar (GET-1427): Setup and Check for updates, out of the page. */
function BrainMenu({ repo, canPropose, learning, onLearn, tidying, onTidy }: { repo: WorkspaceRepo | null; canPropose: boolean; learning: boolean; onLearn: () => void; tidying: boolean; onTidy: () => void }) {
  const actions = useTopBarActionsSlot();
  const navigate = useNavigate();
  const gh = brainRepoLink(repo);
  if (!actions) return null;
  return createPortal(
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="Brain menu" title="More"
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
          <MoreHorizontal className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[180px]">
        {canPropose && <DropdownMenuItem disabled={learning} onSelect={onLearn}>{learning ? "Checking…" : "Check for updates"}</DropdownMenuItem>}
        {canPropose && <DropdownMenuItem disabled={tidying} onSelect={onTidy}>{tidying ? "Tidying…" : "Tidy up"}</DropdownMenuItem>}
        <DropdownMenuItem onSelect={() => navigate("/brain/setup")}>Setup</DropdownMenuItem>
        {/* The repo the brain syncs with (GET-1441): open brain/ on GitHub, or go connect one. */}
        <DropdownMenuItem onSelect={() => (gh.external ? window.open(gh.href, "_blank", "noopener,noreferrer") : navigate(gh.href))}>{gh.label}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>, actions);
}

function FolderView({ label, files, proposals, canDecide, onDecide, onOpen }: {
  label: string; files: BrainFileRow[]; proposals: BrainProposal[]; canDecide: boolean; onDecide: Decide; onOpen: (path: string) => void;
}) {
  return (
    <Scroll>
      <div className="flex items-baseline gap-2"><h1 className={h1}>{label}</h1><span className="text-[13px] tabular-nums text-muted-foreground">{files.length}</span></div>
      {proposals.length > 0 && (
        <section className="mt-6"><h2 className={h2}>Suggested updates</h2>
          <div className="flex flex-col gap-3">{proposals.map((p) => <ProposalCard key={p.id} p={p} compact canDecide={canDecide} onDecide={onDecide} onOpen={onOpen} />)}</div>
        </section>
      )}
      <ul className={cn(card, "mt-6 divide-y divide-border/60 overflow-hidden")}>
        {!files.length && <li className="px-5 py-4 text-[13px] text-muted-foreground">No files yet.</li>}
        {files.map((f) => (
          <li key={f.path}>
            <button type="button" onClick={() => onOpen(f.path)} className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-hover/60">
              <span className="min-w-0 flex-1 truncate text-[13.5px] text-foreground"><FileName f={f} /></span>
              <span className="hidden min-w-0 max-w-[40%] truncate text-[12.5px] text-muted-foreground sm:block">{f.title}</span>
              {f.status === "proven" && <span className="rounded border border-border/70 px-1.5 py-px text-[11px] text-muted-foreground">Proven</span>}
              {(f.proposed ?? 0) > 0 && <span aria-label="Suggested update" className="size-1.5 rounded-full bg-amber-500" />}
              <span className="flex-shrink-0 text-[12px] text-muted-foreground">{when(f.updated_at)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Scroll>
  );
}

function SearchView({ q, onOpen }: { q: string; onOpen: (path: string) => void }) {
  const { ws, call } = useApi();
  const r = useQuery({ queryKey: ["brain-search", ws, q], enabled: !!ws, queryFn: () => call<{ results: (BrainFileRow & { snippet: string | null })[] }>(`/api/brain/search?q=${encodeURIComponent(q)}`) });
  const rows = r.data?.results ?? [];
  return (
    <Scroll>
      <h1 className={h1}>Search</h1>
      <p className="mt-1 text-[13px] text-muted-foreground">{r.isLoading ? "Searching…" : `${rows.length} file${rows.length === 1 ? "" : "s"} for "${q}"`}</p>
      {rows.length > 0 && (
        <ul className={cn(card, "mt-5 divide-y divide-border/60 overflow-hidden")}>
          {rows.map((f) => (
            <li key={f.path}>
              <button type="button" onClick={() => onOpen(f.path)} className="block w-full px-5 py-3 text-left hover:bg-hover/60">
                <span className="block text-[13.5px] text-foreground">{f.title} <span className="font-mono text-[12px] text-muted-foreground">{f.path.replace(/^brain\//, "")}</span></span>
                {f.snippet && <span className="mt-0.5 block truncate text-[12.5px] text-muted-foreground">{f.snippet}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Scroll>
  );
}

type SaveState = "idle" | "saving" | "saved" | "suggested" | "error";

function FileView({ path, version = null, canWrite, canPropose, canDecide, onDecide, onOpen, onSaved }: {
  path: string; version?: string | null; canWrite: boolean; canPropose: boolean; canDecide: boolean; onDecide: Decide; onOpen: (path: string) => void; onSaved: () => Promise<unknown>;
}) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  // A file that is not there answers not_found at once: no retries, so the page never sits on "Loading…".
  const q = useQuery({ queryKey: ["brain-file", ws, path], enabled: !!ws, refetchInterval: 15_000,
    retry: (n, e) => !/not_found|invalid_path/.test(String((e as Error)?.message)) && n < 2,
    queryFn: () => call<{ file: BrainFile }>(`/api/brain/file?path=${encodeURIComponent(path)}`) });
  const [state, setState] = useState<SaveState>("idle");
  // Opened from the Changelog at a version: the details panel shows, Versions open on its diff.
  const [side, setSide] = useState(() => !!version || stored(SIDE_KEY, "open") !== "closed");
  const actions = useTopBarActionsSlot();
  const file = q.data?.file;
  // The front matter as the file stands: kept out of the editor, joined back on every save.
  const front = useRef("");
  if (file) front.current = splitFrontMatter(file.body).front;
  const lastSent = useRef<string | null>(null);

  // GET-1465: nothing in the Brain waits for a Confirm. An old draft head is hidden and dropped on the
  // first edit (was GET-1424: kept until Confirm).
  const save = async (markdown: string) => {
    if (!file) return;
    const text = joinFrontMatter(front.current, markdown);
    if (text === lastSent.current || text === file.body) return;
    lastSent.current = text;
    setState("saving");
    try {
      const r = await call<{ proposal?: unknown; file?: BrainFile }>("/api/brain/file", { method: "PUT", body: JSON.stringify({ path: file.path, text }) });
      setState(r.proposal ? "suggested" : "saved");
      if (r.file) cache.setQueryData(["brain-file", ws, path], { file: { ...r.file, proposals: r.file.proposals ?? file.proposals } });
      await onSaved();
    } catch { setState("error"); lastSent.current = null; }
  };
  const share = async () => {
    try { await navigator.clipboard.writeText(`${window.location.origin}${brainFileHref(path)}`); toast("Link copied"); } catch { toast.error("Couldn't copy the link"); }
  };
  const toggleSide = () => { setSide((s) => { store(SIDE_KEY, s ? "closed" : "open"); return !s; }); };
  // Archive, never delete (GET-1744): out of the map, search and context, versions kept, restorable.
  const archived = file?.status === "archived";
  const reload = async () => { await Promise.all([q.refetch(), onSaved(), cache.invalidateQueries({ queryKey: ["brain-changelog", ws] })]); };
  const restore = async () => {
    try { await call("/api/brain/file/restore", { method: "POST", body: JSON.stringify({ path }) }); toast("Restored"); await reload(); }
    catch { toast.error("Couldn't restore"); }
  };
  const archive = async () => {
    try {
      await call(`/api/brain/file?path=${encodeURIComponent(path)}`, { method: "DELETE" });
      toast("Archived", { action: { label: "Undo", onClick: () => { void restore(); } } });
      await reload();
    } catch { toast.error("Couldn't archive"); }
  };
  const editable = !!file && !archived && (canWrite || canPropose || file.personal);
  const stateLabel = state === "saving" ? "Saving…" : state === "suggested" ? "Sent as a suggestion" : state === "error" ? "Not saved" : editable ? "Saved" : "Read only";

  if (q.isLoading) return <p className="px-8 py-8 text-[13px] text-muted-foreground">Loading…</p>;
  if (!file) {
    const missing = /not_found|invalid_path/.test(String((q.error as Error | null)?.message ?? ""));
    return (
      <div className="flex items-center gap-3 px-8 py-8 text-[13px] text-muted-foreground">
        <span>{q.error && !missing ? "Couldn't load this file." : "This file is not in the brain."}</span>
        {q.error && !missing && <Button size="sm" variant="outline" onClick={() => q.refetch()}>Try again</Button>}
      </div>
    );
  }
  const open = file.proposals ?? [];
  // Only a suggestion so far: the new file as a document, with Accept / Dismiss.
  if (file.pending) return <PendingFile file={file} canDecide={canDecide} onDecide={onDecide} />;
  const drafted = splitDraft(splitFrontMatter(file.body).body);
  const body = drafted.text;

  return (
    <div className="flex h-full min-h-0">
      {actions && createPortal(
        <div className="flex items-center gap-1">
          <span aria-live="polite" className={cn("inline-flex items-center gap-1 px-2 text-[12px]", state === "error" ? "text-red-600" : "text-muted-foreground")}>
            {state === "saved" || (state === "idle" && editable) ? <Check className="size-3.5" /> : null}{stateLabel}
          </span>
          {canWrite && !archived && canArchivePath(file.path) && (
            <button type="button" onClick={archive} title="Take it out of the Brain. Its versions are kept and you can restore it."
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
              <Archive className="size-3.5" />Archive
            </button>
          )}
          <button type="button" onClick={share} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border/70 px-2.5 text-[12.5px] text-foreground transition-colors hover:bg-hover">
            <Link2 className="size-3.5" />Share
          </button>
          <button type="button" onClick={toggleSide} aria-label={side ? "Hide details" : "Show details"} title={side ? "Hide details" : "Show details"}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
            {side ? <PanelRightClose className="size-4" /> : <PanelRightOpen className="size-4" />}
          </button>
        </div>, actions)}
      <div className="min-w-0 flex-1 overflow-y-auto">
        {archived && (
          <div className="border-b border-hairline px-6 py-3">
            <div className="mx-auto flex max-w-[840px] items-center gap-3">
              <Archive className="size-4 flex-shrink-0 text-muted-foreground" />
              <p className="flex-1 text-[13px] text-ink-2">Archived. It is out of the map, search and context. Its versions are kept.</p>
              {canWrite && <Button size="sm" variant="outline" onClick={restore}><RotateCcw className="size-3.5" />Restore</Button>}
            </div>
          </div>
        )}
        {open.length > 0 && (
          <div className="border-b border-hairline px-6 py-4">
            <div className="mx-auto max-w-[840px]">{open.map((p) => <ProposalCard key={p.id} p={p} canDecide={canDecide} onDecide={onDecide} />)}</div>
          </div>
        )}
        <div className="mx-auto max-w-[840px] px-6 pb-24 pt-6 md:px-10">
          <MarkdownEditor key={file.id} markdown={body} editable={editable} onChange={(m) => save(m)}
            onOpenLink={(href) => {
              // A link to another brain file opens it here; a web link opens in a new tab (GET-1525).
              const to = brainLinkTarget(file.path, href);
              if (to) { onOpen(to); return true; }
              if (/^https?:\/\//i.test(href)) { window.open(href, "_blank", "noopener,noreferrer"); return true; }
              return false;
            }} />
        </div>
      </div>
      {side && <FileSide key={version ?? ""} file={file} version={version} onOpen={onOpen} onClose={toggleSide} />}
    </div>
  );
}

/** A new file that is only a suggested update yet (GET-1425): what it would say, and the decision. */
function PendingFile({ file, canDecide, onDecide }: { file: BrainFile; canDecide: boolean; onDecide: Decide }) {
  const p = (file.proposals ?? [])[0];
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[760px] px-6 pb-24 pt-6 md:px-10">
        <p className="mb-4 text-[12.5px] text-muted-foreground">Not in the brain yet. This file is a suggested update.</p>
        {p ? <ProposalCard p={p} canDecide={canDecide} onDecide={onDecide} full /> : <p className="text-[13px] text-muted-foreground">No suggestion is waiting for this file.</p>}
      </div>
    </div>
  );
}

function Fold({ title, children, open: start = true }: { title: string; children: React.ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <section className="py-2.5">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-1 text-left text-[11.5px] font-medium text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />{title}
      </button>
      {open && <div className="mt-1.5 pl-4">{children}</div>}
    </section>
  );
}

function FileSide({ file, version: start = null, onOpen, onClose }: { file: BrainFile; version?: string | null; onOpen: (path: string) => void; onClose: () => void }) {
  const chips = evidenceChips(file.evidence);
  const versions = file.versions ?? [];
  const [version, setVersion] = useState<string | null>(() => (start && versions.some((v) => v.id === start) ? start : null));
  const shown = Math.max(12, versions.findIndex((v) => v.id === version) + 1);
  const link = "block w-full truncate rounded px-1 py-0.5 text-left text-[12.5px] text-foreground/90 hover:bg-hover/60";
  const none = "text-[12px] text-muted-foreground/80";
  const sources = file.evidence.sources ?? [];
  const source = linkedTo(file);
  return (
    <aside aria-label="About this file" className="hidden w-[248px] flex-shrink-0 overflow-y-auto border-l border-hairline px-4 py-3 lg:block">
      <div className="flex items-center justify-between pb-1">
        <span className="text-[12px] font-medium text-foreground">Details</span>
        <button type="button" onClick={onClose} aria-label="Hide details" className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-hover hover:text-foreground"><PanelRightClose className="size-3.5" /></button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pb-1 pt-1">
        <span className={cn("rounded px-1.5 py-px text-[11px]", file.status === "proven" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>{file.status === "proven" ? "Proven" : "Hypothesis"}</span>
        {file.updated && <span className="text-[11.5px] text-muted-foreground">Updated {when(file.updated)}</span>}
      </div>
      {source && <p className="pb-1 text-[11.5px] text-muted-foreground">{source}</p>}
      <div className="divide-y divide-hairline">
        <Fold title="Linked from">
          {file.backlinks.length ? file.backlinks.map((b) => <button key={b.path} type="button" onClick={() => onOpen(b.path)} className={link} title={b.title}><FileName f={{ path: b.path }} /></button>)
            : <p className={none}>Nothing links here yet.</p>}
        </Fold>
        <Fold title="Links to">
          {file.links.length ? file.links.map((l) => l.exists === false
            ? <span key={l.path} className={cn(link, "cursor-default text-muted-foreground hover:bg-transparent")} title="Not written yet"><FileName f={{ path: l.path }} /></span>
            : <button key={l.path} type="button" onClick={() => onOpen(l.path)} className={link} title={l.label ?? l.path}><FileName f={{ path: l.path }} /></button>)
            : <p className={none}>No links.</p>}
        </Fold>
        <Fold title="Evidence">
          {chips.length > 0 && <div className="mb-1.5 flex flex-wrap gap-1">{chips.map((c) => <span key={c} className="rounded border border-border/60 px-1.5 py-px text-[11px] text-muted-foreground">{c}</span>)}</div>}
          {sources.slice(0, 6).map((s, i) => s.url
            ? <a key={i} href={s.url} target="_blank" rel="noreferrer" className="block truncate text-[12px] text-foreground/90 hover:underline">{s.title || s.url}</a>
            : <p key={i} className="truncate text-[12px] text-foreground/90">{s.title}</p>)}
          {!chips.length && !sources.length && <p className={none}>Nothing yet.</p>}
        </Fold>
        <Fold title={`Versions · ${versions.length || 1}`} open={!!version}>
          <ol className="flex flex-col">
            {versions.slice(0, shown).map((v, i) => (
              <li key={v.id} ref={v.id === start ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}>
                <button type="button" onClick={() => setVersion(version === v.id ? null : v.id)} aria-expanded={version === v.id}
                  className={cn("block w-full rounded px-1 py-0.5 text-left hover:bg-hover/60", version === v.id && "bg-hover/60")}>
                  <span className="block truncate text-[12px] text-foreground/90">{v.changelog || (i === versions.length - 1 ? "Added" : "Edited")}</span>
                  <span className="block text-[11px] text-muted-foreground">{when(v.created_at)}</span>
                </button>
                {version === v.id && <div className="mb-2 mt-1"><DiffLines diff={versionDiff(versions[i + 1]?.body ?? "", v.body)} max={20} /></div>}
              </li>
            ))}
          </ol>
        </Fold>
      </div>
    </aside>
  );
}
