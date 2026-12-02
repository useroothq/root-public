// Library (GET-1376): the prompts to give your agent. Each card is a title and a short prompt (GET-1381:
// no logos, no output chips); underneath it the
// agent finds the full playbook (steps, Root memory, output, quality rules) through the workflows
// MCP tool, so a short prompt still sets up the whole thing. Read-only: nothing is created here.
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { SkeletonRows } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { usePlaybooks, type PlaybookCard } from "@/hooks/usePlaybooks";

/** One card: the title and the prompt to give your agent, and Copy prompt. Nothing else (GET-1381). */
function Card({ p }: { p: PlaybookCard }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard?.writeText(p.prompt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }).catch(() => {});
  return (
    <div className="flex flex-col rounded-[14px] border border-border bg-card p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition-colors hover:border-foreground/20">
      <p className="text-[14px] font-medium text-foreground">{p.title}</p>
      <p className="mt-2 flex-1 rounded-[8px] bg-muted/50 px-3 py-2 text-[13px] leading-relaxed text-foreground/80">{p.prompt}</p>
      <button type="button" onClick={copy}
        className={cn("mt-3 inline-flex h-7 items-center gap-1.5 self-end whitespace-nowrap rounded-md border border-border bg-background px-2.5 text-[12px] transition-colors hover:bg-accent",
          copied ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? "Copied" : "Copy prompt"}
      </button>
    </div>
  );
}

/** The cards in a grid. `limit` shows the first few (the empty state's three). */
export function PlaybookGrid({ limit }: { limit?: number }) {
  const cards = usePlaybooks();
  if (cards === null) return <SkeletonRows rows={3} />;
  if (!cards.length) return <p className="text-[12.5px] text-muted-foreground">No prompts yet.</p>;
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      {(limit ? cards.slice(0, limit) : cards).map(p => <Card key={p.slug} p={p} />)}
    </div>
  );
}

/** Library (GET-1379): full width, on the same left edge as the tabs above it. */
export function WorkflowLibrary() {
  return (
    <div className="w-full px-4 py-5">
      <p className="mb-4 px-[2px] text-[13px] text-muted-foreground">Copy a prompt and give it to your agent.</p>
      <PlaybookGrid />
    </div>
  );
}
