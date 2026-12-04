// The Brief (GET-1775): everything we know about an account or a person on one tab, laid out like
// Settings → About you. The kinds of thing on the left (Situation, Goals, Pains, Buying, People…),
// the picked one's lines on the right, each opening to the words it came from. The last kind is
// Heard elsewhere: what was said ABOUT them in other conversations, not with them (once the Memory
// tab). An account puts its health on top (`top`); a person has none.
//
// It replaces Profile's Pulse | Graph | Facts and the Memory tab. The lines are the Profile's
// (useProfileDoc) and the Memory tab's (useHeardElsewhere), so nothing is read twice.
import { useEffect, useMemo, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { DocSection, Properties, Sources, numberSources, useProfileDoc, useShownProperties, type DocSectionData, type ProfileInput } from "@/components/record/Profile";
import { useHeardElsewhere } from "@/components/record/MemoryTab";
import { cn } from "@/lib/utils";
import { day } from "@/lib/format";
import { useT } from "@/i18n";

const FIELDS = "__fields";
const HEARD = "__heard";
const HEALTH = "__health";
const NAV_KEY = "root.brief.navWidth";
const NAV_DEFAULT = 230, NAV_MIN = 180, NAV_MAX = 440;
function readNavW() {
  try { const n = Number(localStorage.getItem(NAV_KEY)); if (n >= NAV_MIN && n <= NAV_MAX) return n; } catch { /* no storage */ }
  return NAV_DEFAULT;
}

export function RecordBrief({ health, object, empty, ...input }: ProfileInput & {
  /** An account's health, the first category of its Brief. A person has none. */
  health?: ReactNode;
  object: "company" | "person";
  /** What to say when nothing has been learned yet. */
  empty: string;
}) {
  const t = useT();
  const doc = useProfileDoc(input);
  const heard = useHeardElsewhere(input.recordId);
  const props = useShownProperties(input.recordId, object);

  const items = useMemo(() => [
    ...(health ? [{ key: HEALTH, title: t("recordPage.company.accountHealth"), count: null }] : []),
    ...(props.shown.length ? [{ key: FIELDS, title: t("recordPage.brief.fields"), count: props.shown.length }] : []),
    ...doc.sections.map((s) => ({ key: s.key, title: s.title, count: s.lines.length })),
  ], [doc.sections, props.shown.length, t, !!health]);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => { setPicked(null); }, [input.recordId]);
  const current = picked ?? items[0]?.key ?? HEARD;
  const nothing = !items.length && !heard.loading && heard.count === 0;
  const [navW, setNavW] = useState(readNavW);
  useEffect(() => { try { localStorage.setItem(NAV_KEY, String(navW)); } catch { /* private window */ } }, [navW]);
  const startDrag = (e: ReactPointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX, w0 = navW;
    const move = (ev: PointerEvent) => setNavW(Math.min(NAV_MAX, Math.max(NAV_MIN, w0 + ev.clientX - x0)));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); document.body.style.cursor = ""; };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };

  return (
    <div className="min-w-0">
      <div className="flex min-h-[460px] min-w-0 flex-col overflow-hidden rounded-2xl border border-border/70 bg-card md:min-h-[calc(100dvh-230px)] md:flex-row">
        <nav aria-label={t("recordPage.brief.brief")} style={{ "--brief-nav": `${navW}px` } as CSSProperties}
          className="flex w-full flex-shrink-0 flex-col gap-0.5 overflow-y-auto border-b border-hairline px-2 py-3 md:w-[var(--brief-nav)] md:border-b-0">
          {items.map((it) => (
            <NavItem key={it.key} title={it.title} count={it.count} active={current === it.key} onClick={() => setPicked(it.key)} />
          ))}
          {items.length > 0 && <div className="mx-2.5 my-2 border-t border-hairline" />}
          <NavItem title={t("recordPage.brief.heardElsewhere")} count={heard.loading ? null : heard.count}
            active={current === HEARD} onClick={() => setPicked(HEARD)} />
          {doc.newest > 0 && (
            <p className="mt-auto px-2.5 pt-4 text-[11.5px] text-muted-foreground/70">
              {t("recordPage.profile.updated", { date: day(new Date(doc.newest).toISOString()) })}
            </p>
          )}
        </nav>
        {/* Drag to make the categories wider or narrower; remembered on this browser. */}
        <div role="separator" aria-orientation="vertical" onPointerDown={startDrag} onDoubleClick={() => setNavW(NAV_DEFAULT)}
          className="group relative hidden w-px flex-shrink-0 cursor-col-resize bg-hairline md:block">
          <span className="absolute inset-y-0 -left-1.5 -right-1.5 transition-colors group-hover:bg-foreground/10" />
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto px-5 py-5">
          {nothing ? <p className="text-[13px] text-muted-foreground">{empty}</p>
            : current === HEARD ? <Heard heard={heard} />
            : current === HEALTH ? <div className="min-w-0 space-y-4">{health}</div>
            : current === FIELDS && input.recordId ? <Pane title={t("recordPage.brief.fields")}><Properties recordId={input.recordId} object={object} bare /></Pane>
            : <Section section={doc.sections.find((s) => s.key === current) ?? doc.sections[0]} />}
        </div>
      </div>
    </div>
  );
}

function NavItem({ title, count, active, onClick }: { title: string; count: number | null; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-current={active ? "true" : undefined}
      className={cn("flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors", active ? "bg-hover" : "hover:bg-hover/60")}>
      <span className={cn("min-w-0 flex-1 truncate text-[13px]", active ? "text-foreground" : "text-foreground/80")}>{title}</span>
      {count != null && <span className="flex-shrink-0 text-[11.5px] tabular-nums text-muted-foreground">{count}</span>}
    </button>
  );
}

function Pane({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <article className="min-w-0">
      <header className="px-3">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">{title}</h2>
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

/** What was said about them elsewhere, by stretch of time. */
function Heard({ heard }: { heard: ReturnType<typeof useHeardElsewhere> }) {
  const t = useT();
  return (
    <Pane title={t("recordPage.brief.heardElsewhere")} hint={t("recordPage.brief.heardHint")}>
      {heard.loading ? <p className="text-[13px] text-muted-foreground">{t("common.loading")}</p>
        : !heard.sections.length ? <p className="text-[13px] text-muted-foreground">{heard.failed ? t("recordPage.memory.loadError") : t("recordPage.brief.heardEmpty")}</p>
        : (
          <>
            {heard.sections.map((s) => <DocSection key={s.key} title={s.title} lines={s.lines} num={heard.num} shown={12} strong />)}
            <div className="px-3"><Sources list={heard.list} /></div>
          </>
        )}
    </Pane>
  );
}
