// Data model > Visualizer (GET-1113, GET-1114, GET-1115): the model as a canvas, in the
// direction of Twenty's data model and Supabase's schema visualizer. Every object is a card: its
// relationships first (the other object's icon and the relationship's name), then its fields with
// their type, the long tail folded. A line runs from the relationship's own row to the object it
// points at. Cards drag; where they sit is remembered per workspace; Auto layout lays them out again.
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import ReactFlow, {
  Background, BackgroundVariant, Handle, MiniMap, Position, useEdgesState, useNodesState, useReactFlow, ReactFlowProvider,
  type Edge, type Node, type NodeProps,
} from "reactflow";
import "reactflow/dist/style.css";
import dagre from "dagre";
import { ArrowUpRight, ChevronDown, ChevronUp, KeyRound, LayoutGrid, Maximize2, Minus, Plus, Search, Sparkles } from "lucide-react";
import { TYPE_ICON, objectIcon } from "@/components/table/fieldIcons";
import type { LinkDef, ObjectDef } from "@/hooks/useFields";
import type { FieldDef, FieldType } from "@/lib/fieldsModel";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";

const CARD_W = 272;
const HEAD_H = 44;
const ROW_H = 30;
const FOLD_AT = 6;
const TYPE_SHORT: Record<FieldType, string> = {
  text: "text", number: "number", currency: "currency", date: "date", boolean: "bool", select: "select", multi_select: "multi", url: "url", email: "email", phone: "phone",
  lookup: "lookup", rollup: "rollup",
};
// One tint per object, so a line's two ends read as the same pair at a glance.
const TINTS = [
  "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  "bg-rose-500/15 text-rose-600 dark:text-rose-400",
  "bg-violet-500/15 text-violet-600 dark:text-violet-400",
  "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  "bg-teal-500/15 text-teal-600 dark:text-teal-400",
  "bg-pink-500/15 text-pink-600 dark:text-pink-400",
  "bg-sky-500/15 text-sky-600 dark:text-sky-400",
];
const BUILTIN_TINT: Record<string, number> = { company: 0, person: 1, deal: 2 };
function tintOf(key: string, order: string[]) {
  if (key in BUILTIN_TINT) return TINTS[BUILTIN_TINT[key]];
  const i = order.filter((k) => !(k in BUILTIN_TINT)).indexOf(key);
  return TINTS[3 + (Math.max(i, 0) % (TINTS.length - 3))];
}

interface RelRow { id: string; label: string; other: string; many: boolean; out: boolean; custom: boolean }
interface CardData {
  object: ObjectDef;
  tint: string;
  rels: RelRow[];
  fields: FieldDef[];
  open: boolean;
  dim: boolean;
  active: boolean;
  iconOf: (key: string) => ReturnType<typeof objectIcon>;
  tintOf: (key: string) => string;
  onToggle: (key: string) => void;
  onOpen: (key: string) => void;
}

const cardHeight = (rels: number, fields: number, open: boolean) =>
  HEAD_H + rels * ROW_H + Math.min(fields, open ? fields : FOLD_AT) * ROW_H + (fields > FOLD_AT ? ROW_H : 0) + 8;

const hidden = "!h-2 !w-2 !min-h-0 !min-w-0 !border-0 !bg-transparent";

const ObjectCard = memo(function ObjectCard({ data }: NodeProps<CardData>) {
  const t = useT();
  const { object: o, tint, rels, fields, open, dim, active } = data;
  const Icon = objectIcon(o.icon);
  const shown = open ? fields : fields.slice(0, FOLD_AT);
  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border bg-card text-[12.5px] shadow-[0_1px_2px_rgba(20,20,18,0.06),0_4px_16px_-8px_rgba(20,20,18,0.12)] transition-[opacity,border-color] duration-150",
        active ? "border-foreground/35" : "border-border",
        dim && "opacity-35",
      )}
      style={{ width: CARD_W }}
    >
      <Handle type="target" position={Position.Left} id="in" className={hidden} style={{ top: HEAD_H / 2 }} />
      <Handle type="target" position={Position.Right} id="in-r" className={hidden} style={{ top: HEAD_H / 2 }} />
      <div className="flex items-center gap-2 border-b border-hairline px-3" style={{ height: HEAD_H }}>
        <span className={cn("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md", tint)}>
          <Icon className="h-3.5 w-3.5" strokeWidth={2} />
        </span>
        <span className="truncate text-[13px] font-semibold text-foreground">{o.plural}</span>
        {o.records != null && <span className="shrink-0 tabular-nums text-muted-foreground">· {o.records.toLocaleString(appLocale())}</span>}
        <span className="flex-1" />
        <button type="button" onClick={() => data.onOpen(o.key)} title={t("dataModel.diagram.open", { name: o.plural })} aria-label={t("dataModel.diagram.open", { name: o.plural })}
          className="nodrag inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
          <ArrowUpRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {rels.map((r) => {
        const OtherIcon = data.iconOf(r.other);
        return (
          <div key={r.id} className="relative flex items-center gap-2 border-b border-hairline/70 px-3" style={{ height: ROW_H }}>
            <span className={cn("inline-flex h-4 w-4 shrink-0 items-center justify-center rounded", data.tintOf(r.other))}>
              <OtherIcon className="h-2.5 w-2.5" strokeWidth={2.25} />
            </span>
            <span className="truncate text-foreground">{r.label}</span>
            <span className="flex-1" />
            <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{r.many ? t("dataModel.diagram.many") : t("dataModel.diagram.one")}</span>
            {r.out && (
              <>
                <Handle type="source" position={Position.Right} id={`${r.id}`} className={hidden} style={{ top: "50%" }} />
                <Handle type="source" position={Position.Left} id={`${r.id}-l`} className={hidden} style={{ top: "50%" }} />
              </>
            )}
          </div>
        );
      })}

      <div className="py-0.5">
        {shown.map((f) => {
          const T = f.key === "name" ? KeyRound : TYPE_ICON[f.type];
          return (
            <div key={f.key} className="flex items-center gap-2 px-3" style={{ height: ROW_H }} title={f.description || undefined}>
              <T className={cn("h-3.5 w-3.5 shrink-0", f.key === "name" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")} strokeWidth={1.75} />
              <span className={cn("truncate", f.standard ? "text-foreground/85" : "text-foreground")}>{f.label}</span>
              {f.filled_by === "ai" && <Sparkles className="h-3 w-3 shrink-0 text-violet-500" aria-label={t("dataModel.diagram.filledByAi")} />}
              <span className="flex-1" />
              <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{TYPE_SHORT[f.type]}</span>
            </div>
          );
        })}
        {fields.length > FOLD_AT && (
          <button type="button" onClick={() => data.onToggle(o.key)}
            className="nodrag flex w-full items-center gap-1.5 px-3 text-left text-muted-foreground transition-colors hover:text-foreground" style={{ height: ROW_H }}>
            {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {open ? t("dataModel.diagram.fewerFields") : t("dataModel.diagram.moreFields", { count: fields.length - FOLD_AT })}
          </button>
        )}
      </div>
    </div>
  );
});

const nodeTypes = { object: ObjectCard };

function relRows(o: ObjectDef, links: LinkDef[], pluralOf: (k: string) => string): RelRow[] {
  const out: RelRow[] = [];
  for (const l of links) {
    if (l.from_object === o.key) out.push({ id: `out:${l.key}`, label: l.label, other: l.to_object, many: l.cardinality === "many", out: true, custom: !l.standard });
    if (l.to_object === o.key && l.from_object !== o.key) out.push({ id: `in:${l.key}`, label: l.inverse_label || pluralOf(l.from_object), other: l.from_object, many: true, out: false, custom: !l.standard });
  }
  return out;
}

/** Left to right, built-ins first; heights from what each card shows. */
function autoLayout(cards: { key: string; h: number }[], links: LinkDef[]) {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 56, ranksep: 120, marginx: 40, marginy: 40 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const c of cards) g.setNode(c.key, { width: CARD_W, height: c.h });
  for (const l of links) if (l.from_object !== l.to_object && g.hasNode(l.from_object) && g.hasNode(l.to_object)) g.setEdge(l.from_object, l.to_object);
  dagre.layout(g);
  const out: Record<string, { x: number; y: number }> = {};
  for (const c of cards) { const n = g.node(c.key); out[c.key] = { x: n.x - CARD_W / 2, y: n.y - c.h / 2 }; }
  return out;
}

function Canvas({ objects, links, layoutKey, onOpen }: {
  objects: ObjectDef[]; links: LinkDef[]; layoutKey: string; onOpen: (key: string) => void;
}) {
  const t = useT();
  const flow = useReactFlow();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const order = useMemo(() => objects.map((o) => o.key), [objects]);
  const pluralOf = useCallback((k: string) => objects.find((o) => o.key === k)?.plural ?? k, [objects]);
  const iconOf = useCallback((k: string) => objectIcon(objects.find((o) => o.key === k)?.icon), [objects]);
  const tint = useCallback((k: string) => tintOf(k, order), [order]);
  const toggle = useCallback((k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; }), []);

  const cards = useMemo(() => objects.map((o) => {
    const rels = relRows(o, links, pluralOf);
    const fields = o.fields.filter((f) => !f.archived_at);
    return { o, rels, fields, h: cardHeight(rels.length, fields.length, open.has(o.key)) };
  }), [objects, links, pluralOf, open]);

  const saved = useMemo<Record<string, { x: number; y: number }>>(() => {
    try { return JSON.parse(localStorage.getItem(layoutKey) ?? "{}"); } catch { return {}; }
  }, [layoutKey]);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>(() => {
    const auto = autoLayout(cards.map((c) => ({ key: c.o.key, h: cardHeight(c.rels.length, c.fields.length, false) })), links);
    return { ...auto, ...saved };
  });
  // A new object lands where the layout would put it.
  useEffect(() => {
    if (cards.every((c) => positions[c.o.key])) return;
    const auto = autoLayout(cards.map((c) => ({ key: c.o.key, h: c.h })), links);
    setPositions((p) => ({ ...auto, ...p }));
  }, [cards, links, positions]);
  const remember = (p: Record<string, { x: number; y: number }>) => { try { localStorage.setItem(layoutKey, JSON.stringify(p)); } catch { /* storage off */ } };

  const neighbours = useMemo(() => {
    if (!focus) return null;
    const s = new Set([focus]);
    for (const l of links) { if (l.from_object === focus) s.add(l.to_object); if (l.to_object === focus) s.add(l.from_object); }
    return s;
  }, [focus, links]);

  const built: Node<CardData>[] = useMemo(() => cards.map((c) => ({
    id: c.o.key, type: "object", position: positions[c.o.key] ?? { x: 0, y: 0 },
    data: {
      object: c.o, tint: tint(c.o.key), rels: c.rels, fields: c.fields, open: open.has(c.o.key),
      dim: !!neighbours && !neighbours.has(c.o.key), active: focus === c.o.key,
      iconOf, tintOf: tint, onToggle: toggle, onOpen,
    },
  })), [cards, positions, tint, open, neighbours, focus, iconOf, toggle, onOpen]);

  const builtEdges: Edge[] = useMemo(() => links.filter((l) => positions[l.from_object] && positions[l.to_object]).map((l) => {
    const a = positions[l.from_object]; const b = positions[l.to_object];
    const self = l.from_object === l.to_object;
    const leftward = !self && b.x + CARD_W / 2 < a.x;
    const lit = focus && (l.from_object === focus || l.to_object === focus);
    const stroke = lit ? "hsl(var(--foreground) / 0.7)" : "hsl(var(--muted-foreground) / 0.45)";
    return {
      id: l.key, source: l.from_object, target: l.to_object,
      sourceHandle: leftward ? `out:${l.key}-l` : `out:${l.key}`,
      targetHandle: self ? "in-r" : leftward ? "in-r" : "in",
      type: "smoothstep", animated: false,
      style: { stroke, strokeWidth: lit ? 1.6 : 1.2, strokeDasharray: l.standard ? undefined : "5 4", opacity: focus && !lit ? 0.25 : 1 },
      pathOptions: { borderRadius: 10, offset: self ? 28 : 20 },
    } as Edge;
  }), [links, positions, focus]);

  const [nodes, setNodes, onNodesChange] = useNodesState<CardData>(built);
  const [edges, setEdges, onEdgesChange] = useEdgesState(builtEdges);
  useEffect(() => { setNodes(built); }, [built, setNodes]);
  useEffect(() => { setEdges(builtEdges); }, [builtEdges, setEdges]);

  const relayout = () => {
    const p = autoLayout(cards.map((c) => ({ key: c.o.key, h: c.h })), links);
    setPositions(p);
    remember(p);
    setTimeout(() => flow.fitView({ padding: 0.15, duration: 300 }), 30);
  };
  const find = (text: string) => {
    setQ(text);
    const s = text.trim().toLowerCase();
    const hit = s ? objects.find((o) => o.plural.toLowerCase().includes(s) || o.label.toLowerCase().includes(s)) : null;
    setFocus(hit?.key ?? null);
    if (hit) flow.fitView({ nodes: [{ id: hit.key }], padding: 1.2, duration: 300, maxZoom: 1.1 });
  };

  return (
    <div className="relative h-[680px] w-full">
      <ReactFlow
        nodes={nodes} edges={edges} nodeTypes={nodeTypes}
        onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
        onNodeDragStop={(_, n) => setPositions((p) => { const next = { ...p, [n.id]: n.position }; remember(next); return next; })}
        onNodeClick={(_, n) => setFocus((f) => (f === n.id ? null : n.id))}
        onPaneClick={() => setFocus(null)}
        nodesConnectable={false} edgesFocusable={false} elementsSelectable={false}
        fitView fitViewOptions={{ padding: 0.15 }} minZoom={0.25} maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
        className="bg-[hsl(var(--background))]"
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="hsl(var(--muted-foreground) / 0.28)" />
        <MiniMap pannable zoomable position="bottom-right" nodeBorderRadius={6}
          nodeColor="hsl(var(--muted-foreground) / 0.35)" maskColor="hsl(var(--background) / 0.7)"
          className="!m-3 !h-[96px] !w-[150px] overflow-hidden rounded-lg !border !border-border !bg-card" />
      </ReactFlow>

      {/* Toolbar */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 p-3">
        <label className="pointer-events-auto flex h-8 w-[220px] items-center gap-2 rounded-lg border border-border bg-card px-2.5 text-muted-foreground shadow-sm focus-within:border-foreground/30">
          <Search className="h-3.5 w-3.5 shrink-0" />
          <input value={q} onChange={(e) => find(e.target.value)} placeholder={t("dataModel.diagram.find")}
            className="h-full w-full bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground" />
        </label>
        <span className="flex-1" />
        <div className="pointer-events-auto flex items-center overflow-hidden rounded-lg border border-border bg-card shadow-sm">
          <button type="button" onClick={() => flow.zoomOut({ duration: 150 })} aria-label={t("dataModel.diagram.zoomOut")} className="inline-flex h-8 w-8 items-center justify-center text-muted-foreground hover:bg-hover hover:text-foreground"><Minus className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={() => flow.zoomIn({ duration: 150 })} aria-label={t("dataModel.diagram.zoomIn")} className="inline-flex h-8 w-8 items-center justify-center border-l border-hairline text-muted-foreground hover:bg-hover hover:text-foreground"><Plus className="h-3.5 w-3.5" /></button>
          <button type="button" onClick={() => flow.fitView({ padding: 0.15, duration: 300 })} aria-label={t("dataModel.diagram.fit")} className="inline-flex h-8 w-8 items-center justify-center border-l border-hairline text-muted-foreground hover:bg-hover hover:text-foreground"><Maximize2 className="h-3.5 w-3.5" /></button>
        </div>
        <button type="button" onClick={relayout}
          className="pointer-events-auto inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-[12.5px] font-medium text-foreground shadow-sm hover:bg-hover">
          <LayoutGrid className="h-3.5 w-3.5 text-muted-foreground" /> {t("dataModel.diagram.autoLayout")}
        </button>
      </div>

      {/* Legend */}
      <div className="pointer-events-none absolute bottom-0 left-0 flex flex-wrap items-center gap-x-4 gap-y-1 p-3 text-[11.5px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><KeyRound className="h-3 w-3 text-amber-600 dark:text-amber-400" /> {t("dataModel.diagram.name")}</span>
        <span className="inline-flex items-center gap-1.5"><Sparkles className="h-3 w-3 text-violet-500" /> {t("dataModel.diagram.filledByAi")}</span>
        <span className="inline-flex items-center gap-1.5"><svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" strokeWidth="1.3" /></svg> {t("dataModel.diagram.builtIn")}</span>
        <span className="inline-flex items-center gap-1.5"><svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="currentColor" strokeWidth="1.3" strokeDasharray="4 3" /></svg> {t("dataModel.diagram.customRel")}</span>
      </div>
    </div>
  );
}

export function SchemaDiagram(props: { objects: ObjectDef[]; links: LinkDef[]; layoutKey: string; onOpen: (key: string) => void }) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
