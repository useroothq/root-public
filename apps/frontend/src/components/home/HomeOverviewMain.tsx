import React, { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowUpRight, GitPullRequest } from "lucide-react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { useApi } from "@/lib/useApi";
import { type BrainOverview } from "@/lib/brain";
import { cn } from "@/lib/utils";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKS = 36;

type LiveActivity = {
  id: string;
  title: string;
  tag: string;
  isInternal?: boolean;
  date: string;
  account: string;
  source: string;
  summary: string;
};

type LiveVoiceTheme = {
  id: string;
  title: string;
  evidenceCount: number;
  sumArr: number;
};

type LiveSysEvent = {
  id: string;
  action: string;
  kind: string;
  status: string;
  date: string;
  summary: string;
};

const fmtArr = (v: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(v);

export function HomeOverviewMain({ tools }: { tools?: React.ReactNode }) {
  const { ws, call } = useApi();

  const voiceQuery = useQuery({
    queryKey: ["home-voice-themes", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: () => call<{ themes?: LiveVoiceTheme[]; live?: boolean }>("/api/voice/themes").catch(() => null),
  });

  const activitiesQuery = useQuery({
    queryKey: ["home-voice-activities", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: () => call<{ activities?: LiveActivity[] }>("/api/voice/activities").catch(() => null),
  });

  const sysLogQuery = useQuery({
    queryKey: ["home-sys-log", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: () => call<{ events?: LiveSysEvent[] }>("/api/voice/system-log").catch(() => null),
  });

  const brainQuery = useQuery({
    queryKey: ["brain", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: () => call<BrainOverview>("/api/brain").catch(() => null),
  });

  const themes = voiceQuery.data?.themes ?? [];
  const activities = activitiesQuery.data?.activities ?? [];
  const sysEvents = sysLogQuery.data?.events ?? [];
  const proposals = brainQuery.data?.proposals ?? [];

  const totalQuotes = themes.reduce((s, t) => s + (t.evidenceCount || 0), 0);
  const totalArr = themes.reduce((s, t) => s + (t.sumArr || 0), 0);

  // Rolling month labels matching the 36-week window ending today.
  const rollingMonths = useMemo(() => {
    const out: string[] = [];
    const now = new Date();
    const start = new Date(now.getTime() - (WEEKS - 1) * 7 * 86_400_000);
    let last = -1;
    for (let w = 0; w < WEEKS; w++) {
      const m = new Date(start.getTime() + w * 7 * 86_400_000).getMonth();
      if (m !== last) {
        out.push(MONTHS[m]);
        last = m;
      }
    }
    return out;
  }, []);

  // Build real 36-week activity heatmap from live workspace activities
  const heatmapGrid = useMemo(() => {
    const grid: number[][] = Array.from({ length: WEEKS }, () => Array(5).fill(0));
    const now = Date.now();
    const dayMs = 86_400_000;
    for (const a of activities) {
      const t = new Date(a.date).getTime();
      if (Number.isNaN(t)) continue;
      const ageDays = Math.max(0, Math.floor((now - t) / dayMs));
      const weekFromEnd = Math.floor(ageDays / 7);
      if (weekFromEnd >= WEEKS) continue;
      const wIdx = WEEKS - 1 - weekFromEnd;
      const dow = Math.min(4, new Date(t).getDay() % 5);
      grid[wIdx][dow] = Math.min(4, grid[wIdx][dow] + 1);
    }
    return grid;
  }, [activities]);

  const recentFeed = useMemo(() => {
    const items: Array<{
      id: string;
      title: string;
      tag: string;
      tagCls: string;
      detail: string;
      ago: string;
      to: string;
    }> = [];

    for (const ev of sysEvents.slice(0, 3)) {
      items.push({
        id: `sys-${ev.id}`,
        title: ev.action,
        tag: ev.kind || "Workflow",
        tagCls: "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]",
        detail: ev.summary,
        ago: ev.date,
        to: "/events",
      });
    }

    for (const act of activities.slice(0, 5)) {
      items.push({
        id: `act-${act.id}`,
        title: act.title,
        tag: act.tag,
        tagCls:
          act.tag === "Internal call"
            ? "bg-slate-500/12 text-slate-700 dark:text-slate-300"
            : act.tag === "Networking call"
              ? "bg-teal-500/12 text-teal-700 dark:text-teal-300"
              : "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]",
        detail: [act.account, act.source].filter(Boolean).join(" · "),
        ago: act.date,
        to: "/activities",
      });
    }

    return items.slice(0, 6);
  }, [activities, sysEvents]);

  const levelCls = (lvl: number) => {
    if (lvl <= 0) return "bg-black/[0.045] dark:bg-white/[0.05]";
    if (lvl === 1) return "bg-[#066B39]/25 dark:bg-[#3DD68C]/25";
    if (lvl === 2) return "bg-[#066B39]/45 dark:bg-[#3DD68C]/45";
    if (lvl === 3) return "bg-[#066B39]/70 dark:bg-[#3DD68C]/70";
    return "bg-[#066B39] dark:bg-[#3DD68C]";
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pr-1">
      {tools && <div className="mb-3 flex justify-end lg:hidden">{tools}</div>}
      <div className="space-y-4 pb-8">
        {/* 1. Live Voice & Activity Heatmap */}
        <section className="rounded-xl border border-hairline bg-card p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-foreground">
                Voice of Customer
              </h2>
              <span className="text-[12px] text-muted-foreground">
                {totalQuotes > 0
                  ? `${totalQuotes} verified quotes${totalArr > 0 ? ` · ${fmtArr(totalArr)} ARR` : ""}`
                  : `${activities.length} recent activities synced`}
              </span>
            </div>
            <Link
              to="/voice"
              className="inline-flex items-center gap-1 text-[12px] font-medium text-muted-foreground no-underline transition-colors hover:text-foreground"
            >
              <span>Open Voice</span>
              <ArrowUpRight className="size-3.5" />
            </Link>
          </div>

          <div className="overflow-x-auto pb-0.5">
            <div className="inline-flex min-w-full flex-col gap-1">
              <div className="ml-7 flex justify-between text-[10px] text-muted-foreground/75">
                {rollingMonths.map((m, idx) => (
                  <span key={`${m}-${idx}`}>{m}</span>
                ))}
              </div>
              <div className="flex gap-1.5">
                <div className="flex flex-col justify-between py-0.5 text-[10px] text-muted-foreground/75">
                  <span>Mon</span>
                  <span>Wed</span>
                  <span>Fri</span>
                </div>
                <div className="flex flex-1 justify-between gap-[3px]">
                  {heatmapGrid.map((col, wIdx) => (
                    <div key={wIdx} className="flex flex-col gap-[3px]">
                      {col.map((lvl, dIdx) => (
                        <HoverCard key={dIdx} openDelay={150} closeDelay={80}>
                          <HoverCardTrigger asChild>
                            <span
                              className={cn(
                                "block size-[11px] rounded-[2.5px] transition-colors",
                                levelCls(lvl),
                              )}
                            />
                          </HoverCardTrigger>
                          <HoverCardContent side="top" className="w-auto rounded-lg px-2.5 py-1.5 text-[11px]">
                            <span className="font-medium text-foreground">
                              {lvl === 0 ? "No synced activity" : `${lvl} synced ${lvl === 1 ? "activity" : "activities"}`}
                            </span>
                          </HoverCardContent>
                        </HoverCard>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 2. Live Proposed Repo Updates (from /api/brain) */}
        <section className="rounded-xl border border-hairline bg-card">
          <div className="flex items-center justify-between border-b border-hairline px-4 py-2.5">
            <div className="flex items-center gap-2">
              <GitPullRequest className="size-3.5 text-[#066B39] dark:text-[#3DD68C]" />
              <h2 className="text-[13px] font-semibold text-foreground">Proposed updates</h2>
              {proposals.length > 0 && (
                <span className="rounded-full bg-[#EAF6EE] px-1.5 py-0.5 text-[10.5px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                  {proposals.length} waiting
                </span>
              )}
            </div>
            <Link
              to="/changelog"
              className="inline-flex items-center gap-1 text-[12px] font-medium text-muted-foreground no-underline hover:text-foreground"
            >
              <span>Review in Changelog</span>
              <ArrowUpRight className="size-3.5" />
            </Link>
          </div>
          {proposals.length === 0 ? (
            activities.length === 0 && themes.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
                <div className="min-w-0 flex-1 text-[12.5px] text-muted-foreground">
                  <span className="font-medium text-foreground">Get started:</span> Connect your email, calendar, call recorder, or CRM so Root can build your Customer Memory and Company Brain.
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Link
                    to="/settings?section=integrations"
                    className="inline-flex h-7 items-center gap-1 rounded-md bg-foreground px-2.5 text-[12px] font-medium text-background no-underline hover:opacity-90"
                  >
                    Connect sources
                  </Link>
                  <Link
                    to="/brain"
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline px-2.5 text-[12px] font-medium text-foreground no-underline hover:bg-hover"
                  >
                    Open Brain
                  </Link>
                </div>
              </div>
            ) : (
              <div className="px-4 py-5 text-[12.5px] text-muted-foreground">
                No pending updates right now. When customer calls or CRM checks propose changes to your Company Brain files, they appear here for review.
              </div>
            )
          ) : (
            <div className="divide-y divide-hairline">
              {proposals.slice(0, 4).map((p) => (
                <Link
                  key={p.id}
                  to="/changelog"
                  className="flex items-center justify-between gap-3 px-4 py-2.5 no-underline transition-colors hover:bg-hover/50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-foreground">
                        {p.path.replace(/^brain\//, "")}
                      </span>
                      <span className="truncate text-[13px] font-medium text-foreground">
                        {p.reason || `Suggested update to ${p.path.replace(/^brain\//, "")}`}
                      </span>
                    </div>
                  </div>
                  <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* 3. Live Recent Activity & Workflow Runs */}
        <section className="overflow-hidden rounded-xl border border-hairline bg-card">
          <div className="flex items-center justify-between border-b border-hairline px-4 py-2.5">
            <div className="flex items-center gap-2">
              <Activity className="size-3.5 text-[#066B39] dark:text-[#3DD68C]" />
              <h2 className="text-[13px] font-semibold text-foreground">Recent activity & runs</h2>
              {recentFeed.length > 0 && (
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">
                  {recentFeed.length}
                </span>
              )}
            </div>
            <Link
              to="/activities"
              className="inline-flex items-center gap-1 text-[12px] font-medium text-muted-foreground no-underline transition-colors hover:text-foreground"
            >
              <span>View in Activities</span>
              <ArrowUpRight className="size-3.5" />
            </Link>
          </div>

          {recentFeed.length === 0 ? (
            <div className="px-4 py-5 text-[12.5px] text-muted-foreground">
              No recent activities or workflow runs yet. Connect your calendar, email, or call recorder in Settings to start syncing.
            </div>
          ) : (
            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="border-b border-hairline bg-muted/30 text-[11px] font-medium text-muted-foreground">
                  <th className="px-4 py-2 font-medium">Activity</th>
                  <th className="w-[124px] px-3 py-2 font-medium">Type</th>
                  <th className="w-[96px] px-4 py-2 text-right font-medium">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {recentFeed.map((item) => (
                  <tr
                    key={item.id}
                    className="group transition-colors hover:bg-hover/50"
                  >
                    <td className="overflow-hidden px-4 py-2.5">
                      <Link
                        to={item.to}
                        title={item.title}
                        className="block truncate text-[13px] font-medium text-foreground no-underline group-hover:text-[#066B39] dark:group-hover:text-[#3DD68C]"
                      >
                        {item.title}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={cn("inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10.5px] font-medium", item.tagCls)}>
                        {item.tag}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right text-[11.5px] tabular-nums text-muted-foreground">
                      {item.ago}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </div>
  );
}
