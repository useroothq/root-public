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
import { Archive, Check, ChevronRight, Clock, FileText, Folder, GitCommitHorizontal, Globe, Link2, MoreHorizontal, PanelLeftOpen, PanelRightClose, PanelRightOpen, RotateCcw, Search, User, Users, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { BrainPanel, FileName } from "@/components/brain/BrainPanel";
import { BrainMap } from "@/components/brain/BrainMap";
import { RelationshipsMap } from "@/components/brain/RelationshipsMap";
import { BrainChangelog } from "@/components/brain/BrainChangelog";
import { BrainSkillsView } from "@/components/brain/BrainSkillsView";
import { MarkdownEditor } from "@/components/brain/MarkdownEditor";
import { DiffLines, ProposalCard } from "@/components/brain/DiffView";
import { useApi } from "@/lib/useApi";
import { Grid, td } from "@/components/logdrawer/table";
import { useOwnTopBarActions, useTopBarActionsSlot, useTopBarCrumbs } from "@/components/shell/topBar";
import { useAuth } from "@/contexts/AuthContext";
import { time, when } from "@/lib/format";
import { cn } from "@/lib/utils";
import { graphFooter, type BrainNode } from "@/lib/brainGraph";
import { brainRepoLink, workspaceRepoKey, type WorkspaceRepo, type WorkspaceRepoState } from "@/lib/workspaceRepo";
import { joinFrontMatter, splitFrontMatter } from "@/lib/markdownDoc";
import {
  BRAIN_CHANGELOG, BRAIN_SKILLS, brainDecisionErrorMessage, canArchivePath, brainFileHref, brainLinkTarget, brainUpdatesLine, brainFolderHref, brainVersionHref, byDay, cleanBrainHref, changeStat, changeWhat, changeWhere, changeWho, evidenceChips, folderOfPath, linkedTo, proposalsFor, slugifyBrainName, splitDraft, versionDiff, viewOf, withBrainParam,
  type BrainFile, type BrainFileRow, type BrainFolder, type BrainKind, type BrainLogEntry, type BrainOverview, type BrainProposal, type BrainSummary,
} from "@/lib/brain";

const h1 = "text-[18px] font-semibold tracking-[-0.01em] text-foreground";
const h2 = "mb-2 text-[12px] font-medium text-muted-foreground";
const card = "rounded-lg border border-border/70 bg-card";
const PANEL_KEY = "root.brain.panel";
const SIDE_KEY = "root.brain.side";
const stored = (k: string, dflt: string) => { try { return localStorage.getItem(k) ?? dflt; } catch { return dflt; } };
const store = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } };

/** The top files the Brain map always draws, and what to say while one is not written (GET-1891). */
const UNWRITTEN_TOP_FILES: Record<string, { holds: string; how: string }> = {
  "brain/COMPANY.md": { holds: "Who you are and what you offer, in your words.", how: "It is written in the first step of the GTM Brain setup. Or ask your agent: \"Write our COMPANY.md from the Brain.\"" },
  "brain/VALUE-PROP.md": { holds: "What you sell, proof points and use cases.", how: "It is written in the first step of the GTM Brain setup. Or ask your agent to draft it." },
  "brain/HOW-WE-SELL.md": { holds: "Your motion, your deal stages and who is on a deal.", how: "Ask your agent: \"Write down how we sell.\"" },
  "brain/VOICE.md": { holds: "How you sound: the rules your agents write by.", how: "Ask your agent: \"Learn our voice.\" It reads a few of your sent emails, with your OK." },
  "brain/BRAND.md": { holds: "Positioning guardrails, vocabulary, visual rules and reference examples checked by Brand verification.", how: "Draft your brand guardrails here and run Brain → Skills → Brand check on every asset." },
  "brain/MARKET.md": { holds: "What is shifting in your market, its keywords and buying signals.", how: "It is written during the GTM Brain setup. Or ask your agent to research it." },
  "brain/METRICS.md": { holds: "How your numbers are counted: whether a no-decision deal counts as lost, and when a deal is quiet.", how: "Root writes the defaults with your first GTM audit. To change one, ask your agent." },
  "brain/TARGETS.md": { holds: "What you aim to close each period, the number pipeline coverage is measured against.", how: "Ask your agent: \"Set our new business target for next quarter.\"" },
  "brain/CAPACITY.md": { holds: "Who carries quota, when they start, how long they take to ramp and their quarterly quota.", how: "Ask your agent: \"Set up our sales capacity plan.\"" },
  "brain/GOVERNANCE.md": { holds: "Who reviews changes to the shared Company Brain, target turnaround, and how disputes are handled.", how: "Open Settings → Approvals to review or propose changes to this policy." },
};

export default function BrainPage() {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [panel, setPanel] = useState(() => stored(PANEL_KEY, "open") !== "closed");
  const showPanel = (open: boolean) => { setPanel(open); store(PANEL_KEY, open ? "open" : "closed"); };

  // Multi-brain switcher state: URL ?brain=<slug> takes priority, else localStorage, else workspace default.
  const brainsQuery = useQuery({
    queryKey: ["brains", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: () => call<{ brains: BrainSummary[]; can_edit: boolean }>("/api/brains").catch(() => ({ brains: [], can_edit: false })),
  });
  const brains = brainsQuery.data?.brains ?? [];
  const canCreateBrain = Boolean(brainsQuery.data?.can_edit);
  const urlBrainSlug = (params.get("brain") ?? "").trim() || null;
  const brainStorageKey = ws ? `root.brain.active.${ws}` : null;
  const storedBrainSlug = brainStorageKey ? (stored(brainStorageKey, "") || null) : null;
  const activeBrain: BrainSummary | null =
    brains.find((b) => b.slug === urlBrainSlug)
    ?? brains.find((b) => b.slug === storedBrainSlug)
    ?? brains.find((b) => b.is_default)
    ?? brains[0]
    ?? null;
  const activeBrainSlug = activeBrain && !activeBrain.is_default ? activeBrain.slug : urlBrainSlug;
  useEffect(() => {
    if (brainStorageKey && activeBrain?.slug) store(brainStorageKey, activeBrain.slug);
  }, [brainStorageKey, activeBrain?.slug]);
  const [newBrainOpen, setNewBrainOpen] = useState(false);
  const [renamingBrain, setRenamingBrain] = useState<BrainSummary | null>(null);
  const [deletingBrain, setDeletingBrain] = useState<BrainSummary | null>(null);

  // Live: the overview (the panel, the suggested updates) is read again every 15 seconds while the page is open.
  const overview = useQuery({
    queryKey: ["brain", ws, activeBrainSlug],
    enabled: !!ws,
    refetchInterval: 15_000,
    queryFn: () => call<BrainOverview>(withBrainParam("/api/brain", activeBrainSlug)),
  });
  // The workspace's GitHub repo (GET-1441), for the "…" menu: Open in GitHub, or Sync with GitHub.
  const repo = useQuery({ queryKey: workspaceRepoKey(ws), enabled: !!ws, staleTime: 60_000,
    queryFn: () => call<WorkspaceRepoState>("/api/context/repo").catch(() => ({ repo: null, can_manage: false })) });
  const folders = overview.data?.folders ?? [];
  const view = viewOf(params, folders, pathname);
  const rights = overview.data?.rights ?? { read: true, propose: false, decide: false, write: false };
  const go = (next: { folder?: string; q?: string; brain?: string | null } = {}) => {
    const slug = next.brain !== undefined ? next.brain : activeBrainSlug;
    if (next.folder) navigate(withBrainParam(brainFolderHref(next.folder), slug));
    else if (next.q) navigate(withBrainParam(`/brain?q=${encodeURIComponent(next.q)}`, slug));
    else navigate(withBrainParam("/brain", slug));
  };
  const openFile = (path: string) => navigate(withBrainParam(brainFileHref(path), activeBrainSlug));
  const selectBrain = (slug: string) => {
    if (brainStorageKey) store(brainStorageKey, slug);
    const chosen = brains.find((b) => b.slug === slug);
    const nextParam = chosen?.is_default ? null : slug;
    navigate(withBrainParam("/brain", nextParam));
  };

  // An old address (?file=, ?folder=) moves to the clean one (GET-1425).
  const legacy = cleanBrainHref(params, pathname);
  useEffect(() => { if (legacy) navigate(withBrainParam(legacy, activeBrainSlug), { replace: true }); }, [legacy, navigate, activeBrainSlug]);

  // An old link to a competitor page or another brain file (GET-1409) arrives as ?id=<file id>.
  const idParam = params.get("id");
  useEffect(() => {
    if (!idParam || !ws) return;
    call<{ file: BrainFile }>(withBrainParam(`/api/brain/file?id=${encodeURIComponent(idParam)}`, activeBrainSlug)).then(
      (r) => navigate(withBrainParam(brainFileHref(r.file.path), activeBrainSlug), { replace: true }),
      () => navigate(withBrainParam("/brain", activeBrainSlug), { replace: true }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idParam, ws, activeBrainSlug]);

  const folderKey = view.kind === "folder" ? view.key : view.kind === "file" ? folderOfPath(view.path) : null;
  const folder = folderKey ? folders.find((f) => f.key === folderKey) : null;
  const ownActions = useOwnTopBarActions();
  const [tabsSlot, setTabsSlot] = useState<HTMLElement | null>(null);
  useTopBarCrumbs([
    { label: activeBrain?.name || "Brain", href: withBrainParam("/brain", activeBrainSlug) },
    ...(folder ? [{ label: folder.label, href: withBrainParam(brainFolderHref(folder.key), activeBrainSlug) }] : []),
    ...(view.kind === "file" ? [{ label: <FileName f={{ path: view.path }} /> }] : []),
    ...(view.kind === "changelog" ? [{ label: <>Changelog{liveDot}</> }] : []),
    ...(view.kind === "skills" ? [{ label: "Skills" }] : []),
  ]);

  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey: ["brains", ws] }),
    cache.invalidateQueries({ queryKey: ["brain", ws] }),
    cache.invalidateQueries({ queryKey: ["brain-file", ws] }),
    cache.invalidateQueries({ queryKey: ["brain-changelog", ws] }),
    cache.invalidateQueries({ queryKey: ["brain-changelog-page", ws] }),
    cache.invalidateQueries({ queryKey: ["brain-skills", ws] }),
    cache.invalidateQueries({ queryKey: ["brain-approval-policy", ws] }),
    cache.invalidateQueries({ queryKey: workspaceRepoKey(ws) }),
  ]);
  const decide = async (p: BrainProposal, decision: "accept" | "dismiss") => {
    try {
      const r = await call<{ pending_review?: boolean; approvals_count?: number; approvals_required?: number }>(
        `/api/brain/proposals/${p.id}/${decision}`,
        { method: "POST", body: JSON.stringify(p.revision ? { expected_revision: p.revision } : {}) },
      );
      if (decision === "dismiss") toast("Dismissed");
      else if (r?.pending_review) toast(`Approval recorded (${r.approvals_count ?? 1}/${r.approvals_required ?? 2}) — waiting for second reviewer`);
      else toast("Approved & merged");
      await refresh();
    } catch (e) { toast.error(brainDecisionErrorMessage(e)); }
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
      if (r.suggested) navigate("/changelog");
    } catch { toast.error("Couldn't tidy up"); }
    setTidying(false);
  };

  const [graphQuery, setGraphQuery] = useState("");
  const [skillsQuery, setSkillsQuery] = useState("");
  const pendingUpdatesCount = proposalsFor(overview.data?.proposals ?? []).length;

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-background">
      {/* Dedicated Brain Sidebar — always open */}
      <BrainPanel
        files={overview.data?.files ?? []}
        folders={folders}
        proposed={overview.data?.proposed ?? 0}
        view={view}
        brains={brains}
        activeBrain={activeBrain}
        canCreateBrain={canCreateBrain}
        onSelectBrain={selectBrain}
        onCreateBrain={() => setNewBrainOpen(true)}
        onRenameBrain={canCreateBrain ? (b) => setRenamingBrain(b) : undefined}
        onDeleteBrain={canCreateBrain ? (b) => setDeletingBrain(b) : undefined}
        onOverview={() => go({})}
        onChangelog={() => navigate(withBrainParam(BRAIN_CHANGELOG, activeBrainSlug))}
        onSkills={() => navigate(withBrainParam(BRAIN_SKILLS, activeBrainSlug))}
        onFolder={(key) => go({ folder: key })}
        onFile={openFile}
        onSearch={(q) => go(q.trim().length > 1 ? { q: q.trim() } : {})}
        onCollapse={() => {}}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Sub-bar only for views that carry search, filters, or overview actions — file & folder views flow straight under the global header */}
        {(view.kind === "overview" || view.kind === "skills" || view.kind === "changelog" || view.kind === "search") && (
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-hairline/70 px-4">
            {view.kind === "overview" && (
              <label className="flex h-8 w-[240px] items-center gap-2 rounded-lg border border-hairline bg-card px-2.5 text-[12.5px] focus-within:border-foreground/30">
                <Search className="size-3.5 flex-shrink-0 text-muted-foreground" />
                <input
                  value={graphQuery}
                  onChange={(e) => setGraphQuery(e.target.value)}
                  placeholder="Search the brain"
                  aria-label="Search the brain"
                  className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70"
                />
              </label>
            )}
            {view.kind === "skills" && (
              <label className="flex h-8 w-[240px] items-center gap-2 rounded-lg border border-hairline bg-card px-2.5 text-[12.5px] focus-within:border-foreground/30">
                <Search className="size-3.5 flex-shrink-0 text-muted-foreground" />
                <input
                  value={skillsQuery}
                  onChange={(e) => setSkillsQuery(e.target.value)}
                  placeholder="Search skills"
                  aria-label="Search skills"
                  className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70"
                />
              </label>
            )}
            <span className="flex-1" />
            <span ref={setTabsSlot} className="contents" />
            {view.kind === "overview" && pendingUpdatesCount > 0 && (
              <button
                type="button"
                onClick={() => navigate("/changelog")}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-hairline bg-card px-2.5 text-[12px] font-medium text-[#066B39] transition-colors hover:bg-[#EAF6EE] dark:text-[#3DD68C] dark:hover:bg-[#3DD68C]/15"
              >
                <span aria-hidden className="size-1.5 rounded-full bg-[#066B39] dark:bg-[#3DD68C]" />
                {brainUpdatesLine(pendingUpdatesCount)}
              </button>
            )}
            <span ref={ownActions} className="contents" />
          </div>
        )}

        <main className="min-h-0 flex-1 overflow-hidden">
          {overview.isLoading ? (
            <p className="px-8 py-8 text-[13px] text-muted-foreground">Loading…</p>
          ) : overview.error || !overview.data ? (
            <p className="px-8 py-8 text-[13px] text-muted-foreground">Could not load the brain.</p>
          ) : view.kind === "changelog" ? (
            <BrainChangelog
              tabsSlot={tabsSlot}
              brainSlug={activeBrainSlug}
              folders={folders}
              proposals={overview.data.proposals}
              canDecide={rights.decide}
              canWrite={rights.write}
              onDecide={decide}
              onOpen={openFile}
            />
          ) : view.kind === "skills" ? (
            <BrainSkillsView tabsSlot={tabsSlot} query={skillsQuery} onOpen={openFile} />
          ) : view.kind === "file" ? (
            <FileView
              key={`${activeBrainSlug ?? "default"}:${view.path}`}
              path={view.path}
              brainSlug={activeBrainSlug}
              version={params.get("version")}
              canWrite={rights.write}
              canPropose={rights.propose}
              canDecide={rights.decide}
              onDecide={decide}
              onOpen={openFile}
              onSaved={() => cache.invalidateQueries({ queryKey: ["brain", ws] })}
            />
          ) : view.kind === "folder" && folder ? (
            <FolderView
              key={folder.key}
              folderKey={folder.key}
              label={folder.label}
              files={folder.files}
              onBack={() => go({})}
              onOpen={openFile}
              proposals={proposalsFor(overview.data.proposals, { folder: folder.key })}
              canDecide={rights.decide}
              onDecide={decide}
            />
          ) : view.kind === "search" ? (
            <SearchView q={view.q} brainSlug={activeBrainSlug} onOpen={openFile} />
          ) : (
            <Overview
              tabsSlot={tabsSlot}
              data={overview.data}
              query={graphQuery}
              canDecide={rights.decide}
              onDecide={decide}
              onOpen={openFile}
              onFolder={(key) => go({ folder: key })}
            />
          )}
        </main>
        {overview.data && (view.kind === "overview" || view.kind === "changelog") && (
          <BrainMenu
            repo={repo.data?.repo ?? null}
            canPropose={rights.propose}
            learning={learning}
            onLearn={learn}
            tidying={tidying}
            onTidy={tidy}
          />
        )}
      </div>
      {newBrainOpen && (
        <NewBrainModal
          onClose={() => setNewBrainOpen(false)}
          onCreated={async (created) => {
            setNewBrainOpen(false);
            await cache.invalidateQueries({ queryKey: ["brains", ws] });
            selectBrain(created.slug);
          }}
        />
      )}
      {renamingBrain && (
        <RenameBrainModal
          brain={renamingBrain}
          onClose={() => setRenamingBrain(null)}
          onRenamed={async () => {
            setRenamingBrain(null);
            await refresh();
          }}
        />
      )}
      {deletingBrain && (
        <DeleteBrainModal
          brain={deletingBrain}
          onClose={() => setDeletingBrain(null)}
          onDeleted={async (deleted) => {
            setDeletingBrain(null);
            const fallback = brains.find((b) => b.is_default && b.id !== deleted.id) ?? brains.find((b) => b.id !== deleted.id) ?? null;
            if (activeBrain?.id === deleted.id) {
              if (brainStorageKey) store(brainStorageKey, fallback?.slug ?? "");
              navigate(withBrainParam("/brain", fallback && !fallback.is_default ? fallback.slug : null), { replace: true });
            }
            await refresh();
          }}
        />
      )}
    </div>
  );
}

function NewBrainModal({ onClose, onCreated }: { onClose: () => void; onCreated: (brain: BrainSummary) => Promise<void> | void }) {
  const { call } = useApi();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [kind, setKind] = useState<BrainKind>("service");
  const [shareIcp, setShareIcp] = useState(true);
  const [saving, setSaving] = useState(false);

  const effectiveSlug = slugTouched ? slugifyBrainName(slug) : slugifyBrainName(name);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !effectiveSlug || saving) return;
    setSaving(true);
    try {
      const r = await call<{ brain: BrainSummary }>("/api/brains", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), slug: effectiveSlug, kind, share_icp: shareIcp }),
      });
      toast.success(`Created ${r.brain.name}`);
      await onCreated(r.brain);
    } catch (err) {
      const msg = String((err as Error)?.message ?? "");
      toast.error(msg.includes("brain_slug_taken") ? "A brain with that slug already exists" : "Could not create brain");
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New brain"
        className="w-full max-w-[420px] rounded-xl border border-border bg-card p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-foreground">New brain</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-muted-foreground hover:bg-hover hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>
        <p className="mt-1 text-[12.5px] text-muted-foreground">
          Create a separate brain in this workspace (e.g. for a service line or brand).
        </p>
        <form onSubmit={submit} className="mt-4 space-y-3.5">
          <div>
            <label className="mb-1 block text-[12px] font-medium text-foreground">Name</label>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Product"
              className="h-9 w-full rounded-lg border border-border bg-background px-3 text-[13px] text-foreground outline-none focus:border-foreground/40"
            />
          </div>
          <div>
            <label className="mb-1 block text-[12px] font-medium text-foreground">Slug</label>
            <input
              value={slugTouched ? slug : effectiveSlug}
              onChange={(e) => { setSlugTouched(true); setSlug(e.target.value); }}
              placeholder="e.g. product"
              className="h-9 w-full rounded-lg border border-border bg-background px-3 font-mono text-[12.5px] text-foreground outline-none focus:border-foreground/40"
            />
          </div>
          <div>
            <label className="mb-1 block text-[12px] font-medium text-foreground">Kind</label>
            <div className="grid grid-cols-3 gap-1.5">
              {(["product", "service", "brand"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={cn(
                    "h-8 rounded-lg border text-[12.5px] font-medium capitalize transition-colors",
                    kind === k
                      ? "border-[#066B39] bg-[#EAF6EE] text-[#066B39] dark:border-[#3DD68C] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                      : "border-border bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  {k}
                </button>
              ))}
            </div>
          </div>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5 text-[12.5px]">
            <input
              type="checkbox"
              checked={shareIcp}
              onChange={(e) => setShareIcp(e.target.checked)}
              className="mt-0.5 size-3.5 rounded accent-[#066B39]"
            />
            <span className="leading-snug text-foreground">
              Share <span className="font-mono text-[11.5px]">icp/core.md</span> with primary brain
              <span className="mt-0.5 block text-[11.5px] text-muted-foreground">Mounts the primary ICP live without duplicating edits.</span>
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!name.trim() || !effectiveSlug || saving}>
              {saving ? "Creating…" : "Create brain"}
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function RenameBrainModal({
  brain,
  onClose,
  onRenamed,
}: {
  brain: BrainSummary;
  onClose: () => void;
  onRenamed: (brain: BrainSummary) => Promise<void> | void;
}) {
  const { call } = useApi();
  const [name, setName] = useState(brain.name);
  const [saving, setSaving] = useState(false);

  const trimmed = name.trim();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed || saving) return;
    if (trimmed === brain.name) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      const r = await call<{ brain: BrainSummary }>(`/api/brains/${encodeURIComponent(brain.slug)}`, {
        method: "PATCH",
        body: JSON.stringify({ name: trimmed }),
      });
      toast.success(`Renamed to ${r.brain.name}`);
      await onRenamed(r.brain);
    } catch {
      toast.error("Could not rename brain");
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Rename brain"
        className="w-full max-w-[380px] rounded-xl border border-border bg-card p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-foreground">Rename brain</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-muted-foreground hover:bg-hover hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>
        <form onSubmit={submit} className="mt-4 space-y-3.5">
          <div>
            <label className="mb-1 block text-[12px] font-medium text-foreground">Name</label>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Brain name"
              maxLength={80}
              className="h-9 w-full rounded-lg border border-border bg-background px-3 text-[13px] text-foreground outline-none focus:border-foreground/40"
            />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!trimmed || saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

function DeleteBrainModal({
  brain,
  onClose,
  onDeleted,
}: {
  brain: BrainSummary;
  onClose: () => void;
  onDeleted: (brain: BrainSummary) => Promise<void> | void;
}) {
  const { call } = useApi();
  const [deleting, setDeleting] = useState(false);

  const confirm = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await call<{ deleted: boolean }>(`/api/brains/${encodeURIComponent(brain.slug)}`, {
        method: "DELETE",
      });
      toast.success(`Deleted ${brain.name}`);
      await onDeleted(brain);
    } catch (err) {
      const msg = String((err as Error)?.message ?? "");
      toast.error(msg.includes("cannot_delete_default_brain") ? "Primary brain cannot be deleted" : "Could not delete brain");
    } finally {
      setDeleting(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Delete brain"
        className="w-full max-w-[400px] rounded-xl border border-border bg-card p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-foreground">Delete &ldquo;{brain.name}&rdquo;?</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-muted-foreground hover:bg-hover hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-muted-foreground">
          This removes the brain, its files, and its open suggested updates. Shared files in your primary brain stay intact.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={deleting}>Cancel</Button>
          <Button type="button" variant="destructive" size="sm" onClick={confirm} disabled={deleting}>
            {deleting ? "Deleting…" : "Delete brain"}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Scroll({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return <div className="h-full overflow-y-auto"><div className={cn("mx-auto px-6 py-7 md:px-8", wide ? "max-w-[1120px]" : "max-w-[860px]")}>{children}</div></div>;
}

/** GitHub-inspired two-column Repository browser: expandable folder table left + About & Contributors right. */
function RepoDirectoryView({
  data,
  repo,
  ownActionsRef,
  canDecide,
  onDecide,
  onOpen,
  onHistory,
}: {
  data: BrainOverview;
  repo: WorkspaceRepo | null;
  ownActionsRef: (el: HTMLElement | null) => void;
  canDecide: boolean;
  onDecide: Decide;
  onOpen: (path: string) => void;
  onFolder: (key: string) => void;
  onHistory: () => void;
}) {
  const { userData } = useAuth();
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const proposals = proposalsFor(data.proposals);
  const topFiles = (data.files ?? []).filter((f) => f.id && !/\/BRAIN\.md$/i.test(f.path));
  const needle = filter.trim().toLowerCase();

  const wsName = userData?.workspace?.name?.trim() || "Root";
  const wsSite = userData?.workspace?.website?.trim() || "";
  const ownerName = userData?.user?.name || userData?.user?.email?.split("@")[0] || "Owner";
  const ownerPhoto = userData?.user?.profile_picture_url || null;

  const toggleFolder = (key: string) => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));

  const visibleFolders = data.folders.filter(
    (f) =>
      !needle ||
      f.label.toLowerCase().includes(needle) ||
      f.key.toLowerCase().includes(needle) ||
      f.files.some((x) => x.path.toLowerCase().includes(needle) || (x.title ?? "").toLowerCase().includes(needle)),
  );
  const visibleFiles = topFiles.filter(
    (f) => !needle || f.path.toLowerCase().includes(needle) || (f.title ?? "").toLowerCase().includes(needle),
  );
  const totalFiles = topFiles.length + data.folders.reduce((n, f) => n + f.count, 0);

  return (
    <div className="h-full overflow-y-auto pb-8">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_256px]">
        {/* Left: GitHub-style Repo File Table */}
        <div className="min-w-0">
          {/* Top Action Row: Search bar on the RIGHT side beside History + ⋯ */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[12.5px] text-muted-foreground">
              <strong className="font-medium text-foreground">{data.folders.length}</strong> folders ·{" "}
              <strong className="font-medium text-foreground">{totalFiles}</strong> files
            </div>
            <div className="flex items-center gap-2">
              <div className="relative w-48 sm:w-56">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Go to file…"
                  className="h-8 w-full rounded-lg border border-hairline bg-card pl-8 pr-2.5 text-[12.5px] text-foreground placeholder:text-muted-foreground/75 focus:border-[#066B39]/45 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={onHistory}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-card px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
              >
                <Clock className="size-3.5" />
                <span>History</span>
              </button>
              <span ref={ownActionsRef} className="contents" />
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-hairline bg-card">
            <div className="flex items-center justify-between gap-3 border-b border-hairline bg-muted/25 px-4 py-2.5 text-[12.5px]">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                  <GitCommitHorizontal className="size-3.5" />
                </span>
                <span className="font-medium text-foreground">{wsName}</span>
                <span className="truncate text-muted-foreground">Living RevOps repo · click any folder to expand</span>
              </div>
              <button
                type="button"
                onClick={onHistory}
                className="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
              >
                <Clock className="size-3" />
                <span>History</span>
              </button>
            </div>

            <div className="divide-y divide-hairline">
              {visibleFolders.map((f) => {
                const isOpen = !!expanded[f.key] || (!!needle && f.files.length > 0);
                const matchingFiles = needle
                  ? f.files.filter((x) => x.path.toLowerCase().includes(needle) || (x.title ?? "").toLowerCase().includes(needle))
                  : f.files;
                return (
                  <div key={f.key}>
                    <button
                      type="button"
                      onClick={() => toggleFolder(f.key)}
                      aria-expanded={isOpen}
                      className="grid w-full grid-cols-[minmax(170px,42%)_1fr_auto] items-center gap-3 px-4 py-2 text-left text-[13px] transition-colors hover:bg-hover/55"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <ChevronRight
                          className={cn(
                            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                            isOpen && "rotate-90 text-foreground",
                          )}
                        />
                        <Folder className="size-4 shrink-0 fill-[#066B39]/15 text-[#066B39] dark:fill-[#3DD68C]/15 dark:text-[#3DD68C]" strokeWidth={1.6} />
                        <span className="truncate font-medium text-foreground">{f.label}</span>
                      </span>
                      <span className="truncate text-[12px] text-muted-foreground">
                        {f.count} {f.count === 1 ? "file" : "files"}
                      </span>
                      <span className="flex items-center gap-2 text-[11.5px] tabular-nums text-muted-foreground">
                        {f.proposed > 0 && (
                          <span className="rounded-full bg-[#EAF6EE] px-1.5 py-0.5 text-[10.5px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                            {f.proposed} proposed
                          </span>
                        )}
                      </span>
                    </button>

                    {isOpen && (
                      <div className="divide-y divide-hairline/70 border-t border-hairline/70 bg-background/50">
                        {matchingFiles.length === 0 ? (
                          <div className="py-2 pl-12 pr-4 text-[12px] text-muted-foreground">
                            Empty folder — no markdown files yet.
                          </div>
                        ) : (
                          matchingFiles.map((file) => (
                            <button
                              key={file.path}
                              type="button"
                              onClick={() => onOpen(file.path)}
                              className="grid w-full grid-cols-[minmax(170px,42%)_1fr_auto] items-center gap-3 py-2 pl-11 pr-4 text-left text-[12.5px] transition-colors hover:bg-hover/55"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <FileText className="size-3.5 shrink-0 text-muted-foreground/75" strokeWidth={1.6} />
                                <span className="truncate text-foreground">
                                  <FileName f={file} />
                                </span>
                              </span>
                              <span className="truncate text-[12px] text-muted-foreground">{file.title || "Markdown file"}</span>
                              <span className="flex items-center gap-2 text-[11.5px] tabular-nums text-muted-foreground">
                                {file.status === "proven" && (
                                  <span className="rounded-full bg-[#EAF6EE] px-1.5 py-0.5 text-[10px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                                    Proven
                                  </span>
                                )}
                                {(file.proposed ?? 0) > 0 && <span className="size-1.5 rounded-full bg-[#066B39] dark:bg-[#3DD68C]" />}
                                <span>{when(file.updated_at)}</span>
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {visibleFiles.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => onOpen(f.path)}
                  className="grid w-full grid-cols-[minmax(170px,42%)_1fr_auto] items-center gap-3 px-4 py-2 text-left text-[13px] transition-colors hover:bg-hover/55"
                >
                  <span className="flex min-w-0 items-center gap-2 pl-[22px]">
                    <FileText className="size-4 shrink-0 text-muted-foreground/80" strokeWidth={1.6} />
                    <span className="truncate font-normal text-foreground">
                      <FileName f={f} />
                    </span>
                  </span>
                  <span className="truncate text-[12px] text-muted-foreground">{f.title || "Markdown definition"}</span>
                  <span className="flex items-center gap-2 text-[11.5px] tabular-nums text-muted-foreground">
                    {f.status === "proven" && (
                      <span className="rounded-full bg-[#EAF6EE] px-2 py-0.5 text-[10.5px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                        Proven
                      </span>
                    )}
                    {(f.proposed ?? 0) > 0 && <span className="size-1.5 rounded-full bg-[#066B39] dark:bg-[#3DD68C]" />}
                    <span>{when(f.updated_at)}</span>
                  </span>
                </button>
              ))}

              {visibleFolders.length === 0 && visibleFiles.length === 0 && (
                <div className="px-4 py-8 text-center text-[13px] text-muted-foreground">
                  No matching files or folders.
                </div>
              )}
            </div>
          </div>

          {proposals.length > 0 && (
            <section className="mt-5">
              <div className="mb-2 flex items-center gap-2">
                <h2 className="text-[12.5px] font-medium text-foreground">Proposed updates</h2>
                <span className="rounded-full bg-[#EAF6EE] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                  {proposals.length}
                </span>
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent("open-settings-modal", { detail: { section: "approvals" } }))}
                  className="ml-auto text-[11.5px] text-muted-foreground transition-colors hover:text-foreground"
                >
                  Approval policy
                </button>
              </div>
              <div className="flex flex-col gap-2.5">
                {proposals.slice(0, 3).map((p) => (
                  <ProposalCard key={p.id} p={p} compact canDecide={canDecide} onDecide={onDecide} onOpen={onOpen} />
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Right: GitHub-style About & Contributors Column */}
        <aside className="space-y-5 pt-1 text-[12.5px]">
          <div>
            <h3 className="mb-2 text-[13px] font-semibold text-foreground">About</h3>
            <p className="leading-relaxed text-muted-foreground">
              Living GTM & RevOps repository for {wsName}. Versioned markdown definitions, buyer personas, and human-approved rules powering every connected agent.
            </p>
            {wsSite && (
              <a
                href={/^https?:\/\//i.test(wsSite) ? wsSite : `https://${wsSite}`}
                target="_blank"
                rel="noreferrer"
                className="mt-2.5 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#066B39] hover:underline dark:text-[#3DD68C]"
              >
                <Globe className="size-3.5" />
                <span>{wsSite.replace(/^https?:\/\//i, "")}</span>
              </a>
            )}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {["revops", "gtm-brain", "mcp", "living-repo"].map((tag) => (
                <span
                  key={tag}
                  className="rounded-full bg-[#EAF6EE] px-2 py-0.5 text-[11px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>

          <div className="space-y-2 border-t border-hairline pt-4 text-muted-foreground">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5">
                <Folder className="size-3.5" /> Folders
              </span>
              <span className="font-medium tabular-nums text-foreground">{data.folders.length}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5">
                <FileText className="size-3.5" /> Markdown files
              </span>
              <span className="font-medium tabular-nums text-foreground">{totalFiles}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5">
                <GitCommitHorizontal className="size-3.5" /> Proposed diffs
              </span>
              <span className="font-medium tabular-nums text-foreground">{proposals.length}</span>
            </div>
            {repo && (
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5">
                  <Link2 className="size-3.5" /> GitHub
                </span>
                <span className="truncate font-mono text-[11px] text-foreground">
                  {brainRepoLink(repo).label}
                </span>
              </div>
            )}
          </div>

          <div className="border-t border-hairline pt-4">
            <h3 className="mb-2.5 flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
              <Users className="size-3.5 text-muted-foreground" />
              <span>Contributors</span>
            </h3>
            <div className="flex items-center gap-2.5">
              {ownerPhoto ? (
                <img src={ownerPhoto} alt={ownerName} className="size-7 rounded-full object-cover ring-1 ring-black/10" />
              ) : (
                <span className="flex size-7 items-center justify-center rounded-full bg-[#EAF6EE] text-[11px] font-semibold text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                  {ownerName.slice(0, 2).toUpperCase()}
                </span>
              )}
              <div className="min-w-0">
                <div className="truncate text-[12.5px] font-medium text-foreground">{ownerName}</div>
                <div className="text-[11px] text-muted-foreground">Repo owner · Maintainer</div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

type Decide = (p: BrainProposal, d: "accept" | "dismiss") => Promise<void>;

function Overview({ tabsSlot, data, query = "", canDecide, onDecide, onOpen, onFolder }: {
  tabsSlot: HTMLElement | null; data: BrainOverview; query?: string; canDecide: boolean; onDecide: Decide; onOpen: (path: string) => void; onFolder: (key: string) => void;
}) {
  const { userData } = useAuth();
  const wsInfo = (userData as { workspace?: { name?: string } } | null)?.workspace;
  const company = wsInfo?.name || "Your company";
  // The middle of the graph is a plain dot with the company's name under it, not its logo (GET-1504).
  const proposals = proposalsFor(data.proposals);
  const files = (data.files ?? []).filter((f) => f.id).length + data.folders.reduce((n, f) => n + f.count, 0);
  const pick = (n: BrainNode) => {
    if (n.path) onOpen(n.path);
    else if (n.folder) onFolder(n.folder);
  };
  void tabsSlot;
  void canDecide;
  void onDecide;

  if (files === 0 && !proposals.length) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <div className="flex items-center gap-3 text-[13px]">
          <p className="text-muted-foreground">Your brain is empty.</p>
          <Button size="sm" asChild><Link to="/">Connect your agent</Link></Button>
        </div>
      </div>
    );
  }
  return (
    <section aria-label="Brain graph" className="relative h-full w-full overflow-hidden">
      <BrainMap view="files" overview={data} company={company} query={query} controlsAt="right" onPick={pick} />
      <p className="pointer-events-none absolute bottom-4 left-4 hidden text-[11.5px] text-muted-foreground/80 md:block">{graphFooter("files")}</p>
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
        {/* The repo the brain syncs with (GET-1441): open brain/ on GitHub, or go connect one. */}
        <DropdownMenuItem onSelect={() => (gh.external ? window.open(gh.href, "_blank", "noopener,noreferrer") : navigate(gh.href))}>{gh.label}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>, actions);
}

const FOLDER_DESCRIPTIONS: Record<string, string> = {
  icp: "Ideal customer segments, firmographics, and fit criteria.",
  personas: "Buyer roles, responsibilities, pain points, and how they evaluate.",
  products: "Product lines, capabilities, and positioning per offering.",
  pillars: "Core value propositions and proof points.",
  competitors: "Competing tools, battlecards, and how you win.",
  objections: "Common buyer pushback and the answers that move deals forward.",
  "pain-points": "Recurring buyer problems captured from calls and conversations.",
  "product-feedback": "Feature requests, gaps, and product themes from customers.",
  "customer-language": "Exact words and phrasing buyers use in their own voice.",
  signals: "Buying triggers and market indicators that signal timing.",
  reports: "Dated reports, snapshots, and summaries saved by agents or skills.",
  domains: "RevOps domain memory and operational playbooks.",
  motions: "GTM motions with owner, stages, assets, handoffs, and review rhythm.",
  skills: "Reusable capabilities owned by teammates and shared with agents.",
};

function FolderView({ folderKey, label, files, proposals, canDecide, onDecide, onOpen }: {
  folderKey: string; label: string; files: BrainFileRow[]; proposals: BrainProposal[]; canDecide: boolean; onDecide: Decide; onOpen: (path: string) => void; onBack?: () => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const visible = q
    ? files.filter((f) => `${f.name} ${f.title} ${f.path}`.toLowerCase().includes(q))
    : files;
  const description = FOLDER_DESCRIPTIONS[folderKey] ?? "Shared markdown files in this Brain folder.";

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline px-6 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Folder className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} />
            <h1 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">{label}</h1>
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
              {files.length} {files.length === 1 ? "file" : "files"}
            </span>
          </div>
          <p className="mt-1 text-[12.5px] text-muted-foreground">{description}</p>
        </div>
        {files.length > 4 && (
          <label className="flex h-8 w-[220px] items-center gap-2 rounded-lg border border-hairline bg-card px-2.5 text-[12.5px] focus-within:border-foreground/30">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Filter ${label.toLowerCase()}`}
              aria-label={`Filter ${label}`}
              className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70"
            />
          </label>
        )}
      </div>

      {proposals.length > 0 && (
        <section className="border-b border-hairline px-6 py-4">
          <h2 className={h2}>Pending proposals</h2>
          <div className="flex flex-col gap-2.5">
            {proposals.map((p) => <ProposalCard key={p.id} p={p} compact canDecide={canDecide} onDecide={onDecide} onOpen={onOpen} />)}
          </div>
        </section>
      )}

      {visible.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
          <div className="flex size-10 items-center justify-center rounded-xl border border-hairline bg-muted/40 text-muted-foreground">
            <Folder className="size-4" strokeWidth={1.6} />
          </div>
          <p className="mt-3 text-[13.5px] font-medium text-foreground">
            {q ? `No files match "${query}"` : `No files in ${label} yet`}
          </p>
          <p className="mt-1 max-w-[360px] text-[12.5px] text-muted-foreground">
            {q ? "Try a different search term." : description}
          </p>
        </div>
      ) : (
        <div className="min-w-0 flex-1 overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-hairline text-[11.5px] font-medium text-muted-foreground">
                <th className="px-6 py-2.5 font-medium">File</th>
                <th className="px-3 py-2.5 font-medium">Title</th>
                <th className="w-[120px] px-3 py-2.5 font-medium">Status</th>
                <th className="w-[120px] px-6 py-2.5 text-right font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {visible.map((f) => (
                <tr
                  key={f.path}
                  onClick={() => onOpen(f.path)}
                  onKeyDown={(e) => { if (e.key === "Enter") onOpen(f.path); }}
                  tabIndex={0}
                  className="cursor-pointer transition-colors hover:bg-hover/60 focus-visible:bg-hover/60 focus-visible:outline-none"
                >
                  <td className="px-6 py-2.5">
                    <span className="inline-flex min-w-0 items-center gap-2.5">
                      <FileText className="size-3.5 shrink-0 text-muted-foreground/80" strokeWidth={1.6} />
                      <span className="truncate font-mono text-[12.5px] text-foreground"><FileName f={f} /></span>
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-ink-2">
                    <span className="inline-flex items-center gap-2">
                      <span className="truncate">{f.title}</span>
                      {(f.proposed ?? 0) > 0 && (
                        <span
                          title="Pending proposal"
                          className="inline-flex items-center gap-1 rounded-full bg-[#EAF6EE] px-1.5 py-0.5 text-[10.5px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                        >
                          <span aria-hidden className="size-1.5 rounded-full bg-current" />
                          Pending
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={cn(
                        "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
                        f.status === "proven"
                          ? "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {f.status === "proven" ? "Proven" : "Hypothesis"}
                    </span>
                  </td>
                  <td className="px-6 py-2.5 text-right text-[12px] tabular-nums text-muted-foreground">
                    {when(f.updated_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SearchView({ q, brainSlug = null, onOpen }: { q: string; brainSlug?: string | null; onOpen: (path: string) => void }) {
  const { ws, call } = useApi();
  const r = useQuery({ queryKey: ["brain-search", ws, brainSlug, q], enabled: !!ws, queryFn: () => call<{ results: (BrainFileRow & { snippet: string | null })[] }>(withBrainParam(`/api/brain/search?q=${encodeURIComponent(q)}`, brainSlug)) });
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

function FileView({ path, version = null, brainSlug = null, canWrite, canPropose, canDecide, onDecide, onOpen, onSaved }: {
  path: string; version?: string | null; brainSlug?: string | null; canWrite: boolean; canPropose: boolean; canDecide: boolean; onDecide: Decide; onOpen: (path: string) => void; onSaved: () => Promise<unknown>;
}) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  // A file that is not there answers not_found at once: no retries, so the page never sits on "Loading…".
  const q = useQuery({ queryKey: ["brain-file", ws, brainSlug, path], enabled: !!ws, refetchInterval: 15_000,
    retry: (n, e) => !/not_found|invalid_path/.test(String((e as Error)?.message)) && n < 2,
    queryFn: () => call<{ file: BrainFile }>(withBrainParam(`/api/brain/file?path=${encodeURIComponent(path)}`, brainSlug)) });
  const [state, setState] = useState<SaveState>("idle");
  // Opened from the Changelog at a version: the details panel shows, Versions open on its diff.
  const [side, setSide] = useState(() => !!version || stored(SIDE_KEY, "open") !== "closed");
  const file = q.data?.file;
  // The front matter as the file stands: kept out of the editor, joined back on every save.
  const front = useRef("");
  if (file) front.current = splitFrontMatter(file.body).front;
  const lastSent = useRef<string | null>(null);
  // One stable edit session ID per file visit so ongoing saves coalesce into the same version
  // until the user leaves and comes back to edit again.
  const editSessionId = useRef<string>(
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );

  // GET-1465: nothing in the Brain waits for a Confirm. An old draft head is hidden and dropped on the
  // first edit (was GET-1424: kept until Confirm).
  const save = async (markdown: string) => {
    if (!file) return;
    const text = joinFrontMatter(front.current, markdown);
    if (text === lastSent.current || text === file.body) return;
    lastSent.current = text;
    setState("saving");
    try {
      const r = await call<{ proposal?: unknown; merged?: boolean; routed_to_proposal?: boolean; skipped?: string | null; file?: BrainFile }>(
        withBrainParam("/api/brain/file", brainSlug),
        { method: "PUT", body: JSON.stringify({ path: file.path, text, edit_session_id: editSessionId.current, ...(brainSlug ? { brain: brainSlug } : {}) }) },
      );
      const proposed = !!(r.proposal || r.routed_to_proposal);
      setState(proposed ? "suggested" : "saved");
      if (proposed) {
        if (r.proposal && !r.merged) toast("Saved as a proposal for review");
        await cache.invalidateQueries({ queryKey: ["brain-file", ws, brainSlug, path] });
      }
      if (r.file) cache.setQueryData(["brain-file", ws, brainSlug, path], { file: { ...r.file, proposals: r.file.proposals ?? file.proposals } });
      await onSaved();
    } catch (e) {
      setState("error");
      lastSent.current = null;
      toast.error(brainDecisionErrorMessage(e));
    }
  };
  const share = async () => {
    try { await navigator.clipboard.writeText(`${window.location.origin}${brainFileHref(path)}`); toast("Link copied"); } catch { toast.error("Couldn't copy the link"); }
  };
  const toggleSide = () => { setSide((s) => { store(SIDE_KEY, s ? "closed" : "open"); return !s; }); };
  // Archive, never delete (GET-1744): out of the map, search and context, versions kept, restorable.
  const archived = file?.status === "archived";
  const reload = async () => { await Promise.all([q.refetch(), onSaved(), cache.invalidateQueries({ queryKey: ["brain-changelog", ws] })]); };
  const restore = async () => {
    try { await call(withBrainParam("/api/brain/file/restore", brainSlug), { method: "POST", body: JSON.stringify({ path, ...(brainSlug ? { brain: brainSlug } : {}) }) }); toast("Restored"); await reload(); }
    catch { toast.error("Couldn't restore"); }
  };
  const archive = async () => {
    try {
      await call(withBrainParam(`/api/brain/file?path=${encodeURIComponent(path)}`, brainSlug), { method: "DELETE" });
      toast("Archived", { action: { label: "Undo", onClick: () => { void restore(); } } });
      await reload();
    } catch { toast.error("Couldn't archive"); }
  };
  const editable = !!file && !archived && (canWrite || canPropose || file.personal);
  const stateLabel = state === "saving" ? "Saving…" : state === "suggested" ? "Sent as a suggestion" : state === "error" ? "Not saved" : editable ? "Saved" : "Read only";

  if (q.isLoading) return <p className="px-8 py-8 text-[13px] text-muted-foreground">Loading…</p>;
  if (!file) {
    const missing = /not_found|invalid_path/.test(String((q.error as Error | null)?.message ?? ""));
    // A top file the map draws but nobody has written yet (GET-1891): say what it holds and how it gets written.
    const unwritten = (!q.error || missing) ? UNWRITTEN_TOP_FILES[path] : undefined;
    if (unwritten) {
      return (
        <div className="max-w-[560px] space-y-2 px-8 py-8 text-[13px] text-muted-foreground">
          <p className="text-[14px] font-medium text-foreground">{path.replace(/^brain\//, "")} is not written yet</p>
          <p>{unwritten.holds}</p>
          <p>{unwritten.how}</p>
        </div>
      );
    }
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
      <div className="min-w-0 flex-1 overflow-y-auto">
        {archived && (
          <div className="border-b border-hairline bg-muted/25 px-6 py-3">
            <div className="mx-auto flex max-w-[740px] items-center gap-3">
              <Archive className="size-4 flex-shrink-0 text-muted-foreground" />
              <p className="flex-1 text-[13px] text-ink-2">Archived. It is out of the map, search and context. Its versions are kept.</p>
              {canWrite && <Button size="sm" variant="outline" onClick={restore}><RotateCcw className="size-3.5" />Restore</Button>}
            </div>
          </div>
        )}
        {open.length > 0 && (
          <div className="border-b border-hairline bg-muted/15 px-6 py-4">
            <div className="mx-auto max-w-[740px]">{open.map((p) => <ProposalCard key={p.id} p={p} canDecide={canDecide} onDecide={onDecide} />)}</div>
          </div>
        )}
        <div className="mx-auto max-w-[740px] px-6 pb-24 pt-6 md:px-10">
          <div className="mb-4 flex items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
            <span className="truncate font-mono">{file.path}</span>
            <div className="flex shrink-0 items-center gap-2.5">
              {state !== "idle" && (
                <span aria-live="polite" className={cn("inline-flex items-center gap-1", state === "error" ? "text-red-600" : state === "suggested" ? "text-[#066B39] dark:text-[#3DD68C]" : "text-muted-foreground")}>
                  {state === "saved" ? <Check className="size-3" /> : null}
                  {stateLabel}
                </span>
              )}
              {!side && (
                <button
                  type="button"
                  onClick={toggleSide}
                  aria-label="Show details"
                  title="Show details"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                >
                  <PanelRightOpen className="size-3.5" />
                  Details
                </button>
              )}
            </div>
          </div>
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
      {side && (
        <FileSide
          key={version ?? ""}
          file={file}
          version={version}
          pendingCount={open.length}
          onOpen={onOpen}
          onClose={toggleSide}
          onShare={share}
          onArchive={canWrite && !archived && canArchivePath(file.path) ? archive : undefined}
        />
      )}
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

function FileSide({ file, version: start = null, pendingCount = 0, onOpen, onClose, onShare, onArchive }: {
  file: BrainFile; version?: string | null; pendingCount?: number; onOpen: (path: string) => void; onClose: () => void; onShare?: () => void; onArchive?: () => void;
}) {
  const chips = evidenceChips(file.evidence);
  const versions = file.versions ?? [];
  const [version, setVersion] = useState<string | null>(() => (start && versions.some((v) => v.id === start) ? start : null));
  const shown = Math.max(12, versions.findIndex((v) => v.id === version) + 1);
  const link = "block w-full truncate rounded px-1 py-0.5 text-left text-[12.5px] text-foreground/90 hover:bg-hover/60";
  const none = "text-[12px] text-muted-foreground/80";
  const sources = file.evidence.sources ?? [];
  const source = linkedTo(file);
  return (
    <aside aria-label="About this file" className="hidden w-[256px] flex-shrink-0 flex-col border-l border-hairline bg-background/50 lg:flex">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        <div className="flex items-center justify-between pb-1.5">
          <span className="text-[12px] font-medium text-foreground">Details</span>
          <button type="button" onClick={onClose} aria-label="Hide details" className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-hover hover:text-foreground"><PanelRightClose className="size-3.5" /></button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 pb-2 pt-1">
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", file.status === "proven" ? "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]" : "bg-muted text-muted-foreground")}>{file.status === "proven" ? "Proven" : "Hypothesis"}</span>
          {pendingCount > 0 && (
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
              {pendingCount} pending
            </span>
          )}
          {file.updated && <span className="text-[11.5px] text-muted-foreground">Updated {when(file.updated)}</span>}
        </div>
        {source && <p className="pb-1.5 text-[11.5px] text-muted-foreground">{source}</p>}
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
      </div>
      {(onShare || onArchive) && (
        <div className="flex items-center gap-1.5 border-t border-hairline px-3 py-2">
          {onShare && (
            <button
              type="button"
              onClick={onShare}
              className="inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md text-[12px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
            >
              <Link2 className="size-3.5" />
              Copy link
            </button>
          )}
          {onArchive && (
            <button
              type="button"
              onClick={onArchive}
              title="Archive file (versions are kept and can be restored)"
              className="inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md text-[12px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
            >
              <Archive className="size-3.5" />
              Archive
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
