// The GTM Brain as a graph (GET-1416), on the Brain overview and on Home. Swan's overview for the
// page (the Files | Records card, recency rings), Pancake's Brain graph for the drawing: the company in
// the middle as a plain solid dot (GET-1432, kept by GET-1436); a hub per section of the brain (each top file, each folder) in its own
// colour, its files (or a top file's sections) as dots in a lighter tint of it; an empty section a
// faded hub, so a new brain still shows its shape; the real links between files as thin lines with a
// dot at their middle. Records: the accounts worked on lately, as their logos. Light and dark aware.
// GET-1466 (Swan's detail): a dotted backdrop, a soft glow in the middle (the company is a plain dot in the
// foreground colour, black in light and white in dark, with its name under it; no logo, GET-1504),
// BRAIN.md beside it, zoom in percent, and a hover card per node (what it is, where, when it changed).
import { useEffect, useMemo, useState } from "react";
import { FileText, Folder } from "lucide-react";
import { when } from "@/lib/format";
import { ForceCanvas, type CanvasLink, type CanvasNode } from "@/components/graph/ForceCanvas";
import { useTheme } from "@/contexts/ThemeContext";
import { faviconUrl } from "@/lib/externalImages";
import { filesGraph, recordsGraph, ringsFor, type BrainNode, type GraphOverview, type GraphRecord } from "@/lib/brainGraph";

// One hue per section, in Root's quiet palette (muted, never neon), each with a tint for its dots.
const HUES: Record<string, [number, number, number]> = {
  company: [222, 47, 48], "value-prop": [160, 45, 38], "how-we-sell": [32, 62, 46], voice: [280, 30, 52], market: [199, 55, 42],
  icp: [12, 58, 52], personas: [252, 38, 56], competitors: [346, 45, 50], objections: [43, 70, 42], other: [210, 10, 50], brain: [33, 70, 50],
  pillars: [174, 42, 38], signals: [48, 80, 42], products: [100, 35, 40],
};
const hsl = ([h, s, l]: [number, number, number], dark: boolean, tint = false) =>
  tint ? `hsla(${h}, ${s}%, ${dark ? l + 12 : l + 22}%, ${dark ? 0.75 : 0.8})` : `hsl(${h}, ${s}%, ${dark ? l + 14 : l}%)`;
const WAITING = "#d97706";

export function BrainMap({ view, overview, records = null, company, query = "", leftInset = 0, controls = true, controlsAt = "right", hideEmpty = false, onPick }: {
  view: "files" | "records"; overview: GraphOverview; records?: GraphRecord[] | null; company: string; query?: string; leftInset?: number; controls?: boolean; controlsAt?: "right" | "stack";
  /** Only the sections that hold something, so the map fills in as they do (the research screen, GET-1504). */
  hideEmpty?: boolean;
  onPick: (node: BrainNode) => void;
}) {
  const { theme } = useTheme();
  const dark = theme === "dark";
  // The middle dot is the foreground token, read once the theme has applied (a canvas can't use a CSS var).
  const [ink, setInk] = useState<string | null>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const v = getComputedStyle(document.documentElement).getPropertyValue("--foreground").trim();
      setInk(v ? `hsl(${v})` : null);
    });
    return () => cancelAnimationFrame(id);
  }, [dark]);
  const { nodes, links, rings, byId } = useMemo(() => {
    const g = view === "files" ? filesGraph(overview, company, Date.now(), { hideEmpty }) : recordsGraph(records, company);
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const line = dark ? "rgba(242,243,245,0.11)" : "rgba(26,29,35,0.09)";
    const spoke = dark ? "rgba(242,243,245,0.07)" : "rgba(26,29,35,0.06)";
    const nodes: CanvasNode[] = g.nodes.map((n) => {
      const hue = HUES[n.group ?? "other"] ?? HUES.other;
      const base = { id: n.id, label: n.label, radius: n.radius, tip: n.label, ring: n.proposed ? WAITING : null };
      if (n.kind === "company") return { ...base, color: ink ?? (dark ? "#f2f3f5" : "#111317"), size: 7, hub: true, charge: -420, pinned: true,
        glow: dark ? "rgba(232,120,72,0.22)" : "rgba(232,120,72,0.16)" };
      if (n.kind === "record") return { ...base, color: dark ? "#8a8f98" : "#9aa0a8", size: 6, hub: true, charge: -320, image: faviconUrl(n.domain ?? null), radialStrength: 0.9, keywords: n.domain ?? "" };
      // A section of the brain we define carries the page; one an agent started is small and names
      // itself on hover (GET-1500). ICP and a dated scratch folder used to shout equally loud.
      // A section hung off a file (Signals off MARKET.md) is lighter than one round the company, and a
      // group under it (Hiring, Tech stack) lighter again, so they sit by their parent like its files
      // do instead of pushing out across the map (GET-1504).
      if (n.kind === "hub" && n.parent) {
        const deep = !!byId.get(n.parent)?.parent;
        return { ...base, color: hsl(hue, dark), labelColor: hsl(hue, dark), size: deep ? 6 : 8, hub: true, charge: deep ? -90 : -200,
          shape: n.folder ? ("ring" as const) : undefined, keywords: n.path ?? n.folder ?? "" };
      }
      if (n.kind === "hub") {
        const ours = n.group !== "other";
        return { ...base, color: hsl(hue, dark), labelColor: hsl(hue, dark), size: ours ? (n.folder ? 10 : 9) : 5.5,
          hub: ours, labelAt: ours ? undefined : 2.6, charge: ours ? -420 : -220, radialStrength: 0.6,
          shape: n.folder ? ("ring" as const) : undefined, faint: n.empty, keywords: n.path ?? n.folder ?? "" };
      }
      return { ...base, color: hsl(hue, dark, true), size: 3, labelAt: 1.3, charge: -50, keywords: n.path ?? "" };
    });
    const links: CanvasLink[] = g.edges.map((e) => e.kind === "member"
      ? (e.source === "company"
        ? { source: e.source, target: e.target, distance: 120, strength: 0.02, color: spoke }
        // A section hung off a file (Signals off MARKET.md, Message pillars off VALUE-PROP.md, GET-1504):
        // near it, with room for its own files round it.
        : byId.get(e.target)?.kind === "hub"
        ? { source: e.source, target: e.target, ...(byId.get(e.source)?.parent ? { distance: 34, strength: 0.9 } : { distance: 70, strength: 0.5 }), curvature: 0.12,
            color: hsl(HUES[byId.get(e.target)?.group ?? "other"] ?? HUES.other, dark, true) }
        : { source: e.source, target: e.target, distance: 30, strength: 0.7, curvature: 0.16,
            color: hsl(HUES[byId.get(e.target)?.group ?? "other"] ?? HUES.other, dark, true) })
      : { source: e.source, target: e.target, distance: 90, strength: 0.02, curvature: 0.1, color: line });
    return { nodes, links, rings: ringsFor(g.nodes), byId };
  }, [view, overview, records, company, dark, ink, hideEmpty]);

  return (
    <ForceCanvas nodes={nodes} links={links} query={query} leftInset={leftInset} rings={rings} controls={controls} controlsAt={controlsAt} labelZoom={1.5} grid
      card={(id) => { const n = byId.get(id); return n ? <NodeCard n={n} company={company} /> : null; }}
      onClick={(id) => { const n = byId.get(id); if (n) onPick(n); }} />
  );
}

/** The hover card (GET-1466): what the node is, where it sits, when it last changed. */
function NodeCard({ n, company }: { n: BrainNode; company: string }) {
  if (n.kind === "company") return null;
  const folder = !!n.folder && !n.path;
  const where = n.kind === "record" ? (n.domain ?? "Account")
    : n.group === "brain" ? "The map and the team's rules"
    : folder ? `${n.count ?? 0} file${n.count === 1 ? "" : "s"}`
    : n.path?.split("/").slice(1, -1).map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(" / ") || company;
  const changed = n.at ? `${n.kind === "record" ? "worked on" : "updated"} ${when(n.at).toLowerCase()}` : null;
  const Icon = folder ? Folder : FileText;
  return (
    <div className="flex gap-3 rounded-xl border border-border/80 bg-popover/95 px-3.5 py-3 text-popover-foreground shadow-[0_12px_32px_-12px_rgba(0,0,0,0.35)] backdrop-blur-md">
      <span className="mt-0.5 inline-flex size-6 flex-shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/50 text-muted-foreground"><Icon className="size-3.5" /></span>
      <div className="min-w-0">
        <p className="truncate text-[13px] font-medium">{n.label}</p>
        <p className="mt-0.5 truncate text-[12px] text-muted-foreground">{where}</p>
        {(changed || n.proposed > 0) && <p className="mt-1 text-[11.5px] text-muted-foreground">{[changed, n.proposed > 0 ? `${n.proposed} suggested update${n.proposed === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ")}</p>}
      </div>
    </div>
  );
}
