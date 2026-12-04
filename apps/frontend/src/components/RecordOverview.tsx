// The Overview — the first thing you see on any account, wherever you opened it from.
//
// Every other tab is a CHANNEL: emails, LinkedIn, Slack, calls. Each answers "what
// happened over here". None answers the question you actually arrive with, which is "who
// is this, and is this account alive". So Overview goes first and answers exactly that:
//
//   left    the whole record, editable in place. Not a summary of the record with the
//           real one hiding in a rail — the record.
//   right   twelve months of activity as dots. A year of the relationship in one glance.
//           A score of 85 next to a wall of empty dots is a lead you have lost, and no
//           field on the left will ever tell you that.
//
// The old right-hand "Record Details" rail is gone. It was a third column holding the
// fields that Overview was already pretending to show, so the record lived in two places
// and neither was complete. Everything it had — every editable field, closed-lost — is
// here, in the one place a record belongs.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TIER_UI, tierFromScore, type IcpTier } from "@/components/mind/shared";
import { stageColor } from "@/components/mind/entities";
import { Linkedin, ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { day, money } from "@/lib/format";
import { OwnerBadge } from "@/components/OwnerBadge";
import { ALL_PIPELINE_STAGES, normalizeStage, stageLabel } from "@/config/pipeline";
import { appLocale } from "@/i18n/languages";
import { useT, getAppLanguage, type TKey } from "@/i18n";

// The latest inbound reply's disposition, rendered as a chip next to Intent. This
// is a DIFFERENT axis from intent: intent = how ready-to-buy they are, reply = how
// they last answered. Staked as a reply_signal claim by the worker on every reply.
// Colour on the word only (GET-658): no filled chip, the search palette's quiet way.
const REPLY_UI: Record<string, { label: TKey; text: string }> = {
  positive:       { label: "recordPage.reply.positive",     text: "text-positive" },
  objection:      { label: "recordPage.reply.objection",    text: "text-warning" },
  neutral:        { label: "recordPage.reply.neutral",      text: "text-muted-foreground" },
  negative:       { label: "recordPage.reply.negative",     text: "text-risk" },
  unsubscribe:    { label: "recordPage.reply.unsubscribe",  text: "text-risk" },
  do_not_contact: { label: "recordPage.reply.doNotContact", text: "text-risk" },
  auto_reply:     { label: "recordPage.reply.autoReply",    text: "text-muted-foreground" },
  bounce:         { label: "recordPage.reply.bounce",       text: "text-muted-foreground" },
};

// ── The activity year ────────────────────────────────────────────────────────
// 53 weeks of dots, one column per week, one row per weekday — the shape everyone
// already knows how to read.
export function ActivityYear({ acts }: { acts: any[] }) {
  // Land on the RIGHT EDGE. A year of history that opens on last July is showing you the
  // least useful end of itself — what you want to know is whether this account is warm
  // NOW, and "now" is the last column.
  const scroller = useRef<HTMLDivElement>(null);
  const t = useT();
  useEffect(() => { const el = scroller.current; if (el) el.scrollLeft = el.scrollWidth; }, [acts]);

  const { cells, months, max, total } = useMemo(() => {
    const byDay = new Map<string, number>();
    for (const a of acts) {
      const t = a.occurred_at || a.created_at;
      if (!t) continue;
      const d = new Date(t);
      if (Number.isNaN(+d)) continue;
      const k = d.toISOString().slice(0, 10);
      byDay.set(k, (byDay.get(k) || 0) + 1);
    }
    const end = new Date();
    end.setHours(0, 0, 0, 0);
    end.setDate(end.getDate() + (6 - end.getDay()));   // flush to this week's Saturday
    const WEEKS = 53;
    const cells: { k: string; n: number; d: Date }[][] = [];
    const months: { col: number; label: string }[] = [];
    let seen = -1, total = 0, max = 0;
    for (let w = 0; w < WEEKS; w++) {
      const col: { k: string; n: number; d: Date }[] = [];
      for (let dow = 0; dow < 7; dow++) {
        const d = new Date(end);
        d.setDate(end.getDate() - ((WEEKS - 1 - w) * 7 + (6 - dow)));
        const k = d.toISOString().slice(0, 10);
        const n = byDay.get(k) || 0;
        total += n; if (n > max) max = n;
        col.push({ k, n, d });
      }
      const m = col[0].d.getMonth();
      if (m !== seen) { seen = m; months.push({ col: w, label: col[0].d.toLocaleString(appLocale("en"), { month: "short" }) }); }
      cells.push(col);
    }
    return { cells, months, max, total };
  }, [acts]);

  const step = (n: number) => (n === 0 ? 0 : max <= 1 ? 4 : Math.min(4, Math.ceil((n / max) * 4)));
  const TONE = [
    "bg-muted/60",
    "bg-emerald-200 dark:bg-emerald-900/70",
    "bg-emerald-300 dark:bg-emerald-800",
    "bg-emerald-400 dark:bg-emerald-600",
    "bg-emerald-500 dark:bg-emerald-500",
  ];

  return (
    <div>
      <div className="flex items-baseline justify-between mb-3">
        <h3 className="section-title">{t("recordPage.activity.activity")}</h3>
        <span className="text-[12px] text-muted-foreground/60 tabular-nums">
          {t("recordPage.overview.touches", { count: total })}
        </span>
      </div>
      {/* Fills the card's width; scrolls sideways only when a cell would get smaller than 9px. */}
      <div ref={scroller} className="overflow-x-auto pb-1">
        <div className="min-w-[640px]">
          <div className="relative mb-1.5 h-5">
            {months.filter((m, i) => !(months[i + 1] && months[i + 1].col - m.col < 3)).map((m, i) => (
              <span key={i} className="absolute text-[11px] text-muted-foreground/50" style={{ left: `${(m.col / cells.length) * 100}%` }}>
                {m.label}
              </span>
            ))}
          </div>
          <div className="grid gap-[3px]" style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}>
            {cells.map((col, w) => (
              <div key={w} className="flex flex-col gap-[3px]">
                {col.map(c => (
                  <div key={c.k} title={`${c.k}${c.n ? ` · ${c.n}` : ""}`}
                       className={cn("aspect-square w-full rounded-[3px]", TONE[step(c.n)])} />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
      {total === 0 && (
        <p className="text-[12.5px] text-muted-foreground/60 mt-3">
          {t("recordPage.overview.nothingInYear")}
        </p>
      )}
    </div>
  );
}

type F = { label: string; key: string; val: string | null; type?: "select" | "number" | "textarea" | "link"; opts?: string[] };

export function RecordOverview({
  contact, company, prediction, activities, pipelineStages, onPatch, onMarkLost, lostState,
  onTogglePersonal, personalSaving, rightTop, recordOnly, salesHidden = false,
}: {
  contact: any; company: any; prediction: any; activities: any[];
  pipelineStages: string[];
  onPatch: (key: string, value: string) => void;
  onMarkLost?: () => void;
  lostState?: { marking: boolean; marked: boolean };
  onTogglePersonal?: (on: boolean) => void;
  personalSaving?: boolean;
  /** Optional content rendered in the right column, above the activity year. */
  rightTop?: ReactNode;
  /** Render ONLY the record card (for a persistent left column, Attio-style). */
  recordOnly?: boolean;
  /** Not someone we sell to (GET-1147: a teammate, investor, partner… on the personal page): no pipeline, ICP or intent. */
  salesHidden?: boolean;
}) {
  const isPersonal = !!contact?.is_personal;
  const hideSales = isPersonal || salesHidden;
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(true);
  const t = useT();
  const c = contact ?? {};

  const score = prediction?.score ?? (c.icp_score != null ? Number(c.icp_score) : null);
  const tier: IcpTier | null = prediction?.tier ?? tierFromScore(score);

  const start = (k: string, v: string | null) => { setEditing(k); setDraft(v ?? ""); };
  const commit = (k: string) => { onPatch(k, draft); setEditing(null); };

  // The stage select is a WRITE path — whatever it lists is what gets saved onto
  // pipeline_stage — so its options come from the funnel, not from the caller.
  // A caller's list is kept only when EVERY entry is already a current stage;
  // one legacy or phantom name (the old `onboarding` column) and the whole list is
  // dropped for the real ladder, because offering it is how a stage no backend
  // recognises gets written in the first place. All-or-nothing rather than a
  // filter: filtering a stale list leaves a truncated ladder, missing aware /
  // evaluating / client and never gaining meeting_booked / discovery / demo.
  const callerStagesAreCurrent =
    pipelineStages.length > 0 && pipelineStages.every(s => normalizeStage(s) === s);
  const STAGE_OPTS: string[] = callerStagesAreCurrent ? pipelineStages : [...ALL_PIPELINE_STAGES];

  // Read side: the DB has not been migrated, so a row can still say `evaluating`.
  // Normalize it here or the tag shows a stage that no longer exists and the
  // select opens on a value none of its options match.
  const stageVal = normalizeStage(c.pipeline_stage) ?? c.pipeline_stage ?? null;

  // The whole record, in one column. The patch keys are the API's, not the column names.
  const FIELDS: F[] = [
    { label: t("recordPage.field.firstName"),  key: "firstName",      val: c.first_name ?? null },
    { label: t("recordPage.field.lastName"),   key: "lastName",       val: c.last_name ?? null },
    { label: t("recordPage.field.title"),      key: "jobTitle",       val: c.job_title ?? null },
    { label: t("recordPage.field.company"),    key: "company",        val: company?.name ?? c.company ?? null },
    { label: t("recordPage.field.email"),      key: "email",          val: c.email ?? null },
    { label: t("recordPage.field.phone"),      key: "phone",          val: c.phone ?? null },
    { label: "LinkedIn",    key: "linkedinUrl",    val: c.linkedin_url ?? null, type: "link" },
    // Network (GET-1017): someone we know, not a deal, so none of the pipeline fields.
    ...(hideSales ? [] : [
      { label: t("recordPage.field.stage"),      key: "pipeline_stage", val: stageVal, type: "select", opts: STAGE_OPTS },
      { label: t("recordPage.field.dealStage"),  key: "dealStage",      val: c.deal_stage ?? null },
      { label: t("recordPage.field.dealValue"),  key: "dealValue",      val: c.deal_value != null ? String(c.deal_value) : null, type: "number" },
      { label: t("recordPage.field.source"),     key: "lead_source",    val: c.lead_source ?? null },
    ] as F[]),
    { label: t("recordPage.field.industry"),   key: "industry",       val: c.industry ?? null },
    { label: t("recordPage.field.department"), key: "department",     val: c.department ?? null },
    { label: t("recordPage.field.seniority"),  key: "seniority",      val: c.seniority ?? null },
    { label: t("recordPage.field.city"),       key: "city",           val: c.city ?? null },
    { label: t("recordPage.field.country"),    key: "country",        val: c.country ?? null },
    { label: t("recordPage.field.notes"),      key: "notes",          val: c.notes ?? null, type: "textarea" },
  ];

  const recordCard = (
      <div className={recordOnly ? "" : "rounded-2xl border border-border/70 bg-card p-5"}>
        {recordOnly ? (
          /* On the person record it's the left pane's section heading, not a toggle: the
             fields are always shown. */
          <div className="flex min-h-7 min-w-0 items-center gap-1.5 px-2 text-[11.5px] font-medium text-muted-foreground/60">
            <span>{t("recordPage.overview.details")}</span>
            {isPersonal && <span className="ml-auto font-normal">{t("recordPage.overview.network")}</span>}
          </div>
        ) : (
          <button onClick={() => setDetailsOpen(v => !v)} className="flex items-center gap-1.5 mb-2 w-full text-left">
            {detailsOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground/40" /> : <ChevronRight className="h-4 w-4 text-muted-foreground/40" />}
            <span className="text-[13.5px] font-medium text-foreground">{t("recordPage.overview.details")}</span>
            {isPersonal && (
              <span className="ml-1 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium bg-muted text-muted-foreground/80">
                {t("recordPage.overview.network")}
              </span>
            )}
          </button>
        )}
        {(recordOnly || detailsOpen) && (<>
        {/* Who on the team owns this person — the same co-attendance ownership an
            account shows, so a person record answers "whose is this?" too. */}
        {c.owner_name && (
          <Row label={t("recordPage.preview.owner")}>
            <OwnerBadge name={c.owner_name} avatar={c.owner_avatar} />
          </Row>
        )}
        {/* Read-only, because the model owns it. A score you can type over is not a score. */}
        {!hideSales && (<>
        <Row label="ICP">
          {score != null ? (
            <span className="inline-flex items-center gap-2">
              <span className="tabular-nums font-medium">{Math.round(score)}</span>
              {tier && <span className="text-[12px] text-muted-foreground/70">{TIER_UI[tier].label}</span>}
            </span>
          ) : <span className="text-muted-foreground/40">{t("recordPage.overview.neverScored")}</span>}
        </Row>
        <Row label={t("recordPage.overview.intent")}>
          {c.intent_band && c.intent_band !== "Dormant"
            ? <span>{c.intent_band}{c.intent_score != null && <span className="text-muted-foreground/60 tabular-nums"> · {Math.round(Number(c.intent_score))}</span>}</span>
            : <span className="text-muted-foreground/40">—</span>}
        </Row>
        </>)}
        {c.reply_signal && !hideSales && (
          <Row label={t("recordPage.overview.reply")}>
            <span className="inline-flex items-center gap-2">
              <span className={REPLY_UI[c.reply_signal]?.text ?? "text-muted-foreground"}>
                {REPLY_UI[c.reply_signal] ? t(REPLY_UI[c.reply_signal].label) : c.reply_signal}
              </span>
              {c.reply_at && <span className="text-muted-foreground/70 text-[12px]">{day(c.reply_at)}</span>}
            </span>
          </Row>
        )}
        <Row label={t("recordPage.overview.firstSeen")}>
          {c.created_at ? day(c.created_at) : <span className="text-muted-foreground/60">—</span>}
        </Row>

        {FIELDS.map(f => (
          <Row key={f.key} label={f.label}>
            {editing === f.key ? (
              f.type === "select" ? (
                <select autoFocus value={draft}
                  onChange={e => { setDraft(e.target.value); onPatch(f.key, e.target.value); setEditing(null); }}
                  className="w-full rounded-md border border-border bg-background px-2 py-1 text-[13px] outline-none focus:border-foreground/40">
                  {/* value stays the stored stage; only the text is the display name */}
                  {f.opts?.map(o => <option key={o} value={o}>{f.key === "pipeline_stage" ? stageLabel(o) : o}</option>)}
                </select>
              ) : f.type === "textarea" ? (
                <textarea autoFocus rows={3} value={draft}
                  onChange={e => setDraft(e.target.value)}
                  onBlur={() => commit(f.key)}
                  onKeyDown={e => { if (e.key === "Escape") setEditing(null); }}
                  className="w-full rounded-md border border-border bg-background px-2 py-1 text-[13px] outline-none focus:border-foreground/40 resize-none leading-relaxed" />
              ) : (
                <input autoFocus type={f.type === "number" ? "number" : "text"} value={draft}
                  onChange={e => setDraft(e.target.value)}
                  onBlur={() => commit(f.key)}
                  onKeyDown={e => { if (e.key === "Enter") commit(f.key); if (e.key === "Escape") setEditing(null); }}
                  className="w-full rounded-md border border-border bg-background px-2 py-1 text-[13px] outline-none focus:border-foreground/40" />
              )
            ) : f.type === "link" && f.val ? (
              // LinkedIn: the icon IS the link. A blue "in" reads faster than the word
              // "Profile" and it is the mark everyone already scans for.
              <a href={f.val} target="_blank" rel="noreferrer" title={t("recordPage.overview.openLinkedIn")}
                 className="inline-flex items-center text-[#0A66C2] hover:opacity-80 transition-opacity">
                <Linkedin className="h-[17px] w-[17px]" strokeWidth={1.9} />
              </a>
            ) : f.key === "pipeline_stage" && f.val ? (
              // Stage as a coloured tag — the same colours the People table uses, so a
              // stage reads the same way wherever you see it. Click to change.
              <button onClick={() => start(f.key, f.val)} title={t("recordPage.overview.clickToChange")}
                className="-mx-1.5 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors duration-fast hover:bg-hover">
                <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full" style={{ background: stageColor(f.val) }} />
                {stageLabel(f.val)}
              </button>
            ) : (
              <span onClick={() => start(f.key, f.val)} title={t("recordPage.overview.clickToEdit")}
                className={cn(
                  "block cursor-text rounded-md -mx-1.5 px-1.5 py-0.5 transition-colors duration-fast hover:bg-hover [overflow-wrap:anywhere]",
                  f.val ? "text-foreground" : "text-muted-foreground/40",
                )}>
                {f.val == null ? t("recordPage.overview.addField", { field: getAppLanguage() === "de" ? f.label : f.label.toLowerCase() }) : f.key === "dealValue" && Number.isFinite(Number(f.val)) ? money(Number(f.val)) : f.val}
              </span>
            )}
          </Row>
        ))}

        <div className="mt-5 flex items-center gap-4">
          {onMarkLost && !hideSales && (
            <button
              onClick={onMarkLost}
              disabled={lostState?.marking || lostState?.marked}
              className="text-[12px] text-muted-foreground/50 hover:text-red-600 disabled:hover:text-muted-foreground/50 transition-colors"
            >
              {lostState?.marked ? t("recordPage.overview.markedLost") : lostState?.marking ? t("recordPage.overview.marking") : t("recordPage.overview.markLost")}
            </button>
          )}
          {onTogglePersonal && (
            // Not every contact is a deal. Marking a friend/connection personal keeps them
            // on the record but pulls them out of pipeline, scoring, and deal-risk.
            <button
              onClick={() => onTogglePersonal(!isPersonal)}
              disabled={personalSaving}
              className="text-[12px] text-muted-foreground/50 hover:text-foreground/70 disabled:opacity-50 transition-colors"
            >
              {personalSaving ? t("common.saving") : isPersonal ? t("recordPage.overview.markDeal") : t("recordPage.overview.markNetwork")}
            </button>
          )}
        </div>
        </>)}
      </div>
  );

  if (recordOnly) return recordCard;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,30%)_minmax(0,1fr)] gap-8">
      {recordCard}
      <div className="space-y-5 lg:sticky lg:top-6 lg:self-start">
        {rightTop}
        <div className="rounded-2xl border border-border/70 bg-card p-5">
          <ActivityYear acts={activities} />
        </div>
      </div>
    </div>
  );
}

// A label/value row, the record pane's PropRow: a 116px label in the quiet grey, no icon, no rule.
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-8 items-baseline gap-2 px-2 py-[5px] text-[13px]" style={{ gridTemplateColumns: "116px minmax(0,1fr)" }}>
      <span className="truncate text-[12px] text-muted-foreground/70">{label}</span>
      <span className="min-w-0 text-foreground [overflow-wrap:anywhere]">{children}</span>
    </div>
  );
}
