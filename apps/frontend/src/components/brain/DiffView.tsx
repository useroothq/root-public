// A suggested update to a GTM Brain file as a diff (GET-1410): added lines green, removed lines red, long
// unchanged runs folded. The diff comes from the API (core lineDiff), so the app and agents see the same.
// A NEW file is no diff (GET-1425): it reads as the document it would be (its title, first lines and
// sections, "+106 lines"), or in full on its own page, never its YAML front matter.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, Bot, Check, CheckCircle2, Clock, Network, ShieldCheck, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { MarkdownEditor } from "@/components/brain/MarkdownEditor";
import { useAuth } from "@/contexts/AuthContext";
import { useApi } from "@/lib/useApi";
import { splitFrontMatter } from "@/lib/markdownDoc";
import { archiveLine, diffStatText, mergeLine, newFileOutline, proposalGovernanceSummary, proposalTag, type BrainArchive, type BrainProposal, type BrainSummary, type DiffLine } from "@/lib/brain";

export function DiffLines({ diff, max = 40 }: { diff: DiffLine[]; max?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? diff : diff.slice(0, max);
  return (
    <div className="overflow-x-auto rounded-md border border-hairline bg-background font-mono text-[12px] leading-[1.6]">
      {shown.map((d, i) => d.op === "…"
        ? <div key={i} className="select-none px-3 py-0.5 text-muted-foreground/70">… {d.count} unchanged line{d.count === 1 ? "" : "s"}</div>
        : <div key={i} className={cn("whitespace-pre-wrap break-words px-3",
            d.op === "+" && "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
            d.op === "-" && "bg-red-500/10 text-red-800 line-through decoration-red-500/40 dark:text-red-300")}>
            <span aria-hidden className="mr-2 inline-block w-2 select-none text-muted-foreground/70">{d.op === "=" ? " " : d.op}</span>{d.text || " "}
          </div>)}
      {diff.length > max && !all && (
        <button type="button" onClick={() => setAll(true)} className="w-full px-3 py-1 text-left text-[12px] text-muted-foreground hover:text-foreground">Show all {diff.length} lines</button>
      )}
    </div>
  );
}

/** A new file as the document it would be: title, first lines, sections. */
export function NewFilePreview({ body, title, onOpen }: { body: string | null; title: string; onOpen?: () => void }) {
  const o = newFileOutline(body, title);
  return (
    <div className="rounded-md border border-hairline bg-background px-4 py-3">
      {onOpen
        ? <button type="button" onClick={onOpen} className="text-left text-[15px] font-semibold tracking-[-0.01em] text-foreground hover:underline">{o.title}</button>
        : <p className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">{o.title}</p>}
      {o.lead && <p className="mt-1 line-clamp-2 text-[13px] leading-[1.55] text-ink-2">{o.lead}</p>}
      {o.sections.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1">
          {o.sections.slice(0, 8).map((h) => <li key={h} className="rounded border border-border/60 px-1.5 py-px text-[11.5px] text-muted-foreground">{h}</li>)}
          {o.sections.length > 8 && <li className="px-1 text-[11.5px] text-muted-foreground">+{o.sections.length - 8}</li>}
        </ul>
      )}
    </div>
  );
}

type MemberRow = {
  user_id?: string;
  id?: string;
  name?: string | null;
  email?: string | null;
  users?: { id?: string; name?: string | null; email?: string | null } | null;
};

/** One suggested update: what and why, proposer & reviewer status, diff, Accept and Dismiss. `full`: a new file in full. */
export function ProposalCard({ p, canDecide, onDecide, onOpen, compact = false, full = false }: {
  p: BrainProposal; canDecide: boolean; onDecide: (p: BrainProposal, d: "accept" | "dismiss") => Promise<void> | void; onOpen?: (path: string) => void; compact?: boolean; full?: boolean;
}) {
  const { userData } = useAuth();
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);

  const brainsQuery = useQuery({
    queryKey: ["brains", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: () => call<{ brains: BrainSummary[] }>("/api/brains").catch(() => ({ brains: [] })),
  });
  const allBrains = brainsQuery.data?.brains ?? [];
  const currentBrain = allBrains.length > 1
    ? (allBrains.find((b) => b.id === p.brain_id) ?? allBrains.find((b) => b.is_default) ?? allBrains[0] ?? null)
    : null;
  const otherBrains = currentBrain ? allBrains.filter((b) => b.id !== currentBrain.id) : [];

  const moveBrain = async (target: BrainSummary) => {
    setBusy(true);
    try {
      await call(`/api/brain/proposals/${p.id}/reassign`, {
        method: "POST",
        body: JSON.stringify({ brain: target.slug }),
      });
      toast(`Moved to ${target.name}`);
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["brains", ws] }),
        cache.invalidateQueries({ queryKey: ["brain", ws] }),
        cache.invalidateQueries({ queryKey: ["brain-file", ws] }),
        cache.invalidateQueries({ queryKey: ["brain-changelog", ws] }),
      ]);
    } catch (e) {
      const msg = String((e as Error)?.message ?? "");
      toast.error(msg.includes("proposal_exists_in_target_brain") ? `An open update for this path already exists in ${target.name}` : `Couldn't move to ${target.name}`);
    } finally {
      setBusy(false);
    }
  };

  const membersQuery = useQuery({
    queryKey: ["proposal-members", ws],
    enabled: !!ws,
    staleTime: 60_000,
    queryFn: () => call<{ members?: MemberRow[] }>(`/api/workspaces/${ws}/members`).catch(() => ({ members: [] })),
  });

  const nameForUser = (id: string | null | undefined): string | null => {
    if (!id) return null;
    if (userData?.user?.id === id) {
      return userData.user.name || userData.user.email?.split("@")[0] || "You";
    }
    const found = (membersQuery.data?.members ?? []).find((m) => (m.user_id ?? m.id) === id);
    if (!found) return null;
    return found.name || found.users?.name || found.email?.split("@")[0] || found.users?.email?.split("@")[0] || null;
  };

  const tag = proposalTag(p);
  const gov = proposalGovernanceSummary(p);
  const currentUserId = userData?.user?.id ?? null;
  const authorUserId = p.created_by ?? p.governance?.author_user_id ?? null;
  const authorKind = p.created_by_kind ?? p.governance?.author_kind ?? null;
  const proposerName =
    p.origin === "person" || authorKind === "person"
      ? nameForUser(authorUserId) || "Teammate"
      : p.origin === "setup" || p.origin === "workflow" || p.origin === "tidy" || authorKind === "system" || tag.origin === "Learning loops"
        ? "System"
        : p.origin === "agent" || authorKind === "agent"
          ? "Agent"
          : tag.origin === "Suggested"
            ? "System"
            : tag.origin;
  const ProposerIcon = proposerName === "Agent" || proposerName === "System" ? Bot : UserRound;

  const alreadyApprovedByMe = !!currentUserId && gov.activeReviewerIds.includes(currentUserId);
  const authoredByMeNeedsOther = !!currentUserId && gov.requiresOther && authorUserId === currentUserId;
  const blockedReason = alreadyApprovedByMe
    ? "You approved · waiting for 2nd reviewer"
    : authoredByMeNeedsOther
      ? "Waiting for another reviewer"
      : null;

  const approvedReviewers = gov.activeReviewerIds.map((id) => ({
    id,
    name: id === currentUserId ? "You" : nameForUser(id) || "Reviewer",
  }));
  const pendingSlots = gov.modeLabel ? Math.max(0, gov.required - approvedReviewers.length) : 0;

  const isNew = !p.archive && (p.kind === "new" || !String(p.base_body ?? "").trim());
  const act = async (d: "accept" | "dismiss") => { setBusy(true); try { await onDecide(p, d); } finally { setBusy(false); } };
  return (
    <article className="rounded-lg border border-border/70 bg-card">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-4 pb-2 pt-3">
        <span className="rounded border border-border/70 px-1.5 py-px text-[11px] text-muted-foreground">{tag.kind}</span>
        {p.archive ? <span className="min-w-0 truncate text-[12.5px] font-medium text-foreground">{archiveLine(p.archive)}</span>
          : onOpen
          ? <button type="button" onClick={() => onOpen(p.path)} className="min-w-0 truncate font-mono text-[12.5px] text-foreground hover:underline">{p.path.replace(/^brain\//, "")}</button>
          : <span className="min-w-0 truncate font-mono text-[12.5px] text-foreground">{p.path.replace(/^brain\//, "")}</span>}
        {!p.archive && <span className="text-[12px] tabular-nums text-muted-foreground">{isNew ? `+${p.diff_stat?.added ?? 0} lines` : diffStatText(p.diff_stat)}</span>}
        <span className="inline-flex items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 text-[11px] text-muted-foreground">
          <ProposerIcon className="size-3" />
          <span>Proposed by <span className="font-medium text-foreground">{proposerName}</span></span>
        </span>
        {currentBrain && (
          <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background px-2 py-0.5 text-[11px] font-medium text-foreground/80">
            <Network className="size-3 text-muted-foreground" />
            {currentBrain.name}
          </span>
        )}
        <span className="flex-1" />
        {gov.modeLabel && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
              <ShieldCheck className="size-3" />
              {gov.modeLabel}
              {gov.required > 1 && <span className="tabular-nums">· {gov.activeCount}/{gov.required}</span>}
            </span>
            {approvedReviewers.map((rev) => (
              <span
                key={rev.id}
                className="inline-flex items-center gap-1 rounded-full bg-[#EAF6EE] px-2 py-0.5 text-[11px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
              >
                <CheckCircle2 className="size-3" />
                {rev.name}
              </span>
            ))}
            {Array.from({ length: pendingSlots }).map((_, idx) => (
              <span
                key={`pending-${idx}`}
                className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background px-2 py-0.5 text-[11px] text-muted-foreground"
              >
                <Clock className="size-3" />
                {authoredByMeNeedsOther && idx === 0
                  ? "Other reviewer"
                  : gov.required > 1
                    ? `Waiting (${approvedReviewers.length + idx + 1}/${gov.required})`
                    : "Waiting"}
              </span>
            ))}
          </div>
        )}
      </header>
      {p.merge && <p className="px-4 pb-1 font-mono text-[12px] text-foreground">{mergeLine(p.merge)}</p>}
      {(p.reason || p.evidence_line || gov.shortRevision) && (
        <p className="px-4 pb-2 text-[12.5px] text-muted-foreground">
          {[p.reason, p.evidence_line].filter(Boolean).join(" · ")}
          {gov.shortRevision && (
            <span className="ml-1.5 font-mono text-[11px] text-muted-foreground/75">rev {gov.shortRevision}</span>
          )}
        </p>
      )}
      <div className="px-4 pb-3">
        {p.archive ? <ArchiveFiles a={p.archive} p={p} onOpen={onOpen} />
          : !isNew ? <DiffLines diff={p.diff} max={compact ? 14 : 40} />
          : full ? <div className="rounded-md border border-hairline bg-background px-5 py-4 [&_.ProseMirror]:!min-h-0"><MarkdownEditor markdown={splitFrontMatter(p.body ?? "").body} editable={false} onChange={() => {}} /></div>
          : <NewFilePreview body={p.body} title={p.title} onOpen={onOpen ? () => onOpen(p.path) : undefined} />}
      </div>
      {canDecide && (
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-4 py-2">
          <div className="text-[11.5px] text-muted-foreground">
            {blockedReason ?? (gov.required > 1 && gov.activeCount === 1 ? "1 of 2 approvals recorded — your approval completes this change" : "")}
          </div>
          <div className="flex items-center gap-1.5">
            {otherBrains.map((target) => (
              <button
                key={target.id}
                type="button"
                disabled={busy}
                onClick={() => moveBrain(target)}
                title={`Move suggestion to ${target.name}`}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-border/60 px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50"
              >
                <ArrowRightLeft className="size-3" />
                Move to {target.name}
              </button>
            ))}
            <button type="button" disabled={busy} onClick={() => act("dismiss")} aria-label={`Dismiss ${p.path}`}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50"><X className="size-3.5" />Dismiss</button>
            {!blockedReason && (
              <button type="button" disabled={busy} onClick={() => act("accept")}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-border/70 px-2 text-[12px] text-foreground transition-colors hover:bg-hover disabled:opacity-50">
                <Check className="size-3.5" />
                {gov.required > 1 && gov.activeCount === 0 ? "Approve (1/2)" : "Approve"}
              </button>
            )}
          </div>
        </footer>
      )}
    </article>
  );
}

/**
 * What an archive suggestion takes out (GET-1744): each file, and the text going away on demand. Archived
 * files leave the map, search and context, keep their versions, and come back from the changelog.
 */
function ArchiveFiles({ a, p, onOpen }: { a: BrainArchive; p: BrainProposal; onOpen?: (path: string) => void }) {
  const [text, setText] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-1">
        {a.paths.map((path) => (
          <li key={path} className="font-mono text-[12.5px] text-foreground">
            {onOpen ? <button type="button" onClick={() => onOpen(path)} className="hover:underline">{path.replace(/^brain\//, "")}</button> : path.replace(/^brain\//, "")}
          </li>
        ))}
      </ul>
      <p className="text-[12px] text-muted-foreground">Archived files leave the map, search and context. Their versions are kept and you can restore them from the changelog.</p>
      {p.diff.length > 0 && (text
        ? <DiffLines diff={p.diff} max={40} />
        : <button type="button" onClick={() => setText(true)} className="self-start text-[12px] text-muted-foreground hover:text-foreground">Show the text of {p.path.split("/").pop()}</button>)}
    </div>
  );
}
