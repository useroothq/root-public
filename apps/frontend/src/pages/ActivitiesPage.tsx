import React, { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Bot,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  Code2,
  Columns3,
  Cpu,
  ExternalLink,
  Folder,
  Info,
  PhoneCall,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
  Tag,
  Trash2,
  UserRound,
  Workflow,
  X,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useApi } from "@/lib/useApi";
import { UnmatchedTab } from "@/components/logdrawer/UnmatchedTab";
import { useAuth } from "@/contexts/AuthContext";
import { EntityAvatar } from "@/components/EntityAvatar";
import { cn } from "@/lib/utils";

type RootActivityTag =
  | "Sales call"
  | "Customer call"
  | "Internal call"
  | "Partner call"
  | "Investor call"
  | "Network call"
  | "Vendor / Skip"
  | "Customer email"
  | "Internal email";

const TAG_COLORS: Record<string, string> = {
  "Sales call": "border-[#CBE9D6] bg-[#EAF6EE] text-[#066B39] dark:border-[#3DD68C]/30 dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]",
  "Customer call": "border-emerald-300/80 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/20 dark:text-emerald-300",
  "Internal call": "border-indigo-300/70 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/20 dark:text-indigo-300",
  "Partner call": "border-sky-300/80 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/20 dark:text-sky-300",
  "Investor call": "border-violet-300/70 bg-violet-50 text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/20 dark:text-violet-300",
  "Network call": "border-amber-300/80 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-300",
  "Networking call": "border-amber-300/80 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-300",
  "Vendor / Skip": "border-border bg-muted/50 text-muted-foreground",
  "Customer email": "border-sky-300/80 bg-sky-50 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/20 dark:text-sky-300",
  "Internal email": "border-slate-300/80 bg-slate-100 text-slate-700 dark:border-slate-600/50 dark:bg-slate-500/20 dark:text-slate-200",
};

const AVATARS: Record<string, string> = {
  "Anthony Gould": "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=96&h=96&fit=crop&crop=faces",
  "Alicia Welch": "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=96&h=96&fit=crop&crop=faces",
  "Diana Parker": "https://images.unsplash.com/photo-1580489944761-15a19d654956?w=96&h=96&fit=crop&crop=faces",
  "Samir Patel": "https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=96&h=96&fit=crop&crop=faces",
  "Marcus Weber": "https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?w=96&h=96&fit=crop&crop=faces",
  "Jonas Lind": "https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=96&h=96&fit=crop&crop=faces",
};

const ACTIVITY_SOURCE_MAP: Record<string, { label: string; logo?: string }> = {
  wispr: { label: "Wispr Flow", logo: "/provider-logos/wispr.png" },
  wispr_flow: { label: "Wispr Flow", logo: "/provider-logos/wispr.png" },
  "wispr flow": { label: "Wispr Flow", logo: "/provider-logos/wispr.png" },
  gmail: { label: "Gmail", logo: "/provider-logos/gmail.svg" },
  gmail_oauth: { label: "Gmail", logo: "/provider-logos/gmail.svg" },
  outlook: { label: "Outlook", logo: "/provider-logos/outlook.svg" },
  google_calendar: { label: "Google Calendar", logo: "/provider-logos/google-calendar.svg" },
  "google calendar": { label: "Google Calendar", logo: "/provider-logos/google-calendar.svg" },
  granola: { label: "Granola", logo: "/provider-logos/granola.svg" },
  fireflies: { label: "Fireflies", logo: "/provider-logos/fireflies.svg" },
  fathom: { label: "Fathom", logo: "/provider-logos/fathom.svg" },
  fellow: { label: "Fellow", logo: "/provider-logos/fellow.png" },
  zoom: { label: "Zoom", logo: "/provider-logos/zoom.png" },
  slack: { label: "Slack", logo: "/provider-logos/slack.svg" },
  hubspot: { label: "HubSpot", logo: "/provider-logos/hubspot.svg" },
};

function activitySourceMeta(raw?: string | null, rawKey?: string | null): { label: string; logo?: string } {
  const key = String(rawKey || raw || "").trim().toLowerCase();
  if (key && ACTIVITY_SOURCE_MAP[key]) return ACTIVITY_SOURCE_MAP[key];
  if (key.includes("wispr")) return ACTIVITY_SOURCE_MAP.wispr;
  if (key.includes("gmail")) return ACTIVITY_SOURCE_MAP.gmail;
  if (key.includes("outlook")) return ACTIVITY_SOURCE_MAP.outlook;
  if (key.includes("calendar")) return ACTIVITY_SOURCE_MAP.google_calendar;
  if (key.includes("granola")) return ACTIVITY_SOURCE_MAP.granola;
  if (key.includes("fireflies")) return ACTIVITY_SOURCE_MAP.fireflies;
  if (key.includes("fathom")) return ACTIVITY_SOURCE_MAP.fathom;
  if (key.includes("slack")) return ACTIVITY_SOURCE_MAP.slack;
  if (key.includes("hubspot")) return ACTIVITY_SOURCE_MAP.hubspot;
  const label = String(raw || "Root").trim();
  return { label: label ? label.charAt(0).toUpperCase() + label.slice(1) : "Root" };
}

type ActivityRow = {
  id: string;
  title: string;
  tag: string;
  date: string;
  source: string;
  sourceLogo?: string;
  account: string;
  accountDomain?: string | null;
  isInternal?: boolean;
  contact: string;
  contactEmail?: string | null;
  contactPhotoUrl?: string | null;
  emailFrom?: string | null;
  emailTo?: string[];
  externalUrl?: string | null;
  evidenceCount: number;
  summary: string;
  content?: string;
  transcript?: string;
  meetingNotes?: string;
  hasTranscript?: boolean;
  rawPayload: Record<string, unknown>;
};

function cleanDisplayBody(text: string, title?: string): string {
  let cleaned = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (title) {
    const t = title.trim().toLowerCase();
    const lines = cleaned.split("\n");
    if (lines.length > 1 && lines[0].trim().toLowerCase() === t) {
      cleaned = lines.slice(1).join("\n").trim();
    }
  }
  return cleaned;
}

const SIG_START_RE = /^(?:--\s*$|mit freundlichen gr[üu][ßs]en|best regards|kind regards|warm regards|viele gr[üu][ßs]e|beste gr[üu][ßs]e|sitz der gesellschaft|sent from my (?:iphone|ipad|android)|gesch[äa]ftsf[üu]hrer\s*\|)/i;

function splitEmailSignature(body: string): { main: string; signature: string } {
  const lines = body.split("\n");
  const idx = lines.findIndex((l, i) => i > 0 && SIG_START_RE.test(l.trim()));
  if (idx < 0) return { main: body, signature: "" };
  return {
    main: lines.slice(0, idx).join("\n").trim(),
    signature: lines.slice(idx).join("\n").trim(),
  };
}

type MarkdownBlock =
  | { kind: "heading"; text: string }
  | { kind: "bullet"; text: string; indent: number }
  | { kind: "paragraph"; text: string };

function parseMeetingMarkdown(raw: string): MarkdownBlock[] | null {
  const cleaned = cleanDisplayBody(raw);
  if (!/^#{1,4}\s+|^\s*[-*]\s+/m.test(cleaned)) return null;
  const blocks: MarkdownBlock[] = [];
  for (const rawLine of cleaned.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const h = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (h) {
      blocks.push({ kind: "heading", text: h[1].trim() });
      continue;
    }
    const b = rawLine.match(/^(\s*)[-*]\s+(.+)$/);
    if (b) {
      blocks.push({ kind: "bullet", text: b[2].trim(), indent: b[1].length >= 2 ? 1 : 0 });
      continue;
    }
    blocks.push({ kind: "paragraph", text: trimmed });
  }
  return blocks.length ? blocks : null;
}

type SystemLogKind = "Workflow" | "MCP tool" | "Sync" | "Check";

type SystemLogRow = {
  id: string;
  action: string;
  kind: SystemLogKind;
  actor: string;
  actorLogo?: string;
  status: "Completed" | "Blocked" | "Running";
  date: string;
  duration: string;
  contextRead: string[];
  summary: string;
  rawPayload: Record<string, unknown>;
};

const DEFAULT_TAGS: RootActivityTag[] = [
  "Sales call",
  "Customer call",
  "Internal call",
  "Partner call",
  "Investor call",
  "Network call",
  "Vendor / Skip",
  "Customer email",
  "Internal email",
];

/** Reusable column resize drag handle for crisp Metaview tables. */
function useResizableColumns(initial: Record<string, number>) {
  const [widths, setWidths] = useState<Record<string, number>>(initial);
  const dragRef = useRef<{ col: string; startX: number; startW: number } | null>(null);

  const startResize = (col: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startW = widths[col] ?? 160;
    dragRef.current = { col, startX: e.clientX, startW };
    const onMove = (mv: MouseEvent) => {
      const active = dragRef.current;
      if (!active) return;
      const activeCol = active.col;
      const next = Math.max(90, Math.min(540, active.startW + (mv.clientX - active.startX)));
      setWidths((prev) => ({ ...prev, [activeCol]: next }));
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return { widths, startResize };
}

function ResizeHandle({ onMouseDown }: { onMouseDown: (e: React.MouseEvent) => void }) {
  return (
    <span
      role="separator"
      onMouseDown={onMouseDown}
      className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize select-none transition-colors hover:bg-[#066B39]/40"
    />
  );
}

function normalizeThreadSubject(title: string): string {
  return String(title ?? "")
    .trim()
    .replace(/^(?:\s*(?:re|aw|fwd|fw|wg)\s*:\s*)+/i, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function parseAddressDisplay(raw?: string | null): { name: string | null; email: string | null } {
  const s = String(raw ?? "").trim();
  if (!s) return { name: null, email: null };
  const angle = s.match(/^([^<]+)<([^>]+)>$/);
  if (angle) {
    return {
      name: angle[1].replace(/^["']|["']$/g, "").trim() || null,
      email: angle[2].trim().toLowerCase() || null,
    };
  }
  if (s.includes("@")) return { name: null, email: s.toLowerCase() };
  return { name: s, email: null };
}

function weekLabelForDate(dateStr: string): string {
  const ts = Date.parse(dateStr);
  if (Number.isNaN(ts)) return "Recent";
  const d = new Date(ts);
  // Monday-start week bucket
  const day = (d.getDay() + 6) % 7;
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  const fmt = (x: Date) =>
    x.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const startYear = start.getFullYear();
  const curYear = new Date().getFullYear();
  const suffix = startYear !== curYear ? `, ${startYear}` : "";
  return `${fmt(start)} – ${fmt(end)}${suffix}`;
}

function initialsOf(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0] || "")
      .join("")
      .toUpperCase() || "?"
  );
}

interface ParsedEmailMessage {
  sender: string;
  date: string;
  body: string;
}

function splitEmailThread(text: string, defaultSender: string, defaultDate: string): ParsedEmailMessage[] {
  const clean = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const parts = clean.split(/\n(?=(?:On .+wrote:|-----Original Message-----|From:\s+.+))/i);
  const out: ParsedEmailMessage[] = [];
  for (let i = 0; i < parts.length; i++) {
    const chunk = parts[i].trim();
    if (!chunk) continue;
    let sender = defaultSender;
    let date = i === 0 ? defaultDate : "Earlier";
    let body = chunk;
    const onMatch = chunk.match(/^On\s+(.+?),\s+(.+?)\s+wrote:\s*\n?([\s\S]*)$/i);
    if (onMatch) {
      date = onMatch[1].trim().slice(0, 28);
      sender = onMatch[2].replace(/<[^>]+>/g, "").trim() || defaultSender;
      body = onMatch[3].replace(/^\s*>\s?/gm, "").trim();
    } else if (/^From:\s+/i.test(chunk)) {
      const fromLine = chunk.match(/^From:\s*(.+)$/im);
      const dateLine = chunk.match(/^(?:Date|Sent):\s*(.+)$/im);
      if (fromLine) sender = fromLine[1].replace(/<[^>]+>/g, "").trim() || defaultSender;
      if (dateLine) date = dateLine[1].trim().slice(0, 28);
      body = chunk.replace(/^(?:From|To|Cc|Sent|Date|Subject):.*$/gim, "").trim();
    } else if (/^-----Original Message-----/i.test(chunk)) {
      body = chunk.replace(/^-----Original Message-----\s*/i, "").trim();
    }
    if (body) out.push({ sender, date, body });
  }
  return out.length ? out : [{ sender: defaultSender, date: defaultDate, body: clean }];
}

function splitTranscriptTurns(text: string): { speaker: string | null; body: string }[] {
  const clean = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const lines = clean.split("\n");
  const turns: { speaker: string | null; body: string }[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    const m = t.match(/^([A-Z][A-Za-z .'-]{1,36}):\s+(.+)$/);
    if (m) {
      turns.push({ speaker: m[1].trim(), body: m[2].trim() });
    } else if (turns.length > 0) {
      turns[turns.length - 1].body += `\n${t}`;
    } else {
      turns.push({ speaker: null, body: t });
    }
  }
  return turns;
}

export default function ActivitiesPage() {
  const { ws, call } = useApi();
  const { userData } = useAuth();
  const location = useLocation();
  const isSystemLog = new URLSearchParams(location.search).get("tab") === "system";
  const [showUnmatched, setShowUnmatched] = useState(false);

  const unmatchedQuery = useQuery({
    queryKey: ["logs-unmatched", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: () => call<{ rows?: unknown[] }>("/api/logs/unmatched").catch(() => ({ rows: [] })),
  });
  const unmatchedCount = unmatchedQuery.data?.rows?.length ?? 0;

  const avatarForContact = (name: string, photoUrl?: string | null): string | null => {
    if (photoUrl) return photoUrl;
    const n = name.trim().toLowerCase();
    const selfName = String(userData?.user?.name ?? "").trim().toLowerCase();
    const selfFirst = selfName.split(/\s+/)[0] || "";
    const selfEmailUser = String(userData?.user?.email ?? "").split("@")[0].trim().toLowerCase();
    if (
      userData?.user?.profile_picture_url &&
      (n === "you" || (!!selfName && (n === selfName || n === selfFirst)) || (!!selfEmailUser && n === selfEmailUser))
    ) {
      return userData.user.profile_picture_url;
    }
    return AVATARS[name] ?? null;
  };

  const [activities, setActivities] = useState<ActivityRow[]>([]);
  const [systemLogs, setSystemLogs] = useState<SystemLogRow[]>([]);
  const [availableTags, setAvailableTags] = useState<string[]>(DEFAULT_TAGS);
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [sysKindFilter, setSysKindFilter] = useState<SystemLogKind | "all">("all");
  const [groupBy, setGroupBy] = useState<"none" | "tag" | "account" | "source">("none");
  const [cols, setCols] = useState({ source: true });
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<"summary" | "content">("summary");
  const [meetingTab, setMeetingTab] = useState<"transcript" | "notes">("transcript");
  const [openThreadIds, setOpenThreadIds] = useState<string[]>([]);
  const [expandedEarlier, setExpandedEarlier] = useState(false);
  const [showSignature, setShowSignature] = useState(false);
  const [newTagInput, setNewTagInput] = useState("");

  const actResize = useResizableColumns({
    activity: 330,
    tag: 155,
    date: 165,
    contact: 175,
    account: 155,
    source: 145,
  });

  const sysResize = useResizableColumns({
    action: 290,
    kind: 120,
    actor: 170,
    status: 120,
    date: 145,
    duration: 95,
  });

  const liveActivitiesQuery = useQuery({
    queryKey: ["voice-activities", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: () =>
      call<{ activities?: Array<Record<string, unknown>>; tags?: string[] }>("/api/voice/activities").catch(() => null),
  });

  const liveSystemLogQuery = useQuery({
    queryKey: ["voice-system-log", ws],
    enabled: !!ws && isSystemLog,
    staleTime: 30_000,
    queryFn: () => call<{ events?: SystemLogRow[] }>("/api/voice/system-log").catch(() => null),
  });

  useEffect(() => {
    setSelectedId(null);
    if (!ws) return;
    if (liveActivitiesQuery.data?.activities) {
      const live = liveActivitiesQuery.data.activities;
      setActivities(
        live.map((a) => {
          const srcMeta = activitySourceMeta(
            typeof a.source === "string" ? a.source : null,
            typeof a.sourceKey === "string" ? a.sourceKey : null,
          );
          return {
            id: String(a.id),
            title: String(a.title || "Activity"),
            tag: String(a.tag || "Sales call"),
            date: String(a.date || "Recent"),
            source: srcMeta.label,
            sourceLogo: srcMeta.logo,
            account: String(a.account || (a.isInternal ? "Internal" : "Unlinked")),
            accountDomain: typeof a.accountDomain === "string" ? a.accountDomain : null,
            isInternal: !!a.isInternal,
            contact: String(a.contact || "Contact"),
            contactEmail: typeof a.contactEmail === "string" ? a.contactEmail : null,
            contactPhotoUrl: typeof a.contactPhotoUrl === "string" ? a.contactPhotoUrl : null,
            emailFrom: typeof a.emailFrom === "string" ? a.emailFrom : null,
            emailTo: Array.isArray(a.emailTo) ? a.emailTo.map(String) : [],
            externalUrl: typeof a.externalUrl === "string" ? a.externalUrl : null,
            evidenceCount: a.isInternal ? 0 : 1,
            summary: String(a.summary || a.extractedTo || ""),
            content: typeof a.content === "string" ? a.content : String(a.summary || ""),
            transcript: typeof a.transcript === "string" ? a.transcript : "",
            meetingNotes: typeof a.meetingNotes === "string" ? a.meetingNotes : "",
            hasTranscript: !!a.hasTranscript,
            rawPayload: {
              root_activity_tag: a.tag,
              is_internal: !!a.isInternal,
              routing_action: a.routingAction,
              extracted_to: a.extractedTo,
            },
          };
        }),
      );
    } else if (liveActivitiesQuery.isFetched) {
      setActivities([]);
    }
  }, [ws, liveActivitiesQuery.data, liveActivitiesQuery.isFetched]);

  useEffect(() => {
    if (!ws) return;
    if (liveSystemLogQuery.data?.events) {
      setSystemLogs(liveSystemLogQuery.data.events);
    } else if (liveSystemLogQuery.isFetched) {
      setSystemLogs([]);
    }
  }, [ws, liveSystemLogQuery.data, liveSystemLogQuery.isFetched]);

  const actRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activities.filter((r) => {
      if (tagFilter !== "all" && r.tag !== tagFilter) return false;
      if (q && !`${r.title} ${r.account} ${r.contact} ${r.tag} ${r.source}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [activities, tagFilter, query]);

  const sysRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return systemLogs.filter((r) => {
      if (sysKindFilter !== "all" && r.kind !== sysKindFilter) return false;
      if (q && !`${r.action} ${r.actor} ${r.kind} ${r.summary}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [systemLogs, sysKindFilter, query]);

  const groupedActs = useMemo(() => {
    if (groupBy === "none") {
      const map = new Map<string, ActivityRow[]>();
      for (const r of actRows) {
        const key = weekLabelForDate(r.date);
        const arr = map.get(key) ?? [];
        arr.push(r);
        map.set(key, arr);
      }
      return Array.from(map.entries()).map(([group, items]) => ({ group, items }));
    }
    const map = new Map<string, ActivityRow[]>();
    for (const r of actRows) {
      const key = groupBy === "tag" ? r.tag : groupBy === "account" ? r.account : r.source;
      const arr = map.get(key) ?? [];
      arr.push(r);
      map.set(key, arr);
    }
    return Array.from(map.entries()).map(([group, items]) => ({ group, items }));
  }, [actRows, groupBy]);

  const selectedAct = !isSystemLog ? activities.find((a) => a.id === selectedId) ?? null : null;
  const selectedSys = isSystemLog ? systemLogs.find((s) => s.id === selectedId) ?? null : null;

  const setActivityTag = (id: string, nextTag: string) => {
    const isInternal = nextTag === "Internal call";
    setActivities((prev) =>
      prev.map((a) =>
        a.id === id
          ? {
              ...a,
              tag: nextTag,
              evidenceCount: isInternal ? 0 : Math.max(a.evidenceCount, 1),
              rawPayload: {
                ...a.rawPayload,
                root_activity_tag: nextTag,
                is_internal: isInternal,
                routing_action: isInternal ? "internal_notes_only" : "voice_and_crm",
              },
            }
          : a,
      ),
    );
    // Persist re-classification to backend (automatically excludes Internal calls from Voice & ARR)
    if (ws && !id.startsWith("act-")) {
      void call(`/api/voice/activities/${encodeURIComponent(id)}/tag`, {
        method: "PATCH",
        body: JSON.stringify({ tag: nextTag }),
      }).catch(() => {});
    }
  };

  const addCustomTag = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newTagInput.trim();
    if (!clean) return;
    if (!availableTags.includes(clean)) setAvailableTags((prev) => [...prev, clean]);
    if (selectedAct) setActivityTag(selectedAct.id, clean);
    setNewTagInput("");
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <div className="flex min-h-0 w-full flex-1 flex-col">
        {/* Shared Metaview Toolbar — flush left edge-to-edge */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-hairline px-3.5 py-1.5">
          <div className="inline-flex h-7 items-center divide-x divide-hairline rounded-md border border-hairline bg-card text-[12px]">
            <span className="px-2 text-muted-foreground">Date</span>
            <span className="px-2 text-muted-foreground">is between</span>
            <span className="px-2 font-medium text-foreground">3 months ago and now</span>
            {(tagFilter !== "all" || sysKindFilter !== "all" || query) && (
              <button
                type="button"
                onClick={() => {
                  setTagFilter("all");
                  setSysKindFilter("all");
                  setQuery("");
                }}
                title="Reset filters"
                className="flex h-full items-center px-1.5 text-muted-foreground hover:text-foreground"
              >
                <Trash2 className="size-3" />
              </button>
            )}
          </div>

          {!isSystemLog ? (
            <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  onClick={() => { if (showUnmatched) setShowUnmatched(false); }}
                  className={cn(
                    "inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[12px] font-medium transition-colors",
                    !showUnmatched && tagFilter !== "all"
                      ? "border-foreground bg-foreground text-background"
                      : "border-hairline bg-card text-foreground hover:bg-hover",
                  )}
                >
                  <Tag className="size-3" />
                  <span>{tagFilter === "all" ? "Root tag" : tagFilter}</span>
                  <ChevronDown className="size-3 opacity-70" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44 rounded-xl">
                <DropdownMenuItem onSelect={() => { setShowUnmatched(false); setTagFilter("all"); }}>All Root tags</DropdownMenuItem>
                {availableTags.map((tag) => (
                  <DropdownMenuItem key={tag} onSelect={() => { setShowUnmatched(false); setTagFilter(tag); }}>
                    {tag}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {(unmatchedCount > 0 || showUnmatched) && (
              <button
                type="button"
                aria-pressed={showUnmatched}
                onClick={() => { setShowUnmatched((v) => !v); setSelectedId(null); }}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-medium transition-colors",
                  showUnmatched
                    ? "border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                    : "border-hairline bg-card text-muted-foreground hover:bg-hover hover:text-foreground",
                )}
              >
                <span className="size-1.5 rounded-full bg-amber-500" />
                <span>Unmatched calls</span>
                {unmatchedCount > 0 && <span className="tabular-nums">{unmatchedCount}</span>}
              </button>
            )}
            </>
          ) : (
            <div className="flex items-center gap-1">
              {(["all", "Workflow", "MCP tool", "Sync"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSysKindFilter(k)}
                  className={cn(
                    "h-7 rounded-md px-2 text-[12px] font-medium transition-colors",
                    sysKindFilter === k
                      ? "bg-foreground text-background"
                      : "border border-hairline bg-card text-muted-foreground hover:bg-hover hover:text-foreground",
                  )}
                >
                  {k === "all" ? "All" : k}
                </button>
              ))}
            </div>
          )}

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={isSystemLog ? "Filter workflows, MCP calls…" : "Filter activities…"}
                className="h-7 w-40 rounded-md border border-hairline bg-card pl-7 pr-2 text-[12px] text-foreground placeholder:text-muted-foreground/70 focus:outline-none sm:w-48"
              />
            </div>

            {!isSystemLog && (
              <>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-card px-2 text-[12px] font-medium text-foreground hover:bg-hover"
                    >
                      <Folder className="size-3 text-muted-foreground" />
                      <span>Group by{groupBy !== "none" ? `: ${groupBy}` : ""}</span>
                      <ChevronDown className="size-3 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-40 rounded-xl">
                    {(["none", "tag", "account", "source"] as const).map((g) => (
                      <DropdownMenuItem key={g} onSelect={() => setGroupBy(g)} className="capitalize">
                        {g === "none" ? "No grouping" : g === "tag" ? "Root tag" : g}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-[#1A1A1A] px-2.5 text-[12px] font-medium text-white hover:opacity-90 dark:bg-white dark:text-black"
                    >
                      <Columns3 className="size-3" />
                      <span>Add columns</span>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-40 rounded-xl">
                    <DropdownMenuCheckboxItem checked={cols.source} onCheckedChange={(v) => setCols((c) => ({ ...c, source: !!v }))}>
                      Source
                    </DropdownMenuCheckboxItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}

            <span className="inline-flex items-center gap-1 px-1 text-[11.5px] text-muted-foreground">
              <Info className="size-3" />
              <span>{isSystemLog ? sysRows.length : actRows.length}</span>
            </span>
          </div>
        </div>

        {/* Resizable Metaview Table + Optional Right Inspector — flush edge-to-edge */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="min-h-0 flex-1 overflow-auto bg-background">
            {showUnmatched ? (
              <UnmatchedTab ws={ws} call={call} />
            ) : !isSystemLog ? (
              <table className="w-full table-fixed border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="h-8 border-b border-hairline text-[11.5px] font-medium text-muted-foreground">
                    <th style={{ width: actResize.widths.activity }} className="relative border-r border-hairline px-3.5 py-1.5 font-medium">
                      Activity
                      <ResizeHandle onMouseDown={(e) => actResize.startResize("activity", e)} />
                    </th>
                    <th style={{ width: actResize.widths.tag }} className="relative border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5"><Tag className="size-3" /> Root tag</span>
                      <ResizeHandle onMouseDown={(e) => actResize.startResize("tag", e)} />
                    </th>
                    <th style={{ width: actResize.widths.date }} className="relative border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5"><Calendar className="size-3" /> Date</span>
                      <ResizeHandle onMouseDown={(e) => actResize.startResize("date", e)} />
                    </th>
                    <th style={{ width: actResize.widths.contact }} className="relative border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5"><UserRound className="size-3" /> Contact</span>
                      <ResizeHandle onMouseDown={(e) => actResize.startResize("contact", e)} />
                    </th>
                    <th style={{ width: actResize.widths.account }} className="relative border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5"><Building2 className="size-3" /> Account</span>
                      <ResizeHandle onMouseDown={(e) => actResize.startResize("account", e)} />
                    </th>
                    {cols.source && (
                      <th style={{ width: actResize.widths.source }} className="px-3 py-1.5 font-medium">
                        Source
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {liveActivitiesQuery.isLoading && actRows.length === 0 && (
                    <tr>
                      <td colSpan={cols.source ? 6 : 5} className="px-3.5 py-8 text-center text-[12.5px] text-muted-foreground">
                        Loading activities…
                      </td>
                    </tr>
                  )}
                  {!liveActivitiesQuery.isLoading && actRows.length === 0 && (
                    <tr>
                      <td colSpan={cols.source ? 6 : 5} className="px-3.5 py-8 text-center text-[12.5px] text-muted-foreground">
                        No activities found.
                      </td>
                    </tr>
                  )}
                  {groupedActs.map((sec, sIdx) => (
                    <React.Fragment key={sIdx}>
                      {sec.group && (
                        <tr className="bg-muted/30">
                          <td colSpan={cols.source ? 6 : 5} className="px-3.5 py-1 text-[11px] font-medium text-muted-foreground">
                            <span className="font-semibold text-foreground">{sec.group}</span>
                            <span className="ml-1.5 tabular-nums">{sec.items.length}</span>
                          </td>
                        </tr>
                      )}
                      {sec.items.map((row) => {
                        const active = selectedAct?.id === row.id;
                        return (
                          <tr
                            key={row.id}
                            onClick={() => {
                              if (active) {
                                setSelectedId(null);
                              } else {
                                setSelectedId(row.id);
                                setOpenThreadIds([row.id]);
                                setMeetingTab(row.transcript ? "transcript" : "notes");
                                setExpandedEarlier(false);
                                setShowSignature(false);
                              }
                            }}
                            className={cn("h-[34px] cursor-pointer transition-colors", active ? "bg-indigo-500/[0.06]" : "hover:bg-hover/50")}
                          >
                            <td className="truncate border-r border-hairline px-3.5 py-1.5 font-medium text-foreground">
                              {row.title}
                            </td>
                            <td className="truncate border-r border-hairline px-3 py-1" onClick={(e) => e.stopPropagation()}>
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <button
                                    type="button"
                                    className={cn(
                                      "inline-flex items-center gap-1 rounded-full border px-2 py-0 text-[11px] font-medium leading-5 transition-opacity hover:opacity-85",
                                      TAG_COLORS[row.tag] ?? "border-border bg-muted text-foreground",
                                    )}
                                  >
                                    <span className="truncate">{row.tag}</span>
                                    <ChevronDown className="size-2.5 shrink-0 opacity-65" />
                                  </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="start" className="w-44 rounded-xl">
                                  {availableTags.map((t) => (
                                    <DropdownMenuItem key={t} onSelect={() => setActivityTag(row.id, t)}>
                                      <span
                                        className={cn(
                                          "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                                          TAG_COLORS[t] ?? "border-border bg-muted text-foreground",
                                        )}
                                      >
                                        {t}
                                      </span>
                                    </DropdownMenuItem>
                                  ))}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </td>
                            <td className="truncate border-r border-hairline px-3 py-1.5 text-[12px] text-foreground/85">
                              {row.date}
                            </td>
                            <td className="truncate border-r border-hairline px-3 py-1.5">
                              <span className="inline-flex items-center gap-1.5">
                                {(() => {
                                  const src = avatarForContact(row.contact, row.contactPhotoUrl);
                                  const initials = row.contact
                                    .split(/\s+/)
                                    .map((p) => p[0])
                                    .join("")
                                    .slice(0, 2)
                                    .toUpperCase();
                                  return src ? (
                                    <img src={src} alt={row.contact} className="size-4 shrink-0 rounded-full object-cover" />
                                  ) : (
                                    <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[8.5px] font-semibold">
                                      {initials || "?"}
                                    </span>
                                  );
                                })()}
                                <span className="truncate text-[12px] text-foreground">{row.contact}</span>
                              </span>
                            </td>
                            <td className="truncate border-r border-hairline px-3 py-1.5 text-[12px] font-medium text-foreground">
                              <span className="inline-flex items-center gap-1.5">
                                {row.account && row.account !== "Unlinked" && (
                                  <EntityAvatar
                                    kind="company"
                                    name={row.account}
                                    domain={row.accountDomain}
                                    photoUrl={row.isInternal ? "/provider-logos/root-mark.svg" : undefined}
                                    className="size-3.5 shrink-0 rounded-[3px]"
                                    textClassName="text-[7.5px]"
                                  />
                                )}
                                <span className="truncate">{row.account}</span>
                              </span>
                            </td>
                            {cols.source && (
                              <td className="truncate px-3 py-1.5 text-[12px] text-muted-foreground">
                                <span className="inline-flex items-center gap-1.5">
                                  {row.sourceLogo && <img src={row.sourceLogo} alt="" className="size-3.5 shrink-0 object-contain" />}
                                  <span className="truncate">{row.source}</span>
                                </span>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            ) : (
              /* SYSTEM LOG TABLE — Compact, unified row & header height */
              <table className="w-full table-fixed border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="h-8 border-b border-hairline text-[11.5px] font-medium text-muted-foreground">
                    <th style={{ width: sysResize.widths.action }} className="relative border-r border-hairline px-3.5 py-1.5 font-medium">
                      Workflow / Tool call
                      <ResizeHandle onMouseDown={(e) => sysResize.startResize("action", e)} />
                    </th>
                    <th style={{ width: sysResize.widths.kind }} className="relative border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5"><Cpu className="size-3" /> Type</span>
                      <ResizeHandle onMouseDown={(e) => sysResize.startResize("kind", e)} />
                    </th>
                    <th style={{ width: sysResize.widths.actor }} className="relative border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5"><Bot className="size-3" /> Trigger / Client</span>
                      <ResizeHandle onMouseDown={(e) => sysResize.startResize("actor", e)} />
                    </th>
                    <th style={{ width: sysResize.widths.status }} className="relative border-r border-hairline px-3 py-1.5 font-medium">
                      Status
                      <ResizeHandle onMouseDown={(e) => sysResize.startResize("status", e)} />
                    </th>
                    <th style={{ width: sysResize.widths.date }} className="relative border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5"><Calendar className="size-3" /> Time</span>
                      <ResizeHandle onMouseDown={(e) => sysResize.startResize("date", e)} />
                    </th>
                    <th style={{ width: sysResize.widths.duration }} className="px-3 py-1.5 text-right font-medium">
                      <span className="inline-flex items-center gap-1"><Clock className="size-3" /> Duration</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {sysRows.map((row) => {
                    const active = selectedSys?.id === row.id;
                    return (
                      <tr
                        key={row.id}
                        onClick={() => setSelectedId(active ? null : row.id)}
                        className={cn("h-[34px] cursor-pointer transition-colors", active ? "bg-indigo-500/[0.06]" : "hover:bg-hover/50")}
                      >
                        <td className="truncate border-r border-hairline px-3.5 py-1.5 font-medium text-foreground">
                          <span className={row.kind === "MCP tool" ? "font-mono text-[11.5px]" : ""}>{row.action}</span>
                        </td>
                        <td className="truncate border-r border-hairline px-3 py-1">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded px-1.5 py-0 text-[11px] font-medium leading-5",
                              row.kind === "Workflow"
                                ? "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300"
                                : row.kind === "MCP tool"
                                  ? "bg-violet-500/12 text-violet-700 dark:text-violet-300"
                                  : "bg-muted text-foreground/80",
                            )}
                          >
                            {row.kind === "Workflow" && <Workflow className="size-3" />}
                            {row.kind}
                          </span>
                        </td>
                        <td className="truncate border-r border-hairline px-3 py-1.5 text-[12px] text-foreground/85">
                          <span className="inline-flex items-center gap-1.5">
                            {row.actorLogo && <img src={row.actorLogo} alt="" className="size-3.5 shrink-0 object-contain" />}
                            <span className="truncate">{row.actor}</span>
                          </span>
                        </td>
                        <td className="truncate border-r border-hairline px-3 py-1">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full px-2 py-0 text-[11px] font-medium leading-5",
                              row.status === "Completed"
                                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                : "bg-amber-500/15 text-amber-800 dark:text-amber-300",
                            )}
                          >
                            {row.status === "Completed" ? (
                              <CheckCircle2 className="size-3" />
                            ) : (
                              <ShieldAlert className="size-3" />
                            )}
                            {row.status}
                          </span>
                        </td>
                        <td className="truncate border-r border-hairline px-3 py-1.5 text-[12px] text-muted-foreground">
                          {row.date}
                        </td>
                        <td className="px-3 py-1.5 text-right text-[12px] tabular-nums text-muted-foreground">
                          {row.duration}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Right Slide-Over Inspector — System log only */}
          {selectedSys && (
            <aside className="flex w-[420px] shrink-0 flex-col overflow-hidden rounded-xl border border-hairline bg-card">
              <div className="flex items-center justify-between border-b border-hairline px-4 py-2.5">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setDrawerTab("summary")}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-[12px] font-medium",
                      drawerTab === "summary" ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Summary
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab("content")}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium",
                      drawerTab === "content" ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Code2 className="size-3.5" />
                    Details
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                <h3 className="text-[14.5px] font-semibold text-foreground">{selectedSys.action}</h3>
                <p className="mt-1 text-[12px] text-muted-foreground">
                  {selectedSys.actor} · {selectedSys.date} · {selectedSys.duration}
                </p>
                {drawerTab === "summary" ? (
                  <div className="mt-4 space-y-4">
                    <div className="rounded-xl border border-hairline bg-background p-3.5 text-[13px] leading-relaxed text-foreground">
                      {selectedSys.summary}
                    </div>
                    <div>
                      <div className="mb-1.5 text-[11px] font-semibold text-muted-foreground">
                        Context Receipt (what it read)
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {selectedSys.contextRead.map((item) => (
                          <span key={item} className="rounded-md bg-muted px-2 py-0.5 font-mono text-[11px] text-foreground">
                            {item}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <pre className="mt-4 overflow-auto rounded-xl border border-hairline bg-muted/40 p-3.5 font-mono text-[11.5px] leading-relaxed text-foreground">
                    {JSON.stringify(selectedSys.rawPayload, null, 2)}
                  </pre>
                )}
              </div>
            </aside>
          )}
        </div>
      </div>

      {/* Attio-style centered modal for Email & Meeting reading */}
      {selectedAct && (() => {
        const isEmail = /gmail|outlook|mail/i.test(selectedAct.source);
        const closeModal = () => {
          setSelectedId(null);
          setExpandedEarlier(false);
          setShowSignature(false);
        };
        const resolveSender = (row: ActivityRow) => {
          const parsed = parseAddressDisplay(row.emailFrom);
          const selfEmail = String(userData?.user?.email ?? "").trim().toLowerCase();
          const selfName = String(userData?.user?.name ?? "").trim();
          const isSelf = !!parsed.email && !!selfEmail && parsed.email === selfEmail;
          const displayName = isSelf
            ? (selfName || parsed.email || row.contact)
            : (parsed.name || (parsed.email && row.contactEmail && parsed.email === row.contactEmail.toLowerCase() ? row.contact : parsed.email) || row.contact);
          const email = parsed.email || row.contactEmail || null;
          const avatar = isSelf
            ? (userData?.user?.profile_picture_url ?? null)
            : avatarForContact(displayName, row.contactPhotoUrl);
          return { displayName, email, avatar };
        };

        const threadSubject = normalizeThreadSubject(selectedAct.title);
        const threadMessages = isEmail && threadSubject
          ? activities
              .filter((a) => /gmail|outlook|mail/i.test(a.source) && normalizeThreadSubject(a.title) === threadSubject)
              .sort((a, b) => {
                const ta = Date.parse(a.date);
                const tb = Date.parse(b.date);
                if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return tb - ta;
                return a.id === selectedAct.id ? -1 : b.id === selectedAct.id ? 1 : 0;
              })
          : [];
        const isMultiThread = threadMessages.length > 1;
        const primarySender = resolveSender(selectedAct);
        const contactAvatar = primarySender.avatar;
        const toggleThreadMsg = (id: string) => {
          setOpenThreadIds((prev) =>
            prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
          );
        };
        const dateBadge = (() => {
          const m = selectedAct.date.match(/([A-Za-z]{3})\s+(\d{1,2})/);
          if (m) return { month: m[1].toUpperCase(), day: m[2] };
          return null;
        })();
        const transcriptRaw = cleanDisplayBody(selectedAct.transcript || (!isEmail && !parseMeetingMarkdown(cleanDisplayBody(selectedAct.content || "", selectedAct.title)) ? selectedAct.content || "" : ""), selectedAct.title);
        const notesRaw = cleanDisplayBody(selectedAct.meetingNotes || (!transcriptRaw ? selectedAct.content || selectedAct.summary || "" : ""), selectedAct.title);
        const hasBothMeetingViews = !isEmail && !!transcriptRaw && !!notesRaw;
        const activeMeetingView = !transcriptRaw ? "notes" : !notesRaw ? "transcript" : meetingTab;

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px] sm:p-6"
            onClick={closeModal}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={selectedAct.title}
              className="flex max-h-[86vh] w-full max-w-[700px] flex-col overflow-hidden rounded-2xl border border-border/70 bg-background shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Attio-style modal top bar */}
              <div className="flex shrink-0 items-center justify-between border-b border-hairline px-5 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex size-5 shrink-0 items-center justify-center">
                    {selectedAct.sourceLogo ? (
                      <img src={selectedAct.sourceLogo} alt={selectedAct.source} className="size-4 object-contain" />
                    ) : (
                      <PhoneCall className="size-3.5 text-muted-foreground" />
                    )}
                  </span>
                  <span className="text-[13px] font-medium text-foreground">
                    {isEmail ? "View email" : "Meeting"}
                  </span>
                  <span className="text-[12px] text-muted-foreground">· {selectedAct.source}</span>
                </div>
                <div className="flex items-center gap-2">
                  {selectedAct.externalUrl && (
                    <a
                      href={selectedAct.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-border/70 bg-background px-2.5 text-[12px] font-medium text-foreground/85 no-underline transition-colors hover:bg-hover"
                    >
                      Open
                      <ExternalLink className="size-3 text-muted-foreground" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={closeModal}
                    aria-label="Close"
                    className="flex size-7 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              </div>

              {/* Header */}
              <div className="shrink-0 border-b border-hairline px-6 py-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex min-w-0 items-start gap-3">
                    {!isEmail && dateBadge && (
                      <div className="flex size-10 shrink-0 flex-col items-center justify-center rounded-lg border border-border/70 bg-muted/40 leading-none">
                        <span className="text-[9px] font-semibold tracking-wider text-muted-foreground">{dateBadge.month}</span>
                        <span className="mt-0.5 text-[14px] font-semibold text-foreground tabular-nums">{dateBadge.day}</span>
                      </div>
                    )}
                    <div className="min-w-0">
                      <h3 className="text-[17px] font-semibold leading-snug tracking-[-0.02em] text-foreground">
                        {selectedAct.title}
                      </h3>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-muted-foreground">
                        <span>{selectedAct.date}</span>
                        {selectedAct.account && selectedAct.account !== "Unlinked" && (
                          <>
                            <span>·</span>
                            <span className="font-medium text-foreground/80">{selectedAct.account}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium",
                      TAG_COLORS[selectedAct.tag] ?? "border-border bg-muted text-foreground",
                    )}
                  >
                    {selectedAct.tag}
                  </span>
                </div>

                {/* Email sender/recipient row (single standalone email only) */}
                {isEmail && !isMultiThread && (
                  <div className="mt-4 flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {contactAvatar ? (
                        <img src={contactAvatar} alt={primarySender.displayName} className="size-8 shrink-0 rounded-full object-cover" />
                      ) : (
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-foreground">
                          {initialsOf(primarySender.displayName)}
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-medium text-foreground">
                          {primarySender.displayName}
                          {primarySender.email && primarySender.email !== primarySender.displayName && (
                            <span className="ml-1.5 font-normal text-muted-foreground">{primarySender.email}</span>
                          )}
                        </div>
                        <div className="truncate text-[12px] text-muted-foreground">
                          {selectedAct.emailTo && selectedAct.emailTo.length > 0
                            ? `to ${selectedAct.emailTo.join(", ")}`
                            : selectedAct.contactEmail
                              ? selectedAct.contactEmail
                              : selectedAct.account}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 text-[12px] text-muted-foreground">{selectedAct.date}</span>
                  </div>
                )}
                {isEmail && isMultiThread && (
                  <div className="mt-2 text-[12px] text-muted-foreground">
                    {threadMessages.length} messages in thread
                  </div>
                )}

                {/* Meeting Transcript / Notes switcher */}
                {!isEmail && hasBothMeetingViews && (
                  <div className="mt-3.5 inline-flex items-center rounded-lg border border-border/60 bg-muted/40 p-0.5">
                    <button
                      type="button"
                      onClick={() => setMeetingTab("transcript")}
                      className={cn(
                        "rounded-md px-3 py-1 text-[12px] font-medium transition-colors",
                        activeMeetingView === "transcript"
                          ? "bg-background text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Transcript
                    </button>
                    <button
                      type="button"
                      onClick={() => setMeetingTab("notes")}
                      className={cn(
                        "rounded-md px-3 py-1 text-[12px] font-medium transition-colors",
                        activeMeetingView === "notes"
                          ? "bg-background text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      Notes
                    </button>
                  </div>
                )}
              </div>

              {/* Scrollable body */}
              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
                {isEmail ? (isMultiThread ? (
                  <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60">
                    {threadMessages.map((tm) => {
                      const isOpen = openThreadIds.includes(tm.id);
                      const snd = resolveSender(tm);
                      const rawMsg = cleanDisplayBody(tm.content || tm.summary || "", tm.title);
                      const parsedMsgs = splitEmailThread(rawMsg, snd.displayName, tm.date);
                      const topBody = cleanDisplayBody(parsedMsgs[0]?.body || rawMsg, tm.title);
                      const { main, signature } = splitEmailSignature(topBody);
                      const snippet = (main || topBody || "").replace(/\s+/g, " ").trim().slice(0, 95);
                      return (
                        <div key={tm.id} className={cn("transition-colors", isOpen ? "bg-background" : "bg-muted/20 hover:bg-muted/35")}>
                          <button
                            type="button"
                            onClick={() => toggleThreadMsg(tm.id)}
                            aria-expanded={isOpen}
                            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              {snd.avatar ? (
                                <img src={snd.avatar} alt={snd.displayName} className="size-7 shrink-0 rounded-full object-cover" />
                              ) : (
                                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-[10.5px] font-semibold text-foreground">
                                  {initialsOf(snd.displayName)}
                                </span>
                              )}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-[13px] font-medium text-foreground">{snd.displayName}</span>
                                  {isOpen && snd.email && snd.email !== snd.displayName && (
                                    <span className="hidden truncate text-[12px] text-muted-foreground sm:inline">{snd.email}</span>
                                  )}
                                </div>
                                {isOpen ? (
                                  <div className="truncate text-[11.5px] text-muted-foreground">
                                    {tm.emailTo && tm.emailTo.length > 0 ? `to ${tm.emailTo.join(", ")}` : tm.account}
                                  </div>
                                ) : (
                                  <div className="truncate text-[12px] text-muted-foreground">{snippet || tm.title}</div>
                                )}
                              </div>
                            </div>
                            <span className="shrink-0 text-[11.5px] text-muted-foreground">{tm.date}</span>
                          </button>
                          {isOpen && (
                            <div className="px-4 pb-4 pl-[54px] pt-1">
                              <div className="whitespace-pre-wrap text-[14px] leading-[1.7] text-foreground">
                                {main || "No email body recorded yet."}
                              </div>
                              {signature && (
                                <div className="mt-3">
                                  <button
                                    type="button"
                                    onClick={() => setShowSignature((v) => !v)}
                                    className="inline-flex h-6 items-center rounded-md border border-border/60 bg-muted/40 px-2 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                                  >
                                    {showSignature ? "Hide signature" : "··· Signature"}
                                  </button>
                                  {showSignature && (
                                    <div className="mt-2 whitespace-pre-wrap border-l-2 border-border/60 pl-3 text-[12.5px] leading-[1.55] text-muted-foreground">
                                      {signature}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (() => {
                  const rawEmail = cleanDisplayBody(selectedAct.content || selectedAct.summary || "", selectedAct.title);
                  const msgs = splitEmailThread(rawEmail, primarySender.displayName, selectedAct.date);
                  const latest = msgs[0];
                  const earlier = msgs.slice(1);
                  const { main, signature } = splitEmailSignature(cleanDisplayBody(latest?.body || "", selectedAct.title));
                  return (
                    <div className="space-y-4">
                      <div className="whitespace-pre-wrap text-[14px] leading-[1.7] text-foreground">
                        {main || "No email body recorded yet."}
                      </div>
                      {signature && (
                        <div>
                          <button
                            type="button"
                            onClick={() => setShowSignature((v) => !v)}
                            className="inline-flex h-6 items-center rounded-md border border-border/60 bg-muted/40 px-2 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            {showSignature ? "Hide signature" : "··· Signature"}
                          </button>
                          {showSignature && (
                            <div className="mt-2 whitespace-pre-wrap border-l-2 border-border/60 pl-3 text-[12.5px] leading-[1.55] text-muted-foreground">
                              {signature}
                            </div>
                          )}
                        </div>
                      )}
                      {earlier.length > 0 && (
                        <div className="space-y-3 pt-1">
                          {earlier.map((em, idx) => (
                            <div key={idx} className="space-y-1.5">
                              <div className="text-[12.5px] text-muted-foreground">
                                On {em.date} {em.sender} wrote:
                              </div>
                              <div className="whitespace-pre-wrap border-l-2 border-border/70 pl-4 text-[13.5px] leading-[1.68] text-foreground/85">
                                {cleanDisplayBody(em.body)}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()) : activeMeetingView === "transcript" && transcriptRaw ? (() => {
                  const turns = splitTranscriptTurns(transcriptRaw);
                  return (
                    <div className="space-y-4">
                      {turns.length > 0 ? (
                        turns.map((turn, idx) => (
                          <div key={idx} className="flex items-start gap-3">
                            {turn.speaker ? (
                              <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-foreground">
                                {initialsOf(turn.speaker)}
                              </span>
                            ) : null}
                            <div className="min-w-0 flex-1">
                              {turn.speaker && (
                                <div className="mb-0.5 text-[12.5px] font-semibold text-foreground">
                                  {turn.speaker}
                                </div>
                              )}
                              <div className="whitespace-pre-wrap text-[13.5px] leading-[1.68] text-foreground/90">
                                {turn.body}
                              </div>
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="text-[13.5px] text-muted-foreground">
                          No verbatim transcript recorded yet.
                        </div>
                      )}
                    </div>
                  );
                })() : (() => {
                  const mdBlocks = parseMeetingMarkdown(notesRaw);
                  if (mdBlocks) {
                    return (
                      <div className="space-y-2.5">
                        {mdBlocks.map((b, idx) =>
                          b.kind === "heading" ? (
                            <h4
                              key={idx}
                              className={cn(
                                "text-[13.5px] font-semibold tracking-[-0.01em] text-foreground",
                                idx > 0 && "pt-3",
                              )}
                            >
                              {b.text}
                            </h4>
                          ) : b.kind === "bullet" ? (
                            <div
                              key={idx}
                              className={cn(
                                "flex items-start gap-2.5 text-[13.5px] leading-[1.65] text-foreground/90",
                                b.indent > 0 && "pl-5 text-muted-foreground",
                              )}
                            >
                              <span className="mt-[9px] size-1 shrink-0 rounded-full bg-muted-foreground/70" />
                              <span>{b.text}</span>
                            </div>
                          ) : (
                            <p key={idx} className="text-[13.5px] leading-[1.68] text-foreground">
                              {b.text}
                            </p>
                          ),
                        )}
                      </div>
                    );
                  }
                  return (
                    <div className="whitespace-pre-wrap text-[13.5px] leading-[1.68] text-foreground/90">
                      {notesRaw || "No meeting notes or transcript recorded yet."}
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
