// Sync done (GET-1087, GET-1190, GET-1198, GET-1205): what landed, then collapsible steps (the first
// open): the history backfill, Connect Claude with the command and a key right here, then for admins
// inviting the team and checking the company brain. The top bar's Sync done button reopens it until
// the backfill has run. Before GET-1198: what landed, then two numbered next steps: read the history with the
// CLI, then connect Claude. Paying us to read it shows only where billing is on.
// GET-1447: the backfill is a choice of two: run it on your own Claude or Codex subscription (no
// usage), or use usage (our models, at the counted estimate; top up first when it is more than is
// left). Formerly: what landed, then how to read the history. Opens by itself once per sync;
// Settings reopens it. A tool connected later gets its own line in place of the whole workspace's counts.
// GET-1464: one pop-up after the sync. What landed, then one question: read your history and
// everything new on your own Claude or Codex subscription (free: one command) or on our models
// (usage, at the counted estimate). Connect agent, Invite team and Brain check left it, and the
// separate Inference pop-up on Home is gone. It flips to "Reading on your subscription" as soon as
// the runner checks in.
// GET-1799: no prices, estimates or dollars. It says how many days of history Root reads (the plan's
// window, GET-1796) and starts it. The history is part of the plan and does not count toward the
// month's conversations. The backfill quote is no longer asked for.
import { useState } from "react";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { Check, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { CodeSnippet } from "@/components/connect/shared";
import type { SyncStatus } from "@/hooks/useOnboardingChecklist";
import { runnerCommand, syncHeadline } from "@/lib/getStarted";
import { apiBaseUrl } from "@/config/agentEndpoints";
import { appLocale } from "@/i18n/languages";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const num = (n: number) => n.toLocaleString(appLocale("en-US"));
type Agent = "claude" | "codex";

export function SyncDoneDialog({ open, onClose, sync, token, workspaceId, runnerConnected = false, backfillDays }: {
  open: boolean; onClose: () => void; sync: SyncStatus | null | undefined; token: string; workspaceId: string; isAdmin?: boolean;
  /** Old ?step=agent links; the pop-up has one step now. */
  startAt?: "agent" | null;
  /** Their AI subscription is connected: the backfill starts by itself, so no command to paste. */
  runnerConnected?: boolean; backfillDays?: number;
}) {
  // How far back is the plan's (GET-1796): 90 days on Starter and the trial, 180 on Team. No choice.
  const days = backfillDays ?? 90;
  const [how, setHow] = useState<"subscription" | "usage">("subscription");
  const [agent, setAgent] = useState<Agent>("claude");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const { userData } = useAuth();
  const headers = { Authorization: `Bearer ${token}` };

  // Root reads it: start the waiting backfill, the plan's window. No plan or a trial that ended:
  // Choose a plan first.
  const startOnUsage = async () => {
    setBusy(true);
    try {
      const r = await fetch(`${apiUrl}/api/backfill/confirm`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, source: "usage" }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.status === 402) { onClose(); navigate("/settings?section=billing&change=1"); return; }
      if (!r.ok) throw new Error(d.message || d.error);
      toast.success("Backfill started.");
      onClose();
    } catch (e) {
      toast.error((e instanceof Error && e.message) || "Couldn't start the backfill.");
    }
    setBusy(false);
  };

  const c = sync?.counts;
  const stats: [string, number][] = [["Accounts", c?.accounts ?? 0], ["People", c?.people ?? 0], ["Conversations", c?.conversations ?? 0]];
  const headline = syncHeadline(sync);
  // Root reading it only where there is a plan to read on (GET-1190).
  const billing = !!(userData as { billing_enabled?: boolean } | null)?.billing_enabled;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-[520px] gap-0 overflow-hidden rounded-2xl p-0">
        <div className="px-6 pb-5 pt-6">
          <DialogTitle className="flex items-center gap-2 text-[17px] font-semibold tracking-[-0.015em]">
            <Check className="h-4 w-4 text-positive" strokeWidth={2.6} aria-hidden />
            {headline ?? "Sync complete"}
          </DialogTitle>
          <DialogDescription className="mt-1.5 text-[13px] tabular-nums text-muted-foreground">
            {headline ? "Read them for signals the same way." : stats.map(([label, n]) => `${num(n)} ${label.toLowerCase()}`).join(" · ")}
          </DialogDescription>
        </div>

        <div className="border-t border-hairline px-6 py-5">
          <p className="text-[14px] font-medium">Read your calls and email</p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
            Your last {days} days first, then everything new as it comes in. Files deals, objections, competitors and next steps. Your history doesn't count toward this month's conversations.
          </p>

          {runnerConnected ? (
            <div className="mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-[12.5px]">
              <Check className="h-3.5 w-3.5 text-positive" strokeWidth={2.6} aria-hidden />
              <span>Reading on your own subscription.</span>
            </div>
          ) : (
            <>
              {billing && (
                <div role="radiogroup" aria-label="Who reads it" className="mt-4 grid grid-cols-2 gap-2">
                  {([["subscription", "Your Claude or Codex subscription", "Runs on your computer"], ["usage", "Root reads it", "Included in your plan"]] as const).map(([v, label, sub]) => (
                    <button key={v} type="button" role="radio" aria-checked={how === v} onClick={() => setHow(v)}
                      className={cn("rounded-lg border px-3 py-2 text-left transition-colors", how === v ? "border-foreground/60 bg-muted/40" : "border-border hover:bg-hover")}>
                      <span className="block text-[12.5px] font-medium text-foreground">{label}</span>
                      <span className="block text-[11.5px] tabular-nums text-muted-foreground">{sub}</span>
                    </button>
                  ))}
                </div>
              )}

              {(!billing || how === "subscription") && (
                <div className="mt-3">
                  <div role="radiogroup" aria-label="Which subscription" className="mb-2 inline-flex gap-0.5 text-[12px]">
                    {(["claude", "codex"] as const).map((a) => (
                      <button key={a} type="button" role="radio" aria-checked={agent === a} onClick={() => setAgent(a)}
                        className={cn("rounded px-2 py-0.5 font-medium", agent === a ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}>
                        {a === "claude" ? "Claude" : "Codex"}
                      </button>
                    ))}
                  </div>
                  <CodeSnippet code={runnerCommand(workspaceId, agent, apiBaseUrl())} />
                  <p className="mt-2 text-[11.5px] text-muted-foreground">Run it once in your terminal. It keeps reading while your computer is on, at no cost to you.</p>
                </div>
              )}

              {billing && how === "usage" && (
                <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-2 text-[12px] tabular-nums text-muted-foreground">
                  <span>Root reads your last {days} days</span>
                  <span className="flex-1" />
                  <button type="button" disabled={busy} onClick={() => void startOnUsage()}
                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-foreground px-2.5 font-medium text-background disabled:opacity-50">
                    {busy && <Loader2 className="h-3 w-3 animate-spin" />}Start
                  </button>
                  <p className="w-full text-[11.5px]">Everything new is then read as it comes in.</p>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex justify-end border-t border-hairline px-6 py-3">
          <button type="button" onClick={onClose}
            className="inline-flex h-8 items-center rounded-[9px] bg-foreground px-4 text-[12.5px] font-medium text-background transition-opacity hover:opacity-90">{runnerConnected ? "Done" : "Later"}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
