import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  MessageSquareQuote,
  Plug,
  Sparkles,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { SettingsPage } from "@/components/settings/SettingsKit";
import { faviconUrl } from "@/lib/externalImages";
import { cn } from "@/lib/utils";

type HeatmapDay = {
  date: string;
  calls: number;
  emails: number;
  facts: number;
  total: number;
  isFuture: boolean;
  isToday: boolean;
};

type ThemeSubSeries = {
  key: string;
  label: string;
  totalFacts: number;
  weekly: number[];
};

type ThemeSeries = {
  id: string;
  name: string;
  description: string | null;
  colorIndex: number;
  totalFacts: number;
  totalAccounts: number;
  sharePct: number;
  weekly: number[];
  subSeries: ThemeSubSeries[];
  topAccounts: { id: string | null; name: string | null; domain?: string | null; facts: number }[];
  recentFacts: {
    id: string;
    text: string;
    category: string;
    saidAt: string;
    source?: string | null;
    personName?: string | null;
    personPhotoUrl?: string | null;
    accountName: string | null;
    accountDomain?: string | null;
  }[];
};

type InsightsResponse = {
  scope: "workspace" | "mine";
  heatmap: {
    weeks: number;
    startDate: string;
    endDate: string;
    canGoForward: boolean;
    streak: { current: number; longest: number };
    totals: { calls: number; emails: number; facts: number; activeDays: number };
    days: HeatmapDay[];
  };
  themes: {
    headline: string;
    totalFacts: number;
    weeks: { date: string; label: string }[];
    series: ThemeSeries[];
  };
  sources: {
    connectedCount: number;
    hasCalendarOrMail: boolean;
    hasMeetings: boolean;
  };
};

// Root-native botanical & editorial palette anchored on Root's forest green (#066B39)
// and Voice amber (#D97706), with tonal shades for drill-down views.
const THEME_PALETTE = [
  { fill: "#066B39", shades: ["#066B39", "#15803D", "#22A06B", "#52B788", "#95D5B2"] },
  { fill: "#D97706", shades: ["#B45309", "#D97706", "#F59E0B", "#FBBF24", "#FDE68A"] },
  { fill: "#334155", shades: ["#1E293B", "#334155", "#475569", "#64748B", "#94A3B8"] },
  { fill: "#0F766E", shades: ["#115E59", "#0F766E", "#14B8A6", "#5EEAD4", "#99F6E4"] },
  { fill: "#6366F1", shades: ["#4338CA", "#4F46E5", "#6366F1", "#818CF8", "#C7D2FE"] },
];

const SOURCE_LABELS: Record<string, string> = {
  wispr: "Wispr Flow",
  granola: "Granola",
  fathom: "Fathom",
  fireflies: "Fireflies",
  fellow: "Fellow",
  gong: "Gong",
  zoom: "Zoom",
  gmail: "Gmail",
  gmail_oauth: "Gmail",
  google_calendar: "Google Calendar",
  slack: "Slack",
  slack_personal: "Slack",
  hubspot: "HubSpot",
  linear: "Linear",
  call: "Call",
  meeting: "Meeting",
  email: "Email",
};

const apiUrl = import.meta.env.VITE_API_URL ?? "";

function formatSourceLabel(raw?: string | null): string | null {
  if (!raw) return null;
  const key = raw.toLowerCase().trim();
  if (SOURCE_LABELS[key]) return SOURCE_LABELS[key];
  return raw.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function formatFactDate(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function inferDomain(domain?: string | null, name?: string | null): string | null {
  if (domain) return domain.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").trim();
  const n = String(name ?? "").trim();
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(n)) return n.toLowerCase();
  return null;
}

function AccountLogo({
  name,
  domain,
  size = 14,
}: {
  name?: string | null;
  domain?: string | null;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  const resolvedDomain = inferDomain(domain, name);
  const src = !failed ? faviconUrl(resolvedDomain, 64) : null;
  const letter = (name || resolvedDomain || "?").trim().charAt(0).toUpperCase();

  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        onError={() => setFailed(true)}
        style={{ width: size, height: size }}
        className="shrink-0 rounded-[3px] bg-white object-contain ring-1 ring-black/10 dark:ring-white/15"
      />
    );
  }
  return (
    <span
      style={{ width: size, height: size, fontSize: Math.max(8, size - 5) }}
      className="inline-flex shrink-0 items-center justify-center rounded-[3px] bg-foreground/85 font-semibold text-background"
    >
      {letter}
    </span>
  );
}

function PersonThumb({
  name,
  photoUrl,
  size = 16,
}: {
  name?: string | null;
  photoUrl?: string | null;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  const initials = (name || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase())
    .join("");

  if (photoUrl && !failed) {
    return (
      <img
        src={photoUrl}
        alt=""
        width={size}
        height={size}
        onError={() => setFailed(true)}
        style={{ width: size, height: size }}
        className="shrink-0 rounded-full object-cover ring-1 ring-black/10 dark:ring-white/15"
      />
    );
  }
  return (
    <span
      style={{ width: size, height: size, fontSize: Math.max(8, size - 7) }}
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-foreground/80 ring-1 ring-black/10 dark:ring-white/15"
    >
      {initials}
    </span>
  );
}

function formatDayTooltipDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function formatDayBreakdown(day: HeatmapDay): string {
  const parts: string[] = [];
  if (day.calls > 0) parts.push(`${day.calls} ${day.calls === 1 ? "call" : "calls"}`);
  if (day.emails > 0) parts.push(`${day.emails} ${day.emails === 1 ? "email" : "emails"}`);
  if (day.facts > 0) parts.push(`${day.facts} ${day.facts === 1 ? "fact" : "facts"}`);
  return parts.length ? parts.join(", ") : "No activity";
}

function heatmapCellTone(total: number, maxTotal: number, isFuture: boolean, isToday: boolean): string {
  if (isFuture) return "bg-transparent";
  if (total === 0) {
    return isToday
      ? "border border-dashed border-[#066B39]/60 bg-transparent dark:border-emerald-400/60"
      : "bg-black/[0.045] dark:bg-white/[0.06]";
  }
  const ratio = maxTotal > 0 ? total / maxTotal : 1;
  if (ratio <= 0.25) return "bg-[#CFEBD9] dark:bg-emerald-950/90";
  if (ratio <= 0.5) return "bg-[#7AC99B] dark:bg-emerald-800/85";
  if (ratio <= 0.75) return "bg-[#2C955D] dark:bg-emerald-600/90";
  return "bg-[#066B39] dark:bg-emerald-500";
}

function CaptureHeatmapCard({
  heatmap,
  onPrev,
  onNext,
  loading,
}: {
  heatmap: InsightsResponse["heatmap"];
  onPrev: () => void;
  onNext: () => void;
  loading: boolean;
}) {
  const [hovered, setHovered] = useState<{ day: HeatmapDay; col: number; row: number } | null>(null);

  const columns = useMemo(() => {
    const cols: HeatmapDay[][] = [];
    for (let i = 0; i < heatmap.days.length; i += 7) {
      cols.push(heatmap.days.slice(i, i + 7));
    }
    return cols;
  }, [heatmap.days]);

  const monthLabels = useMemo(() => {
    const labels: { col: number; label: string }[] = [];
    let lastMonth = "";
    columns.forEach((col, idx) => {
      const first = col[0];
      if (!first) return;
      const d = new Date(`${first.date}T12:00:00Z`);
      const m = d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
      if (m !== lastMonth) {
        if (labels.length === 0 || idx - labels[labels.length - 1].col >= 3) {
          labels.push({ col: idx, label: m });
          lastMonth = m;
        }
      }
    });
    return labels;
  }, [columns]);

  const maxTotal = useMemo(
    () => heatmap.days.reduce((m, d) => (d.isFuture ? m : Math.max(m, d.total)), 0),
    [heatmap.days],
  );

  const streakDays = heatmap.streak.current;
  const longestDays = heatmap.streak.longest;

  return (
    <div className="relative rounded-xl border border-border/70 bg-background px-4 py-4 sm:px-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        {/* Left: concise streak & totals */}
        <div className="flex min-w-[170px] flex-col justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-medium text-muted-foreground">Capture streak</span>
              <span className="inline-flex items-center rounded-md bg-[#066B39]/10 px-1.5 py-0.5 text-[10.5px] font-medium text-[#066B39] dark:bg-emerald-500/15 dark:text-emerald-400">
                Best {longestDays}d
              </span>
            </div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-[24px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-foreground">
                {streakDays}
              </span>
              <span className="text-[13px] font-medium text-muted-foreground">
                {streakDays === 1 ? "day" : "days"}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] tabular-nums text-muted-foreground">
            <span>
              <strong className="font-medium text-foreground">{heatmap.totals.calls}</strong> {heatmap.totals.calls === 1 ? "call" : "calls"}
            </span>
            <span>·</span>
            <span>
              <strong className="font-medium text-foreground">{heatmap.totals.emails}</strong> {heatmap.totals.emails === 1 ? "email" : "emails"}
            </span>
            <span>·</span>
            <span>
              <strong className="font-medium text-foreground">{heatmap.totals.facts}</strong> {heatmap.totals.facts === 1 ? "fact" : "facts"}
            </span>
          </div>
        </div>

        {/* Right: compact 16x7 mini-heatmap with range controls */}
        <div className="flex flex-col items-start sm:items-end">
          <div className="mb-1.5 flex w-full items-center justify-between gap-2">
            <div className="grid flex-1 gap-[3px] text-[10.5px] text-muted-foreground" style={{ gridTemplateColumns: `repeat(${columns.length}, 12px)` }}>
              {columns.map((_, idx) => {
                const match = monthLabels.find((m) => m.col === idx);
                return (
                  <div key={idx} className="h-3.5 overflow-visible whitespace-nowrap leading-none">
                    {match?.label ?? ""}
                  </div>
                );
              })}
            </div>
            <div className="flex items-center gap-0.5 pl-2">
              <button
                type="button"
                onClick={onPrev}
                disabled={loading}
                aria-label="Previous 4 weeks"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onNext}
                disabled={loading || !heatmap.canGoForward}
                aria-label="Next 4 weeks"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-30"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div
            className="relative grid gap-[3px]"
            style={{ gridTemplateColumns: `repeat(${columns.length}, 12px)` }}
            onMouseLeave={() => setHovered(null)}
          >
            {columns.map((col, colIdx) => (
              <div key={colIdx} className="flex flex-col gap-[3px]">
                {col.map((day, rowIdx) => {
                  const isActive = hovered?.day.date === day.date;
                  return (
                    <button
                      key={day.date}
                      type="button"
                      disabled={day.isFuture}
                      onMouseEnter={() => !day.isFuture && setHovered({ day, col: colIdx, row: rowIdx })}
                      onFocus={() => !day.isFuture && setHovered({ day, col: colIdx, row: rowIdx })}
                      aria-label={`${formatDayTooltipDate(day.date)}: ${formatDayBreakdown(day)}`}
                      className={cn(
                        "h-[12px] w-[12px] rounded-[3px] transition-all duration-100 focus:outline-none",
                        heatmapCellTone(day.total, maxTotal, day.isFuture, day.isToday),
                        !day.isFuture && "cursor-pointer",
                        isActive && "ring-1.5 ring-foreground ring-offset-1 ring-offset-background",
                      )}
                    />
                  );
                })}
              </div>
            ))}

            {hovered && (
              <div
                className="pointer-events-none absolute z-20 whitespace-nowrap rounded-lg bg-[#18181B] px-2.5 py-1 text-[11.5px] font-medium text-white shadow-lg dark:bg-zinc-100 dark:text-zinc-900"
                style={{
                  left: `${Math.min(Math.max(((hovered.col + 0.5) / columns.length) * 100, 18), 82)}%`,
                  top: `${(hovered.row / 7) * 100}%`,
                  transform: "translate(-50%, calc(-100% - 8px))",
                }}
              >
                {formatDayTooltipDate(hovered.day.date)} · {formatDayBreakdown(hovered.day)}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ThemesOverTimeCard({
  themes,
  sources,
  onConnectSources,
}: {
  themes: InsightsResponse["themes"];
  sources: InsightsResponse["sources"];
  onConnectSources?: () => void;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedSub, setExpandedSub] = useState(true);

  const selectedTheme = useMemo(
    () => themes.series.find((s) => s.id === selectedId) ?? null,
    [themes.series, selectedId],
  );

  const hoveredTheme = useMemo(
    () => themes.series.find((s) => s.id === hoveredId) ?? null,
    [themes.series, hoveredId],
  );

  useEffect(() => {
    if (selectedId && !themes.series.some((s) => s.id === selectedId)) {
      setSelectedId(null);
    }
  }, [selectedId, themes.series]);

  const overviewChartData = useMemo(() => {
    return themes.weeks.map((w, idx) => {
      const row: Record<string, string | number> = { label: w.label };
      for (const s of themes.series) {
        row[s.id] = s.weekly[idx] ?? 0;
      }
      return row;
    });
  }, [themes.weeks, themes.series]);

  const drillChartData = useMemo(() => {
    if (!selectedTheme) return [];
    const subs = selectedTheme.subSeries.length
      ? selectedTheme.subSeries
      : [{ key: "all", label: selectedTheme.name, totalFacts: selectedTheme.totalFacts, weekly: selectedTheme.weekly }];
    return themes.weeks.map((w, idx) => {
      const row: Record<string, string | number> = { label: w.label };
      for (const sub of subs) {
        row[sub.key] = sub.weekly[idx] ?? 0;
      }
      return row;
    });
  }, [selectedTheme, themes.weeks]);

  const showConnectNudge = !sources.hasCalendarOrMail && !sources.hasMeetings;

  if (themes.series.length === 0) {
    return (
      <div className="rounded-xl border border-border/70 bg-background p-6">
        <div className="flex flex-col items-center justify-center py-6 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-border/70 bg-muted/40 text-muted-foreground">
            <Sparkles className="h-4 w-4" />
          </div>
          <p className="mt-3 text-[14px] font-medium text-foreground">No workspace themes yet</p>
          <p className="mt-1 max-w-[360px] text-[12.5px] leading-relaxed text-muted-foreground">
            Connect your calendar, email, or meeting notes so Root can group recurring topics across your workspace.
          </p>
          {onConnectSources && (
            <button
              type="button"
              onClick={onConnectSources}
              className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-full bg-foreground px-4 text-[12.5px] font-medium text-background transition-opacity hover:opacity-90"
            >
              <Plug className="h-3.5 w-3.5" />
              Connect sources
            </button>
          )}
        </div>
      </div>
    );
  }

  // Drill-down view with Root Voice-aligned evidence cards
  if (selectedTheme) {
    const palette = THEME_PALETTE[selectedTheme.colorIndex % THEME_PALETTE.length];
    const subs = selectedTheme.subSeries.length
      ? selectedTheme.subSeries
      : [{ key: "all", label: selectedTheme.name, totalFacts: selectedTheme.totalFacts, weekly: selectedTheme.weekly }];

    return (
      <div className="rounded-xl border border-border/70 bg-background p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                style={{ backgroundColor: palette.fill }}
              />
              <h3 className="truncate text-[15.5px] font-semibold tracking-[-0.015em] text-foreground">
                {selectedTheme.name}
              </h3>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] tabular-nums text-muted-foreground">
              <span>
                Evidence <strong className="font-semibold text-foreground">{selectedTheme.totalFacts}</strong>
              </span>
              <span>
                Accounts <strong className="font-semibold text-foreground">{selectedTheme.totalAccounts}</strong>
              </span>
              <span className="text-[#066B39] dark:text-emerald-400">
                {selectedTheme.sharePct}% of recent mentions
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-border/70 bg-background px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-hover"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Back
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-5 md:grid-cols-12 md:items-start">
          <div className="h-[195px] md:col-span-8">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={drillChartData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.08} />
                <XAxis
                  dataKey="label"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                  dy={8}
                />
                <YAxis
                  allowDecimals={false}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                />
                {subs.map((sub, idx) => (
                  <Area
                    key={sub.key}
                    type="monotone"
                    dataKey={sub.key}
                    stackId="1"
                    stroke={palette.shades[idx % palette.shades.length]}
                    strokeWidth={1.5}
                    fill={palette.shades[idx % palette.shades.length]}
                    fillOpacity={0.82}
                    isAnimationActive={false}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>

          <div className="md:col-span-4">
            <button
              type="button"
              onClick={() => setExpandedSub((v) => !v)}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] font-medium text-foreground hover:bg-hover/60"
            >
              <span className="truncate">By category</span>
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                  !expandedSub && "-rotate-90",
                )}
              />
            </button>

            {expandedSub && (
              <ul className="mt-1 space-y-0.5 pl-2">
                {subs.map((sub, idx) => (
                  <li
                    key={sub.key}
                    className="flex items-center justify-between gap-2 px-1 py-1 text-[12px] text-foreground/90"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-[2px]"
                        style={{ backgroundColor: palette.shades[idx % palette.shades.length] }}
                      />
                      <span className="truncate">{sub.label}</span>
                    </span>
                    <span className="tabular-nums text-muted-foreground">{sub.totalFacts}</span>
                  </li>
                ))}
              </ul>
            )}

            {selectedTheme.topAccounts.length > 0 && (
              <div className="mt-3 border-t border-border/50 pt-3">
                <div className="px-2 text-[11px] font-medium text-muted-foreground">Accounts</div>
                <div className="mt-1.5 flex flex-wrap gap-1.5 px-2">
                  {selectedTheme.topAccounts.map((acct) => (
                    <span
                      key={acct.id ?? acct.name}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#066B39]/10 px-2 py-0.5 text-[11.5px] font-medium text-[#066B39] dark:bg-emerald-500/15 dark:text-emerald-400"
                    >
                      <AccountLogo name={acct.name} domain={acct.domain} size={13} />
                      <span className="max-w-[120px] truncate">{acct.name}</span>
                      <span className="opacity-70 tabular-nums">{acct.facts}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Root Voice-style evidence cards */}
        {selectedTheme.recentFacts.length > 0 && (
          <div className="mt-5">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[12px] font-medium text-foreground">
                <span>Recent evidence</span>
                <span className="tabular-nums text-muted-foreground">{selectedTheme.recentFacts.length}</span>
              </div>
            </div>
            <div className="mb-3 h-[2px] w-full rounded-full" style={{ backgroundColor: palette.fill, opacity: 0.7 }} />

            <div className="space-y-2.5">
              {selectedTheme.recentFacts.map((fact) => {
                const srcLabel = formatSourceLabel(fact.source);
                const dateLabel = formatFactDate(fact.saidAt);
                return (
                  <div
                    key={fact.id}
                    className="rounded-xl border border-border/70 bg-card/50 px-3.5 py-3"
                  >
                    <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                      <MessageSquareQuote className="h-3.5 w-3.5 shrink-0 text-foreground/70" />
                      <span>{dateLabel}</span>
                      {srcLabel && (
                        <>
                          <span>from</span>
                          <span className="font-medium text-foreground/85">{srcLabel}</span>
                        </>
                      )}
                    </div>

                    <p className="mt-1.5 text-[13px] italic leading-relaxed text-foreground">
                      "{fact.text}"
                    </p>

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-md bg-muted/75 px-2 py-0.5 text-[11px] font-medium text-foreground/85">
                        {fact.category}
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: palette.fill }}
                        />
                      </span>
                      {fact.accountName && (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#066B39]/10 px-2 py-0.5 text-[11px] font-medium text-[#066B39] dark:bg-emerald-500/15 dark:text-emerald-400">
                          <AccountLogo name={fact.accountName} domain={fact.accountDomain} size={13} />
                          {fact.accountName}
                        </span>
                      )}
                    </div>

                    {(fact.personName || fact.accountName) && (
                      <div className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px] text-muted-foreground">
                        {fact.personName && (
                          <span className="inline-flex items-center gap-1.5">
                            <span>Person</span>
                            <PersonThumb name={fact.personName} photoUrl={fact.personPhotoUrl} size={16} />
                            <span className="font-medium text-foreground underline decoration-border underline-offset-2">{fact.personName}</span>
                          </span>
                        )}
                        {fact.accountName && (
                          <span className="inline-flex items-center gap-1.5">
                            <span>Account</span>
                            <AccountLogo name={fact.accountName} domain={fact.accountDomain} size={14} />
                            <span className="font-medium text-foreground">{fact.accountName}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Overview stacked area chart + Root-styled interactive legend & hover summary
  return (
    <div className="relative rounded-xl border border-border/70 bg-background p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[15.5px] font-semibold tracking-[-0.015em] text-foreground">
          {themes.headline}
        </h3>
        <span className="text-[12px] tabular-nums text-muted-foreground">
          Evidence <strong className="font-semibold text-foreground">{themes.totalFacts}</strong> · Last {themes.weeks.length} weeks
        </span>
      </div>

      <div className="relative mt-4 grid grid-cols-1 gap-5 md:grid-cols-12 md:items-center">
        {/* Stacked Area Chart */}
        <div className="relative h-[205px] md:col-span-7">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={overviewChartData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.08} />
              <XAxis
                dataKey="label"
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                dy={8}
              />
              <YAxis
                allowDecimals={false}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
              />
              {themes.series.map((s) => {
                const color = THEME_PALETTE[s.colorIndex % THEME_PALETTE.length].fill;
                const dimmed = hoveredId !== null && hoveredId !== s.id;
                return (
                  <Area
                    key={s.id}
                    type="monotone"
                    dataKey={s.id}
                    stackId="1"
                    stroke={color}
                    strokeOpacity={dimmed ? 0.2 : 0.95}
                    strokeWidth={1.35}
                    fill={color}
                    fillOpacity={dimmed ? 0.12 : 0.8}
                    isAnimationActive={false}
                  />
                );
              })}
            </AreaChart>
          </ResponsiveContainer>

          {showConnectNudge && onConnectSources && (
            <div className="absolute inset-y-0 right-0 flex w-[42%] flex-col items-center justify-center rounded-r-xl bg-background/75 px-3 text-center backdrop-blur-[3px]">
              <p className="text-[12.5px] font-medium text-foreground">Add more sources</p>
              <button
                type="button"
                onClick={onConnectSources}
                className="mt-2 inline-flex h-7 items-center rounded-full bg-foreground px-3.5 text-[12px] font-medium text-background transition-opacity hover:opacity-90"
              >
                Connect
              </button>
            </div>
          )}
        </div>

        {/* Interactive Legend + Floating Summary Card */}
        <div
          className="relative md:col-span-5"
          onMouseLeave={() => setHoveredId(null)}
        >
          <ul className="space-y-1">
            {themes.series.map((s) => {
              const color = THEME_PALETTE[s.colorIndex % THEME_PALETTE.length].fill;
              const isDimmed = hoveredId !== null && hoveredId !== s.id;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    onMouseEnter={() => setHoveredId(s.id)}
                    onFocus={() => setHoveredId(s.id)}
                    onClick={() => {
                      setHoveredId(null);
                      setSelectedId(s.id);
                    }}
                    className={cn(
                      "group flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] transition-opacity",
                      isDimmed ? "opacity-40" : "opacity-100",
                      "hover:bg-hover/60",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                        style={{ backgroundColor: color }}
                      />
                      <span className="truncate font-medium text-foreground">{s.name}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="text-[11.5px] tabular-nums text-muted-foreground">
                        {s.totalFacts}
                      </span>
                      <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {hoveredTheme && (
            <div className="pointer-events-none absolute right-0 top-full z-20 mt-2 w-full min-w-[240px] max-w-[300px] rounded-xl border border-border/80 bg-popover p-3.5 shadow-xl">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                    style={{ backgroundColor: THEME_PALETTE[hoveredTheme.colorIndex % THEME_PALETTE.length].fill }}
                  />
                  <span className="truncate text-[13px] font-semibold text-foreground">
                    {hoveredTheme.name}
                  </span>
                </div>
                <span className="shrink-0 rounded-md bg-[#066B39]/10 px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums text-[#066B39] dark:bg-emerald-500/15 dark:text-emerald-400">
                  {hoveredTheme.sharePct}%
                </span>
              </div>
              <div className="mt-1 text-[11.5px] tabular-nums text-muted-foreground">
                Evidence {hoveredTheme.totalFacts} · Accounts {hoveredTheme.totalAccounts}
              </div>
              {hoveredTheme.description && (
                <p className="mt-2 line-clamp-3 text-[12px] italic leading-relaxed text-foreground/85">
                  "{hoveredTheme.description}"
                </p>
              )}
              <div className="mt-2 text-[11px] text-muted-foreground">
                Click to open evidence
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function InsightsPane({ onConnectSources }: { onConnectSources?: () => void }) {
  const { userData, session } = useAuth();
  const workspaceId = userData?.workspace?.id;
  const token = session?.access_token;

  const [scope, setScope] = useState<"workspace" | "mine">("workspace");
  const [heatmapOffset, setHeatmapOffset] = useState(0);
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!workspaceId || !token) return;
    const controller = new AbortController();
    setLoading(true);
    setError(false);

    const qs = new URLSearchParams({
      workspaceId,
      scope,
      heatmapOffset: String(heatmapOffset),
      weeks: "8",
    });

    fetch(`${apiUrl}/api/insights?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((json: InsightsResponse) => {
        setData(json);
        setLoading(false);
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        setError(true);
        setLoading(false);
      });

    return () => controller.abort();
  }, [workspaceId, token, scope, heatmapOffset]);

  return (
    <SettingsPage
      title="Insights"
      description="See what Root captured across your workspace and which themes keep coming up."
    >
      {/* Scope tabs (Workspace / Mine) */}
      <div className="mb-5 flex items-center justify-between border-b border-border/60">
        <div className="flex items-center gap-5">
          {(
            [
              { id: "workspace", label: "Workspace" },
              { id: "mine", label: "Mine" },
            ] as const
          ).map((tab) => {
            const active = scope === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setScope(tab.id);
                  setHeatmapOffset(0);
                }}
                className={cn(
                  "relative pb-2.5 text-[13px] font-medium transition-colors",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#066B39] dark:bg-emerald-400" />
                )}
              </button>
            );
          })}
        </div>
        {loading && data && (
          <Loader2 className="mb-2 h-3.5 w-3.5 animate-spin text-muted-foreground" />
        )}
      </div>

      {loading && !data ? (
        <div className="flex items-center gap-2 py-10 text-[13px] text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading insights...
        </div>
      ) : error && !data ? (
        <div className="rounded-xl border border-border/70 bg-background p-6 text-[13px] text-muted-foreground">
          Could not load insights right now. Try refreshing in a moment.
        </div>
      ) : data ? (
        <div className="space-y-6">
          <CaptureHeatmapCard
            heatmap={data.heatmap}
            loading={loading}
            onPrev={() => setHeatmapOffset((o) => Math.min(o + 1, 12))}
            onNext={() => setHeatmapOffset((o) => Math.max(o - 1, 0))}
          />

          <section>
            <h2 className="mb-2.5 text-[13px] font-semibold tracking-[-0.01em] text-foreground">
              Across your workspace
            </h2>
            <ThemesOverTimeCard
              themes={data.themes}
              sources={data.sources}
              onConnectSources={onConnectSources}
            />
          </section>
        </div>
      ) : null}
    </SettingsPage>
  );
}
