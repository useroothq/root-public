// The account's AI Overview: one written summary, three to five sentences (GET-792, GET-797).
//
// It used to open into "What we know / What they want / Key concerns" lists under a two-line
// clamp. The summary now carries all of that in one paragraph, shown whole; the facts behind it
// live on the Brief tab. It is rewritten on its own as facts arrive, so there is no refresh button.
import { cn } from "@/lib/utils";
import { CARD, updatedAgo } from "./parts";

export function AiOverviewCard({ summary, at, state }: {
  summary: string | null;
  at: string | null;
  state: "idle" | "working" | "failed";
}) {
  const when = updatedAgo(at);
  const body = state === "working" && !summary
    ? <p className="text-[13.5px] leading-relaxed text-muted-foreground">Writing the summary from the latest calls and activity…</p>
    : summary
      ? <p className="text-[13.5px] leading-relaxed text-foreground/90 [overflow-wrap:anywhere]">{summary}</p>
      : <p className="text-[13.5px] leading-relaxed text-muted-foreground">No summary yet. It's written on its own from your calls and activity.</p>;

  return (
    <div className={cn(CARD, "min-w-0")}>
      <div className="flex items-center gap-2 px-5 pb-2 pt-4">
        <span className="section-title">Summary</span>
        {when && <span className="ml-auto min-w-0 truncate text-[12px] text-muted-foreground/70">{when}</span>}
      </div>
      <div className="px-5 pb-5">
        {body}
      </div>
    </div>
  );
}
