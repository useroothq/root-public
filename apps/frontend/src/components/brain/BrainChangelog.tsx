// The Brain's changelog (GET-1423). Our own table, as the Inbox (logdrawer Grid: icon headings,
// sticky header, each day a quiet group row), with Swan's hover (GET-1466): hovering a row shows the
// file as it reads now. Since GET-1467 account updates are in it too: an account's memory written or
// rewritten, one row per account per run, its logo, its points in the hover. A click opens the file
// at that version, or the account. Since GET-1602 the learning loops are tagged: accepted suggestions born from
// evidence and account updates read "Learning loops", and one chip shows only those. Since GET-1744 an
// archive suggestion waits on top for Accept / Dismiss, and the row that archived a file has Restore (admins).
import { useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowUpRight, Clock, FileText, Folder, GitCommitHorizontal, RefreshCw, RotateCcw, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Prose } from "@/components/AgentMarkdown";
import { FileName } from "@/components/brain/BrainPanel";
import { ProposalCard } from "@/components/brain/DiffView";
import { AccountTile } from "@/components/pipeline/DealBits";
import { useApi } from "@/lib/useApi";
import { Grid, td } from "@/components/logdrawer/table";
import { accountPath } from "@/components/record/listOrder";
import { time } from "@/lib/format";
import { cn } from "@/lib/utils";
import { brainVersionHref, byDay, changeSource, changeStat, changeWhat, changeWhere, changeWho, isLearningLoop, readableBody, withBrainParam, type BrainFile, type BrainFolder, type BrainLogEntry, type BrainProposal } from "@/lib/brain";

/** An account's facts changing in the Context Graph (GET-1467). */
export type AccountLogEntry = {
  id: string; kind: "account"; entity_id: string; name: string; domain: string | null;
  created_at: string; edits: number; created: boolean; points: { topic: string | null; text: string }[];
};
type Entry = (BrainLogEntry & { kind?: "file" }) | AccountLogEntry;
const isAccount = (c: Entry): c is AccountLogEntry => c.kind === "account";

/** What an account row says changed. Pure. */
export function accountWhat(c: Pick<AccountLogEntry, "edits" | "created">): string {
  const n = c.edits;
  return c.created ? `${n} new fact${n === 1 ? "" : "s"}` : `Updated ${n} point${n === 1 ? "" : "s"}`;
}

export function BrainChangelog({ folders, proposals = [], canDecide = false, canWrite = false, onDecide, onOpen, tabsSlot, brainSlug = null }: {
  folders: BrainFolder[]; proposals?: BrainProposal[]; canDecide?: boolean; canWrite?: boolean;
  onDecide?: (p: BrainProposal, d: "accept" | "dismiss") => Promise<void> | void; onOpen?: (path: string) => void;
  tabsSlot?: HTMLSpanElement | null; brainSlug?: string | null;
}) {
  const { ws, call } = useApi();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const archives = proposals.filter((p) => p.archive);
  const decide = async (p: BrainProposal, d: "accept" | "dismiss") => { await onDecide?.(p, d); await cache.invalidateQueries({ queryKey: ["brain-changelog", ws] }); };
  const restore = async (path: string) => {
    try {
      await call(withBrainParam("/api/brain/file/restore", brainSlug), { method: "POST", body: JSON.stringify({ path, ...(brainSlug ? { brain: brainSlug } : {}) }) });
      toast(`Restored ${path.split("/").pop()}`);
      await Promise.all([cache.invalidateQueries({ queryKey: ["brain-changelog", ws] }), cache.invalidateQueries({ queryKey: ["brain", ws] }), cache.invalidateQueries({ queryKey: ["brain-file", ws] })]);
    } catch { toast.error("Couldn't restore"); }
  };
  const [limit, setLimit] = useState(100);
  const q = useQuery({ queryKey: ["brain-changelog", ws, brainSlug, limit], enabled: !!ws, refetchInterval: 15_000, placeholderData: (prev) => prev,
    queryFn: () => call<{ changes: Entry[] }>(withBrainParam(`/api/brain/changelog?limit=${limit}`, brainSlug)).then((r) => r.changes ?? []) });
  const [loopsOnly, setLoopsOnly] = useState(false);
  const all = q.data ?? [];
  const rows = loopsOnly ? all.filter(isLearningLoop) : all;
  const open = (c: Entry) => navigate(isAccount(c) ? accountPath(c.entity_id) : withBrainParam(brainVersionHref(c.path, c.id), brainSlug));
  const loopCount = all.filter(isLearningLoop).length;
  const filterControls = (
    <div className="root-pill-group text-[11.5px]">
      <button
        type="button"
        onClick={() => setLoopsOnly(false)}
        className={cn("rounded-md px-2.5 py-0.5 transition-colors", !loopsOnly ? "root-pill-active" : "text-muted-foreground hover:text-foreground")}
      >
        All <span className="ml-0.5 tabular-nums text-muted-foreground">{all.length}</span>
      </button>
      <button
        type="button"
        onClick={() => setLoopsOnly(true)}
        className={cn("inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 transition-colors", loopsOnly ? "root-pill-active" : "text-muted-foreground hover:text-foreground")}
      >
        <RefreshCw className="size-3" />
        Learning loops
        {loopCount > 0 && <span className="ml-0.5 tabular-nums text-muted-foreground">{loopCount}</span>}
      </button>
    </div>
  );
  return (
    <div className="h-full min-w-0 overflow-auto">
      {tabsSlot ? createPortal(filterControls, tabsSlot) : (
        <div className="flex items-center justify-between gap-2 border-b border-hairline px-4 py-2">
          {filterControls}
        </div>
      )}
      {archives.length > 0 && !loopsOnly && (
        <section aria-label="Suggested to archive" className="flex flex-col gap-3 px-4 py-3">
          {archives.map((p) => <ProposalCard key={p.id} p={p} compact canDecide={canDecide} onDecide={decide} onOpen={onOpen} />)}
        </section>
      )}
      <Grid cols={[
        { label: "When", icon: Clock, w: 96 }, { label: "File", icon: FileText, w: 260 }, { label: "Change", icon: GitCommitHorizontal },
        { label: "Owner", icon: User, w: 160 }, { label: "Destination", icon: Folder, w: 170 },
      ]} minWidth={760} resizeKey="brain-changelog" loading={q.isLoading}
        empty={q.error ? "Could not load the changelog." : loopsOnly ? "Nothing learned yet." : "No changes yet."}>
        {byDay(rows).flatMap((g) => [
          <tr key={`day-${g.day}`} aria-label={g.day}>
            <td colSpan={5} className="h-[30px] border-b border-hairline bg-muted/30 px-3 text-[11.5px] font-medium text-muted-foreground">{g.day}</td>
          </tr>,
          ...g.rows.map((c) => <Row key={c.id} c={c} folders={folders} onOpen={() => open(c)} onRestore={canWrite ? restore : undefined} />),
        ])}
      </Grid>
      {all.length >= limit && limit < 500 && (
        <div className="flex justify-center py-3"><Button size="sm" variant="ghost" onClick={() => setLimit((n) => Math.min(500, n + 100))}>Show more</Button></div>
      )}
    </div>
  );
}

function Row({ c, folders, onOpen, onRestore }: { c: Entry; folders: BrainFolder[]; onOpen: () => void; onRestore?: (path: string) => void }) {
  const account = isAccount(c);
  const restorable = !account && !!c.archived && !!c.file_archived && !!onRestore;
  const what = account ? accountWhat(c) : changeWhat(c);
  const stat = account ? null : changeStat(c);
  const src = account ? "learning" : changeSource(c);
  const sourceBadge = account ? "System" : src === "person" ? "Person" : src === "git" ? "Git" : src === "agent" ? "Agent" : src === "learning" ? "System" : src === "setup" ? "System" : src === "workflow" ? "System" : src === "suggestion" ? "Person" : "System";
  const approvers = !account && c.approval?.reviewers?.length
    ? [...new Set(c.approval.reviewers.map((r) => r.name).filter(Boolean))]
    : !account && c.approval?.reviewer_name
      ? [c.approval.reviewer_name]
      : [];
  return (
    <HoverCard openDelay={350} closeDelay={80}>
      <HoverCardTrigger asChild>
        <tr onClick={onOpen} onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }} tabIndex={0} title={account ? undefined : c.note ?? undefined}
          className="cursor-pointer outline-none hover:bg-hover focus-visible:bg-hover">
          <td className={cn(td, "tabular-nums text-muted-foreground")}>{time(c.created_at)}</td>
          <td className={cn(td, "text-foreground")}>
            {account
              ? <span className="inline-flex min-w-0 items-center gap-2"><AccountTile name={c.name} domain={c.domain} size={18} /><span className="truncate font-medium">{c.name}</span></span>
              : <FileName f={{ path: c.path }} />}
          </td>
          <td className={cn(td, "text-ink-2")}>
            <span>{what}</span>
            {stat && !what.startsWith("+") && !restorable && <span className="ml-2 font-mono text-[11.5px] text-muted-foreground/80">{stat}</span>}
            {approvers.length > 0 && (
              <span className="ml-2 text-[11.5px] text-muted-foreground">
                · Approved by {approvers.join(", ")}
              </span>
            )}
            {!account && c.approval?.unreviewed && (
              <span className="ml-2 inline-flex items-center rounded bg-amber-500/15 px-1.5 py-px text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                Unreviewed (system)
              </span>
            )}
            {restorable && (
              <button type="button" onClick={(e) => { e.stopPropagation(); onRestore!(c.path); }}
                className="ml-2 inline-flex h-6 items-center gap-1 rounded-md border border-border/70 px-1.5 text-[11.5px] text-foreground transition-colors hover:bg-hover">
                <RotateCcw className="size-3" />Restore
              </button>
            )}
          </td>
          <td className={cn(td, "text-muted-foreground")}>
            <span className="inline-flex items-center gap-1.5">
              <span className={cn("size-1.5 shrink-0 rounded-full", account || isLearningLoop(c) ? "bg-[#066B39]" : src === "git" ? "bg-amber-500" : src === "agent" ? "bg-blue-500" : "bg-muted-foreground/45")} />
              <span className="truncate">{account ? "Learning loops" : changeWho(c)}</span>
              <span className="rounded bg-muted px-1 py-px text-[10px] font-medium text-muted-foreground/90">{sourceBadge}</span>
            </span>
          </td>
          <td className={cn(td, "text-muted-foreground")}>{account ? "Context Graph" : changeWhere(c.path, folders)}</td>
        </tr>
      </HoverCardTrigger>
      <HoverCardContent side="top" align="start" sideOffset={4} className="w-[420px] overflow-hidden p-0">
        {account ? <AccountPreview c={c} onOpen={onOpen} /> : <FilePreview path={c.path} onOpen={onOpen} />}
      </HoverCardContent>
    </HoverCard>
  );
}

function Head({ icon, title, sub }: { icon: React.ReactNode; title: string; sub: string }) {
  return (
    <div className="flex items-start gap-2.5 border-b border-border/70 px-4 py-3">
      {icon}
      <div className="min-w-0">
        <p className="truncate text-[13.5px] font-medium">{title}</p>
        <p className="truncate font-mono text-[11.5px] text-muted-foreground">{sub}</p>
      </div>
    </div>
  );
}

function OpenBar({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen}
      className="flex w-full items-center gap-1.5 border-t border-border/70 px-4 py-2.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-hover">
      <ArrowUpRight className="size-3.5" />Open
    </button>
  );
}

/** The file as it reads now. Loaded when the card opens. */
function FilePreview({ path, onOpen }: { path: string; onOpen: () => void }) {
  const { ws, call } = useApi();
  const q = useQuery({ queryKey: ["brain-file", ws, path], enabled: !!ws, staleTime: 30_000,
    queryFn: () => call<{ file: BrainFile }>(`/api/brain/file?path=${encodeURIComponent(path)}`).then((r) => r.file) });
  const text = readableBody(q.data?.body);
  return (
    <>
      <Head icon={<FileText className="mt-0.5 size-4 flex-shrink-0 text-muted-foreground" />} title={path.split("/").pop() ?? path} sub={`/${path}`} />
      <div className="relative max-h-[300px] overflow-hidden px-4 py-3">
        {q.isLoading ? <p className="text-[12.5px] text-muted-foreground">Loading…</p>
          : !text ? <p className="text-[12.5px] text-muted-foreground">Nothing written yet.</p>
          : <>{q.data?.title && <h3 className="mb-1.5 text-[17px] font-semibold tracking-[-0.015em]">{q.data.title}</h3>}<Prose text={text} doc /></>}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-popover to-transparent" />
      </div>
      <OpenBar onOpen={onOpen} />
    </>
  );
}

/** What changed on the account: its points, by topic. */
function AccountPreview({ c, onOpen }: { c: AccountLogEntry; onOpen: () => void }) {
  return (
    <>
      <Head icon={<span className="mt-0.5 flex-shrink-0"><AccountTile name={c.name} domain={c.domain} size={18} /></span>} title={c.name} sub={c.domain ?? "Context Graph"} />
      <div className="relative max-h-[300px] overflow-hidden px-4 py-3">
        <ul className="flex flex-col gap-2.5">
          {c.points.map((p, i) => (
            <li key={i} className="text-[13px] leading-relaxed">
              {p.topic && <span className="mr-1.5 font-medium text-foreground">{p.topic}:</span>}
              <span className="text-ink-2">{p.text}</span>
            </li>
          ))}
        </ul>
        {c.edits > c.points.length && <p className="mt-2 text-[12px] text-muted-foreground">and {c.edits - c.points.length} more</p>}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-popover to-transparent" />
      </div>
      <OpenBar onOpen={onOpen} />
    </>
  );
}
