// /memory (GET-1276): what the workspace keeps in memory, by topic.
//
// Topics: the list on the left (Company and Competitors pinned on top, then every topic, the most
// recently talked about first); the picked topic's page on the right: where it stands, what changed,
// what is open, then what each person or account said, newest first, each line opening to how it
// changed. Graph: the same topics as a constellation. The topic is in the URL (?topic=).
import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ChevronRight, LockKeyhole } from "lucide-react";
import { PageToolbar } from "@/components/ui/page-top-bar";
import { ViewTabs } from "@/components/ui/view-tabs";
import { MemoryGraph } from "@/components/graph/MemoryGraph";
import { useGraphApi } from "@/components/graph/graphApi";
import { day } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EntityAvatar } from "@/components/EntityAvatar";
import { PointSourcesCard } from "@/components/memory/PointSourcesCard";
import { TagEditor } from "@/components/memory/TagEditor";
import { SendToLinear } from "@/components/memory/SendToLinear";
import { ThisChanged } from "@/components/memory/ThisChanged";
import { canSendToLinear, tagLabel } from "@/components/memory/pulseTagList";
import { Block, FindBox, GroupFilter, KeyPeople, Lines, TagFilter } from "@/components/memory/PulseToolbar";

type TopicRow = { id: string; name: string; description: string | null; group: string | null; beliefs: number; records: number; last_said_at: string | null; tags?: Record<string, number> };
type Belief = { id: string; text: string; proof_count: number; last_said_at: string | null; tags?: string[]; history: { text: string; last_said_at: string | null }[];
  /** Only you: from your own private conversation (2026-11-17). */ private?: boolean;
  /** Whose conversation a shared point came from, when it is not yours. */ from_call_of?: string | null; from_channel?: string | null };
type From = { id: string; name: string | null; kind: "person" | "company" | null; email?: string | null; domain?: string | null; photo_url?: string | null; left?: boolean };
type Point = Belief & { from: From[] };
type Page = { id: string; name: string; description: string | null; group: string | null; summary: { about?: string | null; headline?: string | null; now: string; changes: string[]; open: string[]; outdated?: string[] } | null;
  summary_at: string | null; stale: boolean; writing: boolean; points: Point[]; only_you?: Point[] };

const FOLD_KEY = "root.memory.folded";

export default function MemoryPage() {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "graph" ? "graph" : "topics";
  const [search, setSearch] = useState("");
  // The groups shown (GET-1279): one filter for the list and the graph. Null is every group.
  const [groups, setGroups] = useState<Set<string> | null>(null);
  // Kinds of statement (GET-1298): empty is every point; "Objection" alone is the playbook list.
  const [kinds, setKinds] = useState<Set<string>>(new Set());
  const all = useGraphApi<{ topics: TopicRow[] }>("memory-topics", "/api/memory-topics/topics");
  const groupNames = useMemo(() => {
    const n = new Map<string, number>();
    for (const t of all.data?.topics ?? []) { const g = t.group ?? "Other"; n.set(g, (n.get(g) ?? 0) + 1); }
    return [...n].sort((a, b) => a[0].localeCompare(b[0]));
  }, [all.data]);
  const kindCounts = useMemo(() => {
    const n = new Map<string, number>();
    for (const t of all.data?.topics ?? []) for (const [k, c] of Object.entries(t.tags ?? {})) n.set(k, (n.get(k) ?? 0) + c);
    return n;
  }, [all.data]);
  const setView = (v: "topics" | "graph") => {
    const next = new URLSearchParams(params);
    if (v === "topics") next.delete("view"); else next.set("view", v);
    setParams(next, { replace: true });
  };
  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      <PageToolbar>
        <ViewTabs<"topics" | "graph"> aria-label="Memory views" value={view} onChange={setView}
          options={[{ value: "topics", label: "Pulse" }, { value: "graph", label: "Graph" }]} />
        <div className="hidden flex-1 sm:block" />
        {/* Two filters (GET-1313): Groups picks which topics show; Tags picks which kinds of point. */}
        <GroupFilter names={groupNames} value={groups} onChange={setGroups} />
        {view === "topics" && <TagFilter counts={kindCounts} value={kinds} onChange={setKinds} />}
        <FindBox value={search} onChange={setSearch} />
      </PageToolbar>
      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        {view === "graph" ? <MemoryGraph search={search} groups={groups} /> : <Topics search={search} groups={groups} kinds={kinds} />}
      </div>
    </div>
  );
}

function Topics({ search, groups, kinds }: { search: string; groups: Set<string> | null; kinds: Set<string> }) {
  const [params, setParams] = useSearchParams();
  const q = useGraphApi<{ topics: TopicRow[] }>("memory-topics", "/api/memory-topics/topics");
  const s = search.trim().toLowerCase();
  const kindCount = (t: TopicRow) => [...kinds].reduce((n, k) => n + (t.tags?.[k] ?? 0), 0);
  const topics = useMemo(() => (q.data?.topics ?? []).filter((t) => (!groups || groups.has(t.group ?? "Other"))
    && (!kinds.size || [...kinds].some((k) => (t.tags?.[k] ?? 0) > 0))
    && (!s || t.name.toLowerCase().includes(s) || (t.description ?? "").toLowerCase().includes(s))), [q.data, s, groups, kinds]);
  // Groups fold (GET-1280), remembered on this device.
  const [folded, setFolded] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]")); } catch { return new Set(); } });
  const toggleGroup = (g: string) => setFolded((cur) => {
    const next = new Set(cur);
    if (next.has(g)) next.delete(g); else next.add(g);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...next])); } catch { /* storage off */ }
    return next;
  });
  const picked = params.get("topic") ?? topics[0]?.id ?? null;
  const pick = (id: string) => { const next = new URLSearchParams(params); next.set("topic", id); setParams(next, { replace: true }); };

  // By group (GET-1277): the company first, then competitors, then the rest by what moved last.
  const grouped = useMemo(() => {
    const by = new Map<string, TopicRow[]>();
    for (const t of topics) { const g = t.group ?? "Other"; by.set(g, [...(by.get(g) ?? []), t]); }
    const rank = (g: string) => (g === "Company" ? 0 : g === "Competitors" ? 1 : g === "Other" ? 3 : 2);
    return [...by].sort((a, b) => rank(a[0]) - rank(b[0]) || String(b[1][0]?.last_said_at ?? "").localeCompare(String(a[1][0]?.last_said_at ?? "")));
  }, [topics]);
  return (
    <>
      <nav className="flex max-h-[40%] w-full flex-shrink-0 flex-col overflow-y-auto border-b border-hairline px-2 py-3 md:max-h-none md:w-[300px] md:border-b-0 md:border-r">
        {q.isLoading ? <p className="px-2.5 text-[12.5px] text-muted-foreground">Loading…</p>
          : q.error ? <p className="px-2.5 text-[12.5px] text-muted-foreground">Could not load the pulse.</p>
          : !topics.length ? <p className="px-2.5 text-[12.5px] text-muted-foreground">Nothing in the pulse yet. It is built from calls as they are read.</p>
          : grouped.map(([g, list]) => (
            <div key={g} className="pb-2">
              <button type="button" onClick={() => toggleGroup(g)} aria-expanded={!folded.has(g)}
                className="flex w-full items-center gap-1 rounded-md px-2.5 py-1 text-left text-[12px] font-medium text-muted-foreground hover:text-foreground">
                <ChevronRight className={cn("size-3 transition-transform", !folded.has(g) && "rotate-90")} />
                {g} <span className="font-normal tabular-nums">{list.length}</span>
              </button>
              {!folded.has(g) && list.map((t) => (
                <button key={t.id} type="button" onClick={() => pick(t.id)}
                  className={cn("flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left transition-colors", picked === t.id ? "bg-hover" : "hover:bg-hover/60")}>
                  <span className="flex w-full items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{t.name}</span>
                    <span className="flex-shrink-0 text-[11.5px] tabular-nums text-muted-foreground">{day(t.last_said_at)}</span>
                  </span>
                  <span className="text-[11.5px] text-muted-foreground">{kinds.size
                    ? `${kindCount(t)} ${kinds.size === 1 ? tagLabel([...kinds][0]).toLowerCase() : "matching"}${kindCount(t) === 1 || kinds.size > 1 ? "" : "s"}`
                    : `${t.records} ${t.records === 1 ? "record" : "records"} · ${t.beliefs} ${t.beliefs === 1 ? "point" : "points"}`}</span>
                </button>
              ))}
            </div>
          ))}
      </nav>
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {picked ? <TopicPage key={picked} id={picked} kinds={kinds} /> : null}
      </main>
    </>
  );
}

function TopicPage({ id, kinds }: { id: string; kinds: Set<string> }) {
  const navigate = useNavigate();
  const q = useGraphApi<Page>(`memory-topic-${id}`, `/api/memory-topics/topic/${id}`);
  const p = q.data;
  if (q.isLoading) return <p className="p-8 text-[13px] text-muted-foreground">Loading…</p>;
  if (q.error || !p) return <p className="p-8 text-[13px] text-muted-foreground">Could not load this topic.</p>;
  const openRecord = (f: From) => navigate(f.kind === "company" ? `/companies/${f.id}` : `/contacts/${f.id}`);
  return (
    <article className="max-w-[780px] px-6 py-7 md:px-10">
      <h1 className="text-[22px] font-semibold tracking-[-0.015em] text-foreground">{p.name}</h1>
      {(p.summary?.about || p.description) && <p className="max-w-[620px] pt-1 text-[13.5px] leading-relaxed text-muted-foreground">{p.summary?.about || p.description}</p>}
      <People people={uniqueFrom(p.points)} updated={p.summary_at} updating={p.writing || p.stale} open={openRecord} />
      <ThisChanged topicId={p.id} className="mt-3" />

      {p.summary ? (
        <div className="mt-6 space-y-5 border-t border-hairline pt-5">
          {p.summary.headline && <p className="text-[17px] font-medium leading-snug tracking-[-0.01em] text-foreground">{p.summary.headline}</p>}
          <Block title="Where it stands"><p className="text-[14px] leading-relaxed text-foreground/90">{p.summary.now}</p></Block>
          <KeyPeople people={keyPeople(p.points)} open={openRecord} />
          {p.summary.changes.length > 0 && <Block title="Timeline"><Lines items={[...p.summary.changes].reverse()} /></Block>}
          {p.summary.open.length > 0 && <Block title="Open"><Lines items={p.summary.open} /></Block>}
        </div>
      ) : (
        <p className="mt-6 border-t border-hairline pt-5 text-[13px] text-muted-foreground">{p.writing || p.stale ? "Writing where this stands. Open it again in a minute." : "Nothing written for this topic yet."}</p>
      )}

      {p.points.length > 0 && (
        <Points points={kinds.size ? p.points.filter((b) => (b.tags ?? []).some((t) => kinds.has(t))) : p.points} outdated={new Set(p.summary?.outdated ?? [])} open={openRecord}
          title={kinds.size ? [...kinds].map(tagLabel).join(", ") : "Memories"} />
      )}
      {(p.only_you?.length ?? 0) > 0 && (
        <Points points={kinds.size ? p.only_you!.filter((b) => (b.tags ?? []).some((t) => kinds.has(t))) : p.only_you!} outdated={new Set()} open={openRecord} title="Only you" />
      )}
    </article>
  );
}

/** The people on most of a topic's points, most first (GET-1355). Pure. */
function keyPeople(points: Point[], max = 5): { person: From; count: number }[] {
  const tally = new Map<string, { person: From; count: number }>();
  for (const pt of points) for (const f of new Map(pt.from.map((x) => [x.id, x])).values()) {
    if (f.kind !== "person") continue;
    const t = tally.get(f.id) ?? { person: f, count: 0 };
    t.count += 1;
    tally.set(f.id, t);
  }
  return [...tally.values()].sort((a, b) => b.count - a.count).slice(0, max);
}

/** Everyone the topic came up with, once each, in the order they appear. */
function uniqueFrom(points: Point[]): From[] {
  const seen = new Map<string, From>();
  for (const pt of points) for (const f of pt.from) if (!seen.has(f.id)) seen.set(f.id, f);
  return [...seen.values()];
}

const longDay = (iso: string | null) => {
  const t = iso ? new Date(iso) : null;
  if (!t || Number.isNaN(t.getTime())) return null;
  const d = t.getDate(), s = d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th";
  return `${d}${s} ${t.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}`;
};

/** Who it came up with, as faces (GET-1283), and when the page was last written. */
function People({ people, updated, updating, open }: { people: From[]; updated: string | null; updating: boolean; open: (f: From) => void }) {
  const shown = people.slice(0, 8);
  const date = longDay(updated);
  return (
    <div className="flex items-center gap-3 pt-3">
      {shown.length > 0 && (
        <div className="flex -space-x-1.5">
          {shown.map((f) => (
            <button key={f.id} type="button" title={f.name ?? "Unnamed"} onClick={() => open(f)} className="rounded-full ring-2 ring-background transition-transform hover:z-10 hover:-translate-y-0.5">
              <EntityAvatar kind={f.kind === "company" ? "company" : "person"} name={f.name ?? "?"} email={f.email ?? null} domain={f.domain ?? null} photoUrl={f.photo_url ?? null} className="size-6" textClassName="text-[10px]" />
            </button>
          ))}
          {people.length > shown.length && <span className="flex size-6 items-center justify-center rounded-full bg-muted text-[10px] text-muted-foreground ring-2 ring-background">+{people.length - shown.length}</span>}
        </div>
      )}
      {(date || updating) && <span className="text-[12px] text-muted-foreground">{updating ? "Updating" : date}</span>}
    </div>
  );
}

/** Every point, the current ones first; the ones a newer point replaced fold under Earlier (GET-1281). */
function Points({ points, outdated, open, title = "Memories" }: { points: Point[]; outdated: Set<string>; open: (f: From) => void; title?: string }) {
  const [showEarlier, setShowEarlier] = useState(false);
  const current = points.filter((b) => !outdated.has(b.id));
  const earlier = points.filter((b) => outdated.has(b.id));
  return (
    <section className="mt-8">
      <h2 className="pb-1.5 text-[13px] font-medium text-muted-foreground">{title}</h2>
      <ul className="flex flex-col gap-1.5">{current.map((b) => <BeliefLine key={b.id} b={b} from={b.from} open={open} />)}</ul>
      {earlier.length > 0 && (
        <div className="mt-4">
          <button type="button" onClick={() => setShowEarlier((v) => !v)} className="flex items-center gap-1 text-[13px] font-medium text-muted-foreground hover:text-foreground">
            <ChevronRight className={cn("size-3.5 transition-transform", showEarlier && "rotate-90")} />Earlier <span className="font-normal tabular-nums">{earlier.length}</span>
          </button>
          {showEarlier && <ul className="mt-1.5 flex flex-col gap-1.5 opacity-70">{earlier.map((b) => <BeliefLine key={b.id} b={b} from={b.from} open={open} />)}</ul>}
        </div>
      )}
    </section>
  );
}

function BeliefLine({ b, from = [], open }: { b: Belief; from?: From[]; open?: (f: From) => void }) {
  const changed = b.history.length > 0;
  return (
    <li className="text-[13px] leading-relaxed">
      <div className="flex w-full gap-2.5">
        <span className={cn("mt-[8px] h-1 w-1 shrink-0 rounded-full", changed ? "bg-amber-500" : "bg-muted-foreground/40")} />
        <span className="min-w-0 flex-1 text-foreground/85">
          {b.private && <LockKeyhole aria-label="Only you" className="mr-1.5 inline size-3 -translate-y-px text-muted-foreground" />}
          {b.text}
          <TagEditor pointId={b.id} tags={b.tags} className="ml-2" />
          <PointSourcesCard pointId={b.id} date={b.last_said_at} history={b.history} count={b.proof_count} />
        </span>
      </div>
      {(from.length > 0 || canSendToLinear(b.tags) || b.from_call_of) && (
        <p className="ml-3.5 flex flex-wrap items-baseline gap-x-3 text-[11.5px] text-muted-foreground">
          {from.length > 0 && <span>{from.map((f, i) => <span key={f.id}>{i > 0 && ", "}<button type="button" onClick={() => open?.(f)} className="hover:text-foreground hover:underline">{f.name ?? "Unnamed"}</button></span>)}</span>}
          {b.from_call_of && <span>from {b.from_call_of}'s {b.from_channel === "email" ? "email" : b.from_channel === "message" ? "message" : "call"}</span>}
          {canSendToLinear(b.tags) && <SendToLinear pointId={b.id} />}
        </p>
      )}
    </li>
  );
}
