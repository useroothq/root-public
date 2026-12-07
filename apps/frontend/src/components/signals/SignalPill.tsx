// Shared signal pill, table cell, and Brief-style quote hover card for Companies, People, and Inbox.
import type { ReactNode } from "react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { signalTag, type LatestSignal } from "@/lib/signalTags";
import { day } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Tinted pill for a signal kind (Churn risk, Buying signal, Objection raised, etc.). */
export function SignalBadge({ signal, className }: { signal: LatestSignal; className?: string }) {
  const tag = signalTag(signal);
  return (
    <span className={cn("inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-1.5 py-px text-[11px] font-medium", tag.className, className)}>
      {tag.label}
    </span>
  );
}

/**
 * Brief-style quote popover on hover (matches CiteMark in record/Profile.tsx):
 * shows the colored signal pill, the verbatim quote when present, what it means, and who/when.
 */
export function SignalHoverCard({
  signal,
  who,
  context,
  children,
}: {
  signal: LatestSignal;
  who?: string | null;
  context?: string | null;
  children: ReactNode;
}) {
  const tag = signalTag(signal);
  const quote = signal.quote?.trim() || null;
  const summary = tag.text?.trim() || null;
  const showSummaryBelowQuote = !!quote && !!summary && summary.toLowerCase() !== quote.toLowerCase();
  const dateStr = signal.at ? day(signal.at) : null;
  const titleStr = signal.title?.trim() && signal.title.trim().toLowerCase() !== tag.label.toLowerCase() && signal.title.trim().toLowerCase() !== summary?.toLowerCase()
    ? signal.title.trim()
    : null;
  const metaLine = [context, titleStr, dateStr].filter(Boolean).join(" · ");

  return (
    <HoverCard openDelay={220} closeDelay={80}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent align="start" sideOffset={6} className="w-[340px] overflow-hidden p-0">
        <div className="px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <SignalBadge signal={signal} />
            {dateStr && !who && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{dateStr}</span>}
          </div>
          {quote ? (
            <>
              <p className="mt-2.5 text-[12.5px] font-medium leading-[1.45] text-foreground">“{quote}”</p>
              {showSummaryBelowQuote && (
                <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">{summary}</p>
              )}
            </>
          ) : summary ? (
            <p className="mt-2.5 text-[12.5px] font-medium leading-[1.45] text-foreground">{summary}</p>
          ) : null}
        </div>
        {(who || metaLine) && (
          <div className="flex items-center gap-3 border-t border-hairline px-4 py-2">
            <div className="min-w-0 flex-1">
              {who && <p className="truncate text-[12px] font-semibold text-foreground">{who}</p>}
              {metaLine && <p className="truncate text-[11px] text-muted-foreground">{metaLine}</p>}
            </div>
          </div>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}

/**
 * Table cell for Latest signal across Companies, People, and Inbox.
 * No hardcoded max-w cap so dragging the column wider immediately reveals more text.
 */
export function SignalCell({
  signal,
  who,
  context,
  className,
}: {
  signal?: LatestSignal | null;
  who?: string | null;
  context?: string | null;
  className?: string;
}) {
  if (!signal) return <span className="text-muted-foreground">—</span>;
  const tag = signalTag(signal);
  return (
    <SignalHoverCard signal={signal} who={who} context={context}>
      <span className={cn("flex min-w-0 max-w-full items-center gap-1.5 text-[12px]", className)}>
        <SignalBadge signal={signal} />
        {tag.text && <span className="min-w-0 flex-1 truncate text-ink-2">{tag.text}</span>}
      </span>
    </SignalHoverCard>
  );
}
