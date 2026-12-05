// The Profile tab (GET-1170): what we learned FROM them, written down as one document, the same on
// every record: an account, a deal, a person, a network contact, a teammate. It reads like a research
// file: the record's own fields as properties on top, then a heading per kind of thing (Situation,
// Goals, Pains, Buying, People…) over short written lines, newest first. Each line carries a numbered
// citation; hover it for the words it came from, who said them, when, and what it replaced. The
// sources are listed at the end, like a report's footnotes.
//
// Sections are worked out after the facts are read, from their category, never asked of the reader;
// a fact no section takes is under Notes. What was said ABOUT them, by others, stays on Memory, which
// is built from the same parts (FileDoc, DocSection, Sources).
import { useMemo, useState, type ReactNode } from "react";
import { Building2, ChevronRight, Plus, Search, Sparkles, User, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { useNavigate } from "react-router-dom";
import { Linked, useNameIndex } from "@/components/network/NameLinks";

import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Source } from "@/components/logdrawer/table";
import { day } from "@/lib/format";
import { cn } from "@/lib/utils";
import { fallbackLabel } from "@/components/mind/ClaimTag";
import { useFields, useFieldValues } from "@/hooks/useFields";
import { displayValue, isEmpty, valueTypeOf, type FieldDef } from "@/lib/fieldsModel";
import { OptionTags } from "@/components/table/Tag";
import type { Note } from "./RecordParts";
import { intelCatOf } from "./intelLook";
import { useIntelStory } from "./IntelStory";
import { useT, type TKey } from "@/i18n";

const ts = (iso?: string | null) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : 0; };
const titleOf = (n: Note) => n.label?.trim() || fallbackLabel(n.content || "", n.category);
const lineOf = (n: Note) => String(n.content || "").trim() || titleOf(n);

/** The tool a source ref came from: "source://fireflies/…" → "fireflies". */
export function systemOf(ref: unknown): string | null {
  const m = /^source:\/\/([a-z0-9_-]+)/i.exec(String(ref ?? ""));
  return m ? m[1].toLowerCase() : null;
}

/** The file's sections, in reading order, and the Intel categories each one takes. */
const SECTIONS: { key: string; title: TKey; cats: string[] }[] = [
  { key: "situation", title: "recordPage.profile.situation", cats: ["statusquo", "stack", "profile", "adoption"] },
  { key: "goals", title: "recordPage.profile.goals", cats: ["goals", "preferences"] },
  { key: "pains", title: "recordPage.profile.pains", cats: ["pains", "blockers"] },
  { key: "buying", title: "recordPage.profile.buying", cats: ["buying", "budget", "timeline"] },
  { key: "people", title: "recordPage.profile.people", cats: ["people"] },
  { key: "competition", title: "recordPage.profile.competition", cats: ["competitors"] },
  { key: "risks", title: "recordPage.profile.risks", cats: ["risks", "objections"] },
  { key: "product", title: "recordPage.profile.product", cats: [] },
  // What they passed on from their own buyers (GET-1174): the questions and objections they hear.
  { key: "market", title: "recordPage.profile.market", cats: [] },
  { key: "personal", title: "recordPage.profile.personal", cats: [] },
  { key: "notes", title: "recordPage.profile.notes", cats: ["notes"] },
];
const SECTION_OF: Record<string, string> = Object.fromEntries(SECTIONS.flatMap(s => s.cats.map(c => [c, s.key])));
const SECTION_KEYS = new Set(SECTIONS.map(s => s.key));
/** A fact's section: the one the v2 engine sorted it into (GET-1171), else its category's. */
const sectionOf = (n: Note) => {
  const own = n.metadata?.section;
  return typeof own === "string" && SECTION_KEYS.has(own) ? own : SECTION_OF[intelCatOf(n.category)] ?? "notes";
};
const SHOWN = 6;

/** How many lines the file holds: one per short label in each section (the tab's count). */
export function profileCountOf(facts: Note[]): number {
  return new Set(facts.map(n => `${sectionOf(n)}|${titleOf(n).toLowerCase()}`)).size;
}

// ---- The document's parts, shared with Memory ----

/** Where a line came from: one source can back many lines and gets one number. */
export interface Cite {
  key: string; system: string | null; title?: string | null; at?: string | null;
  quote?: string | null; who?: string | null; was?: { text: string; at: string | null } | null;
  /** How it came up (v2): what prompted it, what it connects to. */
  context?: string | null;
  /** More to do with it, under the quote (Memory's Yes / Not them, Open source). */
  extra?: ReactNode;
  /** The facts the record says this one happened because of, and the ones it led to (GET-1801). */
  because?: CiteLink[];
  ledTo?: CiteLink[];
}
/** A fact at the other end of a cause link, as the quote card lists it. */
export interface CiteLink { id: string; text: string; at: string | null }
/** A cause link between two facts: `from` happened because of `to` (claim_links caused_by). */
export interface CauseLink { from: string; to: string }

/** Per fact id, the facts it happened because of and the ones it led to. Ends the page lacks are skipped. */
export function causesByFact(links: CauseLink[] | null | undefined, facts: Note[]): Map<string, { because: CiteLink[]; ledTo: CiteLink[] }> {
  const byId = new Map(facts.map((n) => [n.id, n]));
  const line = (n: Note): CiteLink => ({ id: n.id, text: String(n.content || n.label || "").trim(), at: n.created_at ?? null });
  const out = new Map<string, { because: CiteLink[]; ledTo: CiteLink[] }>();
  const slot = (id: string) => { let s = out.get(id); if (!s) { s = { because: [], ledTo: [] }; out.set(id, s); } return s; };
  for (const l of links ?? []) {
    const effect = byId.get(l.from), cause = byId.get(l.to);
    if (!effect || !cause || l.from === l.to) continue;
    slot(l.from).because.push(line(cause));
    slot(l.to).ledTo.push(line(effect));
  }
  return out;
}
export interface DocLine { id: string; text: ReactNode; cite?: Cite | null; after?: ReactNode; dot?: string }
export interface DocSectionData { key: string; title: string; lines: DocLine[] }

/** Numbers every source in reading order, and the list for the end of the document. */
export function numberSources(sections: DocSectionData[]) {
  const num = new Map<string, number>();
  const list: Cite[] = [];
  for (const s of sections) for (const l of s.lines) {
    if (!l.cite || num.has(l.cite.key)) continue;
    num.set(l.cite.key, list.length + 1);
    list.push(l.cite);
  }
  return { num, list };
}

/** The page the document is written on: the Activity tab's card, a title, then the sections. */
export function FileDoc({ title, sub, head, children }: { title?: ReactNode; sub?: ReactNode; head?: ReactNode; children: ReactNode }) {
  return (
    <article className="min-w-0 rounded-2xl border border-border/70 bg-card px-4 pb-4 pt-3.5">
      {title && (
        <header className="mb-3 flex min-w-0 items-baseline gap-2">
          <h1 className="truncate text-[15px] font-semibold tracking-tight text-foreground">{title}</h1>
          {sub && <span className="shrink-0 text-[12px] text-muted-foreground/70">{sub}</span>}
        </header>
      )}
      {head && <div className="mb-4">{head}</div>}
      <div className="space-y-5">{children}</div>
    </article>
  );
}

export function DocSection({ title, lines, num, shown: first = SHOWN, strong = false }: { title: string; lines: DocLine[]; num: Map<string, number>; shown?: number; /** Darker, larger lines, for a pane that holds one section (the Brief). */ strong?: boolean }) {
  const [all, setAll] = useState(false);
  const t = useT();
  const shown = all ? lines : lines.slice(0, first);
  return (
    <section className="min-w-0">
      {title && <h2 className={cn("text-[13px] font-medium text-foreground", strong ? "mb-1 px-3 pt-2 text-[11.5px] uppercase tracking-[0.06em] text-muted-foreground" : "mb-1.5")}>{title}</h2>}
      {strong ? (
        // The Brief: each fact a quiet row, where it came from on the right, the quote card on hover.
        <ul className="flex flex-col">
          {shown.map(l => {
            const row = (
              <div className="flex min-w-0 cursor-default items-start gap-4 rounded-lg px-3 py-2.5 transition-colors hover:bg-hover/60">
                <span className="min-w-0 flex-1 text-[13px] leading-relaxed text-foreground/90">{l.text}{l.after}</span>
                {l.cite?.at && <span className="mt-[3px] shrink-0 text-[11.5px] tabular-nums text-muted-foreground/70">{day(l.cite.at)}</span>}
              </div>
            );
            return <li key={l.id} className="group/line min-w-0 border-b border-hairline/70 last:border-b-0">{l.cite ? <CiteMark cite={l.cite}>{row}</CiteMark> : row}</li>;
          })}
        </ul>
      ) : (
      <ul className="flex flex-col gap-1">
        {shown.map(l => (
          <li key={l.id} className="group/line flex min-w-0 gap-2.5 text-[13px] leading-relaxed text-muted-foreground">
            <span className={cn("mt-[8px] h-1 w-1 shrink-0 rounded-full", l.dot ?? "bg-muted-foreground/40")} aria-hidden />
            {l.cite ? <CiteMark cite={l.cite}><span className="min-w-0 cursor-default rounded-sm transition-colors hover:text-foreground">{l.text}{l.after}</span></CiteMark>
              : <span className="min-w-0">{l.text}{l.after}</span>}
          </li>
        ))}
      </ul>
      )}
      {lines.length > first && (
        <button type="button" onClick={() => setAll(!all)} className="mt-1 pl-3.5 text-[11.5px] text-muted-foreground/60 hover:text-foreground">
          {all ? t("common.showLess") : t("recordPage.profile.nMore", { count: lines.length - first })}
        </button>
      )}
    </section>
  );
}

/** Hovering a line shows the words it came from: no footnote numbers, the line is the handle. */
export function CiteMark({ cite: c, children }: { cite: Cite; children: ReactNode }) {
  const t = useT();
  return (
    <HoverCard openDelay={250} closeDelay={80}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent align="start" className="w-[320px] overflow-hidden p-0">
        {/* A quote card: the words in the middle, who said them and where underneath. */}
        <div className="px-4 py-3">
          {c.context && <p className="mb-2 text-[11.5px] leading-relaxed text-muted-foreground">{c.context}</p>}
          {c.quote ? <p className="text-[12.5px] font-medium leading-[1.45] text-foreground">“{c.quote}”</p>
            : <p className="text-[12.5px] text-muted-foreground">{t("recordPage.profile.noQuote")}</p>}
          {c.was && <p className="mt-3 text-[12px] text-muted-foreground">{t("recordPage.profile.earlier")} {c.was.text}{c.was.at ? ` · ${day(c.was.at)}` : ""}</p>}
        </div>
        {(c.because?.length || c.ledTo?.length) ? (
          <div className="space-y-1.5 border-t border-hairline px-4 py-2.5">
            <CauseList label={t("recordPage.profile.becauseOf")} items={c.because} />
            <CauseList label={t("recordPage.profile.ledTo")} items={c.ledTo} />
          </div>
        ) : null}
        <div className="flex items-center gap-3 border-t border-hairline px-4 py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-semibold text-foreground">{c.who || c.title || t("recordPage.profile.source")}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {[c.who ? c.title : null, c.at ? day(c.at) : null].filter(Boolean).join(" · ")}
            </p>
          </div>
          {c.system && <span className="shrink-0 text-[11.5px] font-medium text-foreground/80"><Source source={c.system} /></span>}
        </div>
        {c.extra && <div className="border-t border-hairline px-4 py-2">{c.extra}</div>}
      </HoverCardContent>
    </HoverCard>
  );
}

/** "Because of" or "Led to" on the quote card: the linked facts, each with its day. */
function CauseList({ label, items }: { label: string; items?: CiteLink[] }) {
  if (!items?.length) return null;
  return (
    <div className="min-w-0">
      <p className="text-[10.5px] font-medium uppercase tracking-[0.04em] text-muted-foreground/80">{label}</p>
      <ul className="mt-0.5 space-y-0.5">
        {items.slice(0, 3).map((x) => (
          <li key={x.id} className="flex min-w-0 items-baseline gap-2 text-[12px] leading-snug text-foreground/85">
            <span className="min-w-0 flex-1">{x.text}</span>
            {x.at && <span className="flex-shrink-0 text-[11px] tabular-nums text-muted-foreground">{day(x.at)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The sources, numbered, at the end of the document; folded until asked for. */
export function Sources({ list }: { list: Cite[] }) {
  const [open, setOpen] = useState(false);
  const t = useT();
  if (!list.length) return null;
  return (
    <section className="border-t border-hairline pt-3">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="inline-flex items-center gap-1 text-[12px] text-muted-foreground/70 transition-colors hover:text-foreground">
        <ChevronRight className={cn("h-3 w-3 transition-transform", open && "rotate-90")} />
        {t("recordPage.profile.sources")}
      </button>
      {open && <ol className="mt-2 flex flex-col gap-1 text-[12.5px] text-muted-foreground">
        {list.map((c) => (
          <li key={c.key} className="flex min-w-0 items-center gap-2">
            {c.system ? <Source source={c.system} /> : <span>{t("recordPage.profile.note")}</span>}
            {c.title && <span className="min-w-0 truncate text-foreground/75">{c.title}</span>}
            {c.at && <span className="ml-auto shrink-0 tabular-nums">{day(c.at)}</span>}
          </li>
        ))}
      </ol>}
    </section>
  );
}

/** The quote card's contents for one fact: where it came from, the words, who said them. */
export function citeOfNote(n: Note, who: string | null, was: Cite["was"] = null): Cite {
  const ref = n.metadata?.source_ref;
  return {
    key: typeof ref === "string" && ref ? ref : `fact:${n.id}`, system: systemOf(ref),
    title: typeof n.metadata?.source_title === "string" ? n.metadata.source_title : null,
    at: n.created_at ?? null, quote: typeof n.metadata?.quote === "string" ? n.metadata.quote : null, who, was,
    context: typeof n.metadata?.context === "string" ? n.metadata.context : null,
  };
}

// ---- Profile ----

export interface ProfileInput {
  recordId?: string | null;
  facts: Note[];
  nameOf: (id: string) => string | null;
  /** The account, for what a replaced line used to say. */
  companyId?: string | null;
  /** What we said we would do, and what they said about us: kept apart from what they told us. */
  ours?: { id: string; content: string; at: string | null }[];
  aboutUs?: { id: string; content: string; speaker: string | null; at: string | null }[];
  /** Which fact happened because of which (GET-1801): Because of / Led to on the quote card. */
  links?: CauseLink[] | null;
}

export function Profile({ title, recordId, object, facts, nameOf, companyId, ours, aboutUs, empty, scope }: ProfileInput & {
  /** The document's title: the record's name. */
  title?: string | null;
  /** Which object's fields go on top. */
  object?: "company" | "person" | "deal";
  empty?: string;
  scope?: ReactNode;
}) {
  const t = useT();
  const { sections: withLinks, num, list, newest } = useProfileDoc({ recordId, facts, nameOf, companyId, ours, aboutUs });
  const props = recordId && object ? <Properties recordId={recordId} object={object} /> : null;

  return (
    <div className="min-w-0 space-y-3">
      {scope && <div className="flex justify-end">{scope}</div>}
      <FileDoc title={title || t("recordPage.profile.profile")} sub={newest ? t("recordPage.profile.updated", { date: day(new Date(newest).toISOString()) }) : undefined} head={props}>
        {withLinks.length ? (
          <>
            {withLinks.map(s => <DocSection key={s.key} title={s.title} lines={s.lines} num={num} />)}
            <Sources list={list} />
          </>
        ) : (
          <p className="text-[13px] text-muted-foreground">{t("recordPage.profile.emptyTail", { what: empty ?? t("recordPage.profile.nothingLearned") })}</p>
        )}
      </FileDoc>
    </div>
  );
}

/**
 * The Profile's sections as data (GET-1775): what we learned from them, by kind (Situation, Goals, Pains…),
 * each line with its source, names linked and hand-made links as chips. The file and the Brief both read it.
 */
export function useProfileDoc({ recordId, facts, nameOf, companyId, ours, aboutUs, links: causeLinks }: ProfileInput) {
  const story = useIntelStory(companyId, "all");
  const t = useT();
  const retired = useMemo(() => new Map((story.data?.facts ?? []).map(f => [f.id, f])), [story.data]);

  const sections = useMemo<DocSectionData[]>(() => {
    const who = (n: Note) => {
      const id = n.metadata?.voiced_by_contact_id;
      return (typeof id === "string" && nameOf(id)) || (typeof n.metadata?.speaker === "string" ? n.metadata.speaker : null);
    };
    const wasOf = (n: Note) => {
      const prev = n.metadata?.supersedes;
      const f = typeof prev === "string" ? retired.get(prev) : undefined;
      return f ? { text: String(f.content || f.label || "").trim(), at: f.said_at } : null;
    };
    const by = new Map<string, DocLine[]>();
    const seen = new Set<string>();
    const causes = causesByFact(causeLinks, facts);
    for (const n of [...facts].sort((a, b) => ts(b.created_at) - ts(a.created_at))) {
      const key = sectionOf(n);
      const tag = `${key}|${titleOf(n).toLowerCase()}`;
      if (seen.has(tag)) continue;
      seen.add(tag);
      const was = wasOf(n);
      if (!by.has(key)) by.set(key, []);
      by.get(key)!.push({
        id: n.id, text: lineOf(n),
        after: was ? <span className="ml-1 text-[12.5px] text-muted-foreground/70">({t("recordPage.profile.was")} <span className="line-through">{was.text}</span>)</span> : undefined,
        cite: { ...citeOfNote(n, who(n), was), ...causes.get(n.id) },
      });
    }
    const out: DocSectionData[] = SECTIONS.map(s => ({ key: s.key, title: t(s.title), lines: by.get(s.key) ?? [] }));
    const notesAt = out.length - 1;
    const extra: DocSectionData[] = [];
    if (aboutUs?.length) extra.push({ key: "about_us", title: t("recordPage.profile.aboutUs"),
      lines: aboutUs.map(a => ({ id: a.id, text: a.content, cite: { key: `about:${a.id}`, system: null, at: a.at, who: a.speaker } })) });
    if (ours?.length) extra.push({ key: "ours", title: t("recordPage.profile.promised"),
      lines: ours.map(o => ({ id: o.id, text: o.content, cite: { key: `ours:${o.id}`, system: null, at: o.at } })) });
    out.splice(notesAt, 0, ...extra);
    return out.filter(s => s.lines.length);
  }, [facts, retired, ours, aboutUs, nameOf, t, causeLinks]);

  // Who each fact names (GET-1174): chips after the line, and + to link one by hand.
  const factIds = useMemo(() => facts.map((n) => n.id).filter(Boolean).slice(0, 400), [facts]);
  const { ws, call } = useApi();
  const links = useQuery({ queryKey: ["fact-links", ws, factIds.join(",")], enabled: !!ws && factIds.length > 0, staleTime: 30_000,
    queryFn: () => call<{ links: Record<string, FactLink[]> }>(`/api/network/fact-links?ids=${factIds.join(",")}`) });
  // Names in the text are links (backlinks); a link someone made by hand shows as a chip after it.
  const names = useNameIndex();
  const withLinks = useMemo(() => sections.map((s) => ({
    ...s,
    lines: s.lines.map((l) => {
      const text = typeof l.text === "string" ? <Linked text={l.text} names={names.data} selfId={recordId} /> : l.text;
      if (!factIds.includes(l.id)) return { ...l, text };
      const manual = (links.data?.links?.[l.id] ?? []).filter((x) => x.method === "person");
      return { ...l, text, after: <>{l.after}<FactLinks claimId={l.id} linked={manual} /></> };
    }),
  })), [sections, links.data, factIds, names.data, recordId]);
  const { num, list } = useMemo(() => numberSources(withLinks), [withLinks]);
  const newest = facts.reduce((m, n) => Math.max(m, ts(n.created_at)), 0);
  return { sections: withLinks, num, list, newest };
}

/** The record's own fields that have something to show: what the team asked, and what AI fills. */
export function useShownProperties(recordId: string | null | undefined, object: "company" | "person" | "deal") {
  const fields = useFields();
  const own = (fields.data?.objects?.[object] ?? []).filter((f: FieldDef) => !f.standard && !f.archived_at);
  const values = useFieldValues(recordId ? [recordId] : [], own.length > 0 && !!recordId);
  const v = (recordId ? values.data?.[recordId] : undefined) ?? {};
  return { shown: own.filter(f => !isEmpty(v[f.key]) || f.filled_by === "ai"), values: v };
}

/** The record's own fields, like a document's properties: what the team asked, and what's still unknown. */
export function Properties({ recordId, object, bare = false }: { recordId: string; object: "company" | "person" | "deal"; bare?: boolean }) {
  const t = useT();
  const { shown, values: v } = useShownProperties(recordId, object);
  if (!shown.length) return null;
  return (
    <dl className={cn("grid grid-cols-1 gap-x-8 sm:grid-cols-2", !bare && "border-b border-hairline pb-3")}>
      {shown.map(f => {
        const val = v[f.key];
        const has = !isEmpty(val);
        return (
          <div key={f.key} className="grid min-h-8 grid-cols-[130px_minmax(0,1fr)] items-center gap-3 text-[13px]">
            <dt className="inline-flex min-w-0 items-center gap-1 truncate text-muted-foreground" title={f.description}>
              {f.label}{f.filled_by === "ai" && <Sparkles className="h-3 w-3 shrink-0 text-violet-500" aria-label={t("recordPage.object.filledByAi")} />}
            </dt>
            <dd className={cn("truncate", has ? "text-foreground" : "text-muted-foreground/50")}>{has ? (["select", "multi_select"].includes(valueTypeOf(f)) ? <OptionTags field={f} value={val} /> : displayValue(f, val)) : t("recordPage.profile.notHeard")}</dd>
          </div>
        );
      })}
    </dl>
  );
}

type FactLink = { id: string; name: string; kind: "person" | "company"; method: string };

/** The people and accounts a fact names, as chips; + links one more (GET-1174). */
function FactLinks({ claimId, linked }: { claimId: string; linked: FactLink[] }) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const tr = useT();
  const search = useQuery({ queryKey: ["fact-link-search", ws, q], enabled: open && q.trim().length > 0,
    queryFn: async () => {
      const t = encodeURIComponent(q.trim());
      const [p, c] = await Promise.all([
        call<{ results: { id: string; name: string; sub: string | null }[] }>(`/api/memory/unfiled/search?kind=person&q=${t}`),
        call<{ results: { id: string; name: string; sub: string | null }[] }>(`/api/memory/unfiled/search?kind=company&q=${t}`),
      ]);
      return [...p.results.map((r) => ({ ...r, kind: "person" as const })), ...c.results.map((r) => ({ ...r, kind: "company" as const }))].slice(0, 10);
    } });
  const refresh = () => Promise.all([cache.invalidateQueries({ queryKey: ["fact-links"] }), cache.invalidateQueries({ queryKey: ["network"] })]);
  const link = async (r: { id: string; name: string }) => {
    try { await call("/api/network/fact-link", { method: "POST", body: JSON.stringify({ claim_id: claimId, entity_id: r.id }) }); setOpen(false); setQ(""); toast(tr("recordPage.profile.linkedTo", { name: r.name })); await refresh(); }
    catch { toast.error(tr("recordPage.profile.couldNotLink")); }
  };
  const unlink = async (l: FactLink) => {
    try { await call("/api/network/fact-link/remove", { method: "POST", body: JSON.stringify({ claim_id: claimId, entity_id: l.id }) }); toast(tr("recordPage.profile.unlinked", { name: l.name })); await refresh(); }
    catch { toast.error(tr("recordPage.profile.couldNotUnlink")); }
  };
  return (
    <span className="ml-1 inline-flex flex-wrap items-center gap-1 align-middle">
      {linked.map((l) => (
        <span key={l.id} className="group/chip inline-flex h-[18px] items-center gap-0.5 rounded-[5px] bg-blue-500/10 pl-1 pr-0.5 text-[11px] text-blue-700 dark:text-blue-300">
          {l.kind === "company" ? <Building2 className="h-2.5 w-2.5" /> : <User className="h-2.5 w-2.5" />}
          <button type="button" onClick={() => navigate(l.kind === "company" ? `/companies/${l.id}` : `/contacts/${l.id}`)} className="hover:underline">{l.name}</button>
          <button type="button" onClick={() => unlink(l)} aria-label={tr("recordPage.profile.unlink", { name: l.name })} className="hidden rounded hover:bg-blue-500/20 group-hover/chip:inline-flex"><X className="h-2.5 w-2.5" /></button>
        </span>
      ))}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" aria-label={tr("recordPage.profile.linkAria")} title={tr("recordPage.profile.linkTitle")}
            className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-[5px] text-muted-foreground/50 opacity-0 transition-opacity hover:bg-hover hover:text-foreground group-hover/line:opacity-100 focus-visible:opacity-100">
            <Plus className="h-3 w-3" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-1.5">
          <label className="flex h-8 items-center gap-2 border-b border-hairline px-1.5 pb-1.5">
            <Search className="h-3.5 w-3.5 text-muted-foreground" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("recordPage.profile.linkPlaceholder")}
              className="h-full w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/60" />
          </label>
          <div className="max-h-60 overflow-y-auto pt-1">
            {(search.data ?? []).map((r) => (
              <button key={r.id} type="button" onClick={() => link(r)} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover">
                {r.kind === "company" ? <Building2 className="h-3.5 w-3.5 text-muted-foreground" /> : <User className="h-3.5 w-3.5 text-muted-foreground" />}
                <span className="truncate">{r.name}</span>
                {r.sub && <span className="ml-auto truncate text-[11.5px] text-muted-foreground">{r.sub}</span>}
              </button>
            ))}
            {q.trim() && search.isSuccess && !search.data.length && <p className="px-2 py-1.5 text-[12.5px] text-muted-foreground">{tr("recordPage.profile.nobodyMatches")}</p>}
          </div>
        </PopoverContent>
      </Popover>
    </span>
  );
}
