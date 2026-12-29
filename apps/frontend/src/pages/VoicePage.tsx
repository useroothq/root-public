import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PREVIEW } from "@/lib/preview";
import { brainFileHref } from "@/lib/brain";
import {
  ArrowDownUp,
  ArrowUpRight,
  Brain,
  Building2,
  Calendar,
  Check,
  ChevronDown,
  Columns3,
  Copy,
  DollarSign,
  Download,
  FileText,
  Filter,
  Folder,
  Info,
  Link2,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  PhoneCall,
  Plus,
  Radio,
  RotateCcw,
  Search,
  SlidersHorizontal,
  SmilePlus,
  Sparkles,
  Terminal,
  ThumbsUp,
  Trash2,
  TrendingUp,
  UserRound,
  X,
} from "lucide-react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useApi } from "@/lib/useApi";
import { useAuth } from "@/contexts/AuthContext";
import { EntityAvatar } from "@/components/EntityAvatar";
import { VoiceGraphView } from "@/components/voice/VoiceGraphView";
import { cn } from "@/lib/utils";

export type VoiceCategory =
  | "feedback"
  | "feature_request"
  | "bug"
  | "churn_risk"
  | "win_driver"
  | "market_insight"
  | "internal_insight";

export type VoiceSource = "gong" | "gmail" | "slack" | "hubspot" | "support";
type SortKey = "arr" | "trending" | "evidence" | "recent";

// Crisp photographic profile portraits (never blank initial circles).
const AVATARS: Record<string, string> = {
  "Avery Castellan": "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=96&h=96&fit=crop&crop=faces",
  "Maya Chen": "https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=96&h=96&fit=crop&crop=faces",
  "Anthony Gould": "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=96&h=96&fit=crop&crop=faces",
  "Diana Parker": "https://images.unsplash.com/photo-1580489944761-15a19d654956?w=96&h=96&fit=crop&crop=faces",
  "Marcus Weber": "https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?w=96&h=96&fit=crop&crop=faces",
  "Alicia Welch": "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=96&h=96&fit=crop&crop=faces",
  "Jonas Lind": "https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=96&h=96&fit=crop&crop=faces",
  "Claire Moreau": "https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=96&h=96&fit=crop&crop=faces",
  "Samir Patel": "https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=96&h=96&fit=crop&crop=faces",
  "Jordan Reyes": "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=96&h=96&fit=crop&crop=faces",
  "You": "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=96&h=96&fit=crop&crop=faces",
};

function sourceLogoFor(
  ev: Pick<EvidenceItem, "source" | "sourceLabel" | "sourceSystem" | "sourceRef">,
): string | null {
  const s = `${ev.sourceRef ?? ""} ${ev.sourceSystem ?? ""} ${ev.sourceLabel ?? ""}`.toLowerCase();
  if (s.includes("wispr")) return "/provider-logos/wispr.png";
  if (s.includes("gmail")) return "/provider-logos/gmail.svg";
  if (s.includes("outlook")) return "/provider-logos/outlook.svg";
  if (s.includes("granola")) return "/provider-logos/granola.svg";
  if (s.includes("fireflies")) return "/provider-logos/fireflies.svg";
  if (s.includes("fathom")) return "/provider-logos/fathom.svg";
  if (s.includes("fellow")) return "/provider-logos/fellow.png";
  if (s.includes("zoom")) return "/provider-logos/zoom.png";
  if (s.includes("slack")) return "/provider-logos/slack.svg";
  if (s.includes("hubspot")) return "/provider-logos/hubspot.svg";
  if (s.includes("calendar")) return "/provider-logos/google-calendar.svg";
  return SOURCE_META[ev.source]?.logo ?? null;
}

function matchesSelf(name: string, selfName?: string | null, selfEmail?: string | null): boolean {
  const n = name.trim().toLowerCase();
  if (!n) return false;
  if (n === "you") return true;
  const full = String(selfName ?? "").trim().toLowerCase();
  const first = full.split(/\s+/)[0] || "";
  const emailUser = String(selfEmail ?? "").split("@")[0].trim().toLowerCase();
  return (!!full && (n === full || n === first)) || (!!emailUser && n === emailUser);
}

function PersonAvatar({
  name,
  photoUrl,
  size = 18,
  className = "",
}: {
  name: string;
  photoUrl?: string | null;
  size?: number;
  className?: string;
}) {
  const { userData } = useAuth();
  const selfSrc = matchesSelf(name, userData?.user?.name, userData?.user?.email)
    ? userData?.user?.profile_picture_url
    : null;
  const src = photoUrl || selfSrc || AVATARS[name];
  const initials = name
    .split(" ")
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return src ? (
    <img
      src={src}
      alt={name}
      title={name}
      style={{ width: size, height: size }}
      className={cn("shrink-0 rounded-full object-cover ring-1 ring-white dark:ring-[#18181B]", className)}
    />
  ) : (
    <span
      title={name}
      style={{ width: size, height: size, fontSize: Math.max(8, size * 0.45) }}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-foreground ring-1 ring-white dark:ring-[#18181B]",
        className,
      )}
    >
      {initials}
    </span>
  );
}

export type EvidenceItem = {
  id: string;
  themeId: string;
  title: string;
  source: VoiceSource;
  sourceLabel: string;
  sourceSystem?: string;
  sourceTitle?: string | null;
  sourceRef?: string | null;
  contactPhotoUrl?: string | null;
  date: string;
  quote: string;
  sentiment: "negative" | "neutral" | "positive";
  severity?: "SEV-1" | "SEV-2" | "High" | "Medium";
  categoryTag: string;
  clientTags: string[];
  contactId?: string | null;
  contactName: string;
  contactEmail: string;
  contactRole: string;
  companyName: string;
  companyDomain?: string | null;
  companyId?: string | null;
  isInternal?: boolean;
  industry: string;
  companySize: string;
  arr: number;
  mrr: number;
  stage: string;
  plan: string;
  region: string;
  confirmed?: boolean;
  confirmedBy?: string | null;
  confirmedAt?: string | null;
  epistemicClass?: string;
  freshness?: string;
  reclassification?: { from: string; to: string; reason: string; by?: string; at: string } | null;
  causedByIds?: string[];
  conflicts?: { id: string; property: string | null; status: string; candidates?: unknown[] }[];
};

type ThemeComment = {
  id: string;
  author: string;
  author_id?: string | null;
  author_photo_url?: string | null;
  ago: string;
  mention?: string;
  mentions?: { id: string; name: string; email?: string }[];
  body: string;
  likes: number;
  likedByMe?: boolean;
};

type ThemeReaction = {
  emoji: string;
  people: string[];
  reactedByMe?: boolean;
};

type ContributingCompany = {
  name: string;
  arr: number;
};

type LinearLink = {
  issueId?: string;
  key: string;
  title: string;
  description: string;
  status: string;
  url?: string;
  priority?: number | null;
  stateId?: string | null;
  stateType?: string | null;
  teamId?: string | null;
  teamKey?: string | null;
  teamName?: string | null;
  syncedAt?: string | null;
};

type ThemeReportLink = {
  id: string;
  title: string;
  url: string;
  createdAt?: string;
};

type ThemeStatus = "Open" | "In progress" | "Planned" | "Shipped" | "Monitoring" | "Archived" | "Dismissed";

const STATUS_META: Record<ThemeStatus, { label: string; pill: string }> = {
  Open: {
    label: "Open",
    pill: "border border-border/50 bg-black/[0.04] text-foreground/80 dark:bg-white/[0.07] dark:text-foreground/85",
  },
  "In progress": {
    label: "In progress",
    pill: "bg-[#FBF3DB] text-[#9A6700] dark:bg-amber-500/15 dark:text-amber-300",
  },
  Planned: {
    label: "Planned",
    pill: "bg-blue-500/12 text-blue-700 dark:bg-blue-300",
  },
  Shipped: {
    label: "Shipped",
    pill: "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]",
  },
  Monitoring: {
    label: "Monitoring",
    pill: "bg-violet-500/12 text-violet-700 dark:text-violet-300",
  },
  Archived: {
    label: "Archived",
    pill: "border border-border/50 bg-muted/60 text-muted-foreground",
  },
  Dismissed: {
    label: "Dismissed",
    pill: "bg-muted text-muted-foreground",
  },
};

function statusPillClass(status: string): string {
  return STATUS_META[status as ThemeStatus]?.pill ?? STATUS_META.Open.pill;
}

export type BrainSyncMeta = {
  status: "in_brain" | "proposed";
  path: string;
  proposalId?: string | null;
  syncedAt?: string | null;
  syncedEvidenceCount?: number;
  newMentions?: number;
  contradicts?: string | null;
};

export type VoiceTheme = {
  id: string;
  title: string;
  category: VoiceCategory;
  status: ThemeStatus;
  priority: "High" | "Medium" | "Low";
  assignee: string;
  assigneeUserId?: string | null;
  assigneePhotoUrl?: string | null;
  linear?: LinearLink;
  reports?: ThemeReportLink[];
  brainFile: string;
  brainId?: string | null;
  brainSlug?: string | null;
  brainName?: string | null;
  brainKind?: string | null;
  brainScope?: "auto" | "assigned" | "shared" | null;
  brainSync?: BrainSyncMeta | null;
  evidenceCount: number;
  trendPct: number;
  recent90: number;
  prev90: number;
  sparkline: number[];
  bars: number[];
  sourcesCount: number;
  contactsCount: number;
  sumArr: number;
  topCompanies: ContributingCompany[];
  moreCompaniesCount: number;
  categoryTags: string[];
  topicTags: string[];
  sentimentSplit: { positive: number; neutral: number; negative: number };
  updatedAt: string;
  summary: string;
  recommendations: string[];
  reactions: ThemeReaction[];
  comments: ThemeComment[];
  evidence: EvidenceItem[];
};

const CATEGORY_META: Record<VoiceCategory, { label: string; pill: string }> = {
  feedback: { label: "Feedback", pill: "bg-violet-500/12 text-violet-700 dark:text-violet-300" },
  feature_request: { label: "Feature request", pill: "bg-blue-500/12 text-blue-700 dark:text-blue-300" },
  bug: { label: "Bug", pill: "bg-rose-500/12 text-rose-700 dark:text-rose-300" },
  churn_risk: { label: "Churn risk", pill: "bg-red-500/12 text-red-700 dark:text-red-300" },
  win_driver: { label: "Win driver", pill: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
  market_insight: { label: "Market Insights", pill: "bg-teal-500/12 text-teal-700 dark:text-teal-300" },
  internal_insight: { label: "Internal Insights", pill: "bg-stone-500/15 text-stone-700 dark:text-stone-300" },
};

const SOURCE_META: Record<VoiceSource, { label: string; logo?: string }> = {
  gong: { label: "Calls" },
  gmail: { label: "Email", logo: "/provider-logos/gmail.svg" },
  slack: { label: "Slack", logo: "/provider-logos/slack.svg" },
  hubspot: { label: "HubSpot", logo: "/provider-logos/hubspot.svg" },
  support: { label: "Support" },
};

const QUICK_EMOJIS = ["👍", "🚀", "🔥", "👀", "💯"];

const INITIAL_THEMES: VoiceTheme[] = [
  {
    id: "theme-sso-security",
    title: "SAML SSO & self-host security packet requested in enterprise deals",
    category: "feature_request",
    status: "In progress",
    priority: "High",
    assignee: "Avery Castellan",
    linear: {
      key: "REV-182",
      title: "Ship SAML SSO & Self-Host Security Packet",
      description:
        "Add SAML 2.0 / SCIM provisioning and attach the self-hosted architecture + MCP read-scope security packet automatically when deals enter Technical Evaluation. Backed by 42 buyer quotes ($753,586 ARR).",
      status: "In progress",
    },
    brainFile: "OBJECTIONS.md",
    evidenceCount: 42,
    trendPct: 147,
    recent90: 31,
    prev90: 11,
    sparkline: [3, 4, 3, 5, 4, 6, 8, 7, 11, 9, 14, 18, 15, 22],
    bars: [3, 5, 4, 6, 8, 5, 11, 9, 13, 12, 16, 14, 18, 15, 22, 19],
    sourcesCount: 4,
    contactsCount: 28,
    sumArr: 753586,
    topCompanies: [
      { name: "Polaris AI", arr: 210000 },
      { name: "Vitalis Health", arr: 148000 },
      { name: "Creative Logic", arr: 96000 },
      { name: "Atlas Group", arr: 84500 },
      { name: "Beacon Hill Partners", arr: 62400 },
    ],
    moreCompaniesCount: 23,
    categoryTags: ["Feature request", "Security", "Enterprise"],
    topicTags: ["Vitalis Health", "Polaris AI", "Creative Logic", "SAML SSO", "self-host", "MCP governance"],
    sentimentSplit: { positive: 15, neutral: 35, negative: 50 },
    updatedAt: "18 Dec 2026",
    summary:
      "Mid-market and enterprise prospects in late-stage evaluation repeatedly pause procurement when SAML SSO and self-host architecture docs are not surfaced before security review. Deals with an upfront security pack close 2.1x faster.",
    recommendations: [
      "Attach the verified self-host & SOC 2 architecture packet automatically when a deal enters Technical Evaluation.",
      "Update OBJECTIONS.md with the 3-step self-hosted deployment proof that closed Polaris and Vitalis.",
      "Prioritize SAML SCIM provisioning in Q1 roadmap — directly tied to $753k in active pipeline.",
    ],
    reactions: [
      { emoji: "👍", people: ["Maya Chen", "Avery Castellan"] },
      { emoji: "🚀", people: ["Jonas Lind", "Diana Parker"] },
    ],
    comments: [
      {
        id: "c1",
        author: "Maya Chen",
        ago: "2h ago",
        mention: "@Avery Castellan",
        body: "this came up on both the Vitalis and Polaris calls this week — linked REV-182 so product sees the ARR impact.",
        likes: 2,
      },
    ],
    evidence: [
      {
        id: "ev-1",
        themeId: "theme-sso-security",
        title: "Security & SSO review blocker",
        source: "gong",
        sourceLabel: "Sales Call",
        date: "18 Dec 2026",
        quote:
          "We love that we own the repo and can inspect every metric definition, but InfoSec will block signature unless SAML SSO and self-host deployment docs are in the packet.",
        sentiment: "negative",
        severity: "SEV-2",
        categoryTag: "Feature request",
        clientTags: ["Vitalis Health", "SAML SSO", "self-host"],
        contactName: "Anthony Gould",
        contactEmail: "a.gould@vitalishealth.com",
        contactRole: "VP Revenue Operations",
        companyName: "Vitalis Health",
        industry: "Healthcare",
        companySize: "201–500",
        arr: 148000,
        mrr: 12333,
        stage: "Technical Evaluation",
        plan: "Enterprise",
        region: "North America",
      },
      {
        id: "ev-2",
        themeId: "theme-sso-security",
        title: "MCP read-scope CISO architecture request",
        source: "gmail",
        sourceLabel: "Gmail",
        date: "16 Dec 2026",
        quote:
          "Following up on our call — our CISO asked for a clear diagram showing that Claude and our internal agents only read approved fields via MCP.",
        sentiment: "neutral",
        severity: "High",
        categoryTag: "Feature request",
        clientTags: ["Creative Logic", "MCP governance"],
        contactName: "Diana Parker",
        contactEmail: "d.parker@creativelogic.io",
        contactRole: "Head of GTM Systems",
        companyName: "Creative Logic",
        industry: "B2B SaaS",
        companySize: "101–250",
        arr: 96000,
        mrr: 8000,
        stage: "Proposal",
        plan: "Enterprise",
        region: "Europe",
      },
      {
        id: "ev-3",
        themeId: "theme-sso-security",
        title: "Self-hosted Docker security checklist for procurement",
        source: "slack",
        sourceLabel: "Slack #deal-desk",
        date: "14 Dec 2026",
        quote:
          "Polaris CFO loved the forecast evidence trail, just waiting on the self-hosted docker compose security checklist to clear procurement.",
        sentiment: "positive",
        categoryTag: "Feedback",
        clientTags: ["Polaris AI", "self-host"],
        contactName: "Marcus Weber",
        contactEmail: "m.weber@polaris.ai",
        contactRole: "CRO",
        companyName: "Polaris AI",
        industry: "AI Infrastructure",
        companySize: "201–500",
        arr: 210000,
        mrr: 17500,
        stage: "Negotiation",
        plan: "Enterprise",
        region: "North America",
      },
    ],
  },
  {
    id: "theme-crm-drift",
    title: "CRM close dates & forecast categories contradicting buyer calls",
    category: "churn_risk",
    status: "In progress",
    priority: "High",
    assignee: "Avery Castellan",
    linear: {
      key: "REV-194",
      title: "Automated CRM-vs-Call timeline drift checks",
      description:
        "Flag HubSpot Commit deals where buyers verbally pushed timelines in calls or emails, and propose verified close-date updates before weekly forecast review.",
      status: "In progress",
    },
    brainFile: "STAGES.md",
    evidenceCount: 29,
    trendPct: 92,
    recent90: 19,
    prev90: 10,
    sparkline: [2, 3, 2, 4, 5, 4, 6, 7, 6, 9, 10, 12, 11, 15],
    bars: [2, 4, 3, 5, 4, 7, 6, 8, 9, 8, 11, 10, 14, 13, 15, 14],
    sourcesCount: 3,
    contactsCount: 21,
    sumArr: 542000,
    topCompanies: [
      { name: "InnovateCo", arr: 124000 },
      { name: "Kestrel Cloud", arr: 88000 },
      { name: "Corvel Health", arr: 79000 },
      { name: "Helios Labs", arr: 64000 },
    ],
    moreCompaniesCount: 17,
    categoryTags: ["Churn risk", "Forecast drift", "CRM hygiene"],
    topicTags: ["InnovateCo", "Kestrel Cloud", "Commit stage", "close_date"],
    sentimentSplit: { positive: 5, neutral: 25, negative: 70 },
    updatedAt: "17 Dec 2026",
    summary:
      "7 active deals marked Commit in HubSpot had buyers explicitly state budget freezes or Q1 timelines on recorded calls. Automatic pre-forecast drift checks catch these discrepancies before Monday's pipeline review.",
    recommendations: [
      "Enable automated CRM-vs-Call drift checks every Friday at 16:00 before leadership forecast locks.",
      "Require verified buyer timeline evidence in STAGES.md before any deal can move to Commit.",
    ],
    reactions: [{ emoji: "🔥", people: ["Avery Castellan", "Samir Patel"] }],
    comments: [],
    evidence: [
      {
        id: "ev-4",
        themeId: "theme-crm-drift",
        title: "Q1 budget freeze & finance sign-off delay",
        source: "gong",
        sourceLabel: "Sales Call",
        date: "17 Dec 2026",
        quote:
          "Honestly we won't have finance sign-off until mid-February after board planning — let's keep the pilot running through January.",
        sentiment: "negative",
        severity: "SEV-1",
        categoryTag: "Churn risk",
        clientTags: ["InnovateCo", "forecast drift"],
        contactName: "Alicia Welch",
        contactEmail: "a.welch@innovateco.com",
        contactRole: "Director of RevOps",
        companyName: "InnovateCo",
        industry: "Fintech",
        companySize: "101–250",
        arr: 124000,
        mrr: 10333,
        stage: "Commit (CRM Drift)",
        plan: "Growth",
        region: "North America",
      },
      {
        id: "ev-5",
        themeId: "theme-crm-drift",
        title: "Close date pushed 3× while marked Commit",
        source: "hubspot",
        sourceLabel: "HubSpot Sync",
        date: "15 Dec 2026",
        quote:
          "Deal close_date pushed 3 times in 21 days while forecast_category remained Commit without call activity.",
        sentiment: "negative",
        severity: "High",
        categoryTag: "CRM hygiene",
        clientTags: ["Kestrel Cloud", "stage drift"],
        contactName: "Jonas Lind",
        contactEmail: "jonas@kestrelcloud.io",
        contactRole: "Head of Sales",
        companyName: "Kestrel Cloud",
        industry: "DevTools",
        companySize: "51–200",
        arr: 88000,
        mrr: 7333,
        stage: "Commit",
        plan: "Growth",
        region: "Europe",
      },
    ],
  },
  {
    id: "theme-agent-governance",
    title: "Provenance & approval gates winning deals over black-box AI CRMs",
    category: "win_driver",
    status: "Monitoring",
    priority: "Medium",
    assignee: "Avery Castellan",
    brainFile: "HOW-WE-SELL.md",
    evidenceCount: 38,
    trendPct: 118,
    recent90: 26,
    prev90: 12,
    sparkline: [4, 5, 4, 6, 7, 8, 9, 10, 12, 11, 14, 15, 17, 20],
    bars: [4, 5, 6, 5, 7, 8, 9, 8, 12, 11, 13, 14, 15, 16, 18, 20],
    sourcesCount: 4,
    contactsCount: 31,
    sumArr: 618000,
    topCompanies: [
      { name: "Meridian Ops", arr: 112000 },
      { name: "VectorGrid", arr: 165000 },
      { name: "Stackline", arr: 72000 },
    ],
    moreCompaniesCount: 28,
    categoryTags: ["Win driver", "Insights"],
    topicTags: ["Meridian Ops", "VectorGrid", "human approval", "Claude MCP"],
    sentimentSplit: { positive: 82, neutral: 15, negative: 3 },
    updatedAt: "15 Dec 2026",
    summary:
      "RevOps leads repeatedly cite 'human-approved diffs' and 'one governed repo for Claude/ChatGPT' as the exact reason they chose Root over autopilot tools that silently overwrite CRM fields.",
    recommendations: [
      "Lead every demo with the Evidence Inspector + Proposed Diff workflow in the first 3 minutes.",
      "Turn the 'Context Receipt' into a shareable artifact for RevOps leads presenting AI governance to leadership.",
    ],
    reactions: [{ emoji: "💯", people: ["Claire Moreau", "Avery Castellan"] }],
    comments: [],
    evidence: [
      {
        id: "ev-7",
        themeId: "theme-agent-governance",
        title: "Human-approved diffs winning over autopilot CRMs",
        source: "gong",
        sourceLabel: "Sales Call",
        date: "15 Dec 2026",
        quote:
          "Our reps spun up four different Claude MCP setups and every one calculated pipeline differently. Having one repo with approved definitions and clickable call quotes gave me my sanity back.",
        sentiment: "positive",
        categoryTag: "Win driver",
        clientTags: ["Meridian Ops", "Claude MCP", "trust"],
        contactName: "Claire Moreau",
        contactEmail: "claire@meridianops.com",
        contactRole: "RevOps Lead",
        companyName: "Meridian Ops",
        industry: "B2B SaaS",
        companySize: "101–250",
        arr: 112000,
        mrr: 9333,
        stage: "Closed Won",
        plan: "Enterprise",
        region: "Europe",
      },
    ],
  },
  {
    id: "theme-usage-forecast",
    title: "Add product usage & consumption signals into metric definitions",
    category: "feature_request",
    status: "Open",
    priority: "High",
    assignee: "Maya Chen",
    brainFile: "METRICS.md",
    evidenceCount: 34,
    trendPct: 164,
    recent90: 25,
    prev90: 9,
    sparkline: [1, 2, 2, 3, 4, 5, 5, 8, 9, 12, 13, 15, 19, 24],
    bars: [2, 3, 2, 4, 5, 6, 7, 9, 10, 12, 13, 15, 17, 19, 21, 24],
    sourcesCount: 5,
    contactsCount: 24,
    sumArr: 486200,
    topCompanies: [
      { name: "VectorGrid", arr: 165000 },
      { name: "Baseten Ops", arr: 118000 },
      { name: "Modal Cloud", arr: 94000 },
    ],
    moreCompaniesCount: 21,
    categoryTags: ["Feature request", "Insights"],
    topicTags: ["VectorGrid", "NRR", "Snowflake", "usage metrics"],
    sentimentSplit: { positive: 65, neutral: 30, negative: 5 },
    updatedAt: "17 Dec 2026",
    summary:
      "AI and infrastructure RevOps teams forecast expansion from API/seat consumption rather than CRM stage alone. They want Postgres/Snowflake usage metrics defined alongside CRM ARR in METRICS.md.",
    recommendations: [
      "Expose read-only SQL metric bindings inside Data Model → Definitions.",
      "Surface expansion-ready accounts directly in Customer Voice when usage crosses 85% of tier.",
    ],
    reactions: [{ emoji: "👍", people: ["Maya Chen", "Samir Patel"] }],
    comments: [],
    evidence: [
      {
        id: "ev-6",
        themeId: "theme-usage-forecast",
        title: "Usage-based NRR & consumption alerts in repo",
        source: "gong",
        sourceLabel: "Customer Call",
        date: "17 Dec 2026",
        quote:
          "Half our net dollar retention comes from usage spikes. If Root lets us define NRR and usage alerts in the same repo as our HubSpot stages, our CRO and CFO finally look at one number.",
        sentiment: "positive",
        categoryTag: "Feature request",
        clientTags: ["VectorGrid", "usage metrics"],
        contactName: "Samir Patel",
        contactEmail: "samir@vectorgrid.dev",
        contactRole: "Head of Revenue Operations",
        companyName: "VectorGrid",
        industry: "AI Infrastructure",
        companySize: "51–200",
        arr: 165000,
        mrr: 13750,
        stage: "Customer",
        plan: "Enterprise",
        region: "North America",
      },
    ],
  },
  {
    id: "theme-internal-packaging-decision",
    title: "Self-host vs Team packaging & $149 flat pricing floor",
    category: "internal_insight",
    status: "In progress",
    priority: "High",
    assignee: "Avery Castellan",
    brainFile: "HOW-WE-SELL.md",
    evidenceCount: 14,
    trendPct: 86,
    recent90: 14,
    prev90: 0,
    sparkline: [1, 2, 2, 3, 4, 5, 7, 9, 11, 14],
    bars: [1, 2, 2, 3, 4, 5, 7, 9, 11, 14],
    sourcesCount: 2,
    contactsCount: 3,
    sumArr: 0,
    topCompanies: [
      { name: "Polaris AI", arr: 210000 },
      { name: "VectorGrid", arr: 165000 },
    ],
    moreCompaniesCount: 0,
    categoryTags: ["Internal Insights", "Decision", "Pricing"],
    topicTags: ["self-host", "pricing", "flat team plan", "MCP governance"],
    sentimentSplit: { positive: 70, neutral: 20, negative: 10 },
    updatedAt: "20 Dec 2026",
    summary:
      "Internal founder sync decision: keep every product feature open source on self-host, position Team ($149/mo flat, unlimited seats) around hosted sync and managed context reliability rather than feature gating.",
    recommendations: [
      "Lock $149/mo flat Team tier in HOW-WE-SELL.md and remove per-seat language from outbound sequences.",
      "Document the self-host vs Team boundary clearly in COMPANY.md so both founders answer consistently.",
    ],
    reactions: [{ emoji: "👍", people: ["Avery Castellan", "Maya Chen"] }],
    comments: [],
    evidence: [
      {
        id: "ev-int-1",
        themeId: "theme-internal-packaging-decision",
        title: "Decision: never gate core features behind Cloud-only tiers",
        source: "gong",
        sourceLabel: "Internal Sync",
        date: "20 Dec 2026",
        quote:
          "Every feature stays open source on self-host. Team at $149 flat wins because RevOps teams hate per-seat tax, not because we locked MCP or Brain behind an enterprise wall.",
        sentiment: "positive",
        categoryTag: "Internal Insights",
        clientTags: ["Decision", "Pricing", "Open source"],
        contactName: "Avery Castellan",
        contactEmail: "avery@root.example",
        contactRole: "Co-founder",
        companyName: "Root Internal",
        industry: "Internal",
        companySize: "2–10",
        arr: 0,
        mrr: 0,
        stage: "Decision",
        plan: "Internal",
        region: "EU",
      },
      {
        id: "ev-int-2",
        themeId: "theme-internal-packaging-decision",
        title: "Commitment: mutual review required on positioning & brand files",
        source: "slack",
        sourceLabel: "Internal Slack",
        date: "19 Dec 2026",
        quote:
          "Agreed — neither of us nor any agent updates positioning, brand voice, or pricing rules without the other founder approving the exact diff.",
        sentiment: "positive",
        categoryTag: "Internal Insights",
        clientTags: ["Governance", "Decision"],
        contactName: "Jordan Reyes",
        contactEmail: "jordan@root.example",
        contactRole: "Co-founder",
        companyName: "Root Internal",
        industry: "Internal",
        companySize: "2–10",
        arr: 0,
        mrr: 0,
        stage: "Decision",
        plan: "Internal",
        region: "EU",
      },
    ],
  },
  {
    id: "theme-market-ai-verification",
    title: "RevOps buyers shifting budget from AI SDRs to data verification",
    category: "market_insight",
    status: "Monitoring",
    priority: "Medium",
    assignee: "Maya Chen",
    brainFile: "OBJECTIONS.md",
    evidenceCount: 19,
    trendPct: 124,
    recent90: 15,
    prev90: 4,
    sparkline: [1, 1, 2, 3, 4, 6, 8, 10, 14, 19],
    bars: [1, 2, 3, 4, 6, 8, 10, 14, 17, 19],
    sourcesCount: 3,
    contactsCount: 11,
    sumArr: 312000,
    topCompanies: [
      { name: "Meridian Ops", arr: 118000 },
      { name: "Atlas Group", arr: 84500 },
      { name: "Stackline", arr: 109500 },
    ],
    moreCompaniesCount: 8,
    categoryTags: ["Market Insights", "Category Shift"],
    topicTags: ["verification", "provenance", "AI trust", "RevOps"],
    sentimentSplit: { positive: 65, neutral: 25, negative: 10 },
    updatedAt: "19 Dec 2026",
    summary:
      "Mid-market RevOps leaders report AI fatigue from autonomous outbound tools and are reallocating budget toward verifiable context layers where every agent claim links back to source calls and CRM history.",
    recommendations: [
      "Lead YouTube breakdowns and AEO articles with 'Verify AI, clean data' rather than autonomous agent claims.",
    ],
    reactions: [{ emoji: "🔥", people: ["Avery Castellan", "Jonas Lind"] }],
    comments: [],
    evidence: [
      {
        id: "ev-mkt-1",
        themeId: "theme-market-ai-verification",
        title: "Market shift: buyers auditing agent hallucination rates before buying",
        source: "gong",
        sourceLabel: "Discovery Call",
        date: "19 Dec 2026",
        quote:
          "We ripped out two AI SDR tools this quarter because our reps spent more time verifying whether the AI made up the account context than writing the email themselves.",
        sentiment: "positive",
        categoryTag: "Market Insights",
        clientTags: ["Market Shift", "AI Trust"],
        contactName: "Claire Moreau",
        contactEmail: "claire@meridianops.example",
        contactRole: "VP Revenue Operations",
        companyName: "Meridian Ops",
        industry: "B2B SaaS",
        companySize: "101–250",
        arr: 118000,
        mrr: 9833,
        stage: "Discovery",
        plan: "Enterprise",
        region: "North America",
      },
    ],
  },
];

type DateRangeKey = "7d" | "30d" | "3m" | "6m" | "1y" | "all";

const DATE_RANGE_META: Record<DateRangeKey, { label: string; shortLabel: string; days: number | null }> = {
  "7d": { label: "7 days ago and now", shortLabel: "Last 7 days", days: 7 },
  "30d": { label: "30 days ago and now", shortLabel: "Last 30 days", days: 30 },
  "3m": { label: "3 months ago and now", shortLabel: "Last 3 months", days: 90 },
  "6m": { label: "6 months ago and now", shortLabel: "Last 6 months", days: 180 },
  "1y": { label: "12 months ago and now", shortLabel: "Last 12 months", days: 365 },
  all: { label: "all time", shortLabel: "All time", days: null },
};

const VOICE_MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function parseVoiceDateMs(raw: string): number | null {
  const direct = Date.parse(raw);
  if (Number.isFinite(direct)) return direct;
  const m = /^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/.exec(raw.trim());
  if (m) {
    const mon = VOICE_MONTHS[m[2].toLowerCase()];
    if (mon != null) return Date.UTC(Number(m[3]), mon, Number(m[1]));
  }
  return null;
}

type PersistedFilters = {
  category: VoiceCategory | "all";
  source: VoiceSource | "all";
  dateRange: DateRangeKey;
  sortBy: SortKey;
  query: string;
  brain?: string;
};

const DEFAULT_FILTERS: PersistedFilters = {
  category: "all",
  source: "all",
  dateRange: "3m",
  sortBy: "arr",
  query: "",
  brain: "all",
};

const STORAGE_KEY = "root.voice.filters.v4";
const VALID_SORT_KEYS = new Set<SortKey>(["arr", "trending", "evidence", "recent"]);

function loadFilters(): PersistedFilters {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_FILTERS;
    const parsed = JSON.parse(raw) as Partial<PersistedFilters>;
    const category =
      parsed.category && parsed.category !== "all" && parsed.category in CATEGORY_META
        ? parsed.category
        : "all";
    const source =
      parsed.source && parsed.source !== "all" && parsed.source in SOURCE_META
        ? parsed.source
        : "all";
    const dateRange =
      parsed.dateRange && parsed.dateRange in DATE_RANGE_META
        ? parsed.dateRange
        : DEFAULT_FILTERS.dateRange;
    const sortBy =
      parsed.sortBy && VALID_SORT_KEYS.has(parsed.sortBy)
        ? parsed.sortBy
        : DEFAULT_FILTERS.sortBy;
    const query = typeof parsed.query === "string" ? parsed.query : "";
    const brain = typeof parsed.brain === "string" && parsed.brain.trim() ? parsed.brain.trim() : "all";
    return { category, source, dateRange, sortBy, query, brain };
  } catch {
    return DEFAULT_FILTERS;
  }
}

const fmtArr = (v: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(v);

function SparklineSvg({ points }: { points: number[] }) {
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const range = Math.max(max - min, 1);
  const w = 196;
  const h = 44;
  const d = points
    .map((p, i) => {
      const x = (i / Math.max(points.length - 1, 1)) * w;
      const y = h - 4 - ((p - min) / range) * (h - 10);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="w-full overflow-visible">
      <path d={d} fill="none" stroke="#3DD68C" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PriorityBars({ priority }: { priority: "High" | "Medium" | "Low" }) {
  const active = priority === "High" ? 3 : priority === "Medium" ? 2 : 1;
  const color = priority === "High" ? "bg-rose-500" : priority === "Medium" ? "bg-amber-500" : "bg-muted-foreground/40";
  return (
    <span className="inline-flex items-end gap-[2px]" title={`${priority} priority`}>
      {[1, 2, 3].map((bar) => (
        <span
          key={bar}
          style={{ height: `${4.5 + bar * 2.5}px` }}
          className={cn("w-[2.5px] rounded-full", bar <= active ? color : "bg-border")}
        />
      ))}
    </span>
  );
}

function buildMarkdownDoc(theme: VoiceTheme): string {
  const quotes = theme.evidence
    .map(
      (e) =>
        `> "${e.quote}"\n> — **${e.contactName}** (${e.contactRole}, ${e.companyName} · ${fmtArr(e.arr)} ARR · ${e.sourceLabel}, ${e.date})`,
    )
    .join("\n\n");
  return [
    `# ${theme.title}`,
    ``,
    `- **Category:** ${CATEGORY_META[theme.category].label}`,
    `- **Status:** ${theme.status} · **Priority:** ${theme.priority}`,
    `- **Evidence:** ${theme.evidenceCount} (${theme.trendPct >= 0 ? `+${theme.trendPct}%` : `${theme.trendPct}%`} 90d)`,
    `- **Sum of ARR:** ${fmtArr(theme.sumArr)} across ${theme.contactsCount} accounts`,
    theme.linear ? `- **Linear:** ${theme.linear.key} — ${theme.linear.title}` : null,
    `- **Repo file:** \`${theme.brainFile}\``,
    ``,
    `## Summary`,
    theme.summary,
    ``,
    `## Recommendations`,
    ...theme.recommendations.map((r, i) => `${i + 1}. ${r}`),
    ``,
    `## Verified Customer Evidence`,
    quotes,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

function buildHandoffPrompt(theme: VoiceTheme): string {
  return `Analyze this verified Customer Voice theme from our Root RevOps repo and draft concrete next steps + exact updates to ${theme.brainFile}:\n\n${buildMarkdownDoc(theme)}`;
}

export default function VoicePage() {
  const { ws, call } = useApi();
  const { userData } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const themeParam = searchParams.get("theme");
  const activeView = tabParam === "facts" || tabParam === "evidence" ? "evidence" : tabParam === "graph" ? "graph" : "themes";
  const [confirmedFactIds, setConfirmedFactIds] = useState<Set<string>>(() => new Set());
  const [reclassifiedNotes, setReclassifiedNotes] = useState<
    Record<string, { from: string; to: string; reason: string; at: string }>
  >({});
  const [proposingBrainId, setProposingBrainId] = useState<string | null>(null);

  const handleProposeBrain = async (theme: VoiceTheme) => {
    if (!ws || proposingBrainId) return;
    setProposingBrainId(theme.id);
    try {
      const res = await call<{
        ok?: boolean;
        skipped?: string;
        path?: string;
        summary?: string;
        contradicts?: string | null;
        brainSync?: BrainSyncMeta;
      }>(`/api/voice/themes/${encodeURIComponent(theme.id)}/propose-brain`, {
        method: "POST",
        body: JSON.stringify({
          title: theme.title,
          summary: theme.summary,
          category: theme.category,
          ...(theme.brainSlug ? { brain: theme.brainSlug } : {}),
          evidence: theme.evidence.slice(0, 20).map((e) => ({
            quote: e.quote,
            title: e.title,
            date: e.date,
            sourceLabel: e.sourceLabel,
            contactName: e.contactName,
            companyName: e.companyName,
          })),
        }),
      });
      if (res?.skipped === "no_change") {
        showToast(`Already up to date in ${res.path || theme.brainFile}`);
      } else {
        const target = res?.path || theme.brainFile;
        if (res?.brainSync) {
          setThemes((prev) =>
            prev.map((t) =>
              t.id === theme.id ? { ...t, brainFile: target, brainSync: res.brainSync } : t,
            ),
          );
        }
        showToast(
          res?.contradicts
            ? `Contradiction diff proposed for ${target} — review in Changelog`
            : `Proposed update to ${target} — review in Changelog`,
        );
        void queryClient.invalidateQueries({ queryKey: ["voice-themes", ws] });
        void queryClient.invalidateQueries({ queryKey: ["brain"] });
        void queryClient.invalidateQueries({ queryKey: ["changelog"] });
      }
    } catch {
      showToast("Could not propose Brain update");
    } finally {
      setProposingBrainId(null);
    }
  };

  const liveVoiceQuery = useQuery({
    queryKey: ["voice-themes", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: async () => {
      if (PREVIEW) {
        return call<{
          themes?: VoiceTheme[];
          links?: {
            causedBy?: { from: string; to: string; kind: string }[];
            conflicts?: { id: string; entityId?: string | null; property: string | null; status: string }[];
          };
          live?: boolean;
        }>("/api/voice/themes").catch(() => null);
      }
      return call<{
        themes?: VoiceTheme[];
        links?: {
          causedBy?: { from: string; to: string; kind: string }[];
          conflicts?: { id: string; entityId?: string | null; property: string; status: string }[];
        };
        live?: boolean;
      }>("/api/voice/themes");
    },
  });

  const [themes, setThemes] = useState<VoiceTheme[]>(() => (PREVIEW ? INITIAL_THEMES : []));
  const [isLiveVoice, setIsLiveVoice] = useState(false);
  const workspaceBrains = ((liveVoiceQuery.data as { brains?: { id: string; slug: string; name: string; kind: string; is_default?: boolean; scope_summary?: string }[] } | null)?.brains ?? []);
  const linearInfo = ((liveVoiceQuery.data as {
    linear?: {
      connected: boolean;
      defaultTeamId: string | null;
      teams: { id: string; key: string; name: string; states?: { id: string; name: string; type: string }[] }[];
    };
  } | null)?.linear ?? { connected: false, defaultTeamId: null, teams: [] });
  const multiBrain = workspaceBrains.length > 1;
  const [reassigningBrainId, setReassigningBrainId] = useState<string | null>(null);
  const [savingLinear, setSavingLinear] = useState(false);
  const [syncingLinearId, setSyncingLinearId] = useState<string | null>(null);
  const [linearTeamId, setLinearTeamId] = useState<string>("");
  const [linearStateId, setLinearStateId] = useState<string>("");
  const [linearPriority, setLinearPriority] = useState<number>(2);
  const [toastAction, setToastAction] = useState<{ loading?: boolean; actionLabel?: string; actionUrl?: string } | null>(null);

  const selectTheme = (id: string | null) => {
    setSelectedId(id);
    const next = new URLSearchParams(searchParams);
    if (id) next.set("theme", id);
    else next.delete("theme");
    setSearchParams(next, { replace: true });
  };

  const handleUpdateThemeMeta = async (
    theme: VoiceTheme,
    patch: { status?: ThemeStatus; priority?: "High" | "Medium" | "Low"; assigneeUserId?: string | null },
  ) => {
    if (!ws) return;
    setThemes((prev) =>
      prev.map((t) =>
        t.id === theme.id
          ? {
              ...t,
              ...(patch.status ? { status: patch.status } : {}),
              ...(patch.priority ? { priority: patch.priority } : {}),
            }
          : t,
      ),
    );
    try {
      const res = await call<{
        ok?: boolean;
        status?: ThemeStatus;
        priority?: "High" | "Medium" | "Low";
        assignee?: string;
        assigneeUserId?: string | null;
        assigneePhotoUrl?: string | null;
      }>(`/api/voice/themes/${encodeURIComponent(theme.id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setThemes((prev) =>
        prev.map((t) =>
          t.id === theme.id
            ? {
                ...t,
                ...(res.status ? { status: res.status } : {}),
                ...(res.priority ? { priority: res.priority } : {}),
                ...(res.assignee !== undefined
                  ? { assignee: res.assignee, assigneeUserId: res.assigneeUserId ?? null, assigneePhotoUrl: res.assigneePhotoUrl ?? null }
                  : {}),
              }
            : t,
        ),
      );
      void queryClient.invalidateQueries({ queryKey: ["voice-themes", ws] });
    } catch {
      showToast("Could not update theme");
    }
  };

  const handleGenerateReport = async (theme: VoiceTheme) => {
    if (!ws || creatingReport) return;
    setCreatingReport(true);
    setToastAction({ loading: true });
    setToastMsg("Document is being generated — you'll find it in Documents");
    try {
      const res = await call<{
        id?: string;
        title?: string;
        headline?: string;
        bodyMd?: string;
        url?: string;
        reports?: ThemeReportLink[];
      }>(`/api/voice/themes/${encodeURIComponent(theme.id)}/create-report`, {
        method: "POST",
        body: JSON.stringify({
          workspaceId: ws,
          title: theme.title,
          summary: theme.summary,
          category: theme.category,
          evidence: theme.evidence.slice(0, 25),
        }),
      });
      if (res?.id) {
        if (Array.isArray(res.reports)) {
          setThemes((prev) => prev.map((t) => (t.id === theme.id ? { ...t, reports: res.reports } : t)));
        }
        void queryClient.invalidateQueries({ queryKey: ["docs", ws] });
        void queryClient.invalidateQueries({ queryKey: ["voice-themes", ws] });
        const docUrl = res.url || `/documents/${res.id}`;
        setToastAction({ loading: false, actionLabel: "Open", actionUrl: docUrl });
        setToastMsg("Document saved to Documents");
        window.setTimeout(() => {
          setToastMsg((prev) => (prev === "Document saved to Documents" ? null : prev));
          setToastAction((prev) => (prev?.actionUrl === docUrl ? null : prev));
        }, 7000);
      }
    } catch (err: any) {
      setToastAction(null);
      showToast(err?.message || "Could not generate report");
    } finally {
      setCreatingReport(false);
    }
  };

  const handleSyncLinear = async (theme: VoiceTheme) => {
    if (!ws || syncingLinearId) return;
    setSyncingLinearId(theme.id);
    try {
      const res = await call<{ linear?: LinearLink; status?: ThemeStatus }>(
        `/api/voice/themes/${encodeURIComponent(theme.id)}/linear/sync`,
        { method: "POST" },
      );
      if (res?.linear) {
        setThemes((prev) =>
          prev.map((t) =>
            t.id === theme.id
              ? { ...t, linear: res.linear, ...(res.status ? { status: res.status } : {}) }
              : t,
          ),
        );
        showToast(`Synced ${res.linear.key} · ${res.linear.status}`);
        void queryClient.invalidateQueries({ queryKey: ["voice-themes", ws] });
      }
    } catch (err: any) {
      showToast(err?.message || "Could not sync Linear status");
    } finally {
      setSyncingLinearId(null);
    }
  };

  const handleReassignThemeBrain = async (theme: VoiceTheme, target: string) => {
    if (!ws || reassigningBrainId) return;
    setReassigningBrainId(theme.id);
    try {
      const res = await call<{
        ok?: boolean;
        brainId: string | null;
        brainSlug: string | null;
        brainName: string | null;
        brainKind: string | null;
        brainScope: "auto" | "assigned" | "shared";
      }>(`/api/voice/themes/${encodeURIComponent(theme.id)}/brain`, {
        method: "PATCH",
        body: JSON.stringify({ brain: target }),
      });
      setThemes((prev) =>
        prev.map((t) =>
          t.id === theme.id
            ? {
                ...t,
                brainId: res.brainId,
                brainSlug: res.brainSlug,
                brainName: res.brainName,
                brainKind: res.brainKind,
                brainScope: res.brainScope,
              }
            : t,
        ),
      );
      showToast(`Assigned to ${res.brainName || "Brain"}`);
      void queryClient.invalidateQueries({ queryKey: ["voice-themes", ws] });
    } catch {
      showToast("Could not update theme Brain");
    } finally {
      setReassigningBrainId(null);
    }
  };

  useEffect(() => {
    setSelectedId(null);
    setInspectedEvidence(null);
    if (!ws) return;
    if (liveVoiceQuery.data?.live) {
      const nextThemes = liveVoiceQuery.data.themes ?? [];
      setThemes(nextThemes);
      setIsLiveVoice(true);
      const nextConfirmed = new Set<string>();
      const nextReclass: Record<string, { from: string; to: string; reason: string; at: string }> = {};
      for (const t of nextThemes) {
        for (const e of t.evidence ?? []) {
          if (e.confirmed) nextConfirmed.add(e.id);
          if (e.reclassification) {
            nextReclass[e.id] = {
              from: e.reclassification.from,
              to: e.reclassification.to,
              reason: e.reclassification.reason,
              at: e.reclassification.at,
            };
          }
        }
      }
      setConfirmedFactIds(nextConfirmed);
      setReclassifiedNotes(nextReclass);
    } else if (PREVIEW && liveVoiceQuery.isFetched && liveVoiceQuery.data === null) {
      setThemes(INITIAL_THEMES);
      setIsLiveVoice(false);
    } else if (!PREVIEW && liveVoiceQuery.isError) {
      setThemes([]);
      setIsLiveVoice(false);
    }
  }, [ws, liveVoiceQuery.data, liveVoiceQuery.isFetched, liveVoiceQuery.isError]);
  const [filters, setFilters] = useState<PersistedFilters>(loadFilters);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    if (themeParam && themes.some((t) => t.id === themeParam)) {
      setSelectedId(themeParam);
    }
  }, [themeParam, themes]);
  const [inspectedEvidence, setInspectedEvidence] = useState<EvidenceItem | null>(null);
  const [linearModalTheme, setLinearModalTheme] = useState<VoiceTheme | null>(null);
  const [linearTitle, setLinearTitle] = useState("");
  const [linearDescription, setLinearDescription] = useState("");
  const [docModalTheme, setDocModalTheme] = useState<VoiceTheme | null>(null);
  const [creatingReport, setCreatingReport] = useState(false);
  const [createdReport, setCreatedReport] = useState<{ id: string; title: string; bodyMd: string; url: string } | null>(null);
  const [slackModalTheme, setSlackModalTheme] = useState<VoiceTheme | null>(null);
  const [slackTargets, setSlackTargets] = useState<{ connected: boolean; channels: { id: string; name: string; private?: boolean }[]; loading: boolean }>({ connected: false, channels: [], loading: false });
  const [slackChannelId, setSlackChannelId] = useState("");
  const [slackNote, setSlackNote] = useState("");
  const [sendingSlack, setSendingSlack] = useState(false);
  const [buzzModalTheme, setBuzzModalTheme] = useState<VoiceTheme | null>(null);
  const [buzzStatus, setBuzzStatus] = useState<{ connected: boolean; defaultChannel: string | null; loading: boolean }>({ connected: false, defaultChannel: null, loading: false });
  const [buzzChannel, setBuzzChannel] = useState("");
  const [buzzNote, setBuzzNote] = useState("");
  const [sendingBuzz, setSendingBuzz] = useState(false);
  const [claudeCodeTheme, setClaudeCodeTheme] = useState<VoiceTheme | null>(null);
  const [commentText, setCommentText] = useState("");
  const [commentMentionIds, setCommentMentionIds] = useState<string[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionStart, setMentionStart] = useState<number | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const commentInputRef = React.useRef<HTMLInputElement>(null);
  const { data: memberData } = useQuery({
    queryKey: ["voice-members", ws],
    enabled: !!ws,
    staleTime: 60_000,
    queryFn: () =>
      call<{
        members: {
          user_id: string;
          users?: { id: string; name: string | null; email: string; profile_picture_url: string | null } | null;
        }[];
      }>(`/api/workspaces/${encodeURIComponent(ws ?? "")}/members`).catch(() => ({ members: [] })),
  });
  const wsMembers = useMemo(
    () =>
      (memberData?.members ?? [])
        .map((m) => m.users)
        .filter((u): u is { id: string; name: string | null; email: string; profile_picture_url: string | null } => Boolean(u?.id)),
    [memberData],
  );
  const filteredMentionMembers = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.trim().toLowerCase();
    return wsMembers.filter((u) => {
      if (!q) return true;
      return (u.name || "").toLowerCase().includes(q) || (u.email || "").toLowerCase().includes(q);
    });
  }, [mentionQuery, wsMembers]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Evidence table controls (Metaview style)
  const [groupBy, setGroupBy] = useState<"none" | "theme" | "account" | "source">("none");
  const [extraCols, setExtraCols] = useState<{ industry: boolean; stage: boolean; plan: boolean; source: boolean }>({
    industry: false,
    stage: false,
    plan: false,
    source: true,
  });

  // Listen to top-right Dovetail filter toggle button
  useEffect(() => {
    const onToggle = (e: Event) => {
      const detail = (e as CustomEvent<{ open?: boolean }>).detail;
      setFiltersOpen((prev) => (typeof detail?.open === "boolean" ? detail.open : !prev));
    };
    window.addEventListener("root-voice-filters-toggle", onToggle);
    return () => window.removeEventListener("root-voice-filters-toggle", onToggle);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
    } catch {
      /* ignore */
    }
  }, [filters]);

  const showToast = (msg: string) => {
    setToastAction(null);
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((prev) => (prev === msg ? null : prev)), 2600);
  };

  const isFiltered =
    filters.category !== "all" ||
    filters.source !== "all" ||
    (filters.brain ?? "all") !== "all" ||
    filters.dateRange !== "3m" ||
    filters.sortBy !== "arr" ||
    filters.query.trim() !== "";

  const inDateRange = (dateStr: string) => {
    const maxDays = DATE_RANGE_META[filters.dateRange ?? "3m"]?.days;
    if (maxDays == null) return true;
    const ms = parseVoiceDateMs(dateStr);
    if (!ms) return true;
    const diffDays = (Date.now() - ms) / 86_400_000;
    return diffDays <= maxDays;
  };

  const archivedCount = useMemo(
    () => themes.filter((t) => t.status === "Archived").length,
    [themes],
  );

  const filteredThemes = useMemo(() => {
    const q = filters.query.trim().toLowerCase();
    const list = themes.filter((t) => {
      if (showArchived ? t.status !== "Archived" : t.status === "Archived") return false;
      if (filters.category !== "all" && t.category !== filters.category) return false;
      if (filters.source !== "all" && !t.evidence.some((e) => e.source === filters.source)) return false;
      if (multiBrain && (filters.brain ?? "all") !== "all") {
        const activeBrainFilter = filters.brain ?? "all";
        if (activeBrainFilter === "shared") {
          if (t.brainScope !== "shared" && t.brainSlug !== "shared") return false;
        } else if (t.brainSlug !== activeBrainFilter) {
          return false;
        }
      }
      if (!inDateRange(t.updatedAt) && !t.evidence.some((e) => inDateRange(e.date))) return false;
      if (q) {
        const hay = `${t.title} ${t.summary} ${t.brainFile} ${t.linear?.key ?? ""} ${t.topicTags.join(" ")} ${t.evidence.map((e) => `${e.quote} ${e.companyName}`).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (filters.sortBy === "arr") return b.sumArr - a.sumArr;
      if (filters.sortBy === "trending") return b.trendPct - a.trendPct;
      if (filters.sortBy === "evidence") return b.evidenceCount - a.evidenceCount;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themes, filters, multiBrain, showArchived]);

  // Themes tab requires repeatable evidence (>= 2 mentions) so single-off mentions stay in Facts without cluttering Themes.
  const repeatableThemes = useMemo(
    () => filteredThemes.filter((t) => (t.evidenceCount || t.evidence.length) >= 2),
    [filteredThemes],
  );

  const selectedTheme = useMemo(
    () => (selectedId ? repeatableThemes.find((t) => t.id === selectedId) ?? filteredThemes.find((t) => t.id === selectedId) ?? null : null),
    [repeatableThemes, filteredThemes, selectedId],
  );

  const allEvidence = useMemo(() => {
    return filteredThemes.flatMap((t) =>
      t.evidence
        .filter((e) => (filters.source === "all" || e.source === filters.source) && inDateRange(e.date))
        .map((e) => ({ ...e, themeTitle: t.title, themeCategory: t.category })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredThemes, filters.source, filters.dateRange]);

  const groupedEvidence = useMemo(() => {
    if (groupBy === "none") return [{ group: null as string | null, items: allEvidence }];
    const map = new Map<string, typeof allEvidence>();
    for (const item of allEvidence) {
      const key =
        groupBy === "theme" ? item.themeTitle : groupBy === "account" ? item.companyName : item.sourceLabel;
      const arr = map.get(key) ?? [];
      arr.push(item);
      map.set(key, arr);
    }
    return Array.from(map.entries()).map(([group, items]) => ({ group, items }));
  }, [allEvidence, groupBy]);

  const pickDefaultLinearState = (teamId: string, existingStateId?: string | null) => {
    const tm = linearInfo.teams.find((t) => t.id === teamId);
    const states = tm?.states ?? [];
    if (existingStateId && states.some((s) => s.id === existingStateId)) return existingStateId;
    const preferred = states.find((s) => s.type === "unstarted") ?? states.find((s) => s.type === "started") ?? states[0];
    return preferred?.id ?? "";
  };

  const openLinearModal = (theme: VoiceTheme) => {
    setLinearTitle(theme.linear?.title ?? theme.title);
    setLinearDescription(
      theme.linear?.description ??
        `${theme.summary}\n\nBacked by ${theme.evidenceCount} verified customer quotes (${fmtArr(theme.sumArr)} ARR across ${theme.contactsCount} accounts).`,
    );
    const tid = theme.linear?.teamId || linearInfo.defaultTeamId || linearInfo.teams[0]?.id || "";
    setLinearTeamId(tid);
    setLinearStateId(pickDefaultLinearState(tid, theme.linear?.stateId));
    const defaultPrio = theme.linear?.priority ?? (theme.priority === "High" ? 2 : theme.priority === "Low" ? 4 : 3);
    setLinearPriority(defaultPrio);
    setLinearModalTheme(theme);
  };

  const handleSaveLinear = async () => {
    if (!linearModalTheme || !linearTitle.trim() || savingLinear || !ws) return;
    setSavingLinear(true);
    try {
      const res = await call<{ linear?: LinearLink; status?: ThemeStatus; createdInLinear?: boolean; message?: string }>(
        `/api/voice/themes/${encodeURIComponent(linearModalTheme.id)}/linear`,
        {
          method: "PATCH",
          body: JSON.stringify({
            title: linearTitle.trim(),
            description: linearDescription.trim(),
            ...(linearTeamId ? { teamId: linearTeamId } : {}),
            ...(linearStateId ? { stateId: linearStateId } : {}),
            priority: linearPriority,
          }),
        },
      );
      if (res?.linear) {
        setThemes((prev) =>
          prev.map((t) =>
            t.id === linearModalTheme.id
              ? {
                  ...t,
                  status: res.status || "In progress",
                  linear: res.linear,
                }
              : t,
          ),
        );
        setLinearModalTheme(null);
        showToast(res.createdInLinear ? `Created Linear issue ${res.linear.key}` : `Updated Linear issue ${res.linear.key}`);
        void queryClient.invalidateQueries({ queryKey: ["voice-themes", ws] });
      }
    } catch (err: any) {
      showToast(err?.message || "Connect Linear in Settings → Connections first");
    } finally {
      setSavingLinear(false);
    }
  };

  const handleToggleReaction = (themeId: string, emoji: string) => {
    setThemes((prev) =>
      prev.map((t) => {
        if (t.id !== themeId) return t;
        const existing = t.reactions.find((r) => r.emoji === emoji);
        if (existing) {
          if (existing.reactedByMe) {
            const nextPeople = existing.people.filter((p) => p !== "You");
            return {
              ...t,
              reactions:
                nextPeople.length === 0
                  ? t.reactions.filter((r) => r.emoji !== emoji)
                  : t.reactions.map((r) =>
                      r.emoji === emoji ? { ...r, people: nextPeople, reactedByMe: false } : r,
                    ),
            };
          }
          return {
            ...t,
            reactions: t.reactions.map((r) =>
              r.emoji === emoji ? { ...r, people: [...r.people, "You"], reactedByMe: true } : r,
            ),
          };
        }
        return {
          ...t,
          reactions: [...t.reactions, { emoji, people: ["You"], reactedByMe: true }],
        };
      }),
    );
    if (isLiveVoice && ws) {
      void call(`/api/voice/themes/${encodeURIComponent(themeId)}/reactions`, {
        method: "POST",
        body: JSON.stringify({ emoji }),
      }).catch(() => {});
    }
  };

  const handleLikeComment = (themeId: string, commentId: string) => {
    setThemes((prev) =>
      prev.map((t) =>
        t.id !== themeId
          ? t
          : {
              ...t,
              comments: t.comments.map((c) =>
                c.id !== commentId
                  ? c
                  : {
                      ...c,
                      likedByMe: !c.likedByMe,
                      likes: c.likedByMe ? c.likes - 1 : c.likes + 1,
                    },
              ),
            },
      ),
    );
  };

  const insertMention = (member: { id: string; name: string | null; email: string }) => {
    const handle = (member.name || member.email.split("@")[0]).trim();
    const start = mentionStart ?? commentText.lastIndexOf("@");
    if (start >= 0) {
      const before = commentText.slice(0, start);
      const after = commentText.slice(start + 1 + (mentionQuery?.length ?? 0));
      setCommentText(`${before}@${handle} ${after.replace(/^\s+/, "")}`);
    } else {
      setCommentText(`${commentText}${commentText.endsWith(" ") || !commentText ? "" : " "}@${handle} `);
    }
    setCommentMentionIds((prev) => (prev.includes(member.id) ? prev : [...prev, member.id]));
    setMentionQuery(null);
    setMentionStart(null);
    setMentionIdx(0);
    commentInputRef.current?.focus();
  };

  const handleCommentInputChange = (val: string, cursorPos: number | null) => {
    setCommentText(val);
    const pos = cursorPos ?? val.length;
    const before = val.slice(0, pos);
    const match = before.match(/(^|\s)@([^\s@]*)$/);
    if (match) {
      setMentionStart(pos - match[2].length - 1);
      setMentionQuery(match[2]);
      setMentionIdx(0);
    } else {
      setMentionQuery(null);
      setMentionStart(null);
    }
  };

  const handleDeleteComment = async (themeId: string, commentId: string) => {
    setThemes((prev) =>
      prev.map((t) =>
        t.id === themeId ? { ...t, comments: t.comments.filter((c) => c.id !== commentId) } : t,
      ),
    );
    if (isLiveVoice && ws) {
      try {
        await call(`/api/voice/themes/${encodeURIComponent(themeId)}/comments/${encodeURIComponent(commentId)}`, {
          method: "DELETE",
        });
        showToast("Comment deleted");
      } catch {
        showToast("Could not delete comment");
      }
    } else {
      showToast("Comment deleted");
    }
  };

  const handleAddComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTheme || !commentText.trim()) return;
    const body = commentText.trim();
    const themeId = selectedTheme.id;
    const tempId = `c-${Date.now()}`;
    const myName = userData?.user?.name || userData?.user?.email || "You";
    const myPhoto = userData?.user?.profile_picture_url || null;
    const mentionedIds = [...commentMentionIds];
    setThemes((prev) =>
      prev.map((t) =>
        t.id === themeId
          ? {
              ...t,
              comments: [
                ...t.comments,
                {
                  id: tempId,
                  author: myName,
                  author_id: userData?.user?.id ?? null,
                  author_photo_url: myPhoto,
                  ago: "just now",
                  body,
                  likes: 0,
                },
              ],
            }
          : t,
      ),
    );
    if (isLiveVoice && ws) {
      void call<{ comment?: ThemeComment; notified?: string[] }>(
        `/api/voice/themes/${encodeURIComponent(themeId)}/comments`,
        {
          method: "POST",
          body: JSON.stringify({ body, author: myName, mentionedUserIds: mentionedIds }),
        },
      )
        .then((res) => {
          if (res?.comment) {
            setThemes((prev) =>
              prev.map((t) =>
                t.id === themeId
                  ? { ...t, comments: t.comments.map((c) => (c.id === tempId ? res.comment! : c)) }
                  : t,
              ),
            );
          }
          if (Array.isArray(res?.notified) && res.notified.length > 0) {
            showToast(`Notified ${res.notified.join(", ")} by email`);
          }
        })
        .catch(() => {});
    }
    setCommentText("");
    setCommentMentionIds([]);
    setMentionQuery(null);
    setMentionStart(null);
  };

  const handleDownloadMarkdown = (theme: VoiceTheme) => {
    const md = buildMarkdownDoc(theme);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${theme.id}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${theme.id}.md`);
  };

  const handleOpenClaude = (theme: VoiceTheme) => {
    window.open(`https://claude.ai/new?q=${encodeURIComponent(buildHandoffPrompt(theme))}`, "_blank", "noopener");
    showToast("Opened Claude with specific prompt & evidence");
  };

  const handleOpenClaudeCode = (theme: VoiceTheme) => {
    const cmd = `claude ${JSON.stringify(buildHandoffPrompt(theme))}`;
    void navigator.clipboard.writeText(cmd);
    setClaudeCodeTheme(theme);
  };

  // Dovetail Sparkle Action Menu (Screenshot 7)
  const renderActMenu = (theme: VoiceTheme, trigger: React.ReactNode) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="w-52 rounded-xl p-1.5 shadow-xl">
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
          Root actions
        </DropdownMenuLabel>
        <DropdownMenuItem
          disabled={proposingBrainId === theme.id}
          onSelect={() => {
            void handleProposeBrain(theme);
          }}
          className="gap-2.5 rounded-lg text-[13px] text-foreground"
        >
          {proposingBrainId === theme.id ? (
            <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
          ) : (
            <Brain className="size-3.5 text-muted-foreground" />
          )}
          <span className="flex-1">
            {proposingBrainId === theme.id
              ? "Drafting Brain diff…"
              : theme.brainSync?.status === "in_brain"
                ? theme.brainSync.newMentions && theme.brainSync.newMentions > 0
                  ? `Sync +${theme.brainSync.newMentions} to Brain`
                  : "Update Brain"
                : "Update Brain"}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            void handleGenerateReport(theme);
          }}
          className="gap-2.5 rounded-lg text-[13px]"
        >
          <FileText className="size-3.5 text-muted-foreground" />
          <span className="flex-1">Create document</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            void navigator.clipboard.writeText(window.location.href);
            showToast("Copied link");
          }}
          className="gap-2.5 rounded-lg text-[13px]"
        >
          <Link2 className="size-3.5 text-muted-foreground" />
          <span>Copy link</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            void navigator.clipboard.writeText(buildMarkdownDoc(theme));
            showToast("Copied text");
          }}
          className="gap-2.5 rounded-lg text-[13px]"
        >
          <Copy className="size-3.5 text-muted-foreground" />
          <span>Copy text</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
          Suggested
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => handleOpenClaudeCode(theme)} className="gap-2.5 rounded-lg text-[13px]">
          <img src="/provider-logos/claude.svg" alt="" className="size-4 object-contain" />
          <span className="flex-1">Claude Code</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => handleOpenClaude(theme)} className="gap-2.5 rounded-lg text-[13px]">
          <img src="/provider-logos/claude.svg" alt="" className="size-4 object-contain" />
          <span className="flex-1">Claude</span>
          <ArrowUpRight className="size-3 text-muted-foreground" />
        </DropdownMenuItem>
        {theme.category !== "churn_risk" && theme.category !== "win_driver" && (
          <DropdownMenuItem onSelect={() => openLinearModal(theme)} className="gap-2.5 rounded-lg text-[13px]">
            <img src="/provider-logos/linear.svg" alt="" className="size-4 object-contain" />
            <span className="flex-1">Linear</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() => {
            setSlackModalTheme(theme);
            setSlackNote("");
            setSlackChannelId("");
            if (!ws) return;
            setSlackTargets({ connected: false, channels: [], loading: true });
            void call<{ connected?: boolean; channels?: { id: string; name: string; private?: boolean }[] }>(
              `/api/slack/targets?workspaceId=${encodeURIComponent(ws)}`,
            )
              .then((res) => {
                const chans = Array.isArray(res?.channels) ? res.channels : [];
                setSlackTargets({ connected: Boolean(res?.connected), channels: chans, loading: false });
                if (chans[0]?.id) setSlackChannelId(chans[0].id);
              })
              .catch(() => setSlackTargets({ connected: false, channels: [], loading: false }));
          }}
          className="gap-2.5 rounded-lg text-[13px]"
        >
          <img src="/provider-logos/slack.svg" alt="" className="size-4 object-contain" />
          <span className="flex-1">Slack</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            setBuzzModalTheme(theme);
            setBuzzNote("");
            setBuzzChannel("");
            if (!ws) return;
            setBuzzStatus({ connected: false, defaultChannel: null, loading: true });
            void call<{ connected?: boolean; defaultChannel?: string | null }>(
              `/api/voice/buzz?workspaceId=${encodeURIComponent(ws)}`,
            )
              .then((res) => {
                setBuzzStatus({
                  connected: Boolean(res?.connected),
                  defaultChannel: res?.defaultChannel ?? null,
                  loading: false,
                });
                if (res?.defaultChannel) setBuzzChannel(res.defaultChannel);
              })
              .catch(() => setBuzzStatus({ connected: false, defaultChannel: null, loading: false }));
          }}
          className="gap-2.5 rounded-lg text-[13px]"
        >
          <img src="/provider-logos/buzz.svg" alt="" className="size-3.5 shrink-0 object-contain" />
          <span className="flex-1">Buzz</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  // ── GRAPH TAB: Root Brain Constellation ──
  if (activeView === "graph") {
    return (
      <VoiceGraphView
        themes={filteredThemes}
        liveLinks={liveVoiceQuery.data?.links}
        confirmedFactIds={confirmedFactIds}
        reclassifiedNotes={reclassifiedNotes}
        onToggleConfirmFact={(evidenceId) => {
          const nextConfirmed = !confirmedFactIds.has(evidenceId);
          setConfirmedFactIds((prev) => {
            const next = new Set(prev);
            if (nextConfirmed) next.add(evidenceId);
            else next.delete(evidenceId);
            return next;
          });
          if (isLiveVoice && ws) {
            void call(`/api/voice/facts/${encodeURIComponent(evidenceId)}/confirm`, {
              method: "POST",
              body: JSON.stringify({ confirmed: nextConfirmed }),
            })
              .then(() => {
                showToast(nextConfirmed ? "Fact confirmed" : "Marked back as extracted");
                void queryClient.invalidateQueries({ queryKey: ["voice-themes", ws] });
              })
              .catch(() => {
                setConfirmedFactIds((prev) => {
                  const next = new Set(prev);
                  if (nextConfirmed) next.delete(evidenceId);
                  else next.add(evidenceId);
                  return next;
                });
                showToast("Could not save confirmation");
              });
          } else {
            showToast(nextConfirmed ? "Fact confirmed" : "Marked back as extracted");
          }
        }}
        onReclassifyFact={(evidenceId, themeId, newCategory, reason) => {
          const trimmedReason = reason.trim();
          if (!trimmedReason) {
            showToast("Please add a reason before saving");
            return;
          }
          const newLabel = CATEGORY_META[newCategory]?.label ?? newCategory;
          const snapshotThemes = themes;
          const snapshotNotes = reclassifiedNotes;
          const existingFact = themes.find((t) => t.id === themeId)?.evidence.find((e) => e.id === evidenceId);
          const prevLabel = existingFact?.categoryTag ?? "Extracted";
          setThemes((prev) =>
            prev.map((t) => {
              if (t.id !== themeId) return t;
              return {
                ...t,
                evidence: t.evidence.map((e) => (e.id === evidenceId ? { ...e, categoryTag: newLabel } : e)),
              };
            }),
          );
          setReclassifiedNotes((prev) => ({
            ...prev,
            [evidenceId]: { from: prevLabel, to: newLabel, reason: trimmedReason, at: new Date().toISOString() },
          }));
          if (isLiveVoice && ws) {
            void call(`/api/voice/facts/${encodeURIComponent(evidenceId)}/reclassify`, {
              method: "PATCH",
              body: JSON.stringify({ category: newCategory, reason: trimmedReason }),
            })
              .then(() => {
                showToast(`Reclassified to ${newLabel} (reason saved)`);
                void queryClient.invalidateQueries({ queryKey: ["voice-themes", ws] });
              })
              .catch(() => {
                setThemes(snapshotThemes);
                setReclassifiedNotes(snapshotNotes);
                showToast("Could not save reclassification");
              });
          } else {
            showToast(`Reclassified to ${newLabel} (reason saved)`);
          }
        }}
        onJumpToTheme={(themeId) => {
          setSelectedId(themeId);
          setSearchParams((p) => {
            const n = new URLSearchParams(p);
            n.delete("tab");
            return n;
          });
        }}
        onOpenBrainFile={(file) => {
          navigate(brainFileHref(file.startsWith("brain/") ? file : `brain/${file}`));
        }}
      />
    );
  }

  // ── EVIDENCE TAB: Metaview-Grade Crisp Table ──
  if (activeView === "evidence") {
    return (
      <div className="h-full min-h-0 overflow-auto bg-background px-4 py-4 sm:px-6">
        <div className="mx-auto w-full max-w-[1080px]">
          {filtersOpen && (
            <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
              <div className="inline-flex h-7 items-center divide-x divide-hairline rounded-md border border-hairline bg-card text-[12px]">
                <span className="px-2 text-muted-foreground">Date</span>
                <span className="px-2 text-muted-foreground">is between</span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-full items-center gap-1 px-2 font-medium text-foreground transition-colors hover:bg-hover"
                    >
                      <span>{DATE_RANGE_META[filters.dateRange ?? "3m"]?.label ?? "3 months ago and now"}</span>
                      <ChevronDown className="size-3 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-52 rounded-xl">
                    {(Object.keys(DATE_RANGE_META) as DateRangeKey[]).map((key) => (
                      <DropdownMenuItem
                        key={key}
                        onSelect={() => setFilters((f) => ({ ...f, dateRange: key }))}
                        className="flex items-center justify-between text-[12.5px]"
                      >
                        <span>{DATE_RANGE_META[key].shortLabel}</span>
                        {(filters.dateRange ?? "3m") === key && <Check className="size-3.5 text-[#066B39] dark:text-[#3DD68C]" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                {isFiltered && (
                  <button
                    type="button"
                    onClick={() => setFilters(DEFAULT_FILTERS)}
                    title="Reset filters"
                    className="flex h-full items-center px-2 text-muted-foreground hover:text-foreground"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>

                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      title="Filter source"
                      className="flex h-7 w-7 items-center justify-center rounded-md border border-hairline bg-card text-muted-foreground hover:bg-hover hover:text-foreground"
                    >
                      <SlidersHorizontal className="size-3" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-40 rounded-xl">
                    <DropdownMenuItem onSelect={() => setFilters((f) => ({ ...f, source: "all" }))}>
                      All sources
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {(Object.keys(SOURCE_META) as VoiceSource[]).map((s) => (
                      <DropdownMenuItem key={s} onSelect={() => setFilters((f) => ({ ...f, source: s }))}>
                        {SOURCE_META[s].label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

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
                    {(["none", "theme", "account", "source"] as const).map((g) => (
                      <DropdownMenuItem key={g} onSelect={() => setGroupBy(g)} className="capitalize">
                        {g === "none" ? "No grouping" : g}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-[#1A1A1A] px-2.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90 dark:bg-white dark:text-black"
                    >
                      <Columns3 className="size-3" />
                      <span>Add columns</span>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44 rounded-xl">
                    <DropdownMenuCheckboxItem
                      checked={extraCols.source}
                      onCheckedChange={(v) => setExtraCols((c) => ({ ...c, source: !!v }))}
                    >
                      Source
                    </DropdownMenuCheckboxItem>
                    <DropdownMenuCheckboxItem
                      checked={extraCols.stage}
                      onCheckedChange={(v) => setExtraCols((c) => ({ ...c, stage: !!v }))}
                    >
                      Stage
                    </DropdownMenuCheckboxItem>
                    <DropdownMenuCheckboxItem
                      checked={extraCols.industry}
                      onCheckedChange={(v) => setExtraCols((c) => ({ ...c, industry: !!v }))}
                    >
                      Industry
                    </DropdownMenuCheckboxItem>
                    <DropdownMenuCheckboxItem
                      checked={extraCols.plan}
                      onCheckedChange={(v) => setExtraCols((c) => ({ ...c, plan: !!v }))}
                    >
                      Plan
                    </DropdownMenuCheckboxItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                <span className="inline-flex items-center gap-1 px-1.5 text-[12px] text-muted-foreground">
                  <Info className="size-3.5" />
                  <span>{allEvidence.length}</span>
                </span>
              </div>
            </div>
          )}

          <div className="overflow-hidden rounded-xl border border-hairline bg-card">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="h-8 border-b border-hairline text-[11.5px] font-medium text-muted-foreground">
                    <th className="border-r border-hairline px-3.5 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        <MessageSquare className="size-3" /> Facts
                      </span>
                    </th>
                    <th className="border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        <Calendar className="size-3" /> Date
                      </span>
                    </th>
                    <th className="border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        <UserRound className="size-3" /> Contact
                      </span>
                    </th>
                    <th className="border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        <Building2 className="size-3" /> Account
                      </span>
                    </th>
                    <th className="border-r border-hairline px-3 py-1.5 font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        <DollarSign className="size-3" /> ARR
                      </span>
                    </th>
                    {extraCols.source && (
                      <th className="border-r border-hairline px-3 py-1.5 font-medium">
                        <span className="inline-flex items-center gap-1.5">
                          <Radio className="size-3" /> Source
                        </span>
                      </th>
                    )}
                    {extraCols.stage && <th className="border-r border-hairline px-3 py-1.5 font-medium">Stage</th>}
                    {extraCols.industry && <th className="border-r border-hairline px-3 py-1.5 font-medium">Industry</th>}
                    {extraCols.plan && <th className="px-3 py-1.5 font-medium">Plan</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {groupedEvidence.map((section, sIdx) => (
                    <React.Fragment key={sIdx}>
                      {section.group && (
                        <tr className="bg-muted/30">
                          <td colSpan={9} className="px-3.5 py-1 text-[11px] font-semibold text-foreground">
                            {section.group} <span className="font-normal text-muted-foreground">({section.items.length})</span>
                          </td>
                        </tr>
                      )}
                      {section.items.map((ev) => (
                        <tr
                          key={ev.id}
                          onClick={() => setInspectedEvidence(ev)}
                          className="h-[34px] cursor-pointer transition-colors hover:bg-hover/50"
                        >
                          <td className="max-w-[400px] border-r border-hairline px-3.5 py-1.5">
                            <span className="block truncate font-medium text-foreground">
                              {(() => {
                                const words = ev.title.trim().split(/\s+/);
                                return words.length > 7 ? `${words.slice(0, 7).join(" ")}…` : ev.title;
                              })()}
                            </span>
                          </td>
                          <td className="whitespace-nowrap border-r border-hairline px-3 py-1.5 text-[12px] text-foreground/85">
                            {ev.date}
                          </td>
                          <td className="whitespace-nowrap border-r border-hairline px-3 py-1.5">
                            <span className="inline-flex items-center gap-1.5">
                              <PersonAvatar name={ev.contactName} photoUrl={ev.contactPhotoUrl} size={16} />
                              {ev.contactId ? (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigate("/people");
                                  }}
                                  className="text-[12px] text-foreground hover:underline hover:underline-offset-2"
                                >
                                  {ev.contactName}
                                </button>
                              ) : (
                                <span className="text-[12px] text-foreground">{ev.contactName}</span>
                              )}
                            </span>
                          </td>
                          <td className="whitespace-nowrap border-r border-hairline px-3 py-1.5 text-[12px] font-medium text-foreground">
                            <span className="inline-flex items-center gap-1.5">
                              {ev.companyName && ev.companyName !== "Unlinked" && (
                                <EntityAvatar
                                  kind="company"
                                  name={ev.companyName}
                                  domain={ev.companyDomain}
                                  photoUrl={ev.isInternal ? "/provider-logos/root-mark.svg" : undefined}
                                  className="size-3.5 shrink-0 rounded-[3px]"
                                  textClassName="text-[7.5px]"
                                />
                              )}
                              <span>{ev.companyName}</span>
                              {multiBrain && (() => {
                                const parent = themes.find((t) => t.id === ev.themeId);
                                if (!parent?.brainName) return null;
                                return (
                                  <span className="inline-flex items-center gap-0.5 rounded border border-border/50 bg-black/[0.04] px-1.5 py-px text-[10px] font-medium text-muted-foreground dark:bg-white/[0.06]">
                                    <Brain className="size-2.5" />
                                    <span>{parent.brainName}</span>
                                  </span>
                                );
                              })()}
                            </span>
                          </td>
                          <td className="whitespace-nowrap border-r border-hairline px-3 py-1.5 text-[12px] font-medium tabular-nums text-foreground">
                            {ev.arr > 0 ? fmtArr(ev.arr) : "—"}
                          </td>
                          {extraCols.source && (
                            <td className="whitespace-nowrap border-r border-hairline px-3 py-1.5 text-[12px] text-muted-foreground">
                              <span className="inline-flex items-center gap-1.5">
                                {sourceLogoFor(ev) ? (
                                  <img src={sourceLogoFor(ev)!} alt="" className="size-3.5 shrink-0 rounded-sm object-contain" />
                                ) : (
                                  <PhoneCall className="size-3 shrink-0 text-muted-foreground/75" />
                                )}
                                <span>{ev.sourceLabel}</span>
                              </span>
                            </td>
                          )}
                          {extraCols.stage && (
                            <td className="whitespace-nowrap border-r border-hairline px-3 py-2 text-[12px] text-muted-foreground">
                              {ev.stage}
                            </td>
                          )}
                          {extraCols.industry && (
                            <td className="whitespace-nowrap border-r border-hairline px-3 py-2 text-[12px] text-muted-foreground">
                              {ev.industry}
                            </td>
                          )}
                          {extraCols.plan && (
                            <td className="whitespace-nowrap px-3 py-2 text-[12px] text-muted-foreground">
                              {ev.plan}
                            </td>
                          )}
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <EvidenceInspectorModal
          evidence={inspectedEvidence}
          themeTitle={themes.find((t) => t.id === inspectedEvidence?.themeId)?.title}
          onClose={() => setInspectedEvidence(null)}
          onViewRaw={() => {
            setInspectedEvidence(null);
            navigate("/activities");
          }}
          onCopyLink={() => {
            void navigator.clipboard.writeText(window.location.href);
            showToast("Copied evidence link");
          }}
          onJumpToTheme={() => {
            if (!inspectedEvidence) return;
            const targetThemeId = inspectedEvidence.themeId;
            setInspectedEvidence(null);
            setSelectedId(targetThemeId);
            setSearchParams((p) => {
              const n = new URLSearchParams(p);
              n.delete("tab");
              return n;
            });
          }}
        />
      </div>
    );
  }

  // ── THEMES TAB: Clean Centered 75–80% Width, Filter Bar Hides When Inspecting or Toggled ──
  const showFilterBar = filtersOpen && !selectedTheme;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div
        className={cn(
          "mx-auto flex min-h-0 w-full flex-1 flex-col px-4 pt-2 transition-[max-width] duration-200 sm:px-6",
          selectedTheme ? "max-w-[1040px]" : "max-w-[680px]",
        )}
      >
        {/* Filter bar: disappears cleanly when a theme is clicked or top-right filter toggle is off */}
        {showFilterBar && (
          <div className="mb-2.5 flex shrink-0 flex-wrap items-center gap-1.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[#066B39]/35 bg-[#EAF6EE]/60 px-2 text-[11.5px] font-medium text-[#066B39] transition-colors hover:bg-[#EAF6EE] dark:border-[#3DD68C]/35 dark:bg-[#3DD68C]/10 dark:text-[#3DD68C]"
                >
                  <Calendar className="size-3" />
                  <span>{DATE_RANGE_META[filters.dateRange ?? "3m"]?.shortLabel ?? "Last 3 months"}</span>
                  <ChevronDown className="size-3 opacity-75" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44 rounded-xl">
                {(Object.keys(DATE_RANGE_META) as DateRangeKey[]).map((key) => (
                  <DropdownMenuItem
                    key={key}
                    onSelect={() => setFilters((f) => ({ ...f, dateRange: key }))}
                    className="flex items-center justify-between text-[12.5px]"
                  >
                    <span>{DATE_RANGE_META[key].shortLabel}</span>
                    {(filters.dateRange ?? "3m") === key && <Check className="size-3.5 text-[#066B39] dark:text-[#3DD68C]" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-hairline bg-card px-2 text-[11.5px] font-medium text-foreground transition-colors hover:bg-hover"
                >
                  <ArrowDownUp className="size-3 text-muted-foreground" />
                  <span>
                    {filters.sortBy === "arr"
                      ? "Sort by ARR"
                      : filters.sortBy === "trending"
                        ? "Sort by Trending"
                        : filters.sortBy === "evidence"
                          ? "Sort by Evidence"
                          : "Most recent"}
                  </span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44 rounded-xl">
                <DropdownMenuItem onSelect={() => setFilters((f) => ({ ...f, sortBy: "arr" }))}>
                  Sort by ARR
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setFilters((f) => ({ ...f, sortBy: "trending" }))}>
                  Sort by Trending ↑
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setFilters((f) => ({ ...f, sortBy: "evidence" }))}>
                  Sort by Evidence
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setFilters((f) => ({ ...f, sortBy: "recent" }))}>
                  Most recent
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {(archivedCount > 0 || showArchived) && (
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11.5px] font-medium transition-colors",
                  showArchived
                    ? "border-foreground bg-foreground text-background"
                    : "border-hairline bg-card text-muted-foreground hover:bg-hover hover:text-foreground",
                )}
              >
                <span>{showArchived ? `Archived (${archivedCount})` : `Archived · ${archivedCount}`}</span>
              </button>
            )}

            {/* Brain filter (when workspace has multiple brains) */}
            {multiBrain && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11.5px] font-medium transition-colors",
                      (filters.brain ?? "all") !== "all"
                        ? "bg-foreground text-background"
                        : "text-foreground/80 hover:bg-hover hover:text-foreground",
                    )}
                  >
                    <Brain className="size-3" />
                    <span>
                      {(filters.brain ?? "all") === "all"
                        ? "All brains"
                        : filters.brain === "shared"
                          ? "Shared"
                          : workspaceBrains.find((b) => b.slug === filters.brain)?.name ?? filters.brain}
                    </span>
                    <ChevronDown className="size-3 opacity-60" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="w-48 rounded-xl border border-border/60 bg-popover/95 p-1 shadow-[0_8px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.06)] backdrop-blur-md"
                >
                  <DropdownMenuItem
                    onSelect={() => setFilters((f) => ({ ...f, brain: "all" }))}
                    className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px]"
                  >
                    <span>All brains</span>
                    {(filters.brain ?? "all") === "all" && <Check className="size-3.5 text-foreground" />}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator className="-mx-1 my-1 bg-border/50" />
                  {workspaceBrains.map((b) => (
                    <DropdownMenuItem
                      key={b.id}
                      onSelect={() => setFilters((f) => ({ ...f, brain: b.slug }))}
                      className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px]"
                    >
                      <span className="truncate">{b.name}</span>
                      {filters.brain === b.slug && <Check className="size-3.5 text-foreground" />}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuItem
                    onSelect={() => setFilters((f) => ({ ...f, brain: "shared" }))}
                    className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px]"
                  >
                    <span>Shared</span>
                    {filters.brain === "shared" && <Check className="size-3.5 text-foreground" />}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {/* All requested categories */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11.5px] font-medium transition-colors",
                    filters.category !== "all"
                      ? "bg-foreground text-background"
                      : "text-foreground/80 hover:bg-hover hover:text-foreground",
                  )}
                >
                  <Filter className="size-3" />
                  <span>{filters.category === "all" ? "More" : CATEGORY_META[filters.category].label}</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-44 rounded-xl">
                <DropdownMenuItem onSelect={() => setFilters((f) => ({ ...f, category: "all" }))}>
                  All categories
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {(Object.keys(CATEGORY_META) as VoiceCategory[]).map((cat) => (
                  <DropdownMenuItem key={cat} onSelect={() => setFilters((f) => ({ ...f, category: cat }))}>
                    {CATEGORY_META[cat].label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <div className="ml-auto flex items-center gap-1.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={filters.query}
                  onChange={(e) => setFilters((f) => ({ ...f, query: e.target.value }))}
                  placeholder="Filter…"
                  className="h-7 w-32 rounded-lg border border-hairline bg-card pl-7 pr-2 text-[11.5px] text-foreground placeholder:text-muted-foreground/70 focus:border-foreground/25 focus:outline-none sm:w-40"
                />
              </div>
              {isFiltered && (
                <button
                  type="button"
                  onClick={() => setFilters(DEFAULT_FILTERS)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
                >
                  <RotateCcw className="size-3" />
                  Reset
                </button>
              )}
            </div>
          </div>
        )}

        {/* Main Split Area */}
        <div
          className={cn(
            "grid min-h-0 flex-1 gap-4 overflow-hidden pb-5",
            selectedTheme ? "grid-cols-1 lg:grid-cols-[minmax(360px,45%)_1fr]" : "grid-cols-1",
          )}
        >
          {/* Left Column: Dovetail-Grade Theme Cards */}
          <div className="min-h-0 overflow-y-auto pr-0.5">
            <div className="space-y-1.5">
              {repeatableThemes.length === 0 ? (
                <div className="rounded-lg border border-dashed border-hairline p-6 text-center text-[12.5px] text-muted-foreground">
                  No repeatable themes yet (themes surface once mentioned 2+ times). View individual quotes in Facts.
                </div>
              ) : (
                repeatableThemes.map((theme) => {
                  const selected = selectedTheme?.id === theme.id;
                  return (
                    <div
                      key={theme.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => selectTheme(selected ? null : theme.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectTheme(selected ? null : theme.id);
                        }
                      }}
                      className={cn(
                        "group relative rounded-lg border bg-card px-3.5 py-2.5 text-left transition-all",
                        selected
                          ? "border-[#066B39]/60 ring-1 ring-[#066B39]/25 dark:border-[#3DD68C]/60 dark:ring-[#3DD68C]/25"
                          : "border-hairline hover:border-foreground/20",
                      )}
                    >
                      {/* Title + Top-right Assignee & Hover ✦ ⌄ button */}
                      <div className="flex items-start justify-between gap-2.5">
                        <h3 className="text-[13px] font-medium leading-snug tracking-[-0.01em] text-foreground">
                          {theme.title}
                        </h3>
                        <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                          <div className="opacity-0 transition-opacity group-hover:opacity-100">
                            {renderActMenu(
                              theme,
                              <button
                                type="button"
                                title="Act with context"
                                className="inline-flex h-6 items-center gap-0.5 rounded-md border border-hairline bg-background px-1.5 text-muted-foreground hover:bg-hover hover:text-foreground"
                              >
                                <Sparkles className="size-3" />
                                <ChevronDown className="size-2.5" />
                              </button>,
                            )}
                          </div>
                          {theme.assignee && theme.assignee !== "Unassigned" && theme.assignee !== "Workspace" && (
                            <PersonAvatar name={theme.assignee} photoUrl={theme.assigneePhotoUrl} size={18} />
                          )}
                        </div>
                      </div>

                      {/* Status · Linear Issue · Real Assignee Photo · Priority */}
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className={cn("rounded px-1.5 py-[1px] font-medium", statusPillClass(theme.status))}>
                          {theme.status}
                        </span>
                        <span className={cn("rounded px-1.5 py-[1px] font-medium", CATEGORY_META[theme.category].pill)}>
                          {CATEGORY_META[theme.category].label}
                        </span>
                        {multiBrain && theme.brainName && (
                          <span
                            title={`Target Brain: ${theme.brainName}`}
                            className="inline-flex items-center gap-1 rounded border border-border/50 bg-black/[0.04] px-1.5 py-[1px] text-[10.5px] font-medium text-foreground/80 dark:bg-white/[0.06]"
                          >
                            <Brain className="size-2.5 text-muted-foreground" />
                            <span>{theme.brainName}</span>
                          </span>
                        )}
                        {theme.linear && (
                          <HoverCard openDelay={140} closeDelay={80}>
                            <HoverCardTrigger asChild>
                              <span
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openLinearModal(theme);
                                }}
                                className="inline-flex cursor-pointer items-center gap-1 rounded bg-muted px-1.5 py-[1px] font-medium text-foreground/85 hover:bg-hover"
                              >
                                <span className="size-1.5 rounded-full bg-indigo-500" />
                                {theme.linear.key}
                              </span>
                            </HoverCardTrigger>
                            <HoverCardContent align="start" sideOffset={6} className="w-[260px] rounded-xl p-3 text-[12px]">
                              <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                                <img src="/provider-logos/linear.svg" alt="" className="size-3.5" />
                                <span>{theme.linear.key}</span>
                                <span className="ml-auto rounded bg-muted px-1.5 py-px text-[10.5px]">
                                  {theme.linear.status}
                                </span>
                              </div>
                              <div className="mt-1 font-semibold text-foreground">{theme.linear.title}</div>
                              <p className="mt-1 line-clamp-3 text-[11.5px] leading-snug text-muted-foreground">
                                {theme.linear.description}
                              </p>
                            </HoverCardContent>
                          </HoverCard>
                        )}
                        {theme.brainSync && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(
                                theme.brainSync?.status === "in_brain"
                                  ? `${brainFileHref(theme.brainSync.path)}${theme.brainSlug && theme.brainSlug !== "shared" ? `?brain=${encodeURIComponent(theme.brainSlug)}` : ""}`
                                  : "/changelog",
                              );
                            }}
                            title={
                              theme.brainSync.status === "in_brain"
                                ? `In Brain: ${theme.brainSync.path}`
                                : `Proposal pending in Changelog: ${theme.brainSync.path}`
                            }
                            className={cn(
                              "inline-flex items-center gap-1 rounded px-1.5 py-[1px] text-[10.5px] font-medium transition-opacity hover:opacity-85",
                              theme.brainSync.status === "in_brain"
                                ? "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                                : "border border-amber-300/70 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-300",
                            )}
                          >
                            <Brain className="size-2.5" />
                            <span>
                              {theme.brainSync.status === "in_brain" ? "In Brain" : "Pending Brain"}
                              {theme.brainSync.newMentions && theme.brainSync.newMentions > 0
                                ? ` · +${theme.brainSync.newMentions} new`
                                : ""}
                            </span>
                          </button>
                        )}
                      </div>

                      {/* Dovetail Exact Typography: compact labels & numbers */}
                      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px]">
                        <HoverCard openDelay={140} closeDelay={90}>
                          <HoverCardTrigger asChild>
                            <span
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex cursor-pointer items-center gap-1 hover:underline hover:decoration-foreground/30 hover:underline-offset-2"
                            >
                              <strong className="font-medium text-foreground">Evidence</strong>
                              <span className="tabular-nums text-muted-foreground">{theme.evidenceCount}</span>
                              <span
                                className={cn(
                                  "text-[11px] font-medium tabular-nums",
                                  theme.trendPct >= 0
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : "text-rose-600 dark:text-rose-400",
                                )}
                              >
                                {theme.trendPct >= 0 ? `↑ ${theme.trendPct}%` : `↓ ${Math.abs(theme.trendPct)}%`}
                              </span>
                            </span>
                          </HoverCardTrigger>
                          <HoverCardContent
                            align="start"
                            sideOffset={8}
                            className="w-[232px] rounded-xl border-white/10 bg-[#111214] p-3.5 text-white shadow-2xl"
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-[12px] font-semibold text-white">Evidence</span>
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10.5px] font-medium text-emerald-300">
                                <TrendingUp className="size-3" />
                                Trending
                              </span>
                            </div>
                            <div className="my-2.5">
                              <SparklineSvg points={theme.sparkline} />
                            </div>
                            <div className="space-y-1 border-t border-white/10 pt-2 text-[11.5px]">
                              <div className="flex justify-between">
                                <span className="text-white/60">Change</span>
                                <span className="font-medium text-emerald-300">↑ {theme.trendPct}%</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-white/60">Recent 90 days</span>
                                <span className="font-medium tabular-nums">{theme.recent90}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-white/60">Previous 90 days</span>
                                <span className="font-medium tabular-nums text-white/80">{theme.prev90}</span>
                              </div>
                            </div>
                          </HoverCardContent>
                        </HoverCard>

                        <span className="inline-flex items-center gap-1">
                          <strong className="font-medium text-foreground">Sources</strong>
                          <span className="tabular-nums text-muted-foreground">{theme.sourcesCount}</span>
                        </span>

                        {theme.category !== "internal_insight" && (
                          <>
                            <span className="inline-flex items-center gap-1">
                              <strong className="font-medium text-foreground">Contacts</strong>
                              <span className="tabular-nums text-muted-foreground">{theme.contactsCount}</span>
                            </span>

                            <HoverCard openDelay={140} closeDelay={90}>
                              <HoverCardTrigger asChild>
                                <span
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex cursor-pointer items-center gap-1 hover:underline hover:decoration-foreground/30 hover:underline-offset-2"
                                >
                                  <strong className="font-medium text-foreground">Sum of ARR</strong>
                                  <span className="tabular-nums text-muted-foreground">{fmtArr(theme.sumArr)}</span>
                                </span>
                              </HoverCardTrigger>
                              <HoverCardContent
                                align="start"
                                sideOffset={8}
                                className="w-[248px] rounded-xl border-white/10 bg-[#111214] p-3.5 text-white shadow-2xl"
                              >
                                <div className="mb-2 text-[12px] font-semibold text-white">
                                  Top contributing companies
                                </div>
                                <div className="space-y-1.5 text-[11.5px]">
                                  {theme.topCompanies.map((c) => (
                                    <div key={c.name} className="flex items-center justify-between gap-3">
                                      <span className="truncate text-white/80">{c.name}</span>
                                      <span className="shrink-0 font-medium tabular-nums text-white">{fmtArr(c.arr)}</span>
                                    </div>
                                  ))}
                                  {theme.moreCompaniesCount > 0 && (
                                    <div className="pt-1 text-[11px] text-white/50">
                                      and {theme.moreCompaniesCount} more
                                    </div>
                                  )}
                                </div>
                              </HoverCardContent>
                            </HoverCard>
                          </>
                        )}
                      </div>

                      {/* Real Profile Photos + Comments + Interactive Reactions */}
                      <div
                        className="mt-2 flex flex-wrap items-center gap-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedId(theme.id)}
                          className="inline-flex h-6 items-center gap-1 rounded-full border border-hairline bg-background px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                        >
                          <MessageSquare className="size-3" />
                          <span className="flex -space-x-1">
                            {theme.evidence.slice(0, 2).map((ev) => (
                              <PersonAvatar key={ev.id} name={ev.contactName} photoUrl={ev.contactPhotoUrl} size={15} />
                            ))}
                          </span>
                        </button>

                        {theme.reactions.map((rx) => (
                          <button
                            key={rx.emoji}
                            type="button"
                            onClick={() => handleToggleReaction(theme.id, rx.emoji)}
                            className={cn(
                              "inline-flex h-6 items-center gap-1 rounded-full border px-1.5 text-[11px] transition-colors",
                              rx.reactedByMe
                                ? "border-[#066B39]/40 bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                                : "border-hairline bg-background text-muted-foreground hover:bg-hover",
                            )}
                            title={rx.people.join(", ")}
                          >
                            <span>{rx.emoji}</span>
                            <span className="flex -space-x-1">
                              {rx.people.slice(0, 3).map((person) => (
                                <PersonAvatar key={person} name={person} size={15} />
                              ))}
                            </span>
                          </button>
                        ))}

                        <Popover>
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              aria-label="Add reaction"
                              className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                            >
                              <SmilePlus className="size-3.5" />
                            </button>
                          </PopoverTrigger>
                          <PopoverContent align="start" sideOffset={4} className="w-auto rounded-full p-1 shadow-lg">
                            <div className="flex items-center gap-0.5">
                              {QUICK_EMOJIS.map((emoji) => (
                                <button
                                  key={emoji}
                                  type="button"
                                  onClick={() => handleToggleReaction(theme.id, emoji)}
                                  className="flex size-7 items-center justify-center rounded-full text-[14px] transition-transform hover:scale-115 hover:bg-hover"
                                >
                                  {emoji}
                                </button>
                              ))}
                            </div>
                          </PopoverContent>
                        </Popover>
                        <div className="ml-auto flex items-center" title={`Priority: ${theme.priority}`}>
                          <PriorityBars priority={theme.priority} />
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Column: Dovetail Detail Pane (Screenshots 4, 5, 6) */}
          {selectedTheme && (
            <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-hairline bg-card">
              {/* Minimalist Top Bar: ✦ ⌄ · ⋯ · X */}
              <div className="flex shrink-0 items-center justify-between border-b border-hairline px-4 py-2.5">
                <div className="flex items-center gap-1.5">
                  {renderActMenu(
                    selectedTheme,
                    <button
                      type="button"
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-background px-2 text-foreground transition-colors hover:bg-hover"
                    >
                      <Sparkles className="size-3.5 text-[#066B39] dark:text-[#3DD68C]" />
                      <ChevronDown className="size-3 text-muted-foreground" />
                    </button>,
                  )}
                  {selectedTheme.brainSync && (
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          selectedTheme.brainSync?.status === "in_brain"
                            ? `${brainFileHref(selectedTheme.brainSync.path)}${selectedTheme.brainSlug && selectedTheme.brainSlug !== "shared" ? `?brain=${encodeURIComponent(selectedTheme.brainSlug)}` : ""}`
                            : "/changelog",
                        )
                      }
                      className={cn(
                        "inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-opacity hover:opacity-85",
                        selectedTheme.brainSync.status === "in_brain"
                          ? "bg-muted text-foreground/85"
                          : "border border-amber-300/70 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-300",
                      )}
                    >
                      <span>
                        {selectedTheme.brainSync.status === "in_brain" ? "In Brain:" : "Pending:"}{" "}
                        {selectedTheme.brainSync.path.replace(/^brain\//, "")}
                      </span>
                      <ArrowUpRight className="size-3" />
                    </button>
                  )}
                  {selectedTheme.category !== "churn_risk" && selectedTheme.category !== "win_driver" && (
                    <button
                      type="button"
                      onClick={() => openLinearModal(selectedTheme)}
                      title="Linear issue"
                      className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
                    >
                      <img src="/provider-logos/linear.svg" alt="Linear" className="size-3.5 object-contain" />
                    </button>
                  )}
                  <button
                    type="button"
                    title="Copy direct link to this theme"
                    onClick={() => {
                      const shareUrl = `${window.location.origin}/voice?theme=${encodeURIComponent(selectedTheme.id)}`;
                      void navigator.clipboard.writeText(shareUrl);
                      showToast("Theme link copied");
                    }}
                    className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
                  >
                    <Link2 className="size-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => selectTheme(null)}
                  aria-label="Close detail"
                  className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>

              {/* Detail Body */}
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                <h2 className="text-[17px] font-semibold leading-snug tracking-[-0.018em] text-foreground">
                  {selectedTheme.title}
                </h2>

                {/* Compact Properties Grid (Screenshot 4) */}
                <div className="mt-3.5 grid max-w-[440px] grid-cols-[88px_1fr] gap-y-2 text-[12.5px]">
                  <span className="font-medium text-muted-foreground">Status</span>
                  <div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className={cn(
                            "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] font-medium transition-opacity hover:opacity-85",
                            statusPillClass(selectedTheme.status),
                          )}
                        >
                          <span>{selectedTheme.status}</span>
                          <ChevronDown className="size-3 opacity-60" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="start"
                        className="w-40 rounded-xl border border-border/60 bg-popover/95 p-1 shadow-[0_8px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.06)] backdrop-blur-md"
                      >
                        {(Object.keys(STATUS_META) as ThemeStatus[]).map((st) => (
                          <DropdownMenuItem
                            key={st}
                            onSelect={() => void handleUpdateThemeMeta(selectedTheme, { status: st })}
                            className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12px]"
                          >
                            <span className={cn("rounded px-1.5 py-px text-[11px] font-medium", STATUS_META[st].pill)}>
                              {STATUS_META[st].label}
                            </span>
                            {selectedTheme.status === st && <Check className="size-3.5 text-foreground" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  <span className="font-medium text-muted-foreground">Priority</span>
                  <div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-foreground transition-colors hover:bg-hover"
                        >
                          <PriorityBars priority={selectedTheme.priority} />
                          <span>{selectedTheme.priority}</span>
                          <ChevronDown className="size-3 text-muted-foreground/60" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="start"
                        className="w-36 rounded-xl border border-border/60 bg-popover/95 p-1 shadow-[0_8px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.06)] backdrop-blur-md"
                      >
                        {(["High", "Medium", "Low"] as const).map((pr) => (
                          <DropdownMenuItem
                            key={pr}
                            onSelect={() => void handleUpdateThemeMeta(selectedTheme, { priority: pr })}
                            className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12px]"
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <PriorityBars priority={pr} />
                              <span>{pr}</span>
                            </span>
                            {selectedTheme.priority === pr && <Check className="size-3.5 text-foreground" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  {multiBrain && (
                    <>
                      <span className="font-medium text-muted-foreground">Brain</span>
                      <div>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              disabled={reassigningBrainId === selectedTheme.id}
                              className="inline-flex h-6 items-center gap-1.5 rounded-md border border-border/60 bg-black/[0.035] px-2 text-[11.5px] font-medium text-foreground transition-colors hover:bg-black/[0.06] disabled:opacity-50 dark:bg-white/[0.06] dark:hover:bg-white/[0.1]"
                            >
                              <Brain className="size-3 text-muted-foreground" />
                              <span>{selectedTheme.brainName || "Unassigned"}</span>
                              <ChevronDown className="size-3 text-muted-foreground/60" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="start"
                            className="w-48 rounded-xl border border-border/60 bg-popover/95 p-1 shadow-[0_8px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.06)] backdrop-blur-md"
                          >
                            {workspaceBrains.map((b) => (
                              <DropdownMenuItem
                                key={b.id}
                                onSelect={() => void handleReassignThemeBrain(selectedTheme, b.slug)}
                                className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px]"
                              >
                                <span className="truncate">{b.name}</span>
                                {selectedTheme.brainSlug === b.slug && <Check className="size-3.5 text-foreground" />}
                              </DropdownMenuItem>
                            ))}
                            <DropdownMenuSeparator className="-mx-1 my-1 bg-border/50" />
                            <DropdownMenuItem
                              onSelect={() => void handleReassignThemeBrain(selectedTheme, "shared")}
                              className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12.5px]"
                            >
                              <span>Shared</span>
                              {(selectedTheme.brainScope === "shared" || selectedTheme.brainSlug === "shared") && (
                                <Check className="size-3.5 text-foreground" />
                              )}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </>
                  )}
                  <span className="font-medium text-muted-foreground">Assignee</span>
                  <div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 text-foreground transition-colors hover:bg-hover"
                        >
                          {selectedTheme.assignee && selectedTheme.assignee !== "Unassigned" && selectedTheme.assignee !== "Workspace" ? (
                            <>
                              <PersonAvatar name={selectedTheme.assignee} photoUrl={selectedTheme.assigneePhotoUrl} size={18} />
                              <span>{selectedTheme.assignee}</span>
                            </>
                          ) : (
                            <span className="text-muted-foreground">Unassigned</span>
                          )}
                          <ChevronDown className="size-3 text-muted-foreground/60" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="start"
                        className="w-48 rounded-xl border border-border/60 bg-popover/95 p-1 shadow-[0_8px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.06)] backdrop-blur-md"
                      >
                        <DropdownMenuItem
                          onSelect={() => void handleUpdateThemeMeta(selectedTheme, { assigneeUserId: null })}
                          className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12px] text-muted-foreground"
                        >
                          <span>Unassigned</span>
                          {!selectedTheme.assigneeUserId && <Check className="size-3.5 text-foreground" />}
                        </DropdownMenuItem>
                        {wsMembers.length > 0 && <DropdownMenuSeparator className="-mx-1 my-1 bg-border/50" />}
                        {wsMembers.map((m) => (
                          <DropdownMenuItem
                            key={m.id}
                            onSelect={() => void handleUpdateThemeMeta(selectedTheme, { assigneeUserId: m.id })}
                            className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[12px]"
                          >
                            <span className="inline-flex min-w-0 items-center gap-2">
                              <PersonAvatar name={m.name || m.email} photoUrl={m.profile_picture_url} size={16} />
                              <span className="truncate">{m.name || m.email.split("@")[0]}</span>
                            </span>
                            {selectedTheme.assigneeUserId === m.id && <Check className="size-3.5 text-foreground" />}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  <span className="font-medium text-muted-foreground">Linear</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedTheme.linear ? (
                      <>
                        {selectedTheme.linear.url ? (
                          <a
                            href={selectedTheme.linear.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 rounded bg-muted px-2 py-0.5 text-[12px] font-medium text-foreground hover:bg-hover"
                          >
                            <img src="/provider-logos/linear.svg" alt="" className="size-3.5" />
                            <span>{selectedTheme.linear.key}</span>
                            <span className="max-w-[160px] truncate font-normal text-muted-foreground">
                              {selectedTheme.linear.status}
                            </span>
                            <ArrowUpRight className="size-3 text-muted-foreground" />
                          </a>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openLinearModal(selectedTheme)}
                            className="inline-flex items-center gap-1.5 rounded bg-muted px-2 py-0.5 text-[12px] font-medium text-foreground hover:bg-hover"
                          >
                            <img src="/provider-logos/linear.svg" alt="" className="size-3.5" />
                            <span>{selectedTheme.linear.key}</span>
                          </button>
                        )}
                        {selectedTheme.linear.issueId && (
                          <button
                            type="button"
                            disabled={syncingLinearId === selectedTheme.id}
                            onClick={() => void handleSyncLinear(selectedTheme)}
                            title="Sync live status from Linear"
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-border/50 px-1.5 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-50"
                          >
                            <RotateCcw className={cn("size-3", syncingLinearId === selectedTheme.id && "animate-spin")} />
                            <span>Sync</span>
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openLinearModal(selectedTheme)}
                        className="inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
                      >
                        <Plus className="size-3" />
                        Create Linear issue
                      </button>
                    )}
                  </div>
                  {(selectedTheme.reports?.length ?? 0) > 0 && (
                    <>
                      <span className="font-medium text-muted-foreground">Reports</span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {selectedTheme.reports!.slice(0, 3).map((rep) => (
                          <button
                            key={rep.id}
                            type="button"
                            onClick={() => navigate(rep.url)}
                            className="inline-flex items-center gap-1 rounded-md border border-border/50 bg-black/[0.03] px-2 py-0.5 text-[11.5px] font-medium text-foreground/85 hover:bg-hover dark:bg-white/[0.06]"
                          >
                            <FileText className="size-3 text-muted-foreground" />
                            <span className="max-w-[180px] truncate">{rep.title}</span>
                            <ArrowUpRight className="size-3 text-muted-foreground" />
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>

                {/* Summary & Recommendations */}
                <p className="mt-4 text-[13.5px] leading-relaxed text-foreground/90">{selectedTheme.summary}</p>
                <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[13px] leading-relaxed text-foreground/85">
                  {selectedTheme.recommendations.map((rec, i) => (
                    <li key={i}>{rec}</li>
                  ))}
                </ol>

                {/* Bordered Comments Box */}
                <div className="mt-5 rounded-xl border border-hairline bg-background/50 p-3.5">
                  {selectedTheme.comments.map((c) => {
                    const renderBody = (text: string) => {
                      const parts = text.split(/(@[A-Za-z0-9._-]+(?:\s+[A-Za-z0-9._-]+)?)/g);
                      return parts.map((part, idx) =>
                        part.startsWith("@") &&
                        (c.mentions?.some((m) => `@${m.name}`.toLowerCase() === part.toLowerCase()) ||
                          wsMembers.some(
                            (m) =>
                              (m.name && part.toLowerCase().startsWith(`@${m.name.toLowerCase()}`)) ||
                              part.toLowerCase() === `@${m.email.split("@")[0].toLowerCase()}`,
                          )) ? (
                          <span
                            key={idx}
                            className="rounded bg-[#E8F1FF] px-1 py-0.5 text-[12px] font-medium text-[#1D4ED8] dark:bg-blue-500/20 dark:text-blue-300"
                          >
                            {part}
                          </span>
                        ) : (
                          <React.Fragment key={idx}>{part}</React.Fragment>
                        ),
                      );
                    };
                    return (
                      <div key={c.id} className="group mb-3 border-b border-hairline pb-3 last:mb-3">
                        <div className="flex items-center justify-between gap-2 text-[12.5px]">
                          <div className="flex min-w-0 items-center gap-2">
                            <PersonAvatar name={c.author} photoUrl={c.author_photo_url} size={20} />
                            <span className="truncate font-medium text-foreground">{c.author}</span>
                            <span className="shrink-0 text-[11.5px] text-muted-foreground">{c.ago}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteComment(selectedTheme.id, c.id)}
                            title="Delete comment"
                            aria-label="Delete comment"
                            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-60 transition-colors hover:bg-destructive/10 hover:text-destructive hover:opacity-100 group-hover:opacity-100"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                        <p className="mt-1.5 text-[13px] leading-relaxed text-foreground/90">
                          {c.mention && (
                            <span className="mr-1 rounded bg-[#E8F1FF] px-1.5 py-0.5 text-[12px] font-medium text-[#1D4ED8] dark:bg-blue-500/20 dark:text-blue-300">
                              {c.mention}
                            </span>
                          )}
                          {renderBody(c.body)}
                        </p>
                        <div className="mt-2 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleLikeComment(selectedTheme.id, c.id)}
                            className={cn(
                              "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors",
                              c.likedByMe
                                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300"
                                : "border-hairline bg-card text-foreground/80 hover:bg-hover",
                            )}
                          >
                            <ThumbsUp className="size-3" />
                            <span>Like{c.likes > 0 ? ` · ${c.likes}` : ""}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  <div className="relative">
                    {mentionQuery !== null && filteredMentionMembers.length > 0 && (
                      <div
                        role="listbox"
                        aria-label="Mention teammate"
                        className="absolute bottom-full left-0 right-0 z-30 mb-1.5 max-h-48 overflow-y-auto rounded-lg border border-hairline bg-popover p-1 shadow-lg"
                      >
                        {filteredMentionMembers.map((m, i) => (
                          <button
                            key={m.id}
                            type="button"
                            role="option"
                            aria-selected={i === mentionIdx}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              insertMention(m);
                            }}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors",
                              i === mentionIdx ? "bg-hover text-foreground" : "text-foreground/85 hover:bg-hover/70",
                            )}
                          >
                            <PersonAvatar name={m.name || m.email} photoUrl={m.profile_picture_url} size={20} />
                            <span className="truncate font-medium">{m.name || m.email.split("@")[0]}</span>
                            <span className="ml-auto truncate text-[11px] text-muted-foreground">{m.email}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    <form onSubmit={handleAddComment} className="flex items-center gap-2">
                      <input
                        ref={commentInputRef}
                        type="text"
                        value={commentText}
                        onChange={(e) => handleCommentInputChange(e.target.value, e.target.selectionStart)}
                        onKeyDown={(e) => {
                          if (mentionQuery !== null && filteredMentionMembers.length > 0) {
                            if (e.key === "ArrowDown") {
                              e.preventDefault();
                              setMentionIdx((i) => (i + 1) % filteredMentionMembers.length);
                              return;
                            }
                            if (e.key === "ArrowUp") {
                              e.preventDefault();
                              setMentionIdx((i) => (i - 1 + filteredMentionMembers.length) % filteredMentionMembers.length);
                              return;
                            }
                            if (e.key === "Enter" || e.key === "Tab") {
                              e.preventDefault();
                              insertMention(filteredMentionMembers[mentionIdx] || filteredMentionMembers[0]);
                              return;
                            }
                            if (e.key === "Escape") {
                              e.preventDefault();
                              setMentionQuery(null);
                              return;
                            }
                          }
                        }}
                        placeholder="Add a comment, @ to mention…"
                        className="h-8 flex-1 rounded-lg border border-hairline bg-card px-3 text-[12.5px] text-foreground placeholder:text-muted-foreground/70 focus:border-foreground/30 focus:outline-none"
                      />
                      {commentText.trim() && (
                        <button
                          type="submit"
                          className="h-8 rounded-lg bg-foreground px-3 text-[12px] font-medium text-background"
                        >
                          Post
                        </button>
                      )}
                    </form>
                  </div>
                </div>

                {/* Evidence Summary + Client/Topic Blue Tags + Sentiment Bar (Exact Screenshot 5!) */}
                <div className="mt-5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
                    <span className="inline-flex items-center gap-1">
                      <strong className="font-semibold text-foreground">Evidence</strong>
                      <span className="text-muted-foreground">{selectedTheme.evidenceCount}</span>
                      <span className="text-[11.5px] font-medium text-emerald-600 dark:text-emerald-400">
                        ↑ {selectedTheme.trendPct}%
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <strong className="font-semibold text-foreground">Sources</strong>
                      <span className="text-muted-foreground">{selectedTheme.sourcesCount}</span>
                    </span>
                    {selectedTheme.category !== "internal_insight" && (
                      <>
                        <span className="inline-flex items-center gap-1">
                          <strong className="font-semibold text-foreground">Contacts</strong>
                          <span className="text-muted-foreground">{selectedTheme.contactsCount}</span>
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <strong className="font-semibold text-foreground">Sum of ARR</strong>
                          <span className="text-muted-foreground">{fmtArr(selectedTheme.sumArr)}</span>
                        </span>
                      </>
                    )}
                  </div>

                  {/* Grey Category Tags */}
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {selectedTheme.categoryTags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-muted px-2 py-0.5 text-[11.5px] font-medium text-foreground/80"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>

                  {/* Blue Client & Topic Tags */}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {selectedTheme.topicTags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-[#EAF6EE] px-2 py-0.5 text-[11.5px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>

                  {/* Subtle Thin Sentiment Bar */}
                  <div className="mt-3 flex h-[3px] w-full overflow-hidden rounded-full bg-muted">
                    <div style={{ width: `${selectedTheme.sentimentSplit.positive}%` }} className="bg-emerald-500" />
                    <div style={{ width: `${selectedTheme.sentimentSplit.neutral}%` }} className="bg-amber-400" />
                    <div style={{ width: `${selectedTheme.sentimentSplit.negative}%` }} className="bg-rose-500" />
                  </div>
                </div>

                {/* Stacked Evidence Cards (Exact Screenshot 6!) */}
                <div className="mt-4 space-y-2.5">
                  {selectedTheme.evidence.map((ev) => (
                    <button
                      key={ev.id}
                      type="button"
                      onClick={() => setInspectedEvidence(ev)}
                      className="block w-full rounded-xl border border-hairline bg-background/50 p-4 text-left transition-colors hover:border-foreground/25 hover:bg-background"
                    >
                      <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
                        {sourceLogoFor(ev) ? (
                          <img src={sourceLogoFor(ev)!} alt="" className="size-3.5 shrink-0 rounded-sm object-contain" />
                        ) : (
                          <PhoneCall className="size-3.5 shrink-0 text-muted-foreground/75" />
                        )}
                        <span>
                          {ev.date} from <span className="text-foreground/85">{ev.sourceLabel}</span>
                        </span>
                      </div>

                      <p className="mt-2 text-[13.5px] italic leading-relaxed text-foreground">“{ev.quote}”</p>

                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground/80">
                          {ev.categoryTag}
                        </span>
                        {ev.severity && (
                          <span className="rounded bg-[#FBF3DB] px-1.5 py-0.5 text-[11px] font-medium text-[#9A6700] dark:bg-amber-500/15 dark:text-amber-300">
                            {ev.severity}
                          </span>
                        )}
                        <span
                          className={cn(
                            "size-1.5 rounded-full",
                            ev.sentiment === "positive"
                              ? "bg-emerald-500"
                              : ev.sentiment === "negative"
                                ? "bg-rose-500"
                                : "bg-amber-400",
                          )}
                        />
                      </div>

                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {ev.clientTags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-[#EAF6EE] px-1.5 py-0.5 text-[11px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>

                      {/* Inline Bold-Key / Regular-Value Metadata Footer — only populated real fields */}
                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] leading-relaxed text-muted-foreground">
                        {ev.contactName && (
                          <span>
                            <strong className="font-semibold text-foreground">Person</strong>{" "}
                            {ev.contactId ? (
                              <span
                                role="link"
                                tabIndex={0}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigate("/people");
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.stopPropagation();
                                    navigate("/people");
                                  }
                                }}
                                className="cursor-pointer text-foreground/90 underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground"
                              >
                                {ev.contactName}
                              </span>
                            ) : (
                              ev.contactName
                            )}
                          </span>
                        )}
                        {ev.contactEmail && (
                          <span>
                            <strong className="font-semibold text-foreground">Email</strong> {ev.contactEmail}
                          </span>
                        )}
                        {ev.industry && (
                          <span>
                            <strong className="font-semibold text-foreground">Industry</strong> {ev.industry}
                          </span>
                        )}
                        {ev.companySize && (
                          <span>
                            <strong className="font-semibold text-foreground">Company Size</strong> {ev.companySize}
                          </span>
                        )}
                        {ev.arr > 0 && (
                          <span>
                            <strong className="font-semibold text-foreground">Annual Revenue</strong> {fmtArr(ev.arr)}
                          </span>
                        )}
                        {ev.mrr > 0 && (
                          <span>
                            <strong className="font-semibold text-foreground">Monthly Revenue</strong> {fmtArr(ev.mrr)}
                          </span>
                        )}
                        {ev.plan && (
                          <span>
                            <strong className="font-semibold text-foreground">Plan</strong> {ev.plan}
                          </span>
                        )}
                        {ev.companyName && ev.companyName !== "Unlinked" && (
                          <span className="inline-flex items-center gap-1">
                            <strong className="font-semibold text-foreground">Account</strong>
                            <EntityAvatar
                              kind="company"
                              name={ev.companyName}
                              domain={ev.companyDomain}
                              photoUrl={ev.isInternal ? "/provider-logos/root-mark.svg" : undefined}
                              className="size-3.5 shrink-0 rounded-[3px]"
                              textClassName="text-[7px]"
                            />
                            <span>{ev.companyName}</span>
                          </span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Evidence Inspector Modal */}
      <EvidenceInspectorModal
        evidence={inspectedEvidence}
        themeTitle={themes.find((t) => t.id === inspectedEvidence?.themeId)?.title}
        onClose={() => setInspectedEvidence(null)}
        onViewRaw={() => {
          setInspectedEvidence(null);
          navigate("/activities");
        }}
        onCopyLink={() => {
          void navigator.clipboard.writeText(window.location.href);
          showToast("Copied evidence link");
        }}
        onJumpToTheme={() => {
          if (!inspectedEvidence) return;
          const targetThemeId = inspectedEvidence.themeId;
          setInspectedEvidence(null);
          setSelectedId(targetThemeId);
        }}
      />

      {/* Linear Issue Modal (Title + Description) */}
      <Dialog open={!!linearModalTheme} onOpenChange={(o) => !o && setLinearModalTheme(null)}>
        <DialogContent className="max-w-[480px] rounded-2xl p-5">
          <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold">
            <img src="/provider-logos/linear.svg" alt="" className="size-4 object-contain" />
            {linearModalTheme?.linear ? `Edit Linear issue (${linearModalTheme.linear.key})` : "Send to Linear"}
          </DialogTitle>
          <p className="mt-1 text-[12px] text-muted-foreground">
            Synced back to Voice with live status, customer quotes, and ARR impact attached.
          </p>
          <div className="mt-3 space-y-2.5">
            {!linearInfo.connected ? (
              <div className="rounded-xl border border-amber-300/60 bg-amber-50/70 p-3 text-[12px] text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                Linear is not connected for this workspace yet. Connect it in{" "}
                <button
                  type="button"
                  onClick={() => {
                    setLinearModalTheme(null);
                    navigate("/settings?section=connections");
                  }}
                  className="font-medium underline underline-offset-2"
                >
                  Settings → Connections
                </button>{" "}
                to create real Linear issues.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {!linearModalTheme?.linear?.issueId && linearInfo.teams.length > 0 && (
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11.5px] font-medium text-muted-foreground">Linear team</label>
                    <select
                      value={linearTeamId}
                      onChange={(e) => {
                        const nextTid = e.target.value;
                        setLinearTeamId(nextTid);
                        setLinearStateId(pickDefaultLinearState(nextTid));
                      }}
                      className="h-9 w-full rounded-lg border border-hairline bg-background px-3 text-[13px] text-foreground focus:border-foreground/35 focus:outline-none"
                    >
                      {linearInfo.teams.map((tm) => (
                        <option key={tm.id} value={tm.id}>
                          {tm.name} ({tm.key})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {(() => {
                  const activeTeam = linearInfo.teams.find((t) => t.id === linearTeamId) ?? linearInfo.teams[0];
                  const states = activeTeam?.states ?? [];
                  return states.length > 0 ? (
                    <div>
                      <label className="mb-1 block text-[11.5px] font-medium text-muted-foreground">Status</label>
                      <select
                        value={linearStateId}
                        onChange={(e) => setLinearStateId(e.target.value)}
                        className="h-9 w-full rounded-lg border border-hairline bg-background px-3 text-[13px] text-foreground focus:border-foreground/35 focus:outline-none"
                      >
                        {states.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null;
                })()}
                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-muted-foreground">Urgency</label>
                  <select
                    value={linearPriority}
                    onChange={(e) => setLinearPriority(Number(e.target.value))}
                    className="h-9 w-full rounded-lg border border-hairline bg-background px-3 text-[13px] text-foreground focus:border-foreground/35 focus:outline-none"
                  >
                    <option value={1}>Urgent</option>
                    <option value={2}>High</option>
                    <option value={3}>Medium</option>
                    <option value={4}>Low</option>
                    <option value={0}>No priority</option>
                  </select>
                </div>
              </div>
            )}
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-muted-foreground">Issue title</label>
              <input
                type="text"
                value={linearTitle}
                onChange={(e) => setLinearTitle(e.target.value)}
                className="h-9 w-full rounded-lg border border-hairline bg-background px-3 text-[13px] text-foreground focus:border-foreground/35 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11.5px] font-medium text-muted-foreground">Description</label>
              <textarea
                rows={4}
                value={linearDescription}
                onChange={(e) => setLinearDescription(e.target.value)}
                className="w-full rounded-lg border border-hairline bg-background p-3 text-[12.5px] leading-relaxed text-foreground focus:border-foreground/35 focus:outline-none"
              />
            </div>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setLinearModalTheme(null)}
              className="h-8 rounded-lg border border-hairline px-3 text-[12.5px] text-foreground hover:bg-hover"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={savingLinear || !linearInfo.connected}
              onClick={() => void handleSaveLinear()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3.5 text-[12.5px] font-medium text-background disabled:opacity-50"
            >
              {savingLinear && <Loader2 className="size-3.5 animate-spin" />}
              {linearModalTheme?.linear?.issueId ? "Update in Linear" : "Create in Linear"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Claude Code Launcher Modal */}
      <Dialog open={!!claudeCodeTheme} onOpenChange={(o) => !o && setClaudeCodeTheme(null)}>
        <DialogContent className="max-w-[560px] rounded-2xl p-5">
          {claudeCodeTheme && (
            <>
              <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold">
                <img src="/provider-logos/claude.svg" alt="" className="size-4 object-contain" />
                Run in Claude Code
              </DialogTitle>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Copied to clipboard — paste in your terminal to launch Claude Code pre-loaded with this theme, ARR, and verified evidence:
              </p>
              <pre className="mt-2.5 max-h-[240px] overflow-auto whitespace-pre-wrap rounded-xl border border-hairline bg-[#111214] p-3.5 font-mono text-[11.5px] leading-relaxed text-emerald-300">
                {`claude ${JSON.stringify(buildHandoffPrompt(claudeCodeTheme))}`}
              </pre>
              <div className="mt-3.5 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => handleOpenClaude(claudeCodeTheme)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[12.5px] text-foreground hover:bg-hover"
                >
                  Open in Claude Web <ArrowUpRight className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(`claude ${JSON.stringify(buildHandoffPrompt(claudeCodeTheme))}`);
                    setClaudeCodeTheme(null);
                    showToast("Copied Claude Code command");
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3.5 text-[12.5px] font-medium text-background"
                >
                  <Terminal className="size-3.5" />
                  Copy command
                </button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Send to Buzz Modal */}
      <Dialog open={!!buzzModalTheme} onOpenChange={(o) => !o && setBuzzModalTheme(null)}>
        <DialogContent className="max-w-[460px] rounded-2xl p-5">
          {buzzModalTheme && (
            <>
              <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold">
                <MessageSquare className="size-4 text-muted-foreground" />
                Send to Buzz
              </DialogTitle>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Share <span className="font-medium text-foreground">{buzzModalTheme.title}</span> with your team in Buzz.
              </p>
              {buzzStatus.loading ? (
                <div className="mt-4 flex items-center gap-2 text-[12.5px] text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  Checking Buzz connection…
                </div>
              ) : !buzzStatus.connected ? (
                <div className="mt-3 rounded-xl border border-hairline bg-muted/35 p-3 text-[12.5px] text-muted-foreground">
                  Buzz isn&apos;t connected yet for this workspace. Configure your Buzz webhook URL in{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setBuzzModalTheme(null);
                      navigate("/settings/connections");
                    }}
                    className="font-medium text-foreground underline underline-offset-2"
                  >
                    Settings → Connections
                  </button>
                  .
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  <div>
                    <label className="text-[11.5px] font-medium text-muted-foreground">Channel (optional)</label>
                    <input
                      type="text"
                      value={buzzChannel}
                      onChange={(e) => setBuzzChannel(e.target.value)}
                      placeholder={buzzStatus.defaultChannel || "#product-insights"}
                      className="mt-1 h-9 w-full rounded-lg border border-hairline bg-background px-2.5 text-[13px] text-foreground placeholder:text-muted-foreground"
                    />
                  </div>
                  <div>
                    <label className="text-[11.5px] font-medium text-muted-foreground">Optional note</label>
                    <textarea
                      rows={2}
                      value={buzzNote}
                      onChange={(e) => setBuzzNote(e.target.value)}
                      placeholder="Add context for the team…"
                      className="mt-1 w-full rounded-lg border border-hairline bg-background px-2.5 py-2 text-[13px] text-foreground placeholder:text-muted-foreground"
                    />
                  </div>
                </div>
              )}
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(buildMarkdownDoc(buzzModalTheme));
                    showToast("Copied brief");
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[12.5px] text-foreground hover:bg-hover"
                >
                  <Copy className="size-3.5" />
                  Copy brief
                </button>
                {buzzStatus.connected && (
                  <button
                    type="button"
                    disabled={sendingBuzz}
                    onClick={() => {
                      if (!ws) return;
                      setSendingBuzz(true);
                      void call(`/api/voice/themes/${encodeURIComponent(buzzModalTheme.id)}/share-buzz`, {
                        method: "POST",
                        body: JSON.stringify({
                          workspaceId: ws,
                          channel: buzzChannel.trim() || undefined,
                          note: buzzNote.trim(),
                          title: buzzModalTheme.title,
                          summary: buzzModalTheme.summary,
                          category: buzzModalTheme.category,
                          evidence: buzzModalTheme.evidence.slice(0, 5),
                        }),
                      })
                        .then(() => {
                          showToast("Sent insight to Buzz");
                          setBuzzModalTheme(null);
                        })
                        .catch((err) => showToast(err?.message || "Could not post to Buzz"))
                        .finally(() => setSendingBuzz(false));
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3.5 text-[12.5px] font-medium text-background disabled:opacity-50"
                  >
                    {sendingBuzz && <Loader2 className="size-3.5 animate-spin" />}
                    Send to Buzz
                  </button>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Send to Slack Modal */}
      <Dialog open={!!slackModalTheme} onOpenChange={(o) => !o && setSlackModalTheme(null)}>
        <DialogContent className="max-w-[460px] rounded-2xl p-5">
          {slackModalTheme && (
            <>
              <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold">
                <img src="/provider-logos/slack.svg" alt="" className="size-4 object-contain" />
                Send to Slack
              </DialogTitle>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Share <span className="font-medium text-foreground">{slackModalTheme.title}</span> with quotes & link.
              </p>
              {slackTargets.loading ? (
                <div className="mt-4 flex items-center gap-2 text-[12.5px] text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  Loading Slack channels…
                </div>
              ) : !slackTargets.connected ? (
                <div className="mt-3 rounded-xl border border-hairline bg-muted/35 p-3 text-[12.5px] text-muted-foreground">
                  Slack isn&apos;t connected yet for this workspace. You can connect it in{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setSlackModalTheme(null);
                      navigate("/settings/connections");
                    }}
                    className="font-medium text-foreground underline underline-offset-2"
                  >
                    Settings → Connections
                  </button>{" "}
                  or copy the brief below.
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  <div>
                    <label className="text-[11.5px] font-medium text-muted-foreground">Channel</label>
                    <select
                      value={slackChannelId}
                      onChange={(e) => setSlackChannelId(e.target.value)}
                      className="mt-1 h-9 w-full rounded-lg border border-hairline bg-background px-2.5 text-[13px] text-foreground"
                    >
                      {slackTargets.channels.map((c) => (
                        <option key={c.id} value={c.id}>
                          #{c.name}
                          {c.private ? " (private)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11.5px] font-medium text-muted-foreground">Optional note</label>
                    <textarea
                      rows={2}
                      value={slackNote}
                      onChange={(e) => setSlackNote(e.target.value)}
                      placeholder="Add context for the team…"
                      className="mt-1 w-full rounded-lg border border-hairline bg-background px-2.5 py-2 text-[13px] text-foreground placeholder:text-muted-foreground"
                    />
                  </div>
                </div>
              )}
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(buildMarkdownDoc(slackModalTheme));
                    showToast("Copied Slack-ready brief");
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[12.5px] text-foreground hover:bg-hover"
                >
                  <Copy className="size-3.5" />
                  Copy brief
                </button>
                {slackTargets.connected && (
                  <button
                    type="button"
                    disabled={sendingSlack || !slackChannelId}
                    onClick={() => {
                      if (!ws || !slackChannelId) return;
                      setSendingSlack(true);
                      void call(`/api/voice/themes/${encodeURIComponent(slackModalTheme.id)}/share-slack`, {
                        method: "POST",
                        body: JSON.stringify({
                          workspaceId: ws,
                          channelId: slackChannelId,
                          note: slackNote.trim(),
                          title: slackModalTheme.title,
                          summary: slackModalTheme.summary,
                          category: slackModalTheme.category,
                          evidence: slackModalTheme.evidence.slice(0, 5),
                        }),
                      })
                        .then(() => {
                          showToast("Sent insight to Slack");
                          setSlackModalTheme(null);
                        })
                        .catch((err) => showToast(err?.message || "Could not post to Slack"))
                        .finally(() => setSendingSlack(false));
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3.5 text-[12.5px] font-medium text-background disabled:opacity-50"
                  >
                    {sendingSlack && <Loader2 className="size-3.5 animate-spin" />}
                    Send to Slack
                  </button>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Create Report Modal (generates LLM report saved to Documents) */}
      <Dialog
        open={!!docModalTheme}
        onOpenChange={(o) => {
          if (!o) {
            setDocModalTheme(null);
            setCreatedReport(null);
          }
        }}
      >
        <DialogContent className="max-w-[640px] rounded-2xl p-5">
          {docModalTheme && (
            <>
              <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold">
                <FileText className="size-4 text-muted-foreground" />
                {createdReport ? createdReport.title : `Executive Report — ${docModalTheme.title}`}
              </DialogTitle>
              {creatingReport ? (
                <div className="mt-3 flex flex-col items-center justify-center gap-2.5 rounded-xl border border-hairline bg-muted/25 px-6 py-14 text-center">
                  <Loader2 className="size-5 animate-spin text-muted-foreground" />
                  <div className="text-[13px] font-medium text-foreground">Writing executive report with AI…</div>
                  <p className="max-w-[360px] text-[12px] text-muted-foreground">
                    Synthesizing {docModalTheme.evidenceCount} verified quotes into an executive brief and saving to Documents.
                  </p>
                </div>
              ) : createdReport ? (
                <div className="mt-3 max-h-[420px] space-y-3 overflow-y-auto rounded-xl border border-hairline bg-background p-5 text-[13px] leading-relaxed text-foreground">
                  {createdReport.bodyMd.split(/\n{2,}/).map((block, idx) => {
                    const trimmed = block.trim();
                    if (!trimmed) return null;
                    if (trimmed.startsWith("# ")) {
                      return <h3 key={idx} className="text-[16px] font-semibold tracking-[-0.015em] text-foreground">{trimmed.slice(2)}</h3>;
                    }
                    if (trimmed.startsWith("## ")) {
                      return <h4 key={idx} className="pt-2 text-[13.5px] font-semibold text-foreground">{trimmed.slice(3)}</h4>;
                    }
                    if (trimmed.startsWith("> ")) {
                      return (
                        <blockquote key={idx} className="border-l-2 border-border pl-3 text-[12.5px] italic text-muted-foreground">
                          {trimmed.replace(/^>\s?/gm, "")}
                        </blockquote>
                      );
                    }
                    return <p key={idx} className="whitespace-pre-wrap text-foreground/90">{trimmed}</p>;
                  })}
                </div>
              ) : (
                <div className="mt-3 rounded-xl border border-hairline bg-muted/25 p-6 text-center text-[12.5px] text-muted-foreground">
                  Could not generate the report. Click Regenerate to try again.
                </div>
              )}
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                {createdReport && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(createdReport.bodyMd);
                        showToast("Copied report");
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[12.5px] text-foreground hover:bg-hover"
                    >
                      <Copy className="size-3.5" />
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const blob = new Blob([createdReport.bodyMd], { type: "text/markdown;charset=utf-8" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `${createdReport.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.md`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-3 text-[12.5px] text-foreground hover:bg-hover"
                    >
                      <Download className="size-3.5" />
                      .md
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const target = createdReport.url;
                        setDocModalTheme(null);
                        setCreatedReport(null);
                        navigate(target);
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3.5 text-[12.5px] font-medium text-background"
                    >
                      <ArrowUpRight className="size-3.5" />
                      Open in Documents
                    </button>
                  </>
                )}
                {!creatingReport && !createdReport && (
                  <button
                    type="button"
                    onClick={() => void handleGenerateReport(docModalTheme)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3.5 text-[12.5px] font-medium text-background"
                  >
                    <Sparkles className="size-3.5" />
                    Regenerate
                  </button>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {toastMsg && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-xl border border-hairline bg-foreground px-3.5 py-2 text-[12.5px] font-medium text-background shadow-lg">
          {toastAction?.loading ? (
            <Loader2 className="size-3.5 animate-spin text-background/80" />
          ) : (
            <Check className="size-3.5 text-emerald-400" />
          )}
          <span>{toastMsg}</span>
          {toastAction?.actionUrl && (
            <button
              type="button"
              onClick={() => {
                const url = toastAction.actionUrl!;
                setToastMsg(null);
                setToastAction(null);
                navigate(url);
              }}
              className="ml-1 inline-flex items-center gap-0.5 rounded-md bg-background/15 px-2 py-0.5 text-[11.5px] font-medium text-background hover:bg-background/25"
            >
              {toastAction.actionLabel || "Open"}
              <ArrowUpRight className="size-3" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function EvidenceInspectorModal({
  evidence,
  themeTitle,
  onClose,
  onViewRaw,
  onCopyLink,
  onJumpToTheme,
}: {
  evidence: EvidenceItem | null;
  themeTitle?: string;
  onClose: () => void;
  onViewRaw: () => void;
  onCopyLink: () => void;
  onJumpToTheme: () => void;
}) {
  return (
    <Dialog open={!!evidence} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-[580px] overflow-hidden rounded-2xl p-0">
        {evidence && (
          <>
            {/* Header with pr-11 so View source & Copy link never overlap Dialog's X */}
            <div className="flex items-center justify-between gap-3 border-b border-hairline py-3.5 pl-5 pr-11">
              <DialogTitle className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-foreground">
                {sourceLogoFor(evidence) ? (
                  <img src={sourceLogoFor(evidence)!} alt="" className="size-4 shrink-0 rounded-sm object-contain" />
                ) : (
                  <PhoneCall className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{evidence.sourceTitle || `Fact from ${evidence.sourceLabel}`}</span>
              </DialogTitle>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={onCopyLink}
                  title="Copy evidence link"
                  className="inline-flex size-7 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                >
                  <Link2 className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={onViewRaw}
                  className="inline-flex h-7 items-center rounded-lg border border-border/70 bg-background px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-hover"
                >
                  View source
                </button>
              </div>
            </div>

            <div className="space-y-4 px-5 py-4">
              {/* Minimal Evidence Card */}
              <div className="rounded-xl border border-hairline bg-muted/35 p-4">
                <p className="text-[13.5px] font-semibold leading-snug text-foreground">
                  {evidence.title}
                </p>
                {evidence.quote && evidence.quote !== evidence.title && (
                  <p className="mt-2 text-[13px] leading-relaxed text-foreground/85">
                    “{evidence.quote}”
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize",
                      evidence.sentiment === "positive"
                        ? "border-[#CBE9D6] bg-[#EAF6EE] text-[#066B39] dark:border-[#3DD68C]/30 dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                        : evidence.sentiment === "negative"
                          ? "border-rose-300/70 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/20 dark:text-rose-300"
                          : "border-amber-300/70 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-300",
                    )}
                  >
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        evidence.sentiment === "positive"
                          ? "bg-[#066B39] dark:bg-[#3DD68C]"
                          : evidence.sentiment === "negative"
                            ? "bg-rose-500"
                            : "bg-amber-500",
                      )}
                    />
                    {evidence.sentiment} sentiment
                  </span>
                  {evidence.clientTags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md bg-[#EAF6EE] px-1.5 py-0.5 text-[11px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              </div>

              {/* Minimal borderless metadata grid */}
              <div className="grid grid-cols-[112px_1fr] gap-y-2 px-1 text-[12.5px]">
                <span className="text-muted-foreground">Contact</span>
                <span className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground">
                  <PersonAvatar name={evidence.contactName} photoUrl={evidence.contactPhotoUrl} size={18} />
                  <span className="truncate">{evidence.contactName}</span>
                  {evidence.contactRole && (
                    <span className="shrink-0 font-normal text-muted-foreground">· {evidence.contactRole}</span>
                  )}
                </span>
                <span className="text-muted-foreground">Channel</span>
                <span className="text-foreground">{evidence.sourceLabel}</span>
                <span className="text-muted-foreground">Created at</span>
                <span className="text-foreground">{evidence.date}</span>
                <span className="text-muted-foreground">Account</span>
                <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                  {evidence.companyName && evidence.companyName !== "Unlinked" && (
                    <EntityAvatar
                      kind="company"
                      name={evidence.companyName}
                      domain={evidence.companyDomain}
                      photoUrl={evidence.isInternal ? "/provider-logos/root-mark.svg" : undefined}
                      className="size-4 shrink-0 rounded-[4px]"
                      textClassName="text-[8px]"
                    />
                  )}
                  <span className="truncate">{evidence.companyName}</span>
                </span>
                {evidence.arr > 0 && (
                  <>
                    <span className="text-muted-foreground">Annual revenue</span>
                    <span className="font-semibold tabular-nums text-foreground">{fmtArr(evidence.arr)}</span>
                  </>
                )}
                {[evidence.industry, evidence.companySize, evidence.plan].filter(Boolean).length > 0 && (
                  <>
                    <span className="text-muted-foreground">Segment</span>
                    <span className="truncate text-foreground">
                      {[evidence.industry, evidence.companySize, evidence.plan].filter(Boolean).join(" · ")}
                    </span>
                  </>
                )}
              </div>

              {/* Theme backlink */}
              {themeTitle && (
                <div className="border-t border-hairline pt-3">
                  <div className="mb-1.5 text-[11.5px] font-medium text-muted-foreground">Appears in 1 theme</div>
                  <button
                    type="button"
                    onClick={onJumpToTheme}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-hairline bg-background px-3 py-2 text-left text-[12.5px] font-medium text-foreground transition-colors hover:border-[#066B39]/35 hover:bg-[#EAF6EE]/40"
                  >
                    <span className="truncate">{themeTitle}</span>
                    <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
