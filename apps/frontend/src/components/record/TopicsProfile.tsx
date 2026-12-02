// The Profile's Pulse (GET-1275, GET-1280): what we talk about with this person or account, the most recently
// talked-about topic first. Each topic holds short beliefs (where each thing stands now), newest
// first; a belief opens to how it changed and the facts behind it, with their words and dates.
//
// Laid out like the workspace Memory page (GET-1358): Pulse | Graph | Facts on the left, Groups, Tags
// and Find on the right with the same filtering, and the picked topic's pane in Memory's sections
// (Where it stands, Key people, Timeline, then its points) wherever the record's data has them.
//
// The facts file (the Profile as it was, GET-1170) stays one click away under Facts. Topics are
// built in the background from the record's facts (/api/memory-topics); a record with facts no topic
// covers yet shows what is built and keeps building.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { TagChips } from "@/components/memory/PulseTags";
import { PointSourcesCard } from "@/components/memory/PointSourcesCard";
import { TagEditor } from "@/components/memory/TagEditor";
import { Block, FindBox, GroupFilter, KeyPeople, Lines, TagFilter } from "@/components/memory/PulseToolbar";
import { tagLabel } from "@/components/memory/pulseTagList";
import { filterTopics, groupOf, topicKeyPeople, topicTimeline, type Belief, type Topic } from "@/components/memory/pulseFilters";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { ForceCanvas, type CanvasLink, type CanvasNode } from "@/components/graph/ForceCanvas";
import { ViewTabs } from "@/components/ui/view-tabs";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { day } from "@/lib/format";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

type Data = { topics: Topic[]; pending: number; building: boolean };

function useRecordTopics(entityId: string | null | undefined) {
  const { session, userData } = useAuth();
  const workspaceId = (userData as { workspace?: { id?: string } })?.workspace?.id ?? "";
  const q = useQuery({
    queryKey: ["memory-topics", workspaceId, entityId] as const,
    enabled: Boolean(session?.access_token && workspaceId && entityId),
    queryFn: async (): Promise<Data> => {
      const token = (await freshAccessToken()) ?? session?.access_token;
      const r = await fetch(`${apiUrl}/api/memory-topics/record?workspaceId=${encodeURIComponent(workspaceId)}&entityId=${entityId}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(`topics_${r.status}`);
      return r.json();
    },
    // While it builds, read again so topics appear as they land.
    refetchInterval: (query) => (query.state.data?.building ? 8000 : false),
  });
  const build = async () => {
    const token = (await freshAccessToken()) ?? session?.access_token;
    await fetch(`${apiUrl}/api/memory-topics/record/build`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId, entityId }),
    });
  };
  return { ...q, build };
}

const FOLD_KEY = "root.pulse.record.folded";
type View = "pulse" | "graph" | "facts";

/**
 * Pulse | Graph | Facts, over the record's Profile (GET-1280): the same view as Memory, for one record.
 * Pulse lists their topics on the left (personal first, then by group, each group folding) and the
 * picked one on the right; Graph draws them around the record; Facts is the Profile file as it was.
 */
export function TopicsProfile({ entityId, title, facts }: { entityId: string | null | undefined; title: string; facts: ReactNode }) {
  const t = useT();
  const personal = t("recordPage.pulse.personal");
  const other = t("recordPage.pulse.other");
  const [view, setView] = useState<View>("pulse");
  const q = useRecordTopics(entityId);
  const qc = useQueryClient();
  const topics = useMemo(() => q.data?.topics ?? [], [q.data]);
  const building = q.data?.building ?? false;
  const [picked, setPicked] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [groups, setGroups] = useState<Set<string> | null>(null);
  const [kinds, setKinds] = useState<Set<string>>(new Set());
  // Nothing built and nothing coming: the file is all there is.
  useEffect(() => { if (q.data && !topics.length && !building && !q.data.pending) setView("facts"); }, [q.data, topics.length, building]);
  useEffect(() => { setPicked(null); setSearch(""); setGroups(null); setKinds(new Set()); }, [entityId]);

  const groupNames = useMemo(() => {
    const n = new Map<string, number>();
    for (const x of topics) { const g = groupOf(x, personal, other); n.set(g, (n.get(g) ?? 0) + 1); }
    return [...n].sort((a, b) => a[0].localeCompare(b[0]));
  }, [topics, personal, other]);
  const kindCounts = useMemo(() => {
    const n = new Map<string, number>();
    for (const x of topics) for (const b of x.beliefs) for (const k of b.tags ?? []) n.set(k, (n.get(k) ?? 0) + 1);
    return n;
  }, [topics]);
  const shown = useMemo(() => filterTopics(topics, { groups, kinds, search, personal, other }), [topics, groups, kinds, search, personal, other]);

  const toolbar = (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <ViewTabs<View> aria-label={t("recordPage.pulse.views")} value={view} onChange={setView}
        options={[{ value: "pulse", label: t("recordPage.pulse.pulse") }, { value: "graph", label: t("recordPage.pulse.graph") }, { value: "facts", label: t("recordPage.pulse.facts") }]} />
      {building ? <span className="text-[12px] text-muted-foreground">{t("recordPage.pulse.updating")}</span>
        : q.data?.pending ? <span className="text-[12px] text-muted-foreground">{t("recordPage.pulse.newFacts", { count: q.data.pending })}</span> : null}
      <div className="hidden flex-1 sm:block" />
      {view !== "facts" && topics.length > 0 && (
        <>
          <GroupFilter names={groupNames} value={groups} onChange={setGroups} />
          {view === "pulse" && <TagFilter counts={kindCounts} value={kinds} onChange={setKinds} />}
          <FindBox value={search} onChange={setSearch} />
        </>
      )}
    </div>
  );
  if (view === "facts") return <div>{toolbar}{facts}</div>;

  const startBuild = async () => { await q.build(); await qc.invalidateQueries({ queryKey: ["memory-topics"] }); };
  const body = q.isLoading ? <p className="p-4 text-[13px] text-muted-foreground">{t("recordPage.pulse.loading")}</p>
    : q.error ? <p className="p-4 text-[13px] text-muted-foreground">{t("recordPage.pulse.couldNotLoad")}</p>
    : !topics.length ? (
      <div className="flex items-center gap-3 p-4">
        <p className="text-[13px] text-muted-foreground">{building ? t("recordPage.pulse.building") : t("recordPage.pulse.noPulse")}</p>
        {!building && <Button size="sm" variant="outline" className="h-7 text-[12.5px]" onClick={() => void startBuild()}>{t("recordPage.pulse.buildPulse")}</Button>}
      </div>
    ) : null;
  if (body) return <div>{toolbar}<div className="rounded-2xl border border-border/70 bg-card">{body}</div></div>;
  const current = shown.find((x) => x.id === picked) ?? shown[0] ?? null;
  return (
    <div>
      {toolbar}
      {view === "graph"
        ? <RecordGraph title={title} topics={shown} search={search} onPick={(id) => { setPicked(id); setView("pulse"); }} />
        : (
          <div className="flex min-h-[520px] flex-col overflow-hidden rounded-2xl border border-border/70 bg-card md:flex-row">
            <PulseList topics={shown} picked={current?.id ?? null} onPick={setPicked} kinds={kinds} />
            <div className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
              {current ? <TopicDetail t={current} kinds={kinds} /> : <p className="text-[13px] text-muted-foreground">{t("recordPage.pulse.nothingMatches")}</p>}
            </div>
          </div>
        )}
    </div>
  );
}

/** Their topics, personal first, then by group; each group folds (remembered on this device). */
function PulseList({ topics, picked, onPick, kinds }: { topics: Topic[]; picked: string | null; onPick: (id: string) => void; kinds: Set<string> }) {
  const t = useT();
  const personal = t("recordPage.pulse.personal");
  const other = t("recordPage.pulse.other");
  const [folded, setFolded] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]")); } catch { return new Set(); } });
  const toggle = (g: string) => setFolded((cur) => {
    const next = new Set(cur);
    if (next.has(g)) next.delete(g); else next.add(g);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...next])); } catch { /* storage off */ }
    return next;
  });
  const grouped = useMemo(() => {
    const by = new Map<string, Topic[]>();
    for (const x of topics) { const g = groupOf(x, personal, other); by.set(g, [...(by.get(g) ?? []), x]); }
    const rank = (g: string) => (g === personal ? 0 : g === "Company" ? 1 : g === other ? 3 : 2);
    return [...by].sort((a, b) => rank(a[0]) - rank(b[0]) || String(b[1][0]?.last_said_at ?? "").localeCompare(String(a[1][0]?.last_said_at ?? "")));
  }, [topics, personal, other]);
  const kindCount = (x: Topic) => x.beliefs.filter((b) => (b.tags ?? []).some((k) => kinds.has(k))).length;
  return (
    <nav className="flex max-h-[40%] w-full flex-shrink-0 flex-col overflow-y-auto border-b border-hairline px-2 py-3 md:max-h-none md:w-[260px] md:border-b-0 md:border-r">
      {!topics.length && <p className="px-2.5 text-[12.5px] text-muted-foreground">{t("recordPage.pulse.nothingMatches")}</p>}
      {grouped.map(([g, list]) => (
        <div key={g} className="pb-2">
          <button type="button" onClick={() => toggle(g)} aria-expanded={!folded.has(g)}
            className="flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-[12px] font-medium text-muted-foreground hover:text-foreground">
            <ChevronRight className={cn("size-3 transition-transform", !folded.has(g) && "rotate-90")} />
            {g} <span className="font-normal tabular-nums">{list.length}</span>
          </button>
          {!folded.has(g) && list.map((x) => (
            <button key={x.id} type="button" onClick={() => onPick(x.id)}
              className={cn("flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left transition-colors", picked === x.id ? "bg-hover" : "hover:bg-hover/60")}>
              <span className="flex w-full items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{x.name}</span>
                <span className="flex-shrink-0 text-[11.5px] tabular-nums text-muted-foreground">{day(x.last_said_at)}</span>
              </span>
              {kinds.size > 0 && <span className="text-[11.5px] tabular-nums text-muted-foreground">{kindCount(x)}</span>}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}

/** The picked topic, in Memory's sections: where it stands, key people, timeline, then its points. */
function TopicDetail({ t: x, kinds }: { t: Topic; kinds: Set<string> }) {
  const t = useT();
  const navigate = useNavigate();
  const shared = x.kind !== "record";
  const newest = [...x.beliefs].sort((a, b) => String(b.last_said_at ?? "").localeCompare(String(a.last_said_at ?? "")))[0] ?? null;
  const timeline = topicTimeline(x);
  const people = topicKeyPeople(x);
  const points = kinds.size ? x.beliefs.filter((b) => (b.tags ?? []).some((k) => kinds.has(k))) : x.beliefs;
  return (
    <article className="max-w-[720px]">
      <h2 className="text-[19px] font-semibold tracking-[-0.01em] text-foreground">{x.name}</h2>
      {x.description && <p className="max-w-[620px] pt-1 text-[13.5px] leading-relaxed text-muted-foreground">{x.description}</p>}
      <p className="pt-1 text-[12px] text-muted-foreground">
        {[shared ? x.group : t("recordPage.pulse.personal"), day(x.last_said_at), t("recordPage.pulse.facts", { count: x.fact_count })].filter(Boolean).join(" · ")}
        {shared && <> · <button type="button" onClick={() => navigate(`/memory?topic=${x.id}`)} className="inline-flex items-center gap-0.5 hover:text-foreground hover:underline">{t("recordPage.pulse.companyPulse")}<ArrowUpRight className="size-3" /></button></>}
      </p>
      <div className="mt-5 space-y-5 border-t border-hairline pt-5">
        {newest && <Block title={t("recordPage.pulse.whereItStands")}><p className="text-[14px] leading-relaxed text-foreground/90">{newest.text}</p></Block>}
        <KeyPeople people={people} open={(p) => navigate(p.kind === "company" ? `/companies/${p.id}` : `/contacts/${p.id}`)} />
        {timeline.length > 1 && (
          <Block title={t("recordPage.pulse.timeline")}>
            <Lines items={timeline.map((e) => <span key={e.at + e.text}><span className="tabular-nums text-muted-foreground">{day(e.at)}</span> · {e.text}</span>)} />
          </Block>
        )}
      </div>
      <section className="mt-8">
        <h2 className="pb-1.5 text-[13px] font-medium text-muted-foreground">{kinds.size ? [...kinds].map(tagLabel).join(", ") : t("recordPage.pulse.memories")}</h2>
        <ul className="flex flex-col gap-1.5">{points.map((b) => <BeliefLine key={b.id} b={b} />)}</ul>
      </section>
    </article>
  );
}

/** Their pulse as a graph: the record in the middle, its topics around it, each point a dot. */
function RecordGraph({ title, topics, search, onPick }: { title: string; topics: Topic[]; search: string; onPick: (id: string) => void }) {
  const { nodes, links } = useMemo(() => {
    const nodes: CanvasNode[] = [{ id: "self", label: title, color: "#111111", size: 6, hub: true, charge: -300 }];
    const links: CanvasLink[] = [];
    for (const x of topics) {
      nodes.push({ id: `topic:${x.id}`, label: x.name, color: x.kind === "record" ? "#737373" : "#404040", size: 3 + Math.min(4, Math.sqrt(x.beliefs.length) * 1.2),
        labelAt: 1.2, charge: -160, tip: `${x.name} · ${x.beliefs.length}` });
      links.push({ source: `topic:${x.id}`, target: "self", distance: 70, strength: 0.4, color: "rgba(115,115,115,0.28)" });
      for (const b of x.beliefs) {
        nodes.push({ id: b.id, label: b.text.length > 60 ? `${b.text.slice(0, 57)}…` : b.text, color: "#a3a3a3", size: 1.6, labelAt: 4.5, charge: -14, tip: b.text });
        links.push({ source: b.id, target: `topic:${x.id}`, distance: 22, strength: 0.6, color: "rgba(115,115,115,0.28)" });
      }
    }
    return { nodes, links };
  }, [title, topics]);
  return (
    <div className="relative h-[560px] overflow-hidden rounded-2xl border border-border/70 bg-card">
      <ForceCanvas nodes={nodes} links={links} query={search} onClick={(id) => { if (id.startsWith("topic:")) onPick(id.slice(6)); }} />
    </div>
  );
}

function BeliefLine({ b }: { b: Belief }) {
  const changed = b.history.length > 0;
  return (
    <li className="flex min-w-0 gap-2.5 text-[13px] leading-relaxed">
      <span className={cn("mt-[8px] h-1 w-1 shrink-0 rounded-full", changed ? "bg-amber-500" : "bg-muted-foreground/40")} aria-hidden />
      <span className="min-w-0 flex-1 text-foreground/85">
        {b.text}
        {b.scope === "record" ? <TagEditor pointId={b.id} tags={b.tags} className="ml-2" /> : <TagChips tags={b.tags} className="ml-2" />}
        <PointSourcesCard pointId={b.id} date={b.last_said_at} history={b.history} sources={b.sources} count={b.proof_count} />
      </span>
    </li>
  );
}
