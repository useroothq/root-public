// The Memory view of /graph (GET-1275): everything we keep in memory, as a constellation.
//
// Each topic the workspace talks about (grown by the reader, no fixed list) is a hub; each belief, a
// consolidated statement of where something stands, is a dot hanging off its topic; each person or
// account a belief is about is a small node tied to its dots. So a topic many people talk about
// pulls them together, and a person shows which topics they come up in. The panel reads the pick:
// a topic's beliefs by person, newest first; a belief and its record; a record's topics.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowUpRight, X } from "lucide-react";
import { ForceCanvas, type CanvasLink, type CanvasNode } from "./ForceCanvas";
import { useGraphApi } from "./graphApi";

type Topic = { id: string; name: string; description: string | null; group: string | null; fact_count: number; last_said_at: string | null; beliefs: number };
type Belief = { id: string; topic_id: string; from: { id: string; name: string | null }[]; text: string; proof_count: number; last_said_at: string | null };
type Data = { topics: Topic[]; beliefs: Belief[] };

// The old Graph panel's look (GET-1174): quiet grey dots, darker and larger the more they hold,
// thin light lines. Groups are the darkest hubs, topics dark, people mid, each point a small dot.
const DOT = { point: "#a3a3a3", record: "#737373", topic: "#404040", group: "#111111" };
const LINE = "rgba(115,115,115,0.28)";
const LINE_SOFT = "rgba(115,115,115,0.12)";
const daysSince = (iso: string | null) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 86_400_000)) : null; };
const ago = (iso: string | null) => { const d = daysSince(iso); return d == null ? null : d <= 0 ? "today" : d < 14 ? `${d}d ago` : d < 60 ? `${Math.round(d / 7)}w ago` : `${Math.round(d / 30)}mo ago`; };

/**
 * `groups`: only topics in these groups (the Memory page's filter); null shows every group.
 * `onPick` (Home, GET-1362): a click hands over what was picked instead of opening the side panel.
 */
export type MemoryPick = { kind: "topic"; id: string } | { kind: "record"; id: string } | { kind: "point"; id: string; topicId: string };
export function MemoryGraph({ search, groups = null, onPick, leftInset = 0 }: { search: string; groups?: Set<string> | null; onPick?: (p: MemoryPick) => void; leftInset?: number }) {
  const q = useGraphApi<Data>("memory-constellation", "/api/memory-topics/constellation");
  const [focus, setFocus] = useState<string | null>(null);
  const [centerOn, setCenterOn] = useState<{ id: string } | null>(null);
  const pick = (id: string | null) => {
    if (onPick && id) {
      if (id.startsWith("topic:")) return onPick({ kind: "topic", id: id.slice(6) });
      if (id.startsWith("rec:")) return onPick({ kind: "record", id: id.slice(4) });
      if (id.startsWith("group:")) { setCenterOn({ id }); return; }
      const b = q.data?.beliefs.find((x) => x.id === id);
      if (b) return onPick({ kind: "point", id, topicId: b.topic_id });
    }
    setFocus(id); if (id) setCenterOn({ id });
  };

  const model = useMemo(() => {
    const d = q.data;
    if (!d) return null;
    const topics = [...d.topics].filter((t) => !groups || groups.has(t.group ?? "Other")).sort((a, b) => b.beliefs - a.beliefs);
    const keep = new Set(topics.map((t) => t.id));
    const beliefs = d.beliefs.filter((b) => keep.has(b.topic_id));
    const color = new Map(topics.map((t) => [t.id, DOT.topic]));
    const records = new Map<string, string>();
    for (const b of beliefs) for (const f of b.from) records.set(f.id, f.name ?? "Unnamed");
    return { topics, beliefs, color, records };
  }, [q.data, groups]);

  const { nodes, links } = useMemo(() => {
    const nodes: CanvasNode[] = [], links: CanvasLink[] = [];
    if (!model) return { nodes, links };
    const groups = new Map<string, number>();
    for (const t of model.topics) if (t.group) groups.set(t.group, (groups.get(t.group) ?? 0) + 1);
    for (const [g, n] of groups) nodes.push({ id: `group:${g}`, label: g, color: DOT.group, size: 5 + Math.min(4, Math.sqrt(n) * 1.2), hub: true, charge: -320, tip: `${g} · ${n} ${n === 1 ? "topic" : "topics"}` });
    for (const t of model.topics) {
      nodes.push({ id: `topic:${t.id}`, label: t.name, color: DOT.topic, size: 3 + Math.min(4, Math.sqrt(t.beliefs) * 1.1), labelAt: 1.4, charge: -160,
        tip: `${t.name} · ${t.beliefs} ${t.beliefs === 1 ? "point" : "points"}`, keywords: `${t.description ?? ""} ${t.group ?? ""}` });
      if (t.group) links.push({ source: `topic:${t.id}`, target: `group:${t.group}`, distance: 55, strength: 0.5, color: LINE });
    }
    for (const b of model.beliefs) {
      nodes.push({ id: b.id, label: b.text.length > 60 ? `${b.text.slice(0, 57)}…` : b.text, color: DOT.point, size: 1.4 + Math.min(1.8, Math.sqrt(b.proof_count) * 0.5),
        labelAt: 4.5, charge: -14, faint: (daysSince(b.last_said_at) ?? 0) > 60, tip: b.text, keywords: `${b.text} ${b.from.map((f) => f.name).join(" ")}` });
      links.push({ source: b.id, target: `topic:${b.topic_id}`, distance: 22, strength: 0.6, color: LINE });
      for (const f of b.from) links.push({ source: b.id, target: `rec:${f.id}`, distance: 70, strength: 0.03, color: LINE_SOFT });
    }
    for (const [id, name] of model.records) nodes.push({ id: `rec:${id}`, label: name, color: DOT.record, size: 3, labelAt: 2.2, charge: -100, tip: name });
    return { nodes, links };
  }, [model]);

  const topic = focus?.startsWith("topic:") ? model?.topics.find((t) => `topic:${t.id}` === focus) ?? null : null;
  const record = focus?.startsWith("rec:") ? focus.slice(4) : null;
  const belief = focus && !topic && !record ? model?.beliefs.find((b) => b.id === focus) ?? null : null;

  return (
    <>
      <div className="relative min-h-0 min-w-0 flex-1">
        {q.isLoading ? <p className="p-6 text-[13px] text-muted-foreground">Loading…</p>
          : q.error ? <p className="p-6 text-[13px] text-muted-foreground">Could not load memory.</p>
          : !nodes.length ? <p className="p-6 text-[13px] text-muted-foreground">Nothing in memory yet. Open a person's Profile to build their topics.</p>
          : <ForceCanvas nodes={nodes} links={links} query={search} selected={focus} onClick={pick} onBackground={() => setFocus(null)} centerOn={centerOn} leftInset={leftInset} />}
      </div>
      {/* Only what was picked: the canvas is the overview, the filter narrows it (GET-1279). */}
      {model && (topic || record || belief) && (
        <aside className="flex h-[45%] w-full flex-shrink-0 flex-col overflow-hidden border-t border-hairline bg-background md:h-auto md:w-[360px] md:border-l md:border-t-0">
          {topic ? <TopicPanel topic={topic} beliefs={model.beliefs.filter((b) => b.topic_id === topic.id)} color={model.color.get(topic.id)!} setFocus={pick} />
            : record ? <RecordPanel id={record} name={model.records.get(record) ?? ""} beliefs={model.beliefs.filter((b) => b.from.some((f) => f.id === record))} topics={model.topics} color={model.color} setFocus={pick} />
            : <BeliefPanel belief={belief!} topic={model.topics.find((t) => t.id === belief!.topic_id) ?? null} color={model.color.get(belief!.topic_id)!} setFocus={pick} />}
        </aside>
      )}
    </>
  );
}

function Close({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label="Close" className="rounded-md p-1 text-muted-foreground hover:bg-hover hover:text-foreground">
      <X className="size-3.5" />
    </button>
  );
}

function Dot({ color, square = false }: { color: string; square?: boolean }) {
  return <span className={square ? "h-2 w-2 flex-shrink-0 rounded-[2px]" : "mt-[6px] h-1.5 w-1.5 flex-shrink-0 rounded-full"} style={{ background: color }} />;
}

function BeliefRow({ b, color, who, setFocus }: { b: Belief; color: string; who?: boolean; setFocus: (id: string) => void }) {
  return (
    <button type="button" onClick={() => setFocus(b.id)} className="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-hover">
      <Dot color={color} />
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] leading-snug text-foreground/90">{b.text}</span>
        <span className="block pt-0.5 text-[11px] text-muted-foreground">{[who ? b.from.map((f) => f.name).filter(Boolean).join(", ") : null, ago(b.last_said_at), `${b.proof_count} ${b.proof_count === 1 ? "fact" : "facts"}`].filter(Boolean).join(" · ")}</span>
      </span>
    </button>
  );
}

function TopicPanel({ topic, beliefs, color, setFocus }: { topic: Topic; beliefs: Belief[]; color: string; setFocus: (id: string | null) => void }) {
  const list = [...beliefs].sort((x, y) => String(y.last_said_at ?? "").localeCompare(String(x.last_said_at ?? "")));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex items-start gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-[15px] font-medium leading-snug tracking-[-0.01em] text-foreground"><Dot color={color} square />{topic.name}</p>
          {topic.description && <p className="pt-1 text-[12px] text-muted-foreground">{topic.description}</p>}
        </div>
        <Close onClick={() => setFocus(null)} />
      </div>
      <div className="px-2 pb-3">
        {list.map((b) => <BeliefRow key={b.id} b={b} color={color} who setFocus={setFocus} />)}
      </div>
    </div>
  );
}

function BeliefPanel({ belief, topic, color, setFocus }: { belief: Belief; topic: Topic | null; color: string; setFocus: (id: string | null) => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex items-start gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          {topic && <button type="button" onClick={() => setFocus(`topic:${topic.id}`)} className="flex items-center gap-1.5 text-[12px] text-muted-foreground hover:text-foreground"><Dot color={color} square />{topic.name}</button>}
          <p className="pt-1.5 text-[14px] leading-relaxed text-foreground">{belief.text}</p>
          <p className="pt-1 text-[11.5px] text-muted-foreground">{[ago(belief.last_said_at), `${belief.proof_count} ${belief.proof_count === 1 ? "fact" : "facts"}`].filter(Boolean).join(" · ")}</p>
        </div>
        <Close onClick={() => setFocus(null)} />
      </div>
      {belief.from.length > 0 && (
        <div className="px-2">
          <span className="block px-2 pb-0.5 text-[11.5px] font-medium text-muted-foreground">From</span>
          {belief.from.map((f) => (
            <button key={f.id} type="button" onClick={() => setFocus(`rec:${f.id}`)} className="block w-full rounded-lg px-2 py-1 text-left text-[12.5px] text-foreground hover:bg-hover">{f.name ?? "Unnamed"}</button>
          ))}
        </div>
      )}
    </div>
  );
}

function RecordPanel({ id, name, beliefs, topics, color, setFocus }: { id: string; name: string; beliefs: Belief[]; topics: Topic[]; color: Map<string, string>; setFocus: (id: string | null) => void }) {
  const navigate = useNavigate();
  const mine = topics.map((t) => ({ t, list: beliefs.filter((b) => b.topic_id === t.id).sort((x, y) => String(y.last_said_at ?? "").localeCompare(String(x.last_said_at ?? ""))) }))
    .filter((x) => x.list.length).sort((a, b) => String(b.list[0].last_said_at ?? "").localeCompare(String(a.list[0].last_said_at ?? "")));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex items-start gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <button type="button" onClick={() => navigate(`/contacts/${id}`)} className="group flex max-w-full items-center gap-1 text-left" title="Open">
            <span className="truncate text-[15px] font-medium tracking-[-0.01em] text-foreground">{name}</span>
            <ArrowUpRight className="size-3.5 flex-shrink-0 text-muted-foreground group-hover:text-foreground" />
          </button>
          <span className="block text-[12px] text-muted-foreground">{mine.length} {mine.length === 1 ? "topic" : "topics"}</span>
        </div>
        <Close onClick={() => setFocus(null)} />
      </div>
      <div className="px-2 pb-3">
        {mine.map(({ t, list }) => (
          <div key={t.id} className="pb-2">
            <button type="button" onClick={() => setFocus(`topic:${t.id}`)} className="flex items-center gap-1.5 px-2 pb-0.5 pt-2 text-[11.5px] font-medium text-muted-foreground hover:text-foreground"><Dot color={color.get(t.id)!} square />{t.name}</button>
            {list.map((b) => <BeliefRow key={b.id} b={b} color={color.get(t.id)!} setFocus={setFocus} />)}
          </div>
        ))}
      </div>
    </div>
  );
}
