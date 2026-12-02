import { cn } from "@/lib/utils";
import { day, time, toDate, when } from "@/lib/format";
import { useNow } from "@/hooks/useNow";
import { useT } from "@/i18n";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * "Updated 2h ago" on anything Root computed or synced (standard 6, GET-595): health scores,
 * insights, priorities, the CRM sync. It ticks on its own, shows the exact time and source on
 * hover, and turns amber once the data is older than `staleAfterMs`, because stale data shown
 * as current is what breaks trust.
 */
export interface FreshnessProps {
  at: string | number | Date | null | undefined;
  /** "Updated", "Synced", "Scored"… */
  verb?: string;
  /** Where it came from, for the tooltip: "HubSpot", "your calls". */
  source?: string;
  staleAfterMs?: number;
  className?: string;
}

export function Freshness({ at, verb, source, staleAfterMs, className }: FreshnessProps) {
  const now = useNow();
  const tr = useT();
  const t = toDate(at);
  if (!t) return null;
  const stale = staleAfterMs !== undefined && now - t.getTime() > staleAfterMs;
  const exact = `${day(t, now)}, ${time(t)}${source ? tr("logs.components.fromSource", { source }) : ""}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("inline-flex items-center gap-1.5 text-xs", stale ? "text-warning" : "text-muted-foreground", className)}>
          {stale && <span aria-hidden className="size-1.5 rounded-full bg-warning-dot" />}
          {verb ?? tr("logs.components.updated")} {when(t, now)}
        </span>
      </TooltipTrigger>
      <TooltipContent>{exact}</TooltipContent>
    </Tooltip>
  );
}
