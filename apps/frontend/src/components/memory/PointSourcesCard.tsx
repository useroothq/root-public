// Where a point came from, on hover (GET-1312): its date is the handle, and the card shows what it
// said before and the facts behind it, with their quotes. Nothing opens inline any more.
//
// The Profile already has the facts, so it passes `sources`. Memory doesn't load them with the page,
// so the card fetches them the first time it opens.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { cn } from "@/lib/utils";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

export type PointSource = { id: string; content: string; quote: string | null; said_at: string | null; source_title: string | null; who?: string | null;
  /** A short quote from someone else's business conversation, and where it came from (2026-11-17). */ quote_label?: string | null };
type Before = { text: string; last_said_at: string | null };

const day = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");

function useSources(pointId: string, enabled: boolean) {
  const { session, userData } = useAuth();
  const workspaceId = (userData as { workspace?: { id?: string } })?.workspace?.id ?? "";
  return useQuery({
    queryKey: ["point-sources", workspaceId, pointId] as const,
    enabled: enabled && Boolean(session?.access_token && workspaceId),
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<PointSource[]> => {
      const token = (await freshAccessToken()) ?? session?.access_token;
      const r = await fetch(`${apiUrl}/api/memory-topics/point/${pointId}/sources?workspaceId=${encodeURIComponent(workspaceId)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(`sources_${r.status}`);
      return (await r.json()).sources ?? [];
    },
  });
}

export function PointSourcesCard({ pointId, date, history = [], sources, count, className }: {
  pointId: string; date: string | null; history?: Before[]; sources?: PointSource[]; count?: number; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const loaded = useSources(pointId, open && !sources);
  const list = sources ?? loaded.data;
  const changed = history.length > 0;
  return (
    <HoverCard open={open} onOpenChange={setOpen} openDelay={150} closeDelay={100}>
      <HoverCardTrigger asChild>
        <span tabIndex={0} className={cn("ml-2 cursor-default whitespace-nowrap text-[11.5px] text-muted-foreground/70 underline decoration-dotted decoration-muted-foreground/40 underline-offset-[3px] outline-none hover:text-foreground focus-visible:text-foreground", className)}>
          {day(date)}{changed ? " · changed" : ""}
        </span>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="max-h-[60vh] w-[380px] overflow-y-auto p-3">
        {changed && (
          <div className="pb-2.5">
            <p className="pb-1 text-[11.5px] font-medium text-muted-foreground">Before</p>
            {history.map((h, i) => (
              <p key={i} className="text-[12.5px] leading-snug text-muted-foreground"><span className="tabular-nums">{day(h.last_said_at)}</span> · {h.text}</p>
            ))}
          </div>
        )}
        <p className="pb-1 text-[11.5px] font-medium text-muted-foreground">
          {list ? `From ${count ?? list.length} ${(count ?? list.length) === 1 ? "fact" : "facts"}` : "From"}
        </p>
        {!list && (loaded.isError
          ? <p className="text-[12.5px] text-muted-foreground">Could not load where this came from.</p>
          : <div className="space-y-1.5 py-0.5"><div className="h-3 w-4/5 animate-pulse rounded bg-muted" /><div className="h-3 w-3/5 animate-pulse rounded bg-muted" /></div>)}
        {list?.length === 0 && <p className="text-[12.5px] text-muted-foreground">None of the facts behind this are yours to read.</p>}
        <div className="space-y-2">
          {list?.slice(0, 8).map((s) => (
            <div key={s.id}>
              <p className="text-[12.5px] leading-snug text-foreground/85">{s.content}</p>
              {s.quote && <p className="pt-0.5 text-[12px] italic leading-snug text-muted-foreground">“{s.quote}”{s.quote_label && <span className="not-italic"> {s.quote_label}</span>}</p>}
              <p className="pt-0.5 text-[11px] text-muted-foreground/80">{[s.who, day(s.said_at), s.source_title].filter(Boolean).join(" · ")}</p>
            </div>
          ))}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
