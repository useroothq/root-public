// The Brief (GET-1775): what we know about an account or a person, on the Overview tab.
//
// One page, read top to bottom (GET-1810): the record's one written brief, "Where it stands"
// (GET-1800). Its sections are chosen from what the facts are about, so a topic is a section of it,
// and each sentence opens the words it rests on. Below it, an account's health and the fields shown
// on the record. Before the brief is written, the kinds of fact (useProfileDoc) stand in for it.
import { useMemo, type ReactNode } from "react";
import { DocSection, Properties, causesByFact, citeOfNote, numberSources, useProfileDoc, useShownProperties, type Cite, type DocSectionData, type ProfileInput } from "@/components/record/Profile";
import { BriefBody, type BriefEntity } from "@/components/record/BriefBody";
import { cn } from "@/lib/utils";
import { when } from "@/lib/format";
import { useT } from "@/i18n";


/** A written brief as the api serves it (apps/api/src/lib/recordBriefs.mjs). */
/** The record's brief, as recordBriefs.ts keys it. */
const WHERE_IT_STANDS = "where_it_stands";

export interface RecordBriefView {
  key: string; title: string; question: string;
  status: "ok" | "failed" | "writing" | "restricted";
  refreshed_at: string | null; body: string | null;
  entities: Record<string, BriefEntity>;
}

export function RecordBrief({ health, object, empty, briefs, positions, ...input }: ProfileInput & {
  /** The written briefs, when the api has them. */
  briefs?: RecordBriefView[] | null;
  /** Our team's position on the record (GET-1805): facts a brief may rest on, kept out of All facts. */
  positions?: ProfileInput["facts"] | null;
  /** An account's health, the first category of its Brief. A person has none. */
  health?: ReactNode;
  object: "company" | "person" | "deal";
  /** What to say when nothing has been learned yet. */
  empty: string;
}) {
  const t = useT();
  const doc = useProfileDoc(input);
  const props = useShownProperties(input.recordId, object);

  const written = briefs ?? [];
  // Each fact's quote card, by claim id, for the sentences of a brief.
  const { facts, nameOf, links } = input;
  const cites = useMemo(() => {
    const m = new Map<string, Cite>();
    const causes = causesByFact(links, facts);
    for (const n of [...facts, ...(positions ?? [])]) {
      const id = n.metadata?.voiced_by_contact_id;
      const who = (typeof id === "string" && nameOf(id)) || (typeof n.metadata?.speaker === "string" ? n.metadata.speaker : null);
      m.set(n.id, { ...citeOfNote(n, who), ...causes.get(n.id) });
    }
    return m;
  }, [facts, positions, nameOf, links]);
  // One brief per record (GET-1810): Where it stands. Its sections are whatever the facts are about,
  // so a topic (the security review, who decides) is a section of it, never a brief of its own.
  const main = written.find((b) => b.key === WHERE_IT_STANDS) ?? written[0];
  const nothing = !main && !doc.sections.length && !health && !props.shown.length;

  // One page, top to bottom: the brief, then the account's health, then its fields. Before the
  // brief is written, the kinds of fact stand in for it.
  return (
    <div className="min-w-0 space-y-10">
      {nothing && <p className="px-3 text-[13px] text-muted-foreground">{empty}</p>}
      {main ? <Brief brief={main} cites={cites} /> : doc.sections.map((s) => <Section key={s.key} section={s} />)}
      {/* The health card names itself. */}
      {health && <div className="min-w-0 space-y-4">{health}</div>}
      {props.shown.length > 0 && input.recordId && (
        <Pane title={t("recordPage.brief.fields")}><Properties recordId={input.recordId} object={object} bare /></Pane>
      )}
    </div>
  );
}

function BriefStatus({ brief: b }: { brief: RecordBriefView }) {
  const t = useT();
  if (b.status === "ok") return b.refreshed_at
    ? <span className="flex-shrink-0 pt-1 text-[11.5px] text-muted-foreground/70">{when(b.refreshed_at)}</span> : null;
  const [dot, text] = b.status === "failed" ? ["bg-amber-500", t("recordPage.brief.paused")]
    : b.status === "writing" ? ["bg-muted-foreground/40 animate-pulse", t("recordPage.brief.writing")]
    : ["bg-muted-foreground/40", t("recordPage.brief.restricted")];
  return (
    <span className="flex flex-shrink-0 items-center gap-1.5 pt-1 text-[11.5px] text-muted-foreground/80">
      <span className={cn("h-1.5 w-1.5 flex-shrink-0 rounded-full", dot)} />
      {text}
    </span>
  );
}

/** One written brief: its question, then the text, each sentence opening the words it rests on. */
function Brief({ brief: b, cites }: { brief: RecordBriefView; cites: Map<string, Cite> }) {
  const t = useT();
  return (
    <article className="min-w-0">
      <header className="flex items-baseline gap-3 px-3" title={b.question}>
        <h2 className="min-w-0 flex-1 text-[15px] font-semibold tracking-[-0.01em] text-foreground/75">{b.title}</h2>
        <BriefStatus brief={b} />
      </header>
      <div className="mt-3">
        {b.body ? <BriefBody body={b.body} cites={cites} entities={b.entities ?? {}} />
          : <p className="px-3 text-[13px] text-muted-foreground">
              {b.status === "failed" ? t("recordPage.brief.pausedBody") : b.status === "restricted" ? t("recordPage.brief.restrictedBody") : t("recordPage.brief.writingBody")}
            </p>}
      </div>
    </article>
  );
}

function Pane({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <article className="min-w-0">
      <header className="px-3">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground/75">{title}</h2>
        {hint && <p className="pt-0.5 text-[12px] leading-relaxed text-muted-foreground">{hint}</p>}
      </header>
      <div className="mt-3 space-y-4">{children}</div>
    </article>
  );
}

/** One kind of thing we learned, every line of it, with its sources at the end. */
function Section({ section }: { section: DocSectionData | undefined }) {
  // Each row names its own source, so no list of sources at the end.
  const { num } = useMemo(() => numberSources(section ? [section] : []), [section]);
  if (!section) return null;
  return (
    <Pane title={section.title}>
      <DocSection title="" lines={section.lines} num={num} shown={Infinity} strong />
    </Pane>
  );
}
