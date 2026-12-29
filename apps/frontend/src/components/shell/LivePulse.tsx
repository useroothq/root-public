import React, { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useApi } from "@/lib/useApi";
import { useTeamWorkflowList } from "@/components/workflows/useTeamWorkflows";
import { cn } from "@/lib/utils";

type PulseItem = {
  id: string;
  label: string;
  detail: string;
  state: "running" | "done" | "attention";
  ago: string;
  href?: string;
};

type ConnectionRow = {
  id: string;
  provider?: { display_name?: string };
  last_synced_at?: string | null;
};

function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "just now";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function useLivePulse() {
  const { ws, call } = useApi();
  const { data: wfData } = useTeamWorkflowList();
  const workflows = wfData?.workflows ?? [];

  const connsQ = useQuery({
    queryKey: ["pulse-connections", ws],
    enabled: !!ws,
    staleTime: 25_000,
    queryFn: () =>
      call<{ connections: ConnectionRow[] }>(`/api/workflow-providers/connections?workspace_id=${encodeURIComponent(ws ?? "")}`).catch(() => ({
        connections: [],
      })),
  });

  const brainQ = useQuery({
    queryKey: ["pulse-brain", ws],
    enabled: !!ws,
    staleTime: 25_000,
    queryFn: () =>
      call<{ counts?: { proposed?: number }; proposed_count?: number }>("/api/brain").catch(() => null),
  });

  const proposed = brainQ.data?.counts?.proposed ?? brainQ.data?.proposed_count ?? 0;
  const conns = connsQ.data?.connections ?? [];
  const latestSync = conns
    .map((c) => c.last_synced_at)
    .filter((d): d is string => !!d)
    .sort()
    .reverse()[0];

  const triggerCheck = () => {
    void connsQ.refetch();
    void brainQ.refetch();
  };

  const activeWorkflow = workflows.find((w) => w.last_status === "running");

  const items: PulseItem[] = [];
  if (activeWorkflow) {
    items.push({
      id: `wf-${activeWorkflow.id}`,
      label: activeWorkflow.name || "Workflow running",
      detail: "Running now",
      state: "running",
      ago: "now",
      href: "/",
    });
  }

  if (proposed > 0) {
    items.push({
      id: "proposed",
      label: `${proposed} proposed ${proposed === 1 ? "update" : "updates"} ready`,
      detail: "Backed by call and email evidence",
      state: "attention",
      ago: "waiting",
      href: "/changelog",
    });
  }

  const recentWf = workflows.find((w) => w.last_run_at && w.last_status !== "running");
  if (recentWf?.last_run_at) {
    items.push({
      id: `recent-${recentWf.id}`,
      label: recentWf.name || "Scheduled brief",
      detail: recentWf.last_status === "failed" ? "Needs review" : "Completed",
      state: recentWf.last_status === "failed" ? "attention" : "done",
      ago: relativeTime(recentWf.last_run_at),
      href: "/activities",
    });
  }

  if (conns.length > 0) {
    items.push({
      id: "sync-health",
      label: `${conns.length} ${conns.length === 1 ? "source" : "sources"} connected`,
      detail: latestSync ? `Last synced ${relativeTime(latestSync)}` : "Waiting for first sync",
      state: "done",
      ago: latestSync ? relativeTime(latestSync) : "pending",
      href: "/settings?section=integrations",
    });
  }

  const running = items.find((i) => i.state === "running") ?? null;
  const attentionCount = items.filter((i) => i.state === "attention").length;

  return {
    running,
    items,
    proposed,
    attentionCount,
    connectedCount: conns.length,
    latestSyncAgo: latestSync ? relativeTime(latestSync) : null,
    triggerCheck,
  };
}

/** Top-right Activities & live status trigger (opens Activities table directly). */
export function LivePulsePill() {
  const { running, attentionCount, latestSyncAgo } = useLivePulse();
  const navigate = useNavigate();

  return (
    <button
      type="button"
      onClick={() => navigate("/activities")}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium transition-colors",
        running
          ? "bg-emerald-500/[0.09] text-emerald-700 dark:text-emerald-300"
          : attentionCount > 0
            ? "bg-amber-500/[0.09] text-amber-800 dark:text-amber-300"
            : "text-[#2F2E2B] hover:bg-hover hover:text-[#111315] dark:text-muted-foreground dark:hover:text-foreground",
      )}
      title="Open Root Activities"
    >
      {running ? (
        <>
          <span className="relative flex size-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-75" />
            <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
          </span>
          <span className="max-w-[160px] truncate">{running.label}</span>
        </>
      ) : latestSyncAgo ? (
        <>
          <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" strokeWidth={1.9} />
          <span className="hidden sm:inline">Activities · {latestSyncAgo}</span>
        </>
      ) : (
        <>
          <Activity className="size-3.5 text-muted-foreground" strokeWidth={1.9} />
          <span className="hidden sm:inline">Activities</span>
        </>
      )}
    </button>
  );
}

/** Upgraded Live Pulse card embedded at the top of the Home right sidebar. */
export function HomeLivePulseCard() {
  const { running, items, triggerCheck } = useLivePulse();

  return (
    <div className="root-card overflow-hidden">
      <div className="flex items-center justify-between border-b border-hairline px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <span className="relative flex size-2">
            {running && (
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-75" />
            )}
            <span
              className={cn(
                "relative inline-flex size-2 rounded-full",
                running ? "bg-emerald-500" : "bg-[#22A055]",
              )}
            />
          </span>
          <span className="text-[12.5px] font-semibold text-foreground">
            {running ? "Working right now" : "Engine healthy"}
          </span>
        </div>
        <button
          type="button"
          onClick={triggerCheck}
          disabled={!!running}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50"
          title="Run verification check"
        >
          <RefreshCw className={cn("size-3", running && "animate-spin")} />
          <span>{running ? "Live" : "Check"}</span>
        </button>
      </div>
      <div className="divide-y divide-hairline">
        {items.slice(0, 3).map((item) => {
          const row = (
            <div className="flex items-start gap-2.5 px-3.5 py-2 text-[12px] transition-colors hover:bg-hover/50">
              <span className="mt-0.5 shrink-0">
                {item.state === "running" ? (
                  <Loader2 className="size-3.5 animate-spin text-emerald-600 dark:text-emerald-400" />
                ) : item.state === "attention" ? (
                  <AlertTriangle className="size-3.5 text-amber-500" />
                ) : (
                  <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-foreground">{item.label}</span>
                  <span className="shrink-0 text-[10.5px] text-muted-foreground">{item.ago}</span>
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">{item.detail}</span>
              </span>
            </div>
          );
          return item.href ? (
            <Link key={item.id} to={item.href} className="block no-underline">
              {row}
            </Link>
          ) : (
            <div key={item.id}>{row}</div>
          );
        })}
      </div>
    </div>
  );
}
