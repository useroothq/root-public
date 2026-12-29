// Root Brain Constellation — inspectable Voice & Context Graph in Root's own visual language.
// Two organic hemispheres (Market Insights on the left, Internal Insights on the right) bridged by
// shared Company Brain files. Screen-space constant node sizing keeps every node jewel-like at any
// zoom, with zero resting text soup, real Root link types (supports, entity, caused_by, conflict),
// and one minimalist bottom legend.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph2D, { type ForceGraphMethods } from "react-force-graph-2d";
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  MessageSquareQuote,
  RotateCcw,
  Search,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import { useTheme } from "@/contexts/ThemeContext";
import { cn } from "@/lib/utils";
import type { EvidenceItem, VoiceCategory, VoiceSource, VoiceTheme } from "@/pages/VoicePage";

type EdgeKind = "supports" | "entity" | "caused_by" | "conflict";
type NodeKind = "theme" | "fact" | "company" | "brain" | "signal";
type Hemisphere = "market" | "internal" | "bridge";

interface VoiceGraphNode {
  id: string;
  kind: NodeKind;
  hemisphere: Hemisphere;
  label: string;
  sublabel?: string;
  dateMs: number;
  dateLabel: string;
  factCount: number;
  category?: VoiceCategory | string;
  sentiment?: "positive" | "neutral" | "negative";
  source?: VoiceSource;
  sourceLabel?: string;
  quote?: string;
  contactName?: string;
  contactRole?: string;
  companyName?: string;
  arr?: number;
  themeId?: string;
  evidenceId?: string;
  brainFile?: string;
  confirmed?: boolean;
  hasConflict?: boolean;
  conflictSummary?: string;
  reclassifiedReason?: string;
  keywords: string;
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
  fx?: number;
  fy?: number;
}

interface VoiceGraphLink {
  source: string | VoiceGraphNode;
  target: string | VoiceGraphNode;
  kind: EdgeKind;
  label: string;
}

// Root Design System 1.0 link palette: Evergreen, Warm Ochre, Terracotta, Cool Slate
const EDGE_META: Record<
  EdgeKind,
  { label: string; hint: string; dot: string; strokeLight: string; strokeDark: string; activeLight: string; activeDark: string }
> = {
  supports: {
    label: "Facts",
    hint: "Extracted facts & quotes backing a theme",
    dot: "#066B39",
    strokeLight: "rgba(6, 107, 57, 0.22)",
    strokeDark: "rgba(61, 214, 140, 0.22)",
    activeLight: "rgba(6, 107, 57, 0.88)",
    activeDark: "rgba(61, 214, 140, 0.90)",
  },
  entity: {
    label: "Companies",
    hint: "Accounts tied to these facts and themes",
    dot: "#C48A2A",
    strokeLight: "rgba(196, 138, 42, 0.24)",
    strokeDark: "rgba(232, 180, 88, 0.24)",
    activeLight: "rgba(196, 138, 42, 0.90)",
    activeDark: "rgba(232, 180, 88, 0.92)",
  },
  conflict: {
    label: "Conflicts",
    hint: "Contradicting facts or CRM vs. call drift",
    dot: "#C84E34",
    strokeLight: "rgba(200, 78, 52, 0.38)",
    strokeDark: "rgba(240, 114, 88, 0.42)",
    activeLight: "rgba(200, 78, 52, 0.95)",
    activeDark: "rgba(244, 126, 102, 0.95)",
  },
  caused_by: {
    label: "Brain",
    hint: "Brain files & internal decisions informed by themes",
    dot: "#5C6B84",
    strokeLight: "rgba(92, 107, 132, 0.24)",
    strokeDark: "rgba(148, 163, 184, 0.25)",
    activeLight: "rgba(71, 85, 105, 0.90)",
    activeDark: "rgba(176, 192, 214, 0.92)",
  },
};

const RECLASSIFY_OPTIONS: { value: VoiceCategory; label: string }[] = [
  { value: "feedback", label: "Feedback" },
  { value: "feature_request", label: "Feature request" },
  { value: "bug", label: "Bug" },
  { value: "churn_risk", label: "Churn risk" },
  { value: "win_driver", label: "Win driver" },
  { value: "market_insight", label: "Market Insights" },
  { value: "internal_insight", label: "Internal Insights" },
];

const SOURCE_LABELS: Record<VoiceSource, string> = {
  gong: "Call recording",
  gmail: "Email",
  slack: "Slack",
  hubspot: "HubSpot",
  support: "Support",
};

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function parseDateMs(raw: string | undefined, fallbackMs: number): number {
  if (!raw) return fallbackMs;
  const direct = Date.parse(raw);
  if (Number.isFinite(direct)) return direct;
  const m = /^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/.exec(raw.trim());
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon != null) return Date.UTC(Number(m[3]), mon, Number(m[1]));
  }
  return fallbackMs;
}

function formatIsoDay(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "Recent";
  return d.toISOString().slice(0, 10);
}

function relativeAge(ms: number): { label: string; stale: boolean } {
  const now = Date.now();
  const diffDays = Math.max(0, Math.round((now - ms) / 86_400_000));
  if (diffDays === 0) return { label: "today", stale: false };
  if (diffDays === 1) return { label: "1d ago", stale: false };
  if (diffDays < 30) return { label: `${diffDays}d ago`, stale: false };
  const months = Math.floor(diffDays / 30);
  return { label: `${diffDays}d ago (${months}mo)`, stale: true };
}

function fmtArr(n?: number): string {
  if (!n) return "—";
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}k`;
  return `$${n}`;
}

/** Root-native node colour: living Evergreen/Leaf for fresh Market signals, Deep Forest-Slate for Internal, Ochre for Companies, Terracotta for Conflicts. */
function nodeFillColor(n: VoiceGraphNode, recencyT: number, dark: boolean): string {
  if (n.hasConflict) return dark ? "#E87158" : "#C84E34";
  if (n.kind === "company") return dark ? "#DFAC52" : "#C48A2A";
  if (n.kind === "brain") return dark ? "#E5E2D9" : "#22211E";
  if (n.hemisphere === "internal") {
    return dark
      ? recencyT > 0.5 ? "#7EA6A0" : "#5F7E7A"
      : recencyT > 0.5 ? "#355C54" : "#627D77";
  }
  // Market Insights: Root Evergreen -> Sage Leaf -> Warm Stone by recency
  const t = Math.max(0, Math.min(1, recencyT));
  const stops: [number, number, number][] = dark
    ? [
        [136, 148, 138], // older stone-sage
        [88, 178, 128],  // mid leaf
        [61, 214, 140],  // freshest evergreen-mint
      ]
    : [
        [146, 152, 142], // older warm stone-sage
        [56, 138, 92],   // mid leaf
        [6, 107, 57],    // freshest Root evergreen (#066B39)
      ];
  const seg = t < 0.5 ? 0 : 1;
  const local = t < 0.5 ? t * 2 : (t - 0.5) * 2;
  const a = stops[seg];
  const b = stops[seg + 1];
  const r = Math.round(a[0] + (b[0] - a[0]) * local);
  const g = Math.round(a[1] + (b[1] - a[1]) * local);
  const bl = Math.round(a[2] + (b[2] - a[2]) * local);
  return `rgb(${r}, ${g}, ${bl})`;
}

/** Subtle two-hemisphere brain silhouette force: Market left, Internal right, Brain files bridged down the center. */
function brainSilhouetteForce() {
  let nodes: VoiceGraphNode[] = [];
  const force = (alpha: number) => {
    for (const n of nodes) {
      const targetX = n.hemisphere === "market" ? -56 : n.hemisphere === "internal" ? 56 : 0;
      const targetY = n.kind === "brain" ? 0 : 0;
      const pullX = n.hemisphere === "bridge" ? 0.14 : 0.065;
      const pullY = 0.055;
      n.vx = (n.vx ?? 0) + (targetX - (n.x ?? 0)) * pullX * alpha;
      n.vy = (n.vy ?? 0) + (targetY - (n.y ?? 0)) * pullY * alpha;

      // Soft organic oval containment so the constellation holds a crisp brain silhouette
      const rx = 148;
      const ry = 104;
      const nx = (n.x ?? 0) / rx;
      const ny = (n.y ?? 0) / ry;
      const distSq = nx * nx + ny * ny;
      if (distSq > 0.92) {
        const push = (distSq - 0.92) * 14 * alpha;
        n.vx -= nx * push;
        n.vy -= ny * push;
      }
    }
  };
  force.initialize = (ns: VoiceGraphNode[]) => {
    nodes = ns;
  };
  return force;
}

const sid = (v: string | VoiceGraphNode) => (typeof v === "string" ? v : v.id);

export function VoiceGraphView({
  themes,
  liveLinks,
  onJumpToTheme,
  onOpenBrainFile,
  onReclassifyFact,
  confirmedFactIds,
  onToggleConfirmFact,
  reclassifiedNotes,
}: {
  themes: VoiceTheme[];
  liveLinks?: {
    causedBy?: { from: string; to: string; kind: string }[];
    conflicts?: { id: string; entityId?: string | null; property: string | null; status: string }[];
  };
  onJumpToTheme: (themeId: string) => void;
  onOpenBrainFile: (file: string) => void;
  onReclassifyFact: (evidenceId: string, themeId: string, newCategory: VoiceCategory, reason: string) => void;
  confirmedFactIds: Set<string>;
  onToggleConfirmFact: (evidenceId: string) => void;
  reclassifiedNotes: Record<string, { from: string; to: string; reason: string; at: string }>;
}) {
  const { theme: uiTheme } = useTheme();
  const dark = uiTheme === "dark";

  const containerRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<ForceGraphMethods<VoiceGraphNode, VoiceGraphLink>>();
  const [size, setSize] = useState({ w: 960, h: 640 });
  const [search, setSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [activeEdges, setActiveEdges] = useState<Record<EdgeKind, boolean>>({
    supports: true,
    entity: true,
    caused_by: true,
    conflict: true,
  });

  // Inline reclassification state
  const [reclassOpen, setReclassOpen] = useState(false);
  const [reclassCat, setReclassCat] = useState<VoiceCategory>("market_insight");
  const [reclassReason, setReclassReason] = useState("");

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setSize({ w: Math.max(320, el.clientWidth), h: Math.max(360, el.clientHeight) });
    });
    ro.observe(el);
    setSize({ w: Math.max(320, el.clientWidth), h: Math.max(360, el.clientHeight) });
    return () => ro.disconnect();
  }, []);

  // Build authentic Root brain constellation from themes, extracted facts, topic signals, companies, and Brain docs
  const { graph, minDateMs, maxDateMs, nodeMap, adjMap } = useMemo(() => {
    const fallbackNow = Date.now();
    const nodes: VoiceGraphNode[] = [];
    const links: VoiceGraphLink[] = [];
    const linkKeys = new Set<string>();
    const addLink = (a: string, b: string, kind: EdgeKind, label: string) => {
      if (a === b) return;
      const key = a < b ? `${a}|${b}|${kind}` : `${b}|${a}|${kind}`;
      if (linkKeys.has(key)) return;
      linkKeys.add(key);
      links.push({ source: a, target: b, kind, label });
    };

    const companyMap = new Map<
      string,
      {
        name: string;
        entityId?: string | null;
        arr: number;
        factIds: string[];
        themeIds: Set<string>;
        latestMs: number;
        sentiments: Set<string>;
        hemisphere: Hemisphere;
      }
    >();
    const brainMap = new Map<string, { file: string; themeIds: string[]; latestMs: number }>();
    const signalMap = new Map<string, { label: string; themeIds: string[]; factIds: string[]; hemisphere: Hemisphere; latestMs: number }>();
    const allThemeNodes: VoiceGraphNode[] = [];

    for (const t of themes) {
      const isInternal = t.category === "internal_insight";
      const hemisphere: Hemisphere = isInternal ? "internal" : "market";
      const tDateMs = parseDateMs(t.updatedAt, fallbackNow);
      const tNodeId = `theme:${t.id}`;

      const hasNeg = t.sentimentSplit.negative > 20;
      const hasPos = t.sentimentSplit.positive > 20;
      const themeConflict =
        t.category === "churn_risk" ||
        t.title.toLowerCase().includes("contradict") ||
        (hasNeg && hasPos && !isInternal);

      const tNode: VoiceGraphNode = {
        id: tNodeId,
        kind: "theme",
        hemisphere,
        label: t.title,
        sublabel: `${isInternal ? "Internal Insights" : "Market Insights"} · ${t.evidenceCount} facts`,
        dateMs: tDateMs,
        dateLabel: t.updatedAt,
        factCount: Math.max(4, t.evidenceCount),
        category: t.category,
        themeId: t.id,
        arr: t.sumArr,
        brainFile: t.brainFile,
        hasConflict: themeConflict,
        conflictSummary: themeConflict
          ? t.title.toLowerCase().includes("contradict")
            ? "CRM forecast stage conflicts with extracted buyer timeline claims."
            : `Mixed market signal (${t.sentimentSplit.positive}% positive vs ${t.sentimentSplit.negative}% negative).`
          : undefined,
        keywords: `${t.title} ${t.category} ${t.topicTags.join(" ")} ${t.brainFile}`.toLowerCase(),
      };
      nodes.push(tNode);
      allThemeNodes.push(tNode);

      if (t.brainFile) {
        const existing = brainMap.get(t.brainFile) ?? { file: t.brainFile, themeIds: [], latestMs: tDateMs };
        existing.themeIds.push(tNodeId);
        existing.latestMs = Math.max(existing.latestMs, tDateMs);
        brainMap.set(t.brainFile, existing);
      }

      // Extracted topic signals (creates rich neural sub-webbing between related facts & themes)
      for (const tag of t.topicTags.slice(0, 5)) {
        const norm = tag.toLowerCase().trim();
        if (!norm) continue;
        // Skip if tag is just a company name already in topCompanies
        if (t.topCompanies.some((c) => c.name.toLowerCase() === norm)) continue;
        const entry = signalMap.get(norm) ?? {
          label: tag,
          themeIds: [],
          factIds: [],
          hemisphere,
          latestMs: tDateMs,
        };
        entry.themeIds.push(tNodeId);
        entry.latestMs = Math.max(entry.latestMs, tDateMs);
        signalMap.set(norm, entry);
      }

      // Contributing accounts
      for (const co of t.topCompanies.slice(0, 5)) {
        const key = co.name.toLowerCase();
        const cur = companyMap.get(key) ?? {
          name: co.name,
          arr: co.arr,
          factIds: [],
          themeIds: new Set<string>(),
          latestMs: tDateMs,
          sentiments: new Set<string>(),
          hemisphere: isInternal ? "internal" : "market",
        };
        cur.arr = Math.max(cur.arr, co.arr);
        cur.themeIds.add(tNodeId);
        cur.latestMs = Math.max(cur.latestMs, tDateMs);
        companyMap.set(key, cur);
      }

      // Extracted Facts / Evidence items
      for (const ev of t.evidence) {
        const eDateMs = parseDateMs(ev.date, tDateMs);
        const fNodeId = `fact:${ev.id}`;
        const reclass = reclassifiedNotes[ev.id];
        const factConflict =
          Boolean(ev.conflicts?.length) || (!liveLinks && (ev.severity === "SEV-1" || ev.title.toLowerCase().includes("pushed")));
        const conflictProp = ev.conflicts?.[0]?.property;
        const conflictMsg = ev.conflicts?.length
          ? `Open ${(conflictProp ?? "field").replace(/_/g, " ")} conflict across connected sources.`
          : factConflict
            ? "Buyer call timeline conflicts with CRM close date / commit forecast."
            : undefined;
        nodes.push({
          id: fNodeId,
          kind: "fact",
          hemisphere,
          label: ev.title,
          sublabel: `${ev.companyName} · ${ev.sourceLabel}`,
          dateMs: eDateMs,
          dateLabel: ev.date,
          factCount: ev.severity === "SEV-1" || ev.severity === "High" ? 10 : 4,
          category: reclass?.to ?? ev.categoryTag,
          sentiment: ev.sentiment,
          source: ev.source,
          sourceLabel: ev.sourceLabel,
          quote: ev.quote,
          contactName: ev.contactName,
          contactRole: ev.contactRole,
          companyName: ev.companyName,
          arr: ev.arr,
          themeId: t.id,
          evidenceId: ev.id,
          confirmed: confirmedFactIds.has(ev.id) || Boolean(ev.confirmed),
          hasConflict: factConflict,
          conflictSummary: conflictMsg,
          reclassifiedReason: reclass ? `${reclass.from} → ${reclass.to}: ${reclass.reason}` : undefined,
          keywords: `${ev.title} ${ev.quote} ${ev.companyName} ${ev.contactName} ${ev.categoryTag} ${ev.sourceLabel}`.toLowerCase(),
        });

        addLink(fNodeId, tNodeId, "supports", "supports theme");

        // Real DB causal edges from @useroothq/core claim_links
        for (const causeId of ev.causedByIds ?? []) {
          addLink(fNodeId, `fact:${causeId}`, "caused_by", "caused by");
        }

        // Link fact to matching topic signals
        for (const tag of ev.clientTags) {
          const norm = tag.toLowerCase().trim();
          const sig = signalMap.get(norm);
          if (sig) sig.factIds.push(fNodeId);
        }

        // Link fact to company entity (skip internal workspace facts so they don't show as external customer accounts)
        if (ev.companyName && !ev.isInternal && ev.companyName !== "Root Internal" && ev.companyName !== "Unlinked") {
          const coKey = ev.companyName.toLowerCase();
          const coEntry = companyMap.get(coKey) ?? {
            name: ev.companyName,
            entityId: ev.companyId ?? null,
            arr: ev.arr,
            factIds: [],
            themeIds: new Set<string>(),
            latestMs: eDateMs,
            sentiments: new Set<string>(),
            hemisphere,
          };
          if (!coEntry.entityId && ev.companyId) coEntry.entityId = ev.companyId;
          coEntry.arr = Math.max(coEntry.arr, ev.arr);
          coEntry.factIds.push(fNodeId);
          coEntry.themeIds.add(tNodeId);
          coEntry.latestMs = Math.max(coEntry.latestMs, eDateMs);
          coEntry.sentiments.add(ev.sentiment);
          companyMap.set(coKey, coEntry);
        }
      }

      // Also turn theme recommendations into internal action/decision nodes on the internal lobe
      for (let rIdx = 0; rIdx < Math.min(2, t.recommendations.length); rIdx++) {
        const rec = t.recommendations[rIdx];
        const rNodeId = `rec:${t.id}:${rIdx}`;
        nodes.push({
          id: rNodeId,
          kind: "signal",
          hemisphere: "internal",
          label: rec.length > 56 ? `${rec.slice(0, 55)}…` : rec,
          sublabel: `Proposed action · ${t.brainFile}`,
          dateMs: tDateMs,
          dateLabel: t.updatedAt,
          factCount: 3,
          themeId: t.id,
          brainFile: t.brainFile,
          quote: rec,
          keywords: `${rec} decision action internal ${t.brainFile}`.toLowerCase(),
        });
        addLink(rNodeId, tNodeId, "caused_by", "proposed from theme");
        if (t.brainFile) {
          addLink(rNodeId, `brain:${t.brainFile}`, "supports", `updates ${t.brainFile}`);
        }
      }
    }

    // Topic signal nodes (connect themes & facts across the web)
    for (const [norm, sig] of signalMap.entries()) {
      const sNodeId = `sig:${norm}`;
      nodes.push({
        id: sNodeId,
        kind: "signal",
        hemisphere: sig.themeIds.length > 1 ? "bridge" : sig.hemisphere,
        label: sig.label,
        sublabel: `Extracted signal · ${sig.themeIds.length} theme${sig.themeIds.length === 1 ? "" : "s"}`,
        dateMs: sig.latestMs,
        dateLabel: formatIsoDay(sig.latestMs),
        factCount: 2 + sig.themeIds.length * 2,
        keywords: `${sig.label} signal topic`.toLowerCase(),
      });
      for (const tId of sig.themeIds) {
        addLink(sNodeId, tId, "supports", `tagged ${sig.label}`);
      }
      for (const fId of sig.factIds) {
        addLink(sNodeId, fId, "supports", `mentions ${sig.label}`);
      }
    }

    // Wire real DB conflicts returned from /api/voice/themes (`liveLinks.conflicts`)
    const liveConflictByEntityId = new Map<string, { id: string; property: string | null }[]>();
    for (const cf of liveLinks?.conflicts ?? []) {
      if (!cf.entityId) continue;
      const arr = liveConflictByEntityId.get(cf.entityId) ?? [];
      arr.push({ id: cf.id, property: cf.property ?? null });
      liveConflictByEntityId.set(cf.entityId, arr);
    }

    // Company entity nodes & entity / conflict edges
    for (const [key, co] of companyMap.entries()) {
      const cNodeId = `company:${key}`;
      const hasOpposing = !liveLinks && co.sentiments.has("positive") && co.sentiments.has("negative");
      const factNodesForCo = nodes.filter((n) => n.kind === "fact" && n.companyName?.toLowerCase() === key);
      const realCoConflicts = factNodesForCo.filter((n) => n.hasConflict);
      const entityLiveConflicts = co.entityId ? liveConflictByEntityId.get(co.entityId) ?? [] : [];
      const conflictCount = Math.max(realCoConflicts.length, entityLiveConflicts.length);
      const hasConflict = conflictCount > 0 || hasOpposing;
      nodes.push({
        id: cNodeId,
        kind: "company",
        hemisphere: co.hemisphere,
        label: co.name,
        sublabel: `${fmtArr(co.arr)} ARR · ${co.themeIds.size} theme${co.themeIds.size === 1 ? "" : "s"}`,
        dateMs: co.latestMs,
        dateLabel: formatIsoDay(co.latestMs),
        factCount: Math.max(3, co.factIds.length * 3 + co.themeIds.size * 2),
        companyName: co.name,
        arr: co.arr,
        hasConflict,
        conflictSummary: conflictCount
          ? `${co.name} has ${conflictCount} open source conflict${conflictCount === 1 ? "" : "s"}${
              entityLiveConflicts[0]?.property
                ? ` (${entityLiveConflicts[0].property.replace(/_/g, " ")})`
                : ""
            }.`
          : hasOpposing
            ? `${co.name} has opposing extracted signals across recent calls and CRM records.`
            : undefined,
        keywords: `${co.name} company account`.toLowerCase(),
      });
      for (const fId of co.factIds) addLink(cNodeId, fId, "entity", `mentioned by ${co.name}`);
      for (const tId of co.themeIds) addLink(cNodeId, tId, "entity", `${co.name} impacted`);
      if (realCoConflicts.length > 0) {
        for (const fn of realCoConflicts) addLink(cNodeId, fn.id, "conflict", "open field conflict");
      } else if (entityLiveConflicts.length > 0 && co.factIds.length > 0) {
        const propLabel = entityLiveConflicts[0]?.property
          ? `open ${entityLiveConflicts[0].property.replace(/_/g, " ")} conflict`
          : "open field conflict";
        addLink(cNodeId, co.factIds[0], "conflict", propLabel);
      } else if (hasOpposing && co.factIds.length >= 2) {
        addLink(co.factIds[0], co.factIds[1], "conflict", "opposing account signals");
      }
    }

    // Brain file bridge nodes (center corpus callosum linking Market ↔ Internal)
    for (const [file, info] of brainMap.entries()) {
      const bNodeId = `brain:${file}`;
      nodes.push({
        id: bNodeId,
        kind: "brain",
        hemisphere: "bridge",
        label: file,
        sublabel: `Company Brain · ${info.themeIds.length} linked theme${info.themeIds.length === 1 ? "" : "s"}`,
        dateMs: info.latestMs,
        dateLabel: formatIsoDay(info.latestMs),
        factCount: 8 + info.themeIds.length * 4,
        brainFile: file,
        keywords: `${file} brain markdown guidance`.toLowerCase(),
      });
      for (const tId of info.themeIds) {
        addLink(tId, bNodeId, "caused_by", `informs ${file}`);
      }
    }

    // Cross-theme causal & conflict links
    for (let i = 0; i < allThemeNodes.length; i++) {
      for (let j = i + 1; j < allThemeNodes.length; j++) {
        const a = allThemeNodes[i];
        const b = allThemeNodes[j];
        if (
          (a.category === "feature_request" && b.category === "churn_risk") ||
          (a.category === "churn_risk" && b.category === "feature_request")
        ) {
          addLink(a.id, b.id, "conflict", "deal delay & forecast drift");
        } else if (
          (a.category === "internal_insight" && b.category === "win_driver") ||
          (a.category === "win_driver" && b.category === "internal_insight") ||
          (a.category === "market_insight" && b.category === "win_driver") ||
          (a.category === "feature_request" && b.category === "market_insight")
        ) {
          addLink(a.id, b.id, "caused_by", "strategy ↔ market feedback");
        }
      }
    }

    // Real DB claim_links (caused_by) returned at top level from /api/voice/themes
    const nodeIdSet = new Set(nodes.map((n) => n.id));
    for (const l of liveLinks?.causedBy ?? []) {
      const a = `fact:${l.from}`;
      const b = `fact:${l.to}`;
      if (nodeIdSet.has(a) && nodeIdSet.has(b)) {
        addLink(a, b, "caused_by", "caused by");
      }
    }

    const visibleLinks = links.filter(
      (l) => activeEdges[l.kind] && nodeIdSet.has(sid(l.source)) && nodeIdSet.has(sid(l.target)),
    );

    const dates = nodes.map((n) => n.dateMs).filter(Number.isFinite);
    const minMs = dates.length ? Math.min(...dates) : fallbackNow - 30 * 86_400_000;
    const maxMs = dates.length ? Math.max(...dates) : fallbackNow;

    const nMap = new Map(nodes.map((n) => [n.id, n]));
    const adj = new Map<string, { neighborId: string; kind: EdgeKind; label: string }[]>();
    for (const n of nodes) adj.set(n.id, []);
    for (const l of visibleLinks) {
      const a = sid(l.source);
      const b = sid(l.target);
      adj.get(a)?.push({ neighborId: b, kind: l.kind, label: l.label });
      adj.get(b)?.push({ neighborId: a, kind: l.kind, label: l.label });
    }

    return {
      graph: { nodes, links: visibleLinks },
      minDateMs: minMs,
      maxDateMs: maxMs === minMs ? minMs + 86_400_000 : maxMs,
      nodeMap: nMap,
      adjMap: adj,
    };
  }, [themes, liveLinks, activeEdges, confirmedFactIds, reclassifiedNotes]);

  const queryNorm = search.trim().toLowerCase();
  const matchSet = useMemo(() => {
    if (!queryNorm) return null;
    return new Set(
      graph.nodes
        .filter((n) => n.label.toLowerCase().includes(queryNorm) || n.keywords.includes(queryNorm))
        .map((n) => n.id),
    );
  }, [graph.nodes, queryNorm]);

  const focusId = hoverId ?? selectedId;
  const litSet = useMemo(() => {
    if (!focusId) return null;
    const neighbors = adjMap.get(focusId) ?? [];
    return new Set([focusId, ...neighbors.map((x) => x.neighborId)]);
  }, [focusId, adjMap]);

  // Configure organic two-hemisphere brain physics
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    const charge = fg.d3Force("charge") as unknown as { strength?: (fn: (n: VoiceGraphNode) => number) => void } | undefined;
    charge?.strength?.((n: VoiceGraphNode) =>
      n.kind === "theme" ? -125 : n.kind === "brain" ? -110 : n.kind === "company" ? -75 : -48,
    );
    const linkForce = fg.d3Force("link") as unknown as {
      distance?: (fn: (l: VoiceGraphLink) => number) => { strength?: (fn: (l: VoiceGraphLink) => number) => void };
    } | undefined;
    linkForce
      ?.distance?.((l: VoiceGraphLink) =>
        l.kind === "supports" ? 36 : l.kind === "entity" ? 48 : l.kind === "conflict" ? 58 : 54,
      )
      ?.strength?.((l: VoiceGraphLink) => (l.kind === "supports" ? 0.55 : 0.32));
    fg.d3Force("brain", brainSilhouetteForce() as never);
    fg.d3ReheatSimulation();
    const timer = window.setTimeout(() => {
      fgRef.current?.zoomToFit(450, 90);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [graph]);

  const selectAndCenter = useCallback(
    (id: string) => {
      setSelectedId(id);
      setReclassOpen(false);
      setReclassReason("");
      const node = nodeMap.get(id);
      if (node && node.x != null && node.y != null) {
        fgRef.current?.centerAt(node.x, node.y, 420);
      }
    },
    [nodeMap],
  );

  // Constant screen-space CSS pixel radius (divided by scale inside canvas draw so nodes NEVER turn into meatballs)
  const screenRadius = useCallback((n: VoiceGraphNode) => {
    if (n.kind === "theme") return 5.5 + Math.min(3.0, Math.sqrt(n.factCount) * 0.42);
    if (n.kind === "brain") return 5.2;
    if (n.kind === "company") return 4.2;
    if (n.kind === "fact") return 3.6;
    return 2.6;
  }, []);

  const drawNode = useCallback(
    (node: VoiceGraphNode, ctx: CanvasRenderingContext2D, scale: number) => {
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const r = screenRadius(node) / scale;
      const t = (node.dateMs - minDateMs) / Math.max(1, maxDateMs - minDateMs);
      const fill = nodeFillColor(node, t, dark);

      const isDim = (litSet && !litSet.has(node.id)) || (matchSet && !matchSet.has(node.id) && !litSet);
      const isFocused = node.id === selectedId || node.id === hoverId;

      ctx.save();
      ctx.globalAlpha = isDim ? 0.12 : 1;

      // Soft luminous radial halo (Hindsight-grade delicacy in Root's palette)
      if (isFocused || node.kind === "theme" || node.kind === "brain" || node.hasConflict || matchSet?.has(node.id)) {
        const haloR = r * (isFocused ? 3.2 : 2.5);
        const grad = ctx.createRadialGradient(x, y, r * 0.3, x, y, haloR);
        const haloRgb = node.hasConflict
          ? "200, 78, 52"
          : node.hemisphere === "internal"
            ? "53, 92, 84"
            : node.kind === "company"
              ? "196, 138, 42"
              : dark
                ? "61, 214, 140"
                : "6, 107, 57";
        grad.addColorStop(0, `rgba(${haloRgb}, ${isFocused ? 0.28 : 0.16})`);
        grad.addColorStop(1, `rgba(${haloRgb}, 0)`);
        ctx.beginPath();
        ctx.arc(x, y, haloR, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();
      }

      // Core jewel dot
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();

      // Crisp micro-rim for hubs / confirmed / focused
      if (isFocused) {
        ctx.strokeStyle = dark ? "#F4F3EE" : "#181715";
        ctx.lineWidth = 1.4 / scale;
        ctx.stroke();
      } else if (node.kind === "theme" || node.kind === "brain") {
        ctx.strokeStyle = dark ? "rgba(255,255,255,0.45)" : "rgba(255,255,255,0.9)";
        ctx.lineWidth = 1.0 / scale;
        ctx.stroke();
      } else if (node.confirmed) {
        ctx.strokeStyle = dark ? "#3DD68C" : "#066B39";
        ctx.lineWidth = 1.1 / scale;
        ctx.stroke();
      }

      // Zero resting text soup: only show crisp label for the focused node or search matches
      if ((isFocused || matchSet?.has(node.id)) && !isDim) {
        const fs = 11 / scale;
        ctx.font = `500 ${fs}px "Inter Tight", ui-sans-serif, system-ui, sans-serif`;
        const text = node.label.length > 34 ? `${node.label.slice(0, 33)}…` : node.label;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        const labelY = y + r + 4 / scale;
        ctx.lineWidth = 3.5 / scale;
        ctx.strokeStyle = dark ? "rgba(18,18,17,0.92)" : "rgba(255,255,255,0.94)";
        ctx.strokeText(text, x, labelY);
        ctx.fillStyle = dark ? "#F4F3EE" : "#1D1D1B";
        ctx.fillText(text, x, labelY);
      }

      ctx.restore();
    },
    [dark, hoverId, litSet, matchSet, maxDateMs, minDateMs, screenRadius, selectedId],
  );

  const linkColor = useCallback(
    (link: VoiceGraphLink) => {
      const meta = EDGE_META[link.kind];
      const a = sid(link.source);
      const b = sid(link.target);
      if (focusId) {
        if (a === focusId || b === focusId) return dark ? meta.activeDark : meta.activeLight;
        return dark ? "rgba(255,255,255,0.025)" : "rgba(29,29,27,0.025)";
      }
      return dark ? meta.strokeDark : meta.strokeLight;
    },
    [dark, focusId],
  );

  const hoveredNode = hoverId && hoverId !== selectedId ? nodeMap.get(hoverId) ?? null : null;
  const selectedNode = selectedId ? nodeMap.get(selectedId) ?? null : null;
  const selectedNeighbors = selectedId ? adjMap.get(selectedId) ?? [] : [];
  const selectedAge = selectedNode ? relativeAge(selectedNode.dateMs) : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background px-3 py-2.5 sm:px-4">
      <div
        ref={containerRef}
        className="relative min-h-0 flex-1 overflow-hidden rounded-2xl border border-black/[0.06] bg-white dark:border-white/[0.07] dark:bg-[#121211]"
      >
        {/* Subtle warm-paper ambient brain glow behind the constellation */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            background: dark
              ? "radial-gradient(ellipse 46% 42% at 50% 48%, rgba(61,214,140,0.045) 0%, transparent 72%)"
              : "radial-gradient(ellipse 48% 44% at 50% 48%, rgba(6,107,57,0.032) 0%, rgba(247,246,242,0.4) 55%, transparent 78%)",
          }}
        />

        {/* Interactive Brain Constellation */}
        <ForceGraph2D
          ref={fgRef}
          width={size.w}
          height={size.h}
          graphData={graph}
          backgroundColor="rgba(0,0,0,0)"
          nodeCanvasObject={drawNode as never}
          nodePointerAreaPaint={((n: VoiceGraphNode, color: string, ctx: CanvasRenderingContext2D, scale: number) => {
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(n.x ?? 0, n.y ?? 0, (screenRadius(n) + 6) / scale, 0, Math.PI * 2);
            ctx.fill();
          }) as never}
          linkColor={linkColor as never}
          linkWidth={((l: VoiceGraphLink) => {
            const a = sid(l.source);
            const b = sid(l.target);
            if (focusId && (a === focusId || b === focusId)) return 1.35;
            return l.kind === "conflict" ? 0.95 : 0.65;
          }) as never}
          linkCurvature={0.07}
          cooldownTicks={160}
          onNodeHover={(n) => setHoverId((n as VoiceGraphNode | null)?.id ?? null)}
          onNodeClick={(n) => {
            const node = n as VoiceGraphNode;
            selectAndCenter(node.id);
          }}
          onBackgroundClick={() => {
            setSelectedId(null);
            setReclassOpen(false);
          }}
        />

        {/* Subtle Hover Preview Pill (top-left, only appears while hovering a node) */}
        {hoveredNode && (
          <div className="pointer-events-none absolute left-4 top-4 z-10 max-w-[290px] rounded-xl border border-black/[0.07] bg-[#FAF9F6]/95 px-3 py-2 shadow-[0_8px_24px_-12px_rgba(20,20,18,0.18)] backdrop-blur-md dark:border-white/[0.09] dark:bg-[#1B1B19]/95">
            <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-[#7A776F] dark:text-muted-foreground">
              <span
                className="size-1.5 rounded-full"
                style={{
                  backgroundColor: nodeFillColor(
                    hoveredNode,
                    (hoveredNode.dateMs - minDateMs) / Math.max(1, maxDateMs - minDateMs),
                    dark,
                  ),
                }}
              />
              <span className="capitalize">
                {hoveredNode.kind === "fact"
                  ? "Extracted fact"
                  : hoveredNode.kind === "signal"
                    ? "Signal"
                    : hoveredNode.kind}
              </span>
              <span>·</span>
              <span>{hoveredNode.dateLabel}</span>
            </div>
            <p className="mt-0.5 line-clamp-2 text-[12.5px] font-medium leading-snug text-[#1D1D1B] dark:text-foreground">
              {hoveredNode.label}
            </p>
            {hoveredNode.sublabel && (
              <p className="mt-0.5 truncate text-[11px] text-[#7A776F] dark:text-muted-foreground">
                {hoveredNode.sublabel}
              </p>
            )}
          </div>
        )}

        {/* Minimalist Frosted Search Pill (Top Right) */}
        <div
          className={cn(
            "absolute right-4 top-3.5 z-10 flex h-8 items-center rounded-full border bg-[#FAF9F6]/92 px-2.5 shadow-[0_4px_18px_-8px_rgba(20,20,18,0.12)] backdrop-blur-md transition-all duration-200 dark:bg-[#191917]/92",
            searchFocused || search
              ? "border-[#066B39]/35 ring-2 ring-[#066B39]/[0.07] dark:border-[#3DD68C]/35 dark:ring-[#3DD68C]/[0.08]"
              : "border-black/[0.07] dark:border-white/[0.09]",
          )}
          style={{ fontFamily: '"Inter Tight", ui-sans-serif, system-ui, sans-serif' }}
        >
          <label className="flex items-center gap-1.5 text-[12px]">
            <Search
              className={cn(
                "size-[13px] shrink-0 transition-colors",
                searchFocused || search ? "text-[#066B39] dark:text-[#3DD68C]" : "text-[#8A8780]",
              )}
              strokeWidth={1.85}
            />
            <input
              value={search}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search…"
              className={cn(
                "bg-transparent text-[12px] text-[#1D1D1B] outline-none transition-[width] duration-200 placeholder:text-[#96938B] dark:text-foreground dark:placeholder:text-muted-foreground/70",
                searchFocused || search ? "w-[172px]" : "w-[104px]",
              )}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                className="flex size-4 items-center justify-center rounded-full text-[#8A8780] transition-colors hover:bg-black/[0.06] hover:text-foreground dark:hover:bg-white/[0.08]"
              >
                <X className="size-2.5" strokeWidth={2} />
              </button>
            )}
          </label>
        </div>

        {/* Single Minimalist Root Legend Pill (Bottom Center — real Root link toggles only) */}
        <div
          className="absolute bottom-3.5 left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-black/[0.07] bg-[#FAF9F6]/92 px-2 py-1 shadow-[0_4px_18px_-8px_rgba(20,20,18,0.12)] backdrop-blur-md dark:border-white/[0.09] dark:bg-[#191917]/92"
          style={{ fontFamily: '"Inter Tight", ui-sans-serif, system-ui, sans-serif' }}
        >
          {(Object.keys(EDGE_META) as EdgeKind[]).map((kind) => {
            const meta = EDGE_META[kind];
            const on = activeEdges[kind];
            return (
              <button
                key={kind}
                type="button"
                title={meta.hint}
                onClick={() => setActiveEdges((prev) => ({ ...prev, [kind]: !prev[kind] }))}
                aria-pressed={on}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] transition-all",
                  on
                    ? "font-medium text-[#2B2A27] hover:bg-black/[0.04] dark:text-foreground/90 dark:hover:bg-white/[0.06]"
                    : "text-[#9C9991] line-through dark:text-muted-foreground/45",
                )}
              >
                <span
                  className="size-[7px] rounded-full transition-opacity"
                  style={{ backgroundColor: meta.dot, opacity: on ? 1 : 0.22 }}
                />
                <span>{meta.label}</span>
              </button>
            );
          })}
        </div>

        {/* Right-Side Inspectable Provenance & Reclassification Drawer */}
        {selectedNode && (
          <aside
            aria-label="Node inspector"
            className="absolute bottom-14 right-4 top-14 z-20 flex w-[min(360px,calc(100%-32px))] flex-col overflow-hidden rounded-xl border border-black/[0.08] bg-[#FFFFFF]/96 shadow-[0_14px_38px_-14px_rgba(20,20,18,0.20)] backdrop-blur-md dark:border-white/[0.1] dark:bg-[#191917]/96"
          >
            <div className="flex items-start justify-between gap-2 border-b border-hairline px-4 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-md bg-[#F3F2EC] px-1.5 py-0.5 text-[10.5px] font-medium text-[#52504A] dark:bg-white/[0.08] dark:text-foreground/80">
                    {selectedNode.kind === "theme" ? (
                      <Sparkles className="size-2.5 text-[#066B39] dark:text-[#3DD68C]" />
                    ) : selectedNode.kind === "company" ? (
                      <Building2 className="size-2.5 text-[#C48A2A]" />
                    ) : selectedNode.kind === "brain" ? (
                      <FileText className="size-2.5" />
                    ) : (
                      <MessageSquareQuote className="size-2.5 text-[#066B39] dark:text-[#3DD68C]" />
                    )}
                    {selectedNode.kind === "fact"
                      ? "Extracted fact"
                      : selectedNode.kind === "theme"
                        ? selectedNode.hemisphere === "internal"
                          ? "Internal Insights"
                          : "Market Insights"
                        : selectedNode.kind === "brain"
                          ? "Brain file"
                          : selectedNode.kind === "company"
                            ? "Account"
                            : "Signal"}
                  </span>

                  {selectedNode.kind === "fact" && (
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium",
                        selectedNode.confirmed
                          ? "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                          : "border border-dashed border-black/[0.15] text-[#6F6D66] dark:border-white/[0.2] dark:text-muted-foreground",
                      )}
                    >
                      {selectedNode.confirmed ? (
                        <>
                          <CheckCircle2 className="size-2.5" /> Confirmed
                        </>
                      ) : (
                        "Extracted"
                      )}
                    </span>
                  )}

                  {selectedNode.hasConflict && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-[#C84E34]/12 px-1.5 py-0.5 text-[10.5px] font-medium text-[#B23F27] dark:text-[#F07258]">
                      <AlertTriangle className="size-2.5" /> Conflict
                    </span>
                  )}
                </div>
                <h3
                  className="mt-1.5 text-[14px] font-medium leading-snug text-foreground"
                  style={{ fontFamily: '"Inter Tight", ui-sans-serif, system-ui, sans-serif' }}
                >
                  {selectedNode.label}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="Close inspector"
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-3">
              {/* Provenance strip: Source · Age · Freshness */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-muted-foreground">
                {selectedNode.source && (
                  <span className="font-medium text-foreground/85">
                    {SOURCE_LABELS[selectedNode.source]}
                    {selectedNode.sourceLabel ? ` · ${selectedNode.sourceLabel}` : ""}
                  </span>
                )}
                {selectedAge && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1",
                      selectedAge.stale ? "text-amber-700 dark:text-amber-400" : "",
                    )}
                  >
                    <Clock className="size-3" />
                    {selectedNode.dateLabel} ({selectedAge.label})
                    {selectedAge.stale && " · Stale"}
                  </span>
                )}
                {selectedNode.arr ? <span className="tabular-nums">{fmtArr(selectedNode.arr)} ARR</span> : null}
              </div>

              {/* Conflict callout */}
              {selectedNode.conflictSummary && (
                <div className="rounded-lg border border-[#C84E34]/25 bg-[#C84E34]/[0.05] px-3 py-2 text-[12px] leading-relaxed text-[#9A341E] dark:text-[#F07258]">
                  <div className="font-medium">Detected conflict</div>
                  <p className="mt-0.5 opacity-90">{selectedNode.conflictSummary}</p>
                </div>
              )}

              {/* Verbatim Quote */}
              {selectedNode.quote && (
                <blockquote className="rounded-lg border border-hairline bg-[#FAF9F5] px-3 py-2.5 text-[12.5px] leading-relaxed text-foreground/90 dark:bg-white/[0.03]">
                  “{selectedNode.quote}”
                  {(selectedNode.contactName || selectedNode.companyName) && (
                    <footer className="mt-1.5 text-[11px] text-muted-foreground">
                      — {selectedNode.contactName}
                      {selectedNode.contactRole ? `, ${selectedNode.contactRole}` : ""}
                      {selectedNode.companyName && selectedNode.companyName !== "Root Internal"
                        ? ` · ${selectedNode.companyName}`
                        : ""}
                    </footer>
                  )}
                </blockquote>
              )}

              {/* Reclassification history badge */}
              {selectedNode.reclassifiedReason && (
                <div className="rounded-lg border border-[#066B39]/20 bg-[#EAF6EE]/50 px-3 py-2 text-[11.5px] text-[#066B39] dark:border-[#3DD68C]/25 dark:bg-[#3DD68C]/10 dark:text-[#3DD68C]">
                  <span className="font-medium">Reclassified:</span> {selectedNode.reclassifiedReason}
                </div>
              )}

              {/* Fact actions: Confirm + Reclassify (GET-1972 & GET-1973) */}
              {selectedNode.kind === "fact" && selectedNode.evidenceId && selectedNode.themeId && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onToggleConfirmFact(selectedNode.evidenceId!)}
                      className={cn(
                        "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors",
                        selectedNode.confirmed
                          ? "border-[#066B39]/30 bg-[#EAF6EE] text-[#066B39] dark:border-[#3DD68C]/30 dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                          : "border-hairline bg-card text-foreground hover:bg-hover",
                      )}
                    >
                      <Check className="size-3.5" />
                      {selectedNode.confirmed ? "Confirmed" : "Confirm fact"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setReclassOpen((o) => !o)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-hairline bg-card px-2.5 text-[12px] font-medium text-foreground hover:bg-hover"
                    >
                      <Tag className="size-3" />
                      Reclassify{selectedNode.category ? `: ${selectedNode.category}` : ""}
                    </button>
                  </div>

                  {reclassOpen && (
                    <div className="space-y-2 rounded-lg border border-hairline bg-[#FAF9F5] p-2.5 dark:bg-white/[0.03]">
                      <div className="flex flex-wrap gap-1">
                        {RECLASSIFY_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setReclassCat(opt.value)}
                            className={cn(
                              "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                              reclassCat === opt.value
                                ? "border-[#066B39]/40 bg-[#EAF6EE] font-medium text-[#066B39] dark:border-[#3DD68C]/40 dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                                : "border-hairline bg-background text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <input
                        value={reclassReason}
                        onChange={(e) => setReclassReason(e.target.value)}
                        placeholder="Why reclassify? (kept in audit trail)"
                        className="h-7 w-full rounded-md border border-hairline bg-background px-2 text-[12px] outline-none focus:border-[#066B39]/50"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setReclassOpen(false)}
                          className="h-7 rounded-md px-2 text-[11.5px] text-muted-foreground hover:text-foreground"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={!reclassReason.trim()}
                          onClick={() => {
                            if (!reclassReason.trim()) return;
                            onReclassifyFact(
                              selectedNode.evidenceId!,
                              selectedNode.themeId!,
                              reclassCat,
                              reclassReason.trim(),
                            );
                            setReclassOpen(false);
                            setReclassReason("");
                          }}
                          className="h-7 rounded-md bg-[#066B39] px-2.5 text-[11.5px] font-medium text-white hover:bg-[#05572E] disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          Save reclassification
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Quick navigation links */}
              <div className="flex flex-wrap gap-1.5">
                {selectedNode.themeId && (
                  <button
                    type="button"
                    onClick={() => onJumpToTheme(selectedNode.themeId!)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-card px-2.5 text-[12px] text-foreground hover:bg-hover"
                  >
                    <span>Open theme</span>
                    <ArrowUpRight className="size-3 text-muted-foreground" />
                  </button>
                )}
                {selectedNode.brainFile && (
                  <button
                    type="button"
                    onClick={() => onOpenBrainFile(selectedNode.brainFile!)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-hairline bg-card px-2.5 text-[12px] text-foreground hover:bg-hover"
                  >
                    <FileText className="size-3 text-muted-foreground" />
                    <span>{selectedNode.brainFile}</span>
                  </button>
                )}
              </div>

              {/* Connected Nodes */}
              {selectedNeighbors.length > 0 && (
                <div className="border-t border-hairline pt-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    <span>Connected ({selectedNeighbors.length})</span>
                    <button
                      type="button"
                      onClick={() => fgRef.current?.zoomToFit(350, 90)}
                      className="inline-flex items-center gap-1 text-[11px] normal-case tracking-normal text-muted-foreground hover:text-foreground"
                    >
                      <RotateCcw className="size-2.5" /> Fit all
                    </button>
                  </div>
                  <ul className="space-y-1">
                    {selectedNeighbors.slice(0, 12).map((nb, idx) => {
                      const target = nodeMap.get(nb.neighborId);
                      if (!target) return null;
                      const edgeMeta = EDGE_META[nb.kind];
                      return (
                        <li key={`${nb.neighborId}-${nb.kind}-${idx}`}>
                          <button
                            type="button"
                            onClick={() => selectAndCenter(target.id)}
                            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-[#F7F6F2] dark:hover:bg-white/[0.06]"
                          >
                            <span
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: edgeMeta.dot }}
                            />
                            <span className="min-w-0 flex-1 truncate text-foreground">{target.label}</span>
                            <span className="shrink-0 text-[10.5px] text-muted-foreground">{edgeMeta.label}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
