import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, CheckCircle2, Clock, RefreshCw, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { useApi } from "@/lib/useApi";
import { ProposalCard } from "@/components/brain/DiffView";
import {
  type BrainLogEntry,
  type BrainOverview,
  type BrainProposal,
  brainDecisionErrorMessage,
  brainFileHref,
  changeSource,
  changeWhat,
} from "@/lib/brain";
import { workspaceRepoKey } from "@/lib/workspaceRepo";
import { cn } from "@/lib/utils";

interface LinearProposal {
  id: string;
  action: "close" | "create";
  issue_id: string | null;
  issue_key: string;
  issue_title: string;
  issue_url: string | null;
  source: string | null;
  quote: string | null;
  occurred_at: string | null;
  confidence: number | null;
  model: string | null;
  reason: string | null;
  status: "pending" | "approved" | "auto_closed" | "dismissed" | "reopened";
  decided_at: string | null;
  created_at: string;
}

interface LinearSyncResponse {
  proposals: LinearProposal[];
  history: LinearProposal[];
  linear: { connected: boolean; reason?: string };
  jev_configured: boolean;
  table_ready?: boolean;
}

export default function ChangelogPage() {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"proposed" | "history" | "checks">("proposed");
  const [runningLinear, setRunningLinear] = useState(false);
  const [busyLinearId, setBusyLinearId] = useState<string | null>(null);

  const brainQuery = useQuery({
    queryKey: ["brain", ws],
    enabled: !!ws,
    staleTime: 20_000,
    queryFn: () => call<BrainOverview>("/api/brain"),
  });

  const changelogQuery = useQuery({
    queryKey: ["brain-changelog-page", ws],
    enabled: !!ws,
    staleTime: 20_000,
    queryFn: () =>
      call<{ changes?: Array<(BrainLogEntry & { kind?: string }) | { kind: "account"; id: string }> }>(
        "/api/brain/changelog?limit=80",
      ),
  });

  const linearQuery = useQuery({
    queryKey: ["linear-sync-proposals", ws],
    enabled: !!ws,
    staleTime: 20_000,
    queryFn: () => call<LinearSyncResponse>("/api/linear-sync/proposals").catch(() => null),
  });

  const proposals: BrainProposal[] = brainQuery.data?.proposals ?? [];
  const linearProposals: LinearProposal[] = linearQuery.data?.proposals ?? [];
  const linearHistory: LinearProposal[] = linearQuery.data?.history ?? [];
  const linearConnected = Boolean(linearQuery.data?.linear?.connected);
  const jevConfigured = Boolean(linearQuery.data?.jev_configured);
  const historyEntries = (changelogQuery.data?.changes ?? []).filter(
    (e): e is BrainLogEntry & { kind?: "file" } => e.kind !== "account" && "path" in e,
  );
  const rights = brainQuery.data?.rights ?? { read: true, propose: false, decide: false, write: false };

  const decide = async (p: BrainProposal, decision: "accept" | "dismiss") => {
    try {
      const r = await call<{ pending_review?: boolean; approvals_count?: number; approvals_required?: number }>(
        `/api/brain/proposals/${p.id}/${decision}`,
        { method: "POST", body: JSON.stringify(p.revision ? { expected_revision: p.revision } : {}) },
      );
      if (decision === "dismiss") toast("Dismissed proposal");
      else if (r?.pending_review) toast(`Approval recorded (${r.approvals_count ?? 1}/${r.approvals_required ?? 2}) — waiting for second reviewer`);
      else toast("Approved & merged into repo");
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["brain", ws] }),
        cache.invalidateQueries({ queryKey: ["brain-file", ws] }),
        cache.invalidateQueries({ queryKey: ["brain-skills", ws] }),
        cache.invalidateQueries({ queryKey: ["brain-approval-policy", ws] }),
        cache.invalidateQueries({ queryKey: ["brain-changelog", ws] }),
        cache.invalidateQueries({ queryKey: ["brain-changelog-page", ws] }),
        cache.invalidateQueries({ queryKey: workspaceRepoKey(ws) }),
      ]);
    } catch (e) {
      toast.error(brainDecisionErrorMessage(e));
    }
  };

  const actOnLinear = async (id: string, action: "approve" | "dismiss" | "reopen") => {
    setBusyLinearId(id);
    try {
      await call(`/api/linear-sync/proposals/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
        body: "{}",
      });
      toast(
        action === "approve"
          ? "Closed Linear issue"
          : action === "reopen"
            ? "Reopened Linear issue"
            : "Dismissed recommendation",
      );
      await cache.invalidateQueries({ queryKey: ["linear-sync-proposals", ws] });
    } catch (e: any) {
      toast.error(e?.message || `Could not ${action} Linear proposal`);
    } finally {
      setBusyLinearId(null);
    }
  };

  const runLinearCheck = async () => {
    setRunningLinear(true);
    try {
      const r = await call<{
        ran?: boolean;
        reason?: string;
        message?: string;
        proposals_created?: number;
        auto_closed?: number;
      }>("/api/linear-sync/run", { method: "POST", body: JSON.stringify({ lookbackHours: 48 }) });
      if (!r?.ran) {
        toast.info(r?.message || `Linear check skipped (${r?.reason || "not ready"})`);
      } else {
        toast.success(
          `Checked Linear — ${r.proposals_created ?? 0} proposed, ${r.auto_closed ?? 0} auto-closed`,
        );
      }
      await cache.invalidateQueries({ queryKey: ["linear-sync-proposals", ws] });
    } catch (e: any) {
      toast.error(e?.message || "Could not run Linear check");
    } finally {
      setRunningLinear(false);
    }
  };

  const totalProposed = proposals.length + linearProposals.length;
  const totalHistory = historyEntries.length + linearHistory.length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="mx-auto flex min-h-0 w-full max-w-[960px] flex-1 flex-col px-4 py-4 sm:px-6">
        {/* Clean Minimal Tabs */}
        <div className="mb-4 flex shrink-0 items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {(
              [
                { id: "proposed", label: `Proposed (${totalProposed})` },
                { id: "history", label: `History (${totalHistory})` },
                { id: "checks", label: "Data checks" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors",
                  tab === t.id
                    ? "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                    : "text-muted-foreground hover:bg-hover hover:text-foreground",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {linearConnected && (
              <button
                type="button"
                onClick={() => void runLinearCheck()}
                disabled={runningLinear}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-50"
              >
                <img src="/provider-logos/linear.svg" alt="" className="size-3.5" />
                {runningLinear ? (
                  <>
                    <RefreshCw className="size-3 animate-spin" />
                    <span>Checking…</span>
                  </>
                ) : (
                  <span>Run Linear check</span>
                )}
              </button>
            )}
            <span className="text-[12px] text-muted-foreground">Human-approved diffs only</span>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pb-8">
          {tab === "proposed" && (
            <div className="space-y-3">
              {linearProposals.map((lp) => {
                const pct = lp.confidence != null ? Math.round(Number(lp.confidence) * 100) : null;
                const busy = busyLinearId === lp.id;
                return (
                  <div
                    key={lp.id}
                    className="rounded-xl border border-hairline bg-card p-4 transition-colors"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                            <img src="/provider-logos/linear.svg" alt="" className="size-3" />
                            <span>Linear</span>
                          </span>
                          <span className="font-mono text-[12px] font-medium text-foreground">
                            {lp.issue_key}
                          </span>
                          <span className="truncate text-[13.5px] font-medium text-foreground">
                            {lp.action === "close" ? "Close" : "Create"} · {lp.issue_title}
                          </span>
                          {pct !== null && (
                            <span className="rounded-full bg-[#EAF6EE] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                              {pct}% confidence
                            </span>
                          )}
                        </div>
                        {lp.quote && (
                          <p className="mt-2 rounded-lg border border-hairline/70 bg-muted/25 px-3 py-2 text-[12.5px] leading-relaxed text-foreground/90">
                            <span className="font-medium capitalize text-muted-foreground">
                              {lp.source || "Activity"}:
                            </span>{" "}
                            “{lp.quote}”
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {lp.issue_url && (
                          <a
                            href={lp.issue_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-background px-2 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground"
                          >
                            Linear <ArrowUpRight className="size-3" />
                          </a>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void actOnLinear(lp.id, "dismiss")}
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40"
                        >
                          <X className="size-3.5" />
                          Dismiss
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void actOnLinear(lp.id, "approve")}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-[#066B39] px-2.5 text-[12px] font-medium text-white hover:bg-[#05582F] disabled:opacity-40"
                        >
                          <Check className="size-3.5" />
                          {lp.action === "close" ? "Approve & close" : "Create issue"}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              {brainQuery.isLoading ? (
                <div className="rounded-xl border border-hairline bg-card p-8 text-center text-[13px] text-muted-foreground">
                  Loading proposals…
                </div>
              ) : brainQuery.isError ? (
                <div className="rounded-xl border border-hairline bg-card p-8 text-center text-[13px] text-muted-foreground">
                  <p>Could not load pending proposals.</p>
                  <button type="button" onClick={() => void brainQuery.refetch()} className="mt-2 rounded-md border border-hairline px-3 py-1 text-[12px] text-foreground hover:bg-hover">
                    Retry
                  </button>
                </div>
              ) : totalProposed === 0 ? (
                <div className="rounded-xl border border-hairline bg-card p-10 text-center">
                  <CheckCircle2 className="mx-auto mb-2 size-6 text-[#066B39] dark:text-[#3DD68C]" />
                  <div className="text-[13.5px] font-medium text-foreground">All caught up</div>
                  <p className="mx-auto mt-1 max-w-[440px] text-[12.5px] text-muted-foreground">
                    No proposed Brain diffs or Linear issue updates are waiting right now. Root opens proposals automatically when customer calls, Slack, or CRM drift cross your evidence threshold.
                  </p>
                </div>
              ) : (
                proposals.map((p) => (
                  <ProposalCard
                    key={p.id}
                    p={p}
                    canDecide={rights.decide}
                    onDecide={decide}
                    onOpen={(path) => navigate(brainFileHref(path))}
                  />
                ))
              )}
            </div>
          )}

          {tab === "history" && (
            <div className="overflow-hidden rounded-xl border border-hairline bg-card">
              {changelogQuery.isError ? (
                <div className="p-8 text-center text-[13px] text-muted-foreground">
                  <p>Could not load commit history.</p>
                  <button type="button" onClick={() => void changelogQuery.refetch()} className="mt-2 rounded-md border border-hairline px-3 py-1 text-[12px] text-foreground hover:bg-hover">
                    Retry
                  </button>
                </div>
              ) : totalHistory === 0 ? (
                <div className="p-8 text-center text-[13px] text-muted-foreground">
                  No repo commits or Linear issue actions recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-hairline">
                  {linearHistory.map((lh) => {
                    const pct = lh.confidence != null ? Math.round(Number(lh.confidence) * 100) : null;
                    const canReopen = lh.status === "approved" || lh.status === "auto_closed";
                    return (
                      <div
                        key={`lin-${lh.id}`}
                        className="flex items-center justify-between gap-3 px-4 py-3 text-left"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                              <img src="/provider-logos/linear.svg" alt="" className="size-3" />
                              <span>{lh.issue_key}</span>
                            </span>
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {lh.issue_title}
                            </span>
                            <span
                              className={cn(
                                "rounded px-1.5 py-px text-[10.5px] font-medium",
                                lh.status === "auto_closed"
                                  ? "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                                  : lh.status === "dismissed"
                                    ? "bg-muted text-muted-foreground"
                                    : "bg-sky-500/12 text-sky-700 dark:text-sky-300",
                              )}
                            >
                              {lh.status === "auto_closed"
                                ? `Auto-closed${pct !== null ? ` · ${pct}% confidence` : ""}`
                                : lh.status === "approved"
                                  ? "Approved & closed"
                                  : lh.status === "reopened"
                                    ? "Reopened"
                                    : "Dismissed"}
                            </span>
                          </div>
                          {lh.quote && (
                            <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                              {lh.source || "Activity"}: “{lh.quote}”
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {canReopen && (
                            <button
                              type="button"
                              disabled={busyLinearId === lh.id}
                              onClick={() => void actOnLinear(lh.id, "reopen")}
                              className="inline-flex h-6 items-center gap-1 rounded-md border border-hairline px-2 text-[11px] font-medium text-foreground hover:bg-hover disabled:opacity-40"
                            >
                              <RotateCcw className="size-3" />
                              Reopen
                            </button>
                          )}
                          <span className="inline-flex items-center gap-1 text-[11.5px] text-muted-foreground">
                            <Clock className="size-3" />
                            {lh.decided_at || lh.created_at
                              ? new Date(lh.decided_at || lh.created_at).toLocaleDateString("en-GB", { day: "2-digit", month: "short" })
                              : "Recent"}
                          </span>
                        </div>
                      </div>
                    );
                  })}

                  {historyEntries.map((entry) => {
                    const src = changeSource(entry);
                    const sourceBadge =
                      src === "person" || src === "suggestion" ? "Person"
                      : src === "git" ? "Git"
                      : src === "agent" ? "Agent"
                      : "System";
                    const approvers = entry.approval?.reviewers?.length
                      ? [...new Set(entry.approval.reviewers.map((r) => r.name).filter(Boolean))]
                      : entry.approval?.reviewer_name
                        ? [entry.approval.reviewer_name]
                        : [];
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => navigate(brainFileHref(entry.path))}
                        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-hover/50"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                              {entry.path.replace(/^brain\//, "")}
                            </span>
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {entry.note || changeWhat(entry)}
                            </span>
                            {approvers.length > 0 && (
                              <span className="text-[11.5px] text-muted-foreground">
                                · Approved by {approvers.join(", ")}
                              </span>
                            )}
                            {entry.approval?.unreviewed && (
                              <span className="rounded bg-amber-500/15 px-1.5 py-px text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                                Unreviewed (system)
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                            <span>{entry.author || "Root"}</span>
                            <span className="rounded bg-muted px-1 py-px text-[10px] font-medium text-muted-foreground/90">
                              {sourceBadge}
                            </span>
                          </div>
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-muted-foreground">
                          <Clock className="size-3" />
                          {entry.created_at
                            ? new Date(entry.created_at).toLocaleDateString("en-GB", { day: "2-digit", month: "short" })
                            : "Recent"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === "checks" && (
            <div className="overflow-hidden rounded-xl border border-hairline bg-card">
              <div className="divide-y divide-hairline">
                {[
                  {
                    name: "Linear issue sync",
                    detail: linearConnected
                      ? jevConfigured
                        ? "Matches Slack, email, and call observations against open Linear issues with confidence scoring"
                        : "Linear is connected. Set OPENROUTER_API_KEY on the API server to enable confidence scoring."
                      : "Connect Linear in Settings → Connections → Product development to enable issue reconciliation.",
                    passing: linearConnected && jevConfigured,
                  },
                  {
                    name: "Internal vs. External call classifier",
                    detail: "Separates Internal calls & Networking calls from Customer Voice & CRM writebacks",
                    passing: true,
                  },
                  {
                    name: "Human-approval branch protection",
                    detail: "Agents propose diffs to Brain markdown files; humans approve before merge",
                    passing: true,
                  },
                  {
                    name: "Member-level book visibility",
                    detail: "Voice evidence, activities, and proposals enforce workspace book permissions",
                    passing: true,
                  },
                ].map((c) => (
                  <div key={c.name} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div>
                      <div className="text-[13px] font-medium text-foreground">{c.name}</div>
                      <div className="mt-0.5 text-[12px] text-muted-foreground">{c.detail}</div>
                    </div>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium",
                        c.passing
                          ? "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                          : "bg-amber-500/12 text-amber-700 dark:text-amber-300",
                      )}
                    >
                      {c.passing ? <Check className="size-3" /> : <Clock className="size-3" />}
                      {c.passing ? "Active" : "Setup needed"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
