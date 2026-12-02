// The force-graph canvas of /graph (GET-473): the network and the claims views draw
// the same way, so what a square, a dot or a lit neighbourhood means is learnt once.
//
// The canvas knows shapes, sizes and forces; each view decides what its nodes are. The layout runs,
// settles and stops; dragging a node pins it; hovering lights a node and its neighbours and dims
// the rest; labels show on hubs, on hover, on a search match and once zoomed in.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ForceGraph2D, { type ForceGraphMethods } from "react-force-graph-2d";
import { Maximize2, Minus, Plus } from "lucide-react";
import { useTheme } from "@/contexts/ThemeContext";

export interface CanvasNode {
  id: string;
  label: string;
  color: string;
  /** square = a hub that groups things; ring = drawn as an outline (nothing there yet). */
  shape?: "circle" | "square" | "ring";
  /** Base radius; grows a little with the number of links. */
  size: number;
  hub?: boolean;
  /** Push on the neighbours (negative repels). */
  charge: number;
  /** Faded (dormant, not current). */
  faint?: boolean;
  /** A thin outer ring, e.g. a decision maker. */
  ring?: string | null;
  tip?: string;
  /** Matched by the search box besides the label. */
  keywords?: string;
  /** The zoom past which this node's name shows (else the canvas's labelZoom): a big graph opens
   *  calm and names its layers as you zoom in, as the Memory graph does (GET-1279). */
  labelAt?: number;
  /** A logo drawn in the circle (an account's favicon); the coloured dot until it loads. */
  image?: string | null;
  /** The distance from the middle this node settles at (a radial layout, e.g. by recency); null: free. */
  radius?: number | null;
  /** How hard it is held at that distance (0..1, default 0.8). */
  radialStrength?: number;
  /** Held in the middle (the company in a radial layout). */
  pinned?: boolean;
  /** A soft glow round the node, in this colour (the company in the GTM Brain's graph). */
  glow?: string | null;
  /** The label's colour and weight, when not the canvas's own (a hub's section colour). */
  labelColor?: string;
}
/** A labelled circle drawn behind a radial layout (Today, This week, ...). */
export interface CanvasRing { r: number; label: string }
export interface CanvasLink {
  source: string; target: string; distance: number; strength: number; color?: string;
  /** How far the line bows, 0 straight (GET-1500): a folder's lines to its files read as branches. */
  curvature?: number;
}

interface GNode extends CanvasNode { deg: number; r: number; x?: number; y?: number; fx?: number | null; fy?: number | null }
interface GLink { source: string | GNode; target: string | GNode; distance: number; strength: number; color?: string; curvature?: number }

const sid = (x: string | GNode) => (typeof x === "string" ? x : x.id);

// Logos, loaded once per URL for the whole page. `null` while loading or when the image failed.
// Every mounted canvas listens, so one that mounts while a logo is still loading repaints too.
const logos = new Map<string, HTMLImageElement | null>();
const logoListeners = new Set<() => void>();
function logo(url: string): HTMLImageElement | null {
  if (logos.has(url)) return logos.get(url)!;
  logos.set(url, null);
  const img = new Image();
  img.onload = () => { logos.set(url, img); for (const f of logoListeners) f(); };
  img.src = url;
  return null;
}
const LOGO_SCALE = 1.35;

/**
 * A gentle pull toward the middle. With no hub to hang from, a graph of many small groups (an account
 * and its one or two people) has nothing holding the groups together, and repulsion sends them
 * off-screen until zoom-to-fit makes every one a speck. This keeps them in one readable field.
 */
function centerPull(strength: number) {
  let nodes: GNode[] = [];
  const force = (alpha: number) => {
    for (const n of nodes) {
      const v = n as GNode & { vx?: number; vy?: number };
      v.vx = (v.vx ?? 0) - (n.x ?? 0) * strength * alpha;
      v.vy = (v.vy ?? 0) - (n.y ?? 0) * strength * alpha;
    }
  };
  force.initialize = (ns: GNode[]) => { nodes = ns; };
  return force;
}
/** Holds each node with a `radius` at that distance from the middle: a radial layout (GET-1416). */
function radialHold() {
  let nodes: GNode[] = [];
  const force = (alpha: number) => {
    for (const n of nodes) {
      if (n.radius == null || n.fx != null) continue;
      const v = n as GNode & { vx?: number; vy?: number };
      const x = n.x ?? 0, y = n.y ?? 0, d = Math.hypot(x, y) || 1e-3;
      const k = ((n.radius - d) / d) * (n.radialStrength ?? 0.8) * alpha;
      v.vx = (v.vx ?? 0) + x * k;
      v.vy = (v.vy ?? 0) + y * k;
    }
  };
  force.initialize = (ns: GNode[]) => { nodes = ns; };
  return force;
}
/** The radius a node is drawn at: a loaded logo sits in a slightly larger disc. */
const drawnR = (n: { r: number; image?: string | null }) => (n.image && logos.get(n.image) ? n.r * LOGO_SCALE : n.r);

// The canvas colour of the graph surface, light and dark (matches the Relationships graph before it).
export const GRAPH_BG = { light: "#ffffff", dark: "#0a0a0a" }; // the app's own black (GET-1630)

/** How long a new node takes to grow in. */
const GROW_MS = 520;

export function ForceCanvas({ nodes, links, query, onClick, selected = null, onBackground, controls = true, centerOn = null, labelZoom = 2.4, leftInset = 0, rings = null, controlsAt = "left", linkDots = false, grid = false, card = null }: {
  nodes: CanvasNode[]; links: CanvasLink[]; query: string; onClick?: (id: string) => void;
  /** Stays lit, with its neighbours, while nothing is hovered. */
  selected?: string | null; onBackground?: () => void;
  /** The zoom buttons; off for a small canvas such as the local graph. */
  controls?: boolean;
  /** Pan to this node; a new object each time, so picking the same node twice pans twice. */
  centerOn?: { id: string } | null;
  /** Every name shows once zoomed past this (a small panel wants it sooner). */
  labelZoom?: number;
  /** Pixels on the left covered by something on top (Home's counts): the fit lands right of them,
   *  and the graph can still be dragged underneath. */
  leftInset?: number;
  /** Circles drawn behind the nodes, round the middle, each with its label (a recency layout). */
  rings?: CanvasRing[] | null;
  /** Where the zoom buttons sit; on the right they show the zoom in percent too; "stack" is +, −, fit
   *  stacked in the bottom-right corner, like Pancake's Brain graph (the full-bleed Brain overview). */
  controlsAt?: "left" | "right" | "stack";
  /** A dotted backdrop, Swan-style (GET-1466). */
  grid?: boolean;
  /** A hover card for a node, in place of the plain tooltip (GET-1466). */
  card?: ((id: string) => ReactNode) | null;
  /** A small dot at the middle of each link (the GTM Brain's graph). */
  linkDots?: boolean;
}) {
  const { theme } = useTheme();
  const dark = theme === "dark";
  const ink = dark ? { fg: "#f2f3f5", muted: "rgba(242,243,245,0.55)", link: "rgba(242,243,245,0.14)", lit: "rgba(242,243,245,0.6)", dim: "rgba(242,243,245,0.04)" }
    : { fg: "#1a1d23", muted: "rgba(26,29,35,0.55)", link: "rgba(26,29,35,0.13)", lit: "rgba(26,29,35,0.55)", dim: "rgba(26,29,35,0.04)" };
  const bg = dark ? GRAPH_BG.dark : GRAPH_BG.light;

  const wrap = useRef<HTMLDivElement>(null);
  const fg = useRef<ForceGraphMethods<GNode, GLink>>();
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [hover, setHover] = useState<string | null>(null);
  const [cardAt, setCardAt] = useState<{ id: string; x: number; y: number } | null>(null);
  // Bumped when a logo arrives, so the canvas repaints with it even after the layout has settled.
  const [, setLogoTick] = useState(0);
  useEffect(() => {
    const f = () => setLogoTick((t) => t + 1);
    logoListeners.add(f);
    return () => { logoListeners.delete(f); };
  }, []);
  const fitted = useRef(false);
  const fit = useCallback((ms: number) => {
    fg.current?.zoomToFit(ms, 56);
    setTimeout(() => {
      const g = fg.current; const z0 = g?.zoom(); if (!g || !z0) return;
      const w = wrap.current?.clientWidth ?? 0;
      const inset = w > 0 && leftInset > 0 && leftInset < w * 0.7 ? leftInset : 0;
      const z = Math.min(2.5, inset ? z0 * (w - inset) / w : z0);
      if (z !== z0) g.zoom(z, 200);
      if (inset) { const c = g.centerAt() as unknown as { x: number; y: number }; g.centerAt(c.x - inset / 2 / z, c.y, 200); }
    }, ms + 20);
  }, [leftInset]);
  const zoomBy = (f: number) => { const z = fg.current?.zoom(); if (z) fg.current?.zoom(z * f, 200); };
  const [zoomPct, setZoomPct] = useState(100);

  useEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el); setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Where each node was, so a graph that grows (the research screen, GET-1418) keeps its layout and
  // the new nodes settle in, instead of the whole picture starting over.
  const placed = useRef(new Map<string, { x?: number; y?: number; vx?: number; vy?: number; fx?: number; fy?: number }>());
  // When each node first showed: one that joins a graph already drawn grows in (GET-1504), so a find
  // landing on the research map reads as "new thing added". The first drawing does not animate.
  const born = useRef(new Map<string, number>());
  const data = useMemo(() => {
    const first = born.current.size === 0;
    for (const n of nodes) if (!born.current.has(n.id)) born.current.set(n.id, first ? 0 : performance.now());
    const byId = new Map<string, GNode>(nodes.map((n) => {
      const was = placed.current.get(n.id);
      const keep = was && !n.pinned ? { x: was.x, y: was.y, vx: was.vx, vy: was.vy, fx: was.fx, fy: was.fy } : {};
      return [n.id, { ...n, deg: 0, r: n.size, ...keep, ...(n.pinned ? { x: 0, y: 0, fx: 0, fy: 0 } : {}) }];
    }));
    const ls: GLink[] = links.filter((l) => byId.has(l.source) && byId.has(l.target) && l.source !== l.target).map((l) => ({ ...l }));
    for (const l of ls) { byId.get(l.source as string)!.deg++; byId.get(l.target as string)!.deg++; }
    for (const n of byId.values()) n.r = n.size + Math.min(6, Math.sqrt(n.deg) * (n.hub ? 0.9 : 0.4));
    placed.current = byId as unknown as typeof placed.current;
    return { nodes: [...byId.values()], links: ls };
  }, [nodes, links]);

  const adj = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const n of data.nodes) m.set(n.id, new Set());
    for (const l of data.links) { const a = sid(l.source), b = sid(l.target); m.get(a)?.add(b); m.get(b)?.add(a); }
    return m;
  }, [data]);

  const q = query.trim().toLowerCase();
  const focus = hover ?? selected;
  const lit = useMemo(() => (focus && adj.has(focus) ? new Set([focus, ...adj.get(focus)!]) : null), [focus, adj]);
  const matchIds = useMemo(() => (q
    ? new Set(data.nodes.filter((n) => n.label.toLowerCase().includes(q) || (n.keywords ?? "").toLowerCase().includes(q)).map((n) => n.id))
    : null), [q, data]);

  useEffect(() => {
    const g = fg.current; if (!g) return;
    const charge = g.d3Force("charge") as unknown as { strength: (f: (n: GNode) => number) => void; distanceMax?: (d: number) => void } | undefined;
    charge?.strength((n: GNode) => n.charge);
    charge?.distanceMax?.(420);
    const radial = data.nodes.some((n) => n.radius != null);
    g.d3Force("pull", centerPull(radial ? 0.005 : 0.05) as never);
    g.d3Force("radial", (radial ? radialHold() : null) as never);
    const lk = g.d3Force("link") as unknown as { distance: (f: (l: GLink) => number) => { strength: (f: (l: GLink) => number) => void } } | undefined;
    lk?.distance((l: GLink) => l.distance).strength((l: GLink) => l.strength);
    fitted.current = false;
    g.d3ReheatSimulation();
    const t = setTimeout(() => fit(300), 900);
    return () => clearTimeout(t);
  }, [data, fit]);

  // A node picked outside the canvas (the record panel's lists) is brought into view. Only then:
  // a click on the canvas is already in view, and a re-layout must not pan to a stale position.
  const dataRef = useRef(data); dataRef.current = data;
  useEffect(() => {
    if (!centerOn) return;
    const n = dataRef.current.nodes.find((x) => x.id === centerOn.id);
    if (n?.x != null && n.y != null) fg.current?.centerAt(n.x, n.y, 500);
  }, [centerOn]);

  const draw = (n: GNode, ctx: CanvasRenderingContext2D, scale: number) => {
    const x = n.x ?? 0, y = n.y ?? 0;
    const age = performance.now() - (born.current.get(n.id) ?? 0);
    if (age < GROW_MS) {
      // Ease out from nothing, overshooting a touch, then the node draws as usual.
      const t = age / GROW_MS, k = Math.max(0.05, 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2));
      ctx.save(); ctx.translate(x, y); ctx.scale(k, k); ctx.translate(-x, -y);
      drawNode(n, ctx, scale, x, y);
      ctx.restore();
      return;
    }
    drawNode(n, ctx, scale, x, y);
  };
  const drawNode = (n: GNode, ctx: CanvasRenderingContext2D, scale: number, x: number, y: number) => {
    const dim = (lit && !lit.has(n.id)) || (matchIds && !matchIds.has(n.id) && !lit);
    const a = dim ? 0.1 : n.faint ? 0.5 : 1;
    if (n.glow && !dim) {
      const g = ctx.createRadialGradient(x, y, n.r * 0.6, x, y, n.r * 4.2);
      g.addColorStop(0, n.glow); g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.globalAlpha = 1; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, n.r * 4.2, 0, 2 * Math.PI); ctx.fill();
    }
    ctx.globalAlpha = a;
    ctx.beginPath();
    if (n.shape === "square") {
      const s = n.r * 1.7, rr = s * 0.28;
      ctx.moveTo(x - s / 2 + rr, y - s / 2); ctx.arcTo(x + s / 2, y - s / 2, x + s / 2, y + s / 2, rr); ctx.arcTo(x + s / 2, y + s / 2, x - s / 2, y + s / 2, rr);
      ctx.arcTo(x - s / 2, y + s / 2, x - s / 2, y - s / 2, rr); ctx.arcTo(x - s / 2, y - s / 2, x + s / 2, y - s / 2, rr);
      ctx.fillStyle = n.color; ctx.fill();
    } else if (n.shape === "ring") {
      ctx.arc(x, y, n.r, 0, 2 * Math.PI); ctx.fillStyle = bg; ctx.fill(); ctx.strokeStyle = n.color; ctx.lineWidth = Math.max(1.2 / scale, n.r * 0.28); ctx.stroke();
    } else {
      const img = n.image ? logo(n.image) : null;
      const r = drawnR(n);
      ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.fillStyle = img ? "#ffffff" : n.color; ctx.fill();
      if (img) {
        ctx.save(); ctx.beginPath(); ctx.arc(x, y, r * 0.78, 0, 2 * Math.PI); ctx.clip();
        ctx.drawImage(img, x - r * 0.78, y - r * 0.78, r * 1.56, r * 1.56); ctx.restore();
        ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.strokeStyle = ink.link; ctx.lineWidth = 0.8 / scale; ctx.stroke();
      }
    }
    if (n.ring) { ctx.beginPath(); ctx.arc(x, y, drawnR(n) + 1.6, 0, 2 * Math.PI); ctx.strokeStyle = n.ring; ctx.lineWidth = 1.1 / scale; ctx.stroke(); }
    if (matchIds?.has(n.id) && !lit) {
      ctx.beginPath(); ctx.arc(x, y, drawnR(n) + 3 / scale + 1.5, 0, 2 * Math.PI);
      ctx.strokeStyle = "#d4a017"; ctx.lineWidth = 1.6 / scale; ctx.stroke();
    }
    // A lit neighbourhood names its small nodes only when there are few (GET-1286): a topic with thirty
    // points piled thirty labels on one spot. Hover a point, or zoom in, to read it.
    const litLabel = !!lit?.has(n.id) && (n.id === focus || (n.labelAt ?? 0) < 3 || lit.size <= 8);
    const showLabel = n.hub || litLabel || (matchIds?.has(n.id) ?? false) || scale > (n.labelAt ?? labelZoom);
    if (showLabel && !dim) {
      const fs = (n.hub ? 11 : 10.5) / scale;
      ctx.font = `${n.hub ? 500 : 400} ${fs}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
      let text = n.label; const max = n.hub ? 32 : 48; if (text.length > max) text = `${text.slice(0, max - 1)}…`;
      ctx.textAlign = "center"; ctx.textBaseline = "top";
      ctx.globalAlpha = dim ? 0.1 : 1;
      const below = drawnR(n);
      ctx.fillStyle = bg; ctx.fillText(text, x + 0.4 / scale, y + below + 2.4 / scale);
      ctx.fillStyle = n.labelColor ?? (n.hub ? ink.fg : ink.muted); ctx.fillText(text, x, y + below + 2 / scale);
    }
    ctx.globalAlpha = 1;
  };

  // The rings of a radial layout, under the nodes: a thin circle each, its label at the top.
  const drawRings = (ctx: CanvasRenderingContext2D, scale: number) => {
    if (!rings?.length) return;
    ctx.save();
    for (const ring of rings) {
      ctx.beginPath(); ctx.arc(0, 0, ring.r, 0, 2 * Math.PI);
      ctx.strokeStyle = dark ? "rgba(242,243,245,0.09)" : "rgba(26,29,35,0.08)"; ctx.lineWidth = 1 / scale;
      ctx.setLineDash([3 / scale, 4 / scale]); ctx.stroke();
      ctx.setLineDash([]);
      const fs = 10 / scale;
      ctx.font = `400 ${fs}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const w = ctx.measureText(ring.label).width + 8 / scale;
      ctx.fillStyle = bg; ctx.fillRect(-w / 2, -ring.r - fs * 0.7, w, fs * 1.4);
      ctx.fillStyle = dark ? "rgba(242,243,245,0.45)" : "rgba(26,29,35,0.42)"; ctx.fillText(ring.label, 0, -ring.r);
    }
    ctx.restore();
  };

  const btn = "flex h-8 w-8 items-center justify-center rounded-[9px] border border-border bg-background/90 text-muted-foreground shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:text-foreground";
  return (
    <div ref={wrap} className="absolute inset-0" onMouseLeave={() => { setHover(null); setCardAt(null); }}
      style={grid ? { backgroundColor: bg, backgroundImage: `radial-gradient(${dark ? "rgba(242,243,245,0.09)" : "rgba(26,29,35,0.10)"} 1px, transparent 1.2px)`, backgroundSize: "22px 22px" } : { background: bg }}>
      <ForceGraph2D<GNode, GLink>
        ref={fg}
        width={size.w} height={size.h}
        graphData={data}
        backgroundColor={grid ? "rgba(0,0,0,0)" : bg}
        nodeId="id"
        nodeRelSize={1}
        nodeVal={(n) => n.r * n.r}
        nodeLabel={(n) => (card ? "" : n.tip ?? n.label)}
        nodeCanvasObject={draw}
        nodePointerAreaPaint={(n, color, ctx) => { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(n.x ?? 0, n.y ?? 0, drawnR(n) + 2, 0, 2 * Math.PI); ctx.fill(); }}
        linkColor={(l) => {
          if (!lit) return l.color ?? ink.link;
          return sid(l.source) === focus || sid(l.target) === focus ? (l.color ?? ink.lit) : ink.dim;
        }}
        linkWidth={(l) => (lit && (sid(l.source) === focus || sid(l.target) === focus) ? 1.2 : 0.6)}
        linkCurvature={(l) => l.curvature ?? 0}
        cooldownTicks={260}
        d3AlphaDecay={0.022}
        d3VelocityDecay={0.38}
        warmupTicks={40}
        onEngineStop={() => { if (!fitted.current) { fitted.current = true; fit(400); } }}
        onNodeHover={(n) => {
          setHover(n ? n.id : null);
          if (!card || !n || n.x == null || n.y == null) { setCardAt(null); return; }
          const p = fg.current?.graph2ScreenCoords(n.x, n.y);
          setCardAt(p ? { id: n.id, x: p.x, y: p.y } : null);
        }}
        onNodeClick={(n) => onClick?.(n.id)}
        onBackgroundClick={() => onBackground?.()}
        onNodeDragEnd={(n) => { if (n.pinned) { n.fx = 0; n.fy = 0; return; } n.fx = n.x; n.fy = n.y; }}
        onRenderFramePre={rings?.length ? drawRings : undefined}
        linkCanvasObjectMode={linkDots ? () => "after" : undefined}
        linkCanvasObject={linkDots ? (l, ctx, scale) => {
          const s = l.source as GNode, t = l.target as GNode;
          if (s.x == null || t.x == null || s.y == null || t.y == null) return;
          const on = !lit || sid(l.source) === focus || sid(l.target) === focus;
          ctx.globalAlpha = on ? 0.9 : 0.15;
          ctx.beginPath(); ctx.arc((s.x + t.x) / 2, (s.y + t.y) / 2, 1.1 / Math.max(0.6, scale) + 0.4, 0, 2 * Math.PI);
          ctx.fillStyle = l.color ?? ink.link; ctx.fill(); ctx.globalAlpha = 1;
        } : undefined}
        onZoom={(t) => { if (controlsAt === "right") setZoomPct(Math.round(t.k * 100)); setCardAt(null); }}
        minZoom={0.2}
        maxZoom={8}
      />
      {card && cardAt && (() => {
        const body = card(cardAt.id);
        if (!body) return null;
        const left = Math.min(cardAt.x + 18, size.w - 300);
        return <div className="pointer-events-none absolute z-10 w-[280px] animate-in fade-in-0 zoom-in-95 duration-100" style={{ left: Math.max(8, left), top: Math.max(8, cardAt.y - 28) }}>{body}</div>;
      })()}
      {controls && controlsAt === "right" && <div className="absolute bottom-3 right-3 flex items-center gap-1 rounded-[10px] border border-border bg-background/90 p-0.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <button className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground" onClick={() => zoomBy(1 / 1.4)} title="Zoom out" aria-label="Zoom out"><Minus className="h-3.5 w-3.5" /></button>
        <span className="min-w-[38px] text-center text-[11.5px] tabular-nums text-muted-foreground">{zoomPct}%</span>
        <button className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground" onClick={() => zoomBy(1.4)} title="Zoom in" aria-label="Zoom in"><Plus className="h-3.5 w-3.5" /></button>
        <button className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground" onClick={() => fit(400)} title="Fit" aria-label="Fit"><Maximize2 className="h-3.5 w-3.5" /></button>
      </div>}
      {controls && controlsAt === "stack" && <div className="absolute bottom-4 right-4 flex flex-col overflow-hidden rounded-[10px] border border-border bg-background/90 shadow-[0_1px_2px_rgba(0,0,0,0.04)] backdrop-blur-sm">
        <button className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:bg-hover hover:text-foreground" onClick={() => zoomBy(1.4)} title="Zoom in" aria-label="Zoom in"><Plus className="h-3.5 w-3.5" /></button>
        <button className="flex h-8 w-8 items-center justify-center border-t border-border/70 text-muted-foreground hover:bg-hover hover:text-foreground" onClick={() => zoomBy(1 / 1.4)} title="Zoom out" aria-label="Zoom out"><Minus className="h-3.5 w-3.5" /></button>
        <button className="flex h-8 w-8 items-center justify-center border-t border-border/70 text-muted-foreground hover:bg-hover hover:text-foreground" onClick={() => fit(400)} title="Fit" aria-label="Fit"><Maximize2 className="h-3.5 w-3.5" /></button>
      </div>}
      {controls && controlsAt === "left" && <div className="absolute bottom-4 left-4 flex gap-1.5">
        <button className={btn} onClick={() => zoomBy(1 / 1.4)} title="Zoom out"><Minus className="h-3.5 w-3.5" /></button>
        <button className={btn} onClick={() => fit(400)} title="Fit"><Maximize2 className="h-3.5 w-3.5" /></button>
        <button className={btn} onClick={() => zoomBy(1.4)} title="Zoom in"><Plus className="h-3.5 w-3.5" /></button>
      </div>}
    </div>
  );
}
