// The Intel tab on a personal record that isn't a sale (GET-1147). An investor, a network contact,
// a partner, a vendor or a friend is not read for headwinds and tailwinds. The agent writes its own
// headings, one or two words of business language ("Fundraising", "Intros", "Commitments"), over
// every fact, what they said about us and what we owe them, and every item sits under one: what it
// left out is under "Other". Until those are written, or while a new fact makes them stale and they
// are rewritten, the fixed sections for the relationship stand in. Prospects and customers, and
// every Company Brain record, keep IntelOverview.
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { ListCard } from "@/components/ui/list";
import { day } from "@/lib/format";
import { fallbackLabel } from "@/components/mind/ClaimTag";
import type { Note } from "./RecordParts";
import { ClaimHoverTag } from "./ClaimHoverTag";
import { MEANING } from "./intelLook";
import { useT, type TKey } from "@/i18n";

export interface Relationship { group: string; label: string; at: string | null; title?: string | null }
export interface RelationshipNotes {
  ours: { id: string; category: string; content: string; at: string | null }[];
  about_us: { id: string; kind: string | null; label: string | null; content: string; speaker: string | null; at: string | null }[];
}

type Section = { title: string; cats?: string[]; source?: "ours" | "about_us"; rest?: boolean };
export interface WrittenSections { sections: { title: string; ids: string[] }[]; fresh: boolean; written_at?: string }

/** The sections each relationship reads as. `rest` takes every fact no other section took. */
const SECTIONS: Record<string, Section[]> = {
  investor: [
    { title: "Intros", cats: ["relationship"] },
    { title: "Priorities", cats: ["preference", "goal"] },
    { title: "Feedback", source: "about_us" },
    { title: "Commitments", source: "ours" },
    { title: "Notes", rest: true },
  ],
  network: [
    { title: "Intros", cats: ["relationship"] },
    { title: "Commitments", source: "ours" },
    { title: "Notes", rest: true },
  ],
  partner: [
    { title: "Relationship", cats: ["relationship"] },
    { title: "Requirements", cats: ["requirement"] },
    { title: "Stack", cats: ["tech_stack"] },
    { title: "Timeline", cats: ["timeline"] },
    { title: "Blockers", cats: ["blocker"] },
    { title: "Feedback", source: "about_us" },
    { title: "Commitments", source: "ours" },
    { title: "Notes", rest: true },
  ],
  vendor: [
    { title: "Relationship", cats: ["relationship"] },
    { title: "Timeline", cats: ["timeline"] },
    { title: "Commitments", source: "ours" },
    { title: "Notes", rest: true },
  ],
};
/** A workspace's own group: what was kept, beside what they said and what we owe. */
const OWN: Section[] = [
  { title: "Facts", rest: true },
  { title: "Feedback", source: "about_us" },
  { title: "Commitments", source: "ours" },
];
const NOTHING: Record<string, string> = {};
/** The fixed sections' names in the reader's language. The agent's own headings are its words and stay as written. */
const SECTION_KEY: Record<string, TKey> = {
  Intros: "recordPage.rel.intros", Priorities: "recordPage.rel.priorities", Feedback: "recordPage.rel.feedback",
  Commitments: "recordPage.rel.commitments", Notes: "recordPage.rel.notes", Relationship: "recordPage.rel.relationship",
  Requirements: "recordPage.rel.requirements", Stack: "recordPage.rel.stack", Timeline: "recordPage.rel.timeline",
  Blockers: "recordPage.rel.blockers", Facts: "recordPage.rel.facts", Other: "recordPage.rel.other",
};

const ts = (iso?: string | null) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : 0; };
const titleOf = (n: Note) => n.label?.trim() || fallbackLabel(n.content || "", n.category);

type Row = { id: string; text: string; sub: (string | null)[] };
type Filled = { title: string; facts: Note[]; rows: Row[] };

export function RelationshipIntel({ relationship, facts, notes, nameOf, written = null, onWrite, summary = null }: {
  relationship: Relationship;
  facts: Note[];
  /** A teammate's memory summary (GET-1159), shown first. */
  summary?: { text: string; at: string | null } | null;
  notes?: RelationshipNotes | null;
  nameOf: (id: string) => string | null;
  /** The agent's headings, as kept; null until written. */
  written?: WrittenSections | null;
  /** Write them now (missing or stale). Called once per page. */
  onWrite?: () => Promise<WrittenSections | null>;
}) {
  const sections = SECTIONS[relationship.group] ?? OWN;
  const t = useT();
  const [fresh, setFresh] = useState<WrittenSections | null>(null);
  const [writing, setWriting] = useState(false);
  const asked = useRef(false);
  useEffect(() => {
    if (!onWrite || asked.current || (written && written.fresh)) return;
    if (!facts.length && !notes?.ours.length && !notes?.about_us.length) return;
    asked.current = true;
    setWriting(true);
    onWrite().then((w) => { if (w?.sections) setFresh(w); }).catch(() => {}).finally(() => setWriting(false));
  }, [onWrite, written, facts.length, notes]);
  const live = fresh ?? (written?.sections?.length ? written : null);

  const oursRow = (o: RelationshipNotes["ours"][number]): Row => ({ id: `o:${o.id}`, text: o.content, sub: [o.category === "our_decision" ? t("recordPage.rel.decided") : t("recordPage.rel.promised"), o.at ? day(o.at) : null] });
  const aboutRow = (a: RelationshipNotes["about_us"][number]): Row => ({ id: `a:${a.id}`, text: a.label?.trim() || a.content, sub: [a.speaker, a.at ? day(a.at) : null] });

  // The agent's headings over the items on the page; an item it never placed goes to "Other".
  const agent = useMemo((): Filled[] | null => {
    if (!live) return null;
    const factById = new Map(facts.map(f => [String(f.id), f]));
    const rowById = new Map<string, Row>([...(notes?.ours ?? []).map(o => [`o:${o.id}`, oursRow(o)] as const), ...(notes?.about_us ?? []).map(a => [`a:${a.id}`, aboutRow(a)] as const)]);
    const placed = new Set<string>();
    const out: Filled[] = live.sections.map(s => {
      const f: Note[] = [], r: Row[] = [];
      for (const id of s.ids) {
        if (placed.has(id)) continue;
        const fact = factById.get(id), row = rowById.get(id);
        if (fact) { f.push(fact); placed.add(id); } else if (row) { r.push(row); placed.add(id); }
      }
      return { title: s.title, facts: f, rows: r };
    });
    const restFacts = facts.filter(f => !placed.has(String(f.id)));
    const restRows = [...rowById.entries()].filter(([id]) => !placed.has(id)).map(([, r]) => r);
    if (restFacts.length || restRows.length) {
      const last = out.find(s => s.title === "Other");
      if (last) { last.facts.push(...restFacts); last.rows.push(...restRows); }
      else out.push({ title: "Other", facts: restFacts, rows: restRows });
    }
    return out.filter(s => s.facts.length || s.rows.length);
  }, [live, facts, notes, t]);

  const fixed = useMemo((): Filled[] => {
    const sorted = [...facts].sort((a, b) => ts(b.created_at) - ts(a.created_at));
    const taken = new Set(sections.flatMap(s => s.cats ?? []));
    return sections.map(s => ({
      ...s,
      facts: s.source ? [] : sorted.filter(n => {
        const c = String(n.category ?? "").toLowerCase();
        return s.rest ? !taken.has(c) : (s.cats ?? []).includes(c);
      }),
      rows: s.source === "ours" ? (notes?.ours ?? []).map(oursRow) : s.source === "about_us" ? (notes?.about_us ?? []).map(aboutRow) : [],
    })).filter(s => s.facts.length || s.rows.length);
  }, [facts, notes, sections, t]);
  const filled = agent ?? fixed;
  const titleText = (title: string) => (!agent || title === "Other") && SECTION_KEY[title] ? t(SECTION_KEY[title]) : title;

  const who = (n: Note) => {
    const id = n.metadata?.voiced_by_contact_id;
    return (typeof id === "string" && nameOf(id)) || (typeof n.metadata?.speaker === "string" ? n.metadata.speaker : null);
  };

  if (NOTHING[relationship.group]) return <EmptyState title={NOTHING[relationship.group]} />;
  if (!filled.length && !summary) return <EmptyState title={t("recordPage.rel.nothingKept", { label: relationship.label.toLowerCase() })} />;

  return (
    <div className="min-w-0 space-y-2">
    {summary && (
      <ListCard className="min-w-0">
        <div className="px-2 pb-1 pt-0.5 text-[13px] font-medium text-foreground">{t("recordPage.rel.summary")}</div>
        <p className="whitespace-pre-line px-2 pb-1.5 text-[13px] leading-relaxed text-foreground/90">{summary.text}</p>
      </ListCard>
    )}
    {writing && !agent && <p className="px-1 text-[12px] text-muted-foreground/70">{t("recordPage.rel.sorting")}</p>}
    <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
      {filled.map(s => (
        <ListCard key={s.title} className="min-w-0">
          <div className="flex items-baseline gap-2 px-2 pb-2 pt-0.5">
            <span className="text-[13px] font-medium text-foreground">{titleText(s.title)}</span>
            <span className="text-[12px] tabular-nums text-muted-foreground/50">{s.facts.length || s.rows.length}</span>
          </div>
          {s.facts.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-2 pb-1.5">
              {s.facts.map(n => <ClaimHoverTag key={n.id} text={titleOf(n)} color={MEANING.slate} kind={titleText(s.title)} note={n} who={who(n)} />)}
            </div>
          )}
          {s.rows.map(r => (
            <div key={r.id} className="flex min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1.5">
              <span className="text-[13px] leading-snug text-foreground">{r.text}</span>
              <span className="text-[11.5px] text-muted-foreground/60">{r.sub.filter(Boolean).join(" · ")}</span>
            </div>
          ))}
        </ListCard>
      ))}
    </div>
    </div>
  );
}

/** How many things the tab shows, for its count. */
export function relationshipCountOf(relationship: Relationship, facts: Note[], notes?: RelationshipNotes | null): number {
  if (NOTHING[relationship.group]) return 0;
  return facts.length + (notes?.ours.length ?? 0) + (notes?.about_us.length ?? 0);
}
