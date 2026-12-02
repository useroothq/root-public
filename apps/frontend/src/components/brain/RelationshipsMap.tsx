// The Brain's Relationships view (GET-1583; the network was the floating Graph panel of GET-1174, opened
// from a sidebar switch). The people and accounts of the workspace and what connects them, drawn the way
// the Files map is: the dotted canvas, a hue per kind (accounts in COMPANY.md's blue, people in Personas'
// violet), larger the more they connect, zoom at the bottom right. Edges are where someone works, a named
// relationship (advisor, employer…), and facts that mention each other, thicker the more facts back them.
// Click a dot and its connections open in a card on the right; each connection opens to the relationship
// and the facts and quotes behind it. Find centres the map on one record, one to three hops out;
// Connect to… adds a link.
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, ArrowUpRight, Check, ChevronRight, Plus, Search, Settings2, User, X } from "lucide-react";
import { toast } from "sonner";
import { EntityAvatar } from "@/components/EntityAvatar";
import { ForceCanvas, type CanvasLink, type CanvasNode } from "@/components/graph/ForceCanvas";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { useTheme } from "@/contexts/ThemeContext";
import { day } from "@/lib/format";
import { cn } from "@/lib/utils";

interface NetNode { id: string; kind: "person" | "company"; name: string; domain: string | null; facts: number }
interface NetEdge { a: string; b: string; type: string; label: string; weight: number }
interface Net { nodes: NetNode[]; edges: NetEdge[]; center: string | null; types: string[] }
interface Evidence {
  relationships: { from: string; to: string; type: string; label: string; since: string | null }[];
  facts: { id: string; on: string; content: string; context: string | null; quote: string | null; at: string | null; title: string | null }[];
  talked?: { id: string; about: string; why: string | null; quote: string | null; at: string | null; title: string | null }[];
}

// The Files map's hues (components/brain/BrainMap.tsx): COMPANY.md's for accounts, Personas' for people.
const HUE = { company: [222, 47, 48], person: [252, 38, 56] } as const;
const hsl = ([h, s, l]: readonly number[], dark: boolean, tint = false) =>
  tint ? `hsla(${h}, ${s}%, ${dark ? l + 12 : l + 22}%, ${dark ? 0.8 : 0.85})` : `hsl(${h}, ${s}%, ${dark ? l + 14 : l}%)`;
const floating = "rounded-lg border border-border/70 bg-background/90 shadow-[0_1px_2px_rgba(0,0,0,0.05)] backdrop-blur-sm";

export function RelationshipsMap({ toolbarRight }: { toolbarRight?: React.ReactNode }) {
  const { ws, call } = useApi();
  const navigate = useNavigate();
  const { theme } = useTheme();
  const dark = theme === "dark";
  // Found with Find, the map centres on that record, one to three hops out; otherwise the workspace.
  const [focus, setFocus] = useState<string | null>(null);
  const [depth, setDepth] = useState(2);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [pair, setPair] = useState<string | null>(null);
  const local = !!focus;
  const net = useQuery({
    queryKey: ["network", ws, local ? focus : "all", local ? depth : 0], enabled: !!ws, staleTime: 30_000,
    queryFn: () => call<Net>(local ? `/api/network?center=${focus}&depth=${depth}` : "/api/network?all=1"),
  });
  useEffect(() => { setSelected(focus); setPair(null); }, [focus]);

  const nodes = net.data?.nodes ?? [];
  const edges = net.data?.edges ?? [];
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const degree = useMemo(() => {
    const d = new Map<string, number>();
    for (const e of edges) { d.set(e.a, (d.get(e.a) ?? 0) + 1); d.set(e.b, (d.get(e.b) ?? 0) + 1); }
    return d;
  }, [edges]);
  const canvasNodes: CanvasNode[] = useMemo(() => nodes.map((n) => {
    const deg = degree.get(n.id) ?? 0;
    const hue = HUE[n.kind] ?? HUE.person;
    const hub = deg >= 4 || n.kind === "company";
    return {
      id: n.id, label: n.name, color: n.id === focus ? (dark ? "#f2f3f5" : "#111317") : hsl(hue, dark, !hub),
      labelColor: hub ? hsl(hue, dark) : undefined,
      shape: "circle" as const, size: (n.kind === "company" ? 4 : 2.5) + Math.min(6, Math.sqrt(deg) * 1.4), hub,
      charge: -60 - Math.min(220, deg * 14), ring: null, labelAt: hub ? undefined : 1.3,
      tip: `${n.name}${n.kind === "company" ? " · account" : ""}${n.facts ? ` · ${n.facts} facts` : ""}`, keywords: n.domain ?? undefined,
    };
  }), [nodes, focus, degree, dark]);
  const canvasLinks: CanvasLink[] = useMemo(() => {
    const line = dark ? "rgba(242,243,245,0.11)" : "rgba(26,29,35,0.09)";
    return edges.map((e) => {
      const tint = e.type === "works_at" ? hsl(HUE.company, dark, true) : e.type.startsWith("rel:") ? hsl(HUE.person, dark, true) : line;
      return {
        source: e.a, target: e.b, color: tint, curvature: 0.12,
        distance: e.type === "works_at" ? 40 : e.type.startsWith("rel:") ? 70 : e.type === "talked_about" ? 110 : 90,
        strength: e.type === "mentions" || e.type === "talked_about" ? Math.min(0.6, 0.15 + e.weight * 0.08) : 0.5,
      };
    });
  }, [edges, dark]);

  const sel = selected ? byId.get(selected) ?? null : null;
  const conn = sel ? edges.filter((e) => e.a === sel.id || e.b === sel.id) : [];
  const neighbours = new Map<string, NetEdge[]>();
  for (const e of conn) { const o = e.a === sel!.id ? e.b : e.a; neighbours.set(o, [...(neighbours.get(o) ?? []), e]); }
  const find = (r: { id: string }) => { setFocus(r.id); setSelected(r.id); setPair(null); setQuery(""); };

  return (
    <section aria-label="Relationships" className="relative h-full w-full overflow-hidden">
      {net.isLoading ? <p className="px-8 py-8 text-[13px] text-muted-foreground">Loading…</p>
        : nodes.length ? <ForceCanvas nodes={canvasNodes} links={canvasLinks} query={query} selected={selected} controlsAt="right" labelZoom={1.5} grid
            onClick={(id) => { setSelected(id); setPair(null); }} onBackground={() => { setSelected(null); setPair(null); }} />
        : <div className="flex h-full items-center justify-center px-6"><p className="max-w-sm text-center text-[13px] text-muted-foreground">Nothing connects yet. Facts that name other people and accounts, and links you make, draw it.</p></div>}
      <p className="pointer-events-none absolute bottom-4 left-4 hidden text-[11.5px] text-muted-foreground/80 md:block">
        {local ? `Around ${byId.get(focus ?? "")?.name ?? "this record"}, ${depth} ${depth === 1 ? "hop" : "hops"} out` : "Accounts and people, and what connects them"} · Click a dot to see why
      </p>
      {/* Top left, as on Files: find a record (it centres the map there), then what to show. */}
      <div className="absolute left-4 top-4 flex items-start gap-1.5">
        <FindBox query={query} setQuery={setQuery} onPick={find} />
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" aria-label="What to show" title="What to show" className={cn(floating, "inline-flex size-8 items-center justify-center text-muted-foreground hover:text-foreground")}><Settings2 className="size-3.5" /></button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-56 p-2">
            <p className="px-1 pb-1 text-[11.5px] text-muted-foreground">Show</p>
            <div className="mb-2 inline-flex w-full rounded-md border border-border p-0.5 text-[12px]">
              <button type="button" disabled={!sel} onClick={() => sel && find(sel)} className={cn("h-6 flex-1 rounded px-2 disabled:opacity-40", local ? "bg-hover text-foreground" : "text-muted-foreground")}>Around a record</button>
              <button type="button" onClick={() => setFocus(null)} className={cn("h-6 flex-1 rounded px-2", !local ? "bg-hover text-foreground" : "text-muted-foreground")}>Everything</button>
            </div>
            {local && (
              <>
                <p className="px-1 pb-1 text-[11.5px] text-muted-foreground">Hops</p>
                <div className="inline-flex w-full rounded-md border border-border p-0.5 text-[12px]">
                  {[1, 2, 3].map((d) => (
                    <button key={d} type="button" onClick={() => setDepth(d)} className={cn("h-6 flex-1 rounded tabular-nums", depth === d ? "bg-hover text-foreground" : "text-muted-foreground")}>{d}</button>
                  ))}
                </div>
              </>
            )}
          </PopoverContent>
        </Popover>
        {local && <button type="button" onClick={() => setFocus(null)} className={cn(floating, "inline-flex h-8 items-center px-2.5 text-[12.5px] text-muted-foreground hover:text-foreground")}>Show everything</button>}
      </div>
      {toolbarRight}
      {/* The picked record and its connections: a card on the right, like the suggested updates. */}
      {sel && (
        <aside aria-label="Connections" className="absolute bottom-16 right-3 top-16 flex w-[min(400px,calc(100%-24px))] flex-col overflow-hidden rounded-xl border border-border/70 bg-card shadow-[0_16px_40px_-20px_rgba(20,20,18,0.3)]">
          <div className="flex justify-end px-2 pt-2">
            <button type="button" onClick={() => { setSelected(null); setPair(null); }} aria-label="Close" className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"><X className="size-4" /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
            <RecordHead node={sel} types={net.data?.types ?? []} onOpen={() => navigate(sel.kind === "company" ? `/companies/${sel.id}` : `/contacts/${sel.id}`)}
              onPick={(id) => { if (byId.has(id)) { setSelected(id); setPair(null); } else find({ id }); }} />
            <Suggested id={sel.id} />
            {!neighbours.size && <p className="text-[12.5px] text-muted-foreground">No connections yet.</p>}
            <ul className="flex flex-col">
              {[...neighbours].sort((x, y) => y[1].reduce((s, e) => s + e.weight, 0) - x[1].reduce((s, e) => s + e.weight, 0)).map(([other, es]) => {
                const o = byId.get(other);
                if (!o) return null;
                const openPair = pair === other;
                return (
                  <li key={other} className="border-b border-hairline last:border-0">
                    <button type="button" onClick={() => setPair(openPair ? null : other)} className="flex w-full items-center gap-2 py-1.5 text-left">
                      <ChevronRight className={cn("h-3 w-3 text-muted-foreground transition-transform", openPair && "rotate-90")} />
                      <span className="truncate text-[13px] text-foreground">{o.name}</span>
                      <span className="ml-auto flex flex-shrink-0 gap-1">
                        {es.map((e) => (
                          <span key={e.type} className={cn("rounded px-1.5 py-0.5 text-[11px]", e.type.startsWith("rel:") ? "bg-violet-500/10 text-violet-700 dark:text-violet-300" : e.type === "works_at" ? "bg-hover text-muted-foreground" : e.type === "talked_about" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-blue-500/10 text-blue-700 dark:text-blue-300")}>
                            {e.type === "mentions" ? `${e.weight} ${e.weight === 1 ? "fact" : "facts"}` : e.type === "talked_about" ? `talked about ×${e.weight}` : e.label}
                          </span>
                        ))}
                      </span>
                    </button>
                    {openPair && <EvidenceList a={sel.id} b={other} names={byId} />}
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>
      )}
    </section>
  );
}

function EvidenceList({ a, b, names }: { a: string; b: string; names: Map<string, NetNode> }) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const ev = useQuery({ queryKey: ["network-evidence", ws, a, b], enabled: !!ws, queryFn: () => call<Evidence>(`/api/network/evidence?a=${a}&b=${b}`) });
  const remove = async (r: Evidence["relationships"][number]) => {
    try {
      await call("/api/network/relationship/remove", { method: "POST", body: JSON.stringify({ from: r.from, to: r.to, type: r.type }) });
      toast("Relationship removed. It's kept in the history.");
      await cache.invalidateQueries({ queryKey: ["network"] });
      await ev.refetch();
    } catch { toast.error("Couldn't remove it."); }
  };
  if (ev.isLoading) return <p className="pb-2 pl-5 text-[12px] text-muted-foreground">Loading…</p>;
  const d = ev.data;
  return (
    <div className="flex flex-col gap-2 pb-2.5 pl-5">
      {(d?.relationships ?? []).map((r) => (
        <p key={`${r.type}:${r.from}`} className="flex items-center gap-1.5 text-[12.5px] text-foreground">
          <span>{names.get(r.from)?.name ?? "—"}</span>
          <span className="text-muted-foreground">{r.label}</span>
          <span>{names.get(r.to)?.name ?? "—"}</span>
          {r.type.startsWith("rel:") && (
            <button type="button" onClick={() => remove(r)} aria-label="Remove relationship" className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-hover hover:text-foreground"><X className="h-3 w-3" /></button>
          )}
        </p>
      ))}
      {(d?.facts ?? []).map((f) => (
        <div key={f.id} className="text-[12.5px] leading-relaxed">
          <p className="text-foreground/90">{f.content}</p>
          {f.quote && <p className="mt-0.5 border-l-2 border-foreground/15 pl-2 italic text-muted-foreground">“{f.quote}”</p>}
          <p className="mt-0.5 text-[11.5px] text-muted-foreground/70">on {names.get(f.on)?.name ?? "—"}{f.title ? ` · ${f.title}` : ""}{f.at ? ` · ${day(f.at)}` : ""}</p>
        </div>
      ))}
      {(d?.talked ?? []).map((t) => (
        <div key={t.id} className="text-[12.5px] leading-relaxed">
          <p className="text-foreground/90"><span className="text-emerald-700 dark:text-emerald-400">Talked about {names.get(t.about)?.name ?? "them"}:</span> {t.why}</p>
          {t.quote && <p className="mt-0.5 border-l-2 border-foreground/15 pl-2 italic text-muted-foreground">“{t.quote}”</p>}
          <p className="mt-0.5 text-[11.5px] text-muted-foreground/70">{t.title ?? "A call"}{t.at ? ` · ${day(t.at)}` : ""}</p>
        </div>
      ))}
      {!d?.relationships.length && !d?.facts.length && !d?.talked?.length && <p className="text-[12px] text-muted-foreground">Nothing behind this link yet.</p>}
    </div>
  );
}

/** Connect to…: a person or an account, and what they are to each other. */
function ConnectTo({ from, types }: { from: NetNode; types: string[] }) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<{ id: string; name: string } | null>(null);
  const [type, setType] = useState(types[0] ?? "colleague");
  const people = useQuery({ queryKey: ["connect-search", ws, "person", q], enabled: open && q.trim().length > 0,
    queryFn: () => call<{ results: { id: string; name: string; sub: string | null }[] }>(`/api/memory/unfiled/search?kind=person&q=${encodeURIComponent(q.trim())}`) });
  const accounts = useQuery({ queryKey: ["connect-search", ws, "company", q], enabled: open && q.trim().length > 0,
    queryFn: () => call<{ results: { id: string; name: string; sub: string | null }[] }>(`/api/memory/unfiled/search?kind=company&q=${encodeURIComponent(q.trim())}`) });
  const hits = [...(people.data?.results ?? []).map((r) => ({ ...r, kind: "person" as const })), ...(accounts.data?.results ?? []).map((r) => ({ ...r, kind: "company" as const }))]
    .filter((r) => r.id !== from.id).slice(0, 10);
  const save = async () => {
    if (!pick) return;
    try {
      await call("/api/network/relationship", { method: "POST", body: JSON.stringify({ from: from.id, to: pick.id, type }) });
      toast(`${from.name} → ${type} → ${pick.name}`);
      setOpen(false); setPick(null); setQ("");
      await cache.invalidateQueries({ queryKey: ["network"] });
    } catch { toast.error("Couldn't connect them."); }
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="inline-flex h-7 items-center gap-1 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover"><Plus className="h-3.5 w-3.5" />Connect to…</button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-2">
        {!pick ? (
          <>
            <label className="flex h-8 items-center gap-2 border-b border-hairline px-1 pb-1.5">
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="A person or an account"
                className="h-full w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/60" />
            </label>
            <div className="max-h-60 overflow-y-auto pt-1">
              {hits.map((h) => (
                <button key={h.id} type="button" onClick={() => setPick(h)} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover">
                  {h.kind === "company" ? <EntityAvatar kind="company" name={h.name} domain={h.sub} className="h-4 w-4 flex-shrink-0 rounded" textClassName="text-[8px] font-semibold" /> : <User className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />}
                  <span className="truncate">{h.name}</span>
                  {h.sub && <span className="ml-auto truncate text-[11.5px] text-muted-foreground">{h.sub}</span>}
                </button>
              ))}
              {q.trim() && !hits.length && (people.isSuccess || accounts.isSuccess) && <p className="px-2 py-1.5 text-[12.5px] text-muted-foreground">Nobody matches.</p>}
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-2 p-1">
            <p className="text-[12.5px] text-muted-foreground"><span className="text-foreground">{from.name}</span> is <span className="text-foreground">{pick.name}</span>'s…</p>
            <div className="flex flex-wrap gap-1">
              {types.map((t) => (
                <button key={t} type="button" onClick={() => setType(t)} className={cn("h-6 rounded-md border px-2 text-[12px]", type === t ? "border-foreground/40 bg-hover text-foreground" : "border-border text-muted-foreground hover:text-foreground")}>{t}</button>
              ))}
            </div>
            <div className="flex justify-end gap-1 pt-1">
              <button type="button" onClick={() => setPick(null)} className="h-7 rounded-md px-2 text-[12px] text-muted-foreground hover:text-foreground">Back</button>
              <button type="button" onClick={save} className="h-7 rounded-md bg-foreground px-3 text-[12px] font-medium text-background">Connect</button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

interface Card {
  id: string; kind: "person" | "company"; name: string; email: string | null; photo: string | null; domain: string | null; sub: string | null; summary: string | null;
  account?: { id: string; name: string; domain: string | null } | null;
}

/** The picked record: its face (photo or logo), name, what they are, and the one summary. */
function RecordHead({ node, types, onOpen, onPick }: { node: NetNode; types: string[]; onOpen: () => void; onPick: (id: string) => void }) {
  const { ws, call } = useApi();
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [node.id]);
  const card = useQuery({ queryKey: ["network-card", ws, node.id], enabled: !!ws, staleTime: 60_000,
    queryFn: () => call<Card>(`/api/network/card?id=${node.id}`) });
  const c = card.data;
  return (
    <div className="mb-3">
      <div className="flex items-center gap-2.5">
        <EntityAvatar kind={node.kind} name={c?.name ?? node.name} email={c?.email} domain={c?.domain ?? node.domain} photoUrl={c?.photo}
          className={cn("h-8 w-8 flex-shrink-0", node.kind === "company" ? "rounded-md" : "rounded-full")} textClassName="text-[11px] font-medium" />
        <div className="min-w-0">
          <button type="button" onClick={onOpen} title="Open the record" className="group flex max-w-full items-center gap-1 text-left">
            <span className="truncate text-[14px] font-semibold text-foreground">{c?.name ?? node.name}</span>
            <ArrowUpRight className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground group-hover:text-foreground" />
          </button>
          {(c?.sub || c?.account) && (
            <p className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
              {c.sub && <span className="truncate">{c.sub}</span>}
              {c.sub && c.account && <span className="text-muted-foreground/50">at</span>}
              {c.account && (
                <button type="button" onClick={() => onPick(c.account!.id)} title={`Show ${c.account.name}`}
                  className="inline-flex min-w-0 items-center gap-1 rounded-md border border-border/70 py-px pl-0.5 pr-1.5 text-foreground/85 hover:bg-hover">
                  <EntityAvatar kind="company" name={c.account.name} domain={c.account.domain} className="h-3.5 w-3.5 flex-shrink-0 rounded-[3px]" textClassName="text-[7px] font-semibold" />
                  <span className="truncate">{c.account.name}</span>
                </button>
              )}
            </p>
          )}
        </div>
        <span className="flex-1" />
        <ConnectTo from={node} types={types} />
      </div>
      {/* The record page's Summary card, small. */}
      {c?.summary && (
        <button type="button" onClick={() => setMore(!more)} className="mt-3 block w-full rounded-xl border border-border/70 bg-card px-3 py-2.5 text-left">
          <span className="block pb-1 text-[11.5px] text-muted-foreground">Summary</span>
          <span className={cn("block text-[12.5px] leading-relaxed text-foreground/90", !more && "line-clamp-4")}>{c.summary}</span>
        </button>
      )}
    </div>
  );
}

/** Find: any person or account in the workspace, not only the dots drawn now. Picking one centres the map on it. */
function FindBox({ query, setQuery, onPick }: { query: string; setQuery: (q: string) => void; onPick: (r: { id: string }) => void }) {
  const { ws, call } = useApi();
  const q = query.trim();
  const search = (kind: "person" | "company") => call<{ results: { id: string; name: string; sub: string | null }[] }>(`/api/memory/unfiled/search?kind=${kind}&q=${encodeURIComponent(q)}`)
    .then((r) => r.results.map((x) => ({ ...x, kind })));
  const hits = useQuery({ queryKey: ["graph-find", ws, q], enabled: !!ws && q.length > 0, staleTime: 30_000,
    queryFn: async () => { const [p, c] = await Promise.all([search("person"), search("company")]); return [...p, ...c].slice(0, 8); } });
  const [i, setI] = useState(0);
  useEffect(() => setI(0), [q]);
  const list = hits.data ?? [];
  return (
    <div className="w-[220px]">
      <label className={cn(floating, "flex h-8 items-center gap-2 px-2 text-[13px] focus-within:border-foreground/30")}>
        <Search className="size-3.5 flex-shrink-0 text-muted-foreground" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a person or account" aria-label="Find a person or account"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(i + 1, list.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(i - 1, 0)); }
            else if (e.key === "Enter" && list[i]) onPick(list[i]);
            else if (e.key === "Escape") setQuery("");
          }}
          className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70" />
      </label>
      {q && (list.length > 0 || hits.isSuccess) && (
        <div className="mt-1 rounded-md border border-border bg-card p-1 shadow-md">
          {list.map((h, k) => (
            <button key={h.id} type="button" onMouseEnter={() => setI(k)} onClick={() => onPick(h)}
              className={cn("flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[12.5px]", k === i && "bg-hover")}>
              {h.kind === "company" ? <EntityAvatar kind="company" name={h.name} domain={h.sub} className="h-4 w-4 flex-shrink-0 rounded" textClassName="text-[8px] font-semibold" /> : <User className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />}
              <span className="truncate">{h.name}</span>
              {h.sub && <span className="ml-auto truncate text-[11.5px] text-muted-foreground">{h.sub}</span>}
            </button>
          ))}
          {!list.length && <p className="px-2 py-1 text-[12px] text-muted-foreground">Nobody matches.</p>}
        </div>
      )}
    </div>
  );
}

interface Suggestion {
  from: string; to: string; type: string; from_name: string | null; to_name: string | null;
  evidence: { id: string; content: string; quote: string | null; title: string | null; at: string | null }[];
}

/** What the facts say two records are to each other: confirm, flip the direction, or turn it down. */
function Suggested({ id }: { id: string }) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const q = useQuery({ queryKey: ["network-suggestions", ws, id], enabled: !!ws, staleTime: 60_000,
    queryFn: () => call<{ suggestions: Suggestion[] }>(`/api/network/suggestions?id=${id}`).then((r) => r.suggestions) });
  const [flip, setFlip] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const list = q.data ?? [];
  if (!list.length) return null;
  const keyOf = (s: Suggestion) => `${s.from}|${s.to}|${s.type}`;
  const act = async (s: Suggestion, path: "relationship" | "relationship/dismiss") => {
    const k = keyOf(s);
    const [from, to] = flip.has(k) ? [s.to, s.from] : [s.from, s.to];
    setBusy(k);
    try {
      await call(`/api/network/${path}`, { method: "POST", body: JSON.stringify({ from, to, type: s.type }) });
      toast(path === "relationship" ? "Relationship saved" : "Turned down. It won't be suggested again.");
      await Promise.all([cache.invalidateQueries({ queryKey: ["network"] }), cache.invalidateQueries({ queryKey: ["network-suggestions"] })]);
    } catch { toast.error("Couldn't save."); } finally { setBusy(""); }
  };
  return (
    <div className="mb-3">
      <p className="mb-1 text-[11.5px] text-muted-foreground">Suggested</p>
      <ul className="flex flex-col gap-1.5">
        {list.map((s) => {
          const k = keyOf(s);
          const [a, b] = flip.has(k) ? [s.to_name, s.from_name] : [s.from_name, s.to_name];
          const e = s.evidence[0];
          return (
            <li key={k} className="rounded-md border border-dashed border-border px-2 py-1.5">
              <div className="flex items-center gap-1.5 text-[12.5px]">
                <span className="truncate text-foreground">{a}</span>
                <span className="flex-shrink-0 rounded bg-violet-500/10 px-1.5 py-0.5 text-[11px] text-violet-700 dark:text-violet-300">{s.type}</span>
                <span className="truncate text-foreground">{b}</span>
                <span className="flex-1" />
                <button type="button" title="The other way round" aria-label="Flip" onClick={() => setFlip((f) => { const n = new Set(f); if (n.has(k)) n.delete(k); else n.add(k); return n; })}
                  className="rounded p-1 text-muted-foreground hover:bg-hover hover:text-foreground"><ArrowLeftRight className="h-3 w-3" /></button>
                <button type="button" disabled={busy === k} title="Confirm" aria-label="Confirm" onClick={() => void act(s, "relationship")}
                  className="rounded p-1 text-muted-foreground hover:bg-hover hover:text-foreground"><Check className="h-3.5 w-3.5" /></button>
                <button type="button" disabled={busy === k} title="Not that" aria-label="Turn down" onClick={() => void act(s, "relationship/dismiss")}
                  className="rounded p-1 text-muted-foreground hover:bg-hover hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
              </div>
              {e && (
                <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-muted-foreground" title={e.quote ? `“${e.quote}”` : undefined}>
                  {e.content}{e.title ? ` · ${e.title}` : ""}{e.at ? ` · ${day(e.at)}` : ""}{s.evidence.length > 1 ? ` · +${s.evidence.length - 1} more` : ""}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
