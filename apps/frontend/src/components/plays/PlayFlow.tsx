// One look for every Play's steps (GET-1474): a left-to-right flow of cards on a dotted canvas. Each
// card is a small deck (two thin layers under it), an icon or logo tile, a title and one line; the
// connector between two cards carries what happened there ("✓ Written"). The ready-made Plays, the
// Plays an agent made and the ones with instructions all draw their steps with it.
import { ArrowUpRight, Check, Loader2, Sparkles, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type FlowTone = "done" | "running" | "failed" | "waiting" | "idle";
export type FlowCard = {
  key: string; title: string; sub?: string | null;
  /** A logo image, else the icon. */
  logo?: string | null; icon?: LucideIcon;
  /** A small tag above the title (Source, Check) with its colour dot. */
  tag?: string | null; dot?: string | null;
  /** The Play's output: drawn dashed. */
  output?: boolean;
  active?: boolean;
  onOpen?: () => void;
};
export type FlowEdge = { tone: FlowTone; label?: { text: string; tone?: "ok" | "failed" | "waiting" | "idle"; spin?: boolean } | null };

const LINE: Record<FlowTone, string> = { done: "bg-emerald-500", running: "bg-sky-500", failed: "bg-risk", waiting: "bg-amber-500", idle: "bg-border" };
const HEAD: Record<FlowTone, string> = { done: "border-l-emerald-500", running: "border-l-sky-500", failed: "border-l-risk", waiting: "border-l-amber-500", idle: "border-l-border" };

export function PlayFlow({ cards, edges = [], className }: { cards: FlowCard[]; edges?: FlowEdge[]; className?: string }) {
  return (
    <div className={cn("flex min-h-full w-max min-w-full items-center justify-center px-10 py-10", className)}>
      {cards.map((c, i) => (
        <div key={c.key} className="flex items-center">
          <Card c={c} />
          {i < cards.length - 1 && <Connector edge={edges[i] ?? { tone: "idle" }} />}
        </div>
      ))}
    </div>
  );
}

function Card({ c }: { c: FlowCard }) {
  const Tag = c.onOpen ? "button" : "div";
  const Icon = c.icon ?? Sparkles;
  return (
    <div className="relative isolate w-[230px] flex-shrink-0">
      {!c.output && <>
        <span aria-hidden className="absolute inset-x-[8px] -bottom-[5px] top-3 -z-10 rounded-[14px] border border-border bg-card" />
        <span aria-hidden className="absolute inset-x-[16px] -bottom-[10px] top-6 -z-20 rounded-[14px] border border-border/70 bg-card" />
      </>}
      <Tag type={c.onOpen ? "button" : undefined} onClick={c.onOpen}
        className={cn("relative flex w-full items-center gap-3 rounded-[14px] border px-3.5 py-3 text-left transition-colors",
          c.output ? "border-dashed border-foreground/25 bg-background/80" : "bg-card shadow-[0_1px_2px_rgba(16,24,40,0.05),0_8px_20px_-12px_rgba(16,24,40,0.18)]",
          c.active ? "border-sky-500/70 ring-[3px] ring-sky-500/15" : !c.output && "border-border",
          c.onOpen && !c.active && "hover:border-foreground/25")}>
        <span className={cn("flex size-9 flex-shrink-0 items-center justify-center rounded-[9px] border border-black/[0.08] dark:border-white/10", c.logo ? "bg-white" : "bg-muted/60")}>
          {c.logo ? <img src={c.logo} alt="" className="size-[18px] object-contain" /> : <Icon className="size-4 text-foreground/70" strokeWidth={1.75} />}
        </span>
        <span className="min-w-0 flex-1">
          {c.tag && <span className="mb-0.5 flex items-center gap-1.5 text-[10.5px] uppercase tracking-[0.04em] text-muted-foreground">{c.dot && <span className={cn("size-1.5 rounded-full", c.dot)} />}{c.tag}</span>}
          <span className="block truncate text-[13.5px] font-medium text-foreground">{c.title}</span>
          {c.sub && <span className="mt-0.5 line-clamp-2 block text-[11.5px] leading-snug text-muted-foreground">{c.sub}</span>}
        </span>
        {c.onOpen && <ArrowUpRight className="size-3.5 flex-shrink-0 text-muted-foreground" />}
      </Tag>
    </div>
  );
}

function Connector({ edge }: { edge: FlowEdge }) {
  const l = edge.label;
  return (
    <div className="relative h-[60px] w-[124px] flex-shrink-0">
      <span className={cn("absolute left-[6px] right-[7px] top-1/2 h-[1.5px] -translate-y-1/2", LINE[edge.tone], edge.tone === "running" && "animate-pulse")} />
      <span className={cn("absolute right-[1px] top-1/2 h-0 w-0 -translate-y-1/2 border-y-[4.5px] border-l-[6px] border-y-transparent", HEAD[edge.tone])} />
      {l && (
        <span className={cn("absolute left-1/2 top-[calc(50%+8px)] inline-flex max-w-[116px] -translate-x-1/2 items-center gap-1 whitespace-nowrap text-[11px] tabular-nums",
          l.tone === "ok" ? "text-foreground/75" : l.tone === "failed" ? "text-risk" : l.tone === "waiting" ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground")}>
          {l.spin ? <Loader2 className="size-3 animate-spin" /> : l.tone === "ok" ? <Check className="size-3 text-emerald-600 dark:text-emerald-400" strokeWidth={2.5} /> : null}
          <span className="truncate" title={l.text.replace(/^✓\s*/, "")}>{l.text.replace(/^✓\s*/, "")}</span>
        </span>
      )}
    </div>
  );
}
