// The Plays list's empty state (GET-1475): the prompt to give an agent for a first Play. The built-in
// Plays run in the background and are not listed (GET-1481).
import { useState } from "react";
import { Check, Copy } from "lucide-react";

/** What to ask an agent for a first Play. */
export const FIRST_PLAY_PROMPT = "Set up a Root Play: every Monday morning, a table of my open deals with no next meeting booked, one row per deal with the buyer's last words and one next step, sent to me by email.";

export function CopyPrompt({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {}); }}
      className="group flex w-full items-start gap-3 rounded-xl border border-border bg-card px-3.5 py-3 text-left text-[13px] leading-relaxed text-ink-2 transition-colors hover:border-foreground/25">
      <span className="flex-1">{text}</span>
      {copied ? <Check className="mt-0.5 size-3.5 flex-shrink-0 text-emerald-600" /> : <Copy className="mt-0.5 size-3.5 flex-shrink-0 text-muted-foreground group-hover:text-foreground" />}
    </button>
  );
}
