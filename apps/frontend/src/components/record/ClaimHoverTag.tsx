// A claim as a tag (GET-799, GET-801, GET-805): its words on its category's colour, no dot, that shows
// the claim behind it on hover or keyboard focus — its kind, status and date, the fact, the quote,
// who said it and a link to the call or email. Click pins it open on touch screens. "In the call"
// (GET-1147) opens where it was said: the lines, why it came up, and the words around it for the
// call's owner.
import { SlackText } from "@/components/record/SlackText";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { day } from "@/lib/format";
import { FactSourceLink, factSource } from "./SourceLine";
import { useAuth } from "@/contexts/AuthContext";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

interface QuoteContext {
  speaker: string | null; speaker_uncertain: boolean; why: string | null;
  line_from: number | null; line_to: number | null; around: { n: number; text: string; hit: boolean }[];
}

/** Where the claim was said, loaded when asked for. */
function WhereSaid({ claimId }: { claimId: string }) {
  const { session, userData } = useAuth();
  const [ctx, setCtx] = useState<QuoteContext | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "none">("idle");
  const t = useT();
  const token = session?.access_token;
  const wsId = (userData as any)?.workspace?.id;
  if (!token || !wsId) return null;
  const load = async () => {
    setState("loading");
    const r = await fetch(`${apiUrl}/api/claims/${claimId}/context?workspaceId=${wsId}`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
    const d: QuoteContext | null = r?.ok ? await r.json() : null;
    if (d && (d.line_from || d.why || d.around.length)) { setCtx(d); setState("idle"); } else setState("none");
  };
  if (!ctx) {
    return state === "none"
      ? <p className="text-[11.5px] text-muted-foreground/60">{t("recordPage.claim.notFound")}</p>
      : <button type="button" onClick={load} className="text-[11.5px] text-muted-foreground hover:text-foreground">
          {state === "loading" ? t("common.loading") : t("recordPage.claim.inTheCall")}
        </button>;
  }
  const lines = ctx.line_from ? (ctx.line_to && ctx.line_to !== ctx.line_from ? t("recordPage.claim.lines", { from: ctx.line_from, to: ctx.line_to }) : t("recordPage.claim.line", { n: ctx.line_from })) : null;
  return (
    <div className="space-y-1 border-t border-border/50 pt-1.5">
      <p className="text-[11.5px] text-muted-foreground/80">
        {[lines, ctx.speaker ? `${ctx.speaker}${ctx.speaker_uncertain ? "?" : ""}` : null].filter(Boolean).join(" · ")}
      </p>
      {ctx.why && <p className="text-[12px] leading-snug text-muted-foreground">{ctx.why}</p>}
      {ctx.around.length > 0 && (
        <div className="max-h-40 space-y-0.5 overflow-y-auto rounded-md bg-muted/40 px-2 py-1.5">
          {ctx.around.map((l) => (
            <p key={l.n} className={l.hit ? "text-[12px] leading-snug text-foreground" : "text-[12px] leading-snug text-muted-foreground/60"}>
              <span className="mr-1.5 tabular-nums text-muted-foreground/40">{l.n}</span>{l.text}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
import type { Note } from "./RecordParts";

export function ClaimHoverTag({ text, color, kind, note, who, extra }: {
  text: string;
  color: string;
  /** "Objection", "Budget": the card's first line. */
  kind: string;
  /** The claim behind the tag; a tag with none (a decider from the org chart) shows `extra` only. */
  note?: Note | null;
  who?: string | null;
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | null>(null);
  const t = useT();
  const show = () => { if (timer.current) window.clearTimeout(timer.current); setOpen(true); };
  const hide = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(false), 120); };

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = ref.current?.getBoundingClientRect();
      if (r) setPos({ top: Math.min(r.bottom + 6, window.innerHeight - 220), left: Math.max(8, Math.min(r.left, window.innerWidth - 316)) });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [open]);

  const status = String(note?.metadata?.status ?? "").toLowerCase();
  const statusWord = status === "resolved" || status === "addressed" ? t("recordPage.story.resolved") : null;
  const quote = typeof note?.metadata?.quote === "string" && note.metadata.quote.trim() ? note.metadata.quote.trim() : null;

  return (
    <>
      <button ref={ref} type="button" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}
        onClick={() => setOpen(v => !v)} aria-expanded={open}
        className="inline-flex min-h-[24px] max-w-full items-center rounded-md px-2 py-[3px] text-left text-[12.5px] leading-snug transition-[filter] duration-fast hover:brightness-95"
        style={{ background: `${color}14`, color }}>
        <span className="line-clamp-2 [overflow-wrap:anywhere]">{text}</span>
      </button>
      {open && pos && createPortal(
        <div role="tooltip" onMouseEnter={show} onMouseLeave={hide}
          className="fixed z-[71] w-[300px] space-y-1.5 rounded-xl bg-popover p-3 text-popover-foreground shadow-[0_6px_24px_rgba(0,0,0,0.10),0_0_0_1px_rgba(0,0,0,0.06)]"
          style={{ top: pos.top, left: pos.left }}>
          <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <span style={{ color }}>{kind}</span>
            <span className="ml-auto text-muted-foreground/70">{[statusWord, note?.created_at ? day(note.created_at) : null].filter(Boolean).join(" · ")}</span>
          </div>
          {note?.content && <p className="text-[13px] leading-snug text-foreground [overflow-wrap:anywhere]">{note.content}</p>}
          {quote && <p className="text-[12px] italic leading-snug text-muted-foreground [overflow-wrap:anywhere]">“<SlackText text={String(quote)} />”</p>}
          {extra}
          {quote && note?.id && typeof note?.metadata?.source_ref === "string" && <WhereSaid key={note.id} claimId={note.id} />}
          {(who || (note && factSource(note))) && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11.5px] text-muted-foreground/70">
              {who && <span>{who}</span>}
              {note && factSource(note) && <>{who && <span aria-hidden className="text-border">·</span>}<FactSourceLink note={note} /></>}
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
