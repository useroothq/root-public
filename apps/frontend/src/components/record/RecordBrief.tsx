// The Brief (GET-1775): what we know about an account or a person, on the Overview tab.
//
// One page, read top to bottom (GET-1810): the record's one written brief, "Where it stands"
// (GET-1800). Its sections are chosen from what the facts are about, so a topic is a section of it,
// and each sentence opens the words it rests on. Below it, an account's health and the fields shown
// on the record. Before the brief is written, the kinds of fact (useProfileDoc) stand in for it.
import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, MessageSquareQuote, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { DocSection, Properties, causesByFact, citeOfNote, numberSources, useProfileDoc, useShownProperties, type Cite, type DocSectionData, type ProfileInput } from "@/components/record/Profile";
import { BriefBody, type BriefEntity } from "@/components/record/BriefBody";
import { useApi } from "@/lib/useApi";
import { mentionKindMeta } from "@/lib/mentionKinds";
import { cn } from "@/lib/utils";
import { when } from "@/lib/format";
import { useT } from "@/i18n";


/** A written brief as the api serves it (apps/api/src/lib/recordBriefs.mjs). */
/** The record's brief, as recordBriefs.ts keys it. */
const WHERE_IT_STANDS = "where_it_stands";
export const WORKING_STYLE = "working_style";

export interface RecordBriefView {
  key: string; title: string; question: string;
  status: "ok" | "failed" | "writing" | "restricted";
  refreshing?: boolean;
  refreshed_at: string | null; body: string | null;
  entities: Record<string, BriefEntity>;
}

export function RecordBrief({ health, object, empty, briefs, positions, activityCount, relationshipLabel, ...input }: ProfileInput & {
  /** The written briefs, when the api has them. */
  briefs?: RecordBriefView[] | null;
  /** Our team's position on the record (GET-1805): facts a brief may rest on, kept out of All facts. */
  positions?: ProfileInput["facts"] | null;
  /** Total direct activities (calls + emails) for the subtle provenance footer. */
  activityCount?: number;
  /** Human-readable relationship label (e.g. Client, Network, Partner) for the provenance footer. */
  relationshipLabel?: string | null;
  /** An account's health, the first category of its Brief. A person has none. */
  health?: ReactNode;
  object: "company" | "person" | "deal";
  /** What to say when nothing has been learned yet. */
  empty: string;
}) {
  const t = useT();
  const { ws, call } = useApi();
  const queryClient = useQueryClient();
  const doc = useProfileDoc(input);
  const props = useShownProperties(input.recordId, object);

  const [showAllMentions, setShowAllMentions] = useState(false);
  const [refreshingNow, setRefreshingNow] = useState(false);
  const triggerRefreshBrief = async () => {
    if (!input.recordId || refreshingNow || (object !== "person" && object !== "company")) return;
    setRefreshingNow(true);
    try {
      const endpoint = object === "person"
        ? `/api/contacts/${encodeURIComponent(input.recordId)}/refresh-brief`
        : `/api/companies/${encodeURIComponent(input.recordId)}/refresh-brief`;
      await call(endpoint, { method: "POST", body: JSON.stringify({}) });
      await queryClient.invalidateQueries({ queryKey: ["contact", input.recordId] });
      window.dispatchEvent(new CustomEvent("root-record-brief-refreshed", { detail: { id: input.recordId, object } }));
    } catch { /* silent */ }
    finally { setRefreshingNow(false); }
  };
  const mentionsQuery = useQuery({
    queryKey: ["record-mentions", ws, input.recordId],
    enabled: !!ws && !!input.recordId && (object === "company" || object === "person"),
    staleTime: 60_000,
    queryFn: () =>
      call<{
        mentions?: Array<{
          id: string;
          kind: string;
          summary: string;
          quote?: string;
          mentionedBy: string;
          sourceLabel: string;
          date: string;
          epistemicClass?: string;
        }>;
      }>(`/api/voice/mentions?entityId=${encodeURIComponent(input.recordId || "")}`).catch(() => ({ mentions: [] })),
  });
  const mentions = mentionsQuery.data?.mentions ?? [];
  const visibleMentions = showAllMentions ? mentions : mentions.slice(0, 5);

  const [retiringId, setRetiringId] = useState<string | null>(null);
  const retireFact = async (noteId: string) => {
    if (!input.recordId || retiringId || (object !== "person" && object !== "company")) return;
    setRetiringId(noteId);
    try {
      const endpoint = object === "person"
        ? `/api/contacts/${encodeURIComponent(input.recordId)}/memories/${encodeURIComponent(noteId)}`
        : `/api/companies/${encodeURIComponent(input.recordId)}/memories/${encodeURIComponent(noteId)}`;
      await call(endpoint, { method: "DELETE" });
      toast.success("Fact retired — updating brief");
      await triggerRefreshBrief();
    } catch {
      toast.error("Could not retire fact");
    } finally {
      setRetiringId(null);
    }
  };

  const written = briefs ?? [];
  // Each fact's quote card, by claim id, for the sentences of a brief.
  const { facts, nameOf, links } = input;
  const cites = useMemo(() => {
    const m = new Map<string, Cite>();
    const causes = causesByFact(links, facts);
    const canRetire = !!input.recordId && (object === "person" || object === "company");
    for (const n of [...facts, ...(positions ?? [])]) {
      const id = n.metadata?.voiced_by_contact_id;
      const who = (typeof id === "string" && nameOf(id)) || (typeof n.metadata?.speaker === "string" ? n.metadata.speaker : null);
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(n.id ?? ""));
      m.set(n.id, {
        ...citeOfNote(n, who),
        ...causes.get(n.id),
        ...(canRetire && isUuid ? {
          extra: (
            <button
              type="button"
              disabled={retiringId === n.id}
              onClick={() => void retireFact(n.id)}
              className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-destructive disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" />
              <span>{retiringId === n.id ? "Retiring…" : "Not about them · Retire fact"}</span>
            </button>
          ),
        } : {}),
      });
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facts, positions, nameOf, links, retiringId, input.recordId, object]);
  // One brief per record (GET-1810): Where it stands. Its sections are whatever the facts are about,
  // so a topic (the security review, who decides) is a section of it, never a brief of its own.
  const main = written.find((b) => b.key === WHERE_IT_STANDS) ?? written[0];
  const nothing = !main && !doc.sections.length && !health && !props.shown.length && !mentions.length;

  // One page, top to bottom: the brief, then the account's health, then its fields, then third-party mentions.
  return (
    <div className="min-w-0 space-y-10">
      {nothing && <p className="px-3 text-[13px] text-muted-foreground">{empty}</p>}
      {main ? (
        <Brief
          brief={main}
          cites={cites}
          onRefresh={input.recordId && (object === "person" || object === "company") ? triggerRefreshBrief : undefined}
          busy={refreshingNow}
          provenance={[
            facts.length > 0 ? `${facts.length} ${facts.length === 1 ? "fact" : "facts"}` : null,
            activityCount && activityCount > 0 ? `${activityCount} ${activityCount === 1 ? "activity" : "activities"}` : null,
            relationshipLabel ? relationshipLabel : null,
          ].filter(Boolean).join(" · ") || null}
        />
      ) : doc.sections.map((s) => <Section key={s.key} section={s} />)}
      {/* The health card names itself. */}
      {health && <div className="min-w-0 space-y-4">{health}</div>}
      {props.shown.length > 0 && input.recordId && (
        <Pane title={t("recordPage.brief.fields")}><Properties recordId={input.recordId} object={object} bare /></Pane>
      )}
      {mentions.length > 0 && (
        <Pane
          title={`Mentioned in (${mentions.length})`}
          hint="Second-hand references from calls, emails, and notes where this record was talked about — separate from direct interactions."
        >
          <div className="space-y-2.5 px-3">
            {visibleMentions.map((m) => {
              const km = mentionKindMeta(m.kind);
              return (
                <div key={m.id} className="rounded-xl border border-hairline bg-card/70 p-3.5 text-[12.5px]">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <MessageSquareQuote className="mt-0.5 size-3.5 shrink-0 text-amber-600/80 dark:text-amber-400/80" strokeWidth={1.7} />
                      <span className="font-medium leading-snug text-foreground">{m.summary || "Referenced in conversation"}</span>
                    </div>
                    <span className={cn("shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-medium", km.cls)}>
                      {km.label}
                    </span>
                  </div>
                  {m.quote && (
                    <blockquote className="mt-2 ml-5 border-l-2 border-amber-500/35 pl-2.5 text-[12px] italic leading-relaxed text-muted-foreground">
                      “{m.quote}”
                    </blockquote>
                  )}
                  <div className="mt-2 ml-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground/85">
                    <span>Mentioned by {m.mentionedBy}</span>
                    {m.sourceLabel && (
                      <>
                        <span>·</span>
                        <span>{m.sourceLabel}</span>
                      </>
                    )}
                    {m.date && (
                      <>
                        <span>·</span>
                        <span>{m.date}</span>
                      </>
                    )}
                    <span className="rounded-full border border-amber-500/20 bg-amber-500/10 px-1.5 py-px text-[10px] font-medium text-amber-700 dark:text-amber-400">
                      Second-hand
                    </span>
                  </div>
                </div>
              );
            })}
            {mentions.length > 5 && (
              <button
                type="button"
                onClick={() => setShowAllMentions((v) => !v)}
                className="inline-flex items-center gap-1 px-1 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {showAllMentions ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                {showAllMentions ? "Show fewer mentions" : `Show all ${mentions.length} mentions`}
              </button>
            )}
          </div>
        </Pane>
      )}
    </div>
  );
}

function BriefStatus({ brief: b, busy }: { brief: RecordBriefView; busy?: boolean }) {
  const t = useT();
  const isUpdating = !!busy || (b.status === "ok" && !!b.refreshing);
  if (b.status === "ok" && !isUpdating) return b.refreshed_at
    ? <span className="flex-shrink-0 pt-1 text-[11.5px] text-muted-foreground/70">{when(b.refreshed_at)}</span> : null;
  if (isUpdating) {
    return (
      <span className="flex flex-shrink-0 items-center gap-1.5 text-[11.5px] text-muted-foreground/85">
        <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[#066B39] animate-pulse dark:bg-[#3DD68C]" />
        {b.body ? "Updating…" : t("recordPage.brief.writing")}
      </span>
    );
  }
  const [dot, text] = b.status === "failed" ? ["bg-amber-500", t("recordPage.brief.paused")]
    : b.status === "writing" ? ["bg-[#066B39] animate-pulse dark:bg-[#3DD68C]", t("recordPage.brief.writing")]
    : ["bg-muted-foreground/40", t("recordPage.brief.restricted")];
  return (
    <span className="flex flex-shrink-0 items-center gap-1.5 text-[11.5px] text-muted-foreground/80">
      <span className={cn("h-1.5 w-1.5 flex-shrink-0 rounded-full", dot)} />
      {text}
    </span>
  );
}

/** Calm, minimalist shimmering prose skeleton while a new brief is being written. */
function BriefWritingSkeleton() {
  const bar = (widthCls: string, delayMs: number, tall = false) => (
    <div className={cn("relative overflow-hidden rounded-full bg-muted/65", tall ? "h-3" : "h-2.5", widthCls)}>
      <div
        className="absolute inset-0 bg-gradient-to-r from-transparent via-background/70 to-transparent animate-shimmer"
        style={{ animationDelay: `${delayMs}ms` }}
      />
    </div>
  );
  return (
    <div className="space-y-5 px-3 py-1" aria-busy="true" aria-label="Writing brief">
      <div className="space-y-2.5">
        {bar("w-[92%]", 0)}
        {bar("w-[84%]", 120)}
        {bar("w-[61%]", 240)}
      </div>
      <div className="space-y-2.5 pt-1">
        {bar("w-24", 180, true)}
        {bar("w-[88%]", 300)}
        {bar("w-[70%]", 420)}
      </div>
      <p className="text-[12px] text-muted-foreground/75">Reading recent calls and emails…</p>
    </div>
  );
}

/** One written brief: its question, then the text, each sentence opening the words it rests on. */
function Brief({ brief: b, cites, onRefresh, busy, provenance }: { brief: RecordBriefView; cites: Map<string, Cite>; onRefresh?: () => void; busy?: boolean; provenance?: string | null }) {
  const t = useT();
  const active = !!busy || b.status === "writing" || (b.status === "ok" && !!b.refreshing);
  return (
    <article className="min-w-0">
      <header className="flex items-center gap-2 px-3" title={b.question}>
        <h2 className="min-w-0 flex-1 text-[15px] font-semibold tracking-[-0.01em] text-foreground/75">{b.title}</h2>
        <BriefStatus brief={b} busy={busy} />
        {onRefresh && (
          <button
            type="button"
            disabled={busy}
            onClick={onRefresh}
            title="Rewrite brief from latest interactions"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-border/70 px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw className={cn("h-3 w-3", busy && "animate-spin")} />
            <span>{busy ? "Writing…" : "Refresh"}</span>
          </button>
        )}
      </header>
      {active && b.body && (
        <div className="mx-3 mt-2.5 h-[1.5px] overflow-hidden rounded-full bg-hairline">
          <div className="h-full w-1/2 bg-gradient-to-r from-transparent via-[#066B39]/60 to-transparent animate-shimmer dark:via-[#3DD68C]/60" />
        </div>
      )}
      <div className={cn("mt-3 transition-opacity duration-300", active && b.body && "opacity-60")}>
        {b.body ? (
          <>
            <BriefBody body={b.body} cites={cites} entities={b.entities ?? {}} />
            {provenance && (
              <p className="mt-4 px-3 text-[11.5px] text-muted-foreground/70">
                Based on {provenance}
              </p>
            )}
          </>
        ) : active ? (
          <BriefWritingSkeleton />
        ) : (
          <p className="px-3 text-[13px] text-muted-foreground">
            {b.status === "failed" ? t("recordPage.brief.pausedBody") : t("recordPage.brief.restrictedBody")}
          </p>
        )}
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

/**
 * Companion tab for a Person ("How they communicate") or Company ("How they work").
 * Renders the `working_style` brief with clickable quote citations and live entity chips,
 * or a quiet threshold notice until at least 3 direct facts/quotes exist.
 */
export function RecordPlaybook({
  object,
  name,
  recordId,
  briefs,
  links,
  facts,
  positions,
  nameOf,
}: {
  object: "company" | "person";
  name: string;
  recordId?: string | null;
  briefs?: RecordBriefView[] | null;
  links?: ProfileInput["links"];
  facts: ProfileInput["facts"];
  positions?: ProfileInput["facts"] | null;
  nameOf: ProfileInput["nameOf"];
}) {
  const { call } = useApi();
  const queryClient = useQueryClient();
  const [refreshingNow, setRefreshingNow] = useState(false);

  const triggerRefresh = async () => {
    if (!recordId || refreshingNow) return;
    setRefreshingNow(true);
    try {
      const endpoint = object === "person"
        ? `/api/contacts/${encodeURIComponent(recordId)}/refresh-brief`
        : `/api/companies/${encodeURIComponent(recordId)}/refresh-brief`;
      await call(endpoint, { method: "POST", body: JSON.stringify({}) });
      await queryClient.invalidateQueries({ queryKey: [object === "person" ? "contact" : "company", recordId] });
      window.dispatchEvent(new CustomEvent("root-record-brief-refreshed", { detail: { id: recordId, object } }));
    } catch { /* silent */ }
    finally { setRefreshingNow(false); }
  };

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

  const directCount = useMemo(
    () => facts.filter((f) => f.metadata?.side !== "ours").length,
    [facts],
  );
  const playbook = (briefs ?? []).find((b) => b.key === WORKING_STYLE) ?? null;

  if (!playbook) {
    const needed = Math.max(0, 3 - directCount);
    return (
      <div className="min-w-0 px-3 py-4">
        <div className="rounded-xl border border-border/70 bg-card/50 p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background text-muted-foreground">
              <MessageSquareQuote className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-[14px] font-semibold text-foreground">
                {object === "person" ? "How they communicate" : "How they work"}
              </h3>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
                {object === "person"
                  ? `Root builds a communication guide for ${name} automatically once there are at least 3 direct quotes or facts from their calls and emails.`
                  : `Root builds a working guide for ${name} automatically once there are at least 3 direct facts from conversations with their team.`}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <span className="text-[11.5px] tabular-nums text-muted-foreground">
                  {directCount} of 3 direct {directCount === 1 ? "fact" : "facts"} captured{needed > 0 ? ` · ${needed} more needed` : ""}
                </span>
                {directCount >= 3 && recordId && (
                  <button
                    type="button"
                    disabled={refreshingNow}
                    onClick={() => void triggerRefresh()}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border/70 bg-background px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-50"
                  >
                    <RefreshCw className={cn("h-3 w-3", refreshingNow && "animate-spin")} />
                    <span>{refreshingNow ? "Writing…" : "Generate now"}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-w-0">
      <Brief
        brief={playbook}
        cites={cites}
        onRefresh={recordId ? triggerRefresh : undefined}
        busy={refreshingNow}
        provenance={
          directCount > 0
            ? `${directCount} direct ${directCount === 1 ? "fact" : "facts"} from ${object === "person" ? "their calls and emails" : "conversations across this account"}`
            : null
        }
      />
    </div>
  );
}
