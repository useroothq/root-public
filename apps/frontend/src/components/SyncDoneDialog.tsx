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
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { Check, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { CodeSnippet } from "@/components/connect/shared";
import type { SyncStatus } from "@/hooks/useOnboardingChecklist";
import { SYNC_DAYS, runnerCommand, syncHeadline } from "@/lib/getStarted";
import { apiBaseUrl } from "@/config/agentEndpoints";
import { useBillingState } from "@/hooks/useBilling";
import { usageMeter } from "@/lib/billingModel";
import { appLocale } from "@/i18n/languages";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const num = (n: number) => n.toLocaleString(appLocale("en-US"));
const usd = (n: number) => `$${n.toLocaleString(appLocale("en-US"), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// usd is the usage estimate (GET-1446); checkoutUsd is what the paid read below charges.
type Quote = { conversations: number; credits: number; usd: number; checkoutUsd?: number; basis?: string };
type Agent = "claude" | "codex";

export function SyncDoneDialog({ open, onClose, sync, token, workspaceId, runnerConnected = false, backfillDays }: {
  open: boolean; onClose: () => void; sync: SyncStatus | null | undefined; token: string; workspaceId: string; isAdmin?: boolean;
  /** Old ?step=agent links; the pop-up has one step now. */
  startAt?: "agent" | null;
  /** Their AI subscription is connected: the backfill starts by itself, so no command to paste. */
  runnerConnected?: boolean; backfillDays?: number;
}) {
  const [days, setDays] = useState<number>(90);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoted, setQuoted] = useState(false);
  const [how, setHow] = useState<"subscription" | "usage">("subscription");
  const [agent, setAgent] = useState<Agent>("claude");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const { userData } = useAuth();
  const headers = { Authorization: `Bearer ${token}` };
  const qs = workspaceId ? `workspace_id=${encodeURIComponent(workspaceId)}` : "";

  useEffect(() => {
    if (!open || !token) return;
    let alive = true;
    setQuote(null); setQuoted(false);
    fetch(`${apiUrl}/api/billing/backfill-quote?days=${days}${qs ? `&${qs}` : ""}`, { headers })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (alive) { setQuote(d); setQuoted(true); } })
      .catch(() => { if (alive) setQuoted(true); });
    return () => { alive = false; };
  }, [open, days, token]); // eslint-disable-line react-hooks/exhaustive-deps

  // Our models: start the waiting backfill; usage pays for it as it reads. No level or a trial that
  // ended: Billing first.
  const startOnUsage = async () => {
    setBusy(true);
    try {
      const r = await fetch(`${apiUrl}/api/backfill/confirm`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, source: "usage", days, ...(days <= 30 ? { window: "last_30_days" } : {}) }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.status === 402) { onClose(); navigate(d.error === "usage_short" ? "/settings?section=billing&topup=usage" : "/settings?section=billing&change=1"); return; }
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
  const state = useBillingState(open && !!token).data;
  const left = state ? usageMeter(state.usage).remaining : null;
  const short = !!quote && left != null && quote.usd > left;
  const headline = syncHeadline(sync);
  // Paying us to read it only where there is billing to pay with (GET-1190).
  const billing = !!(userData as { billing_enabled?: boolean } | null)?.billing_enabled;
  const cost = !quote ? (quoted ? "Price unavailable" : "Counting…") : quote.conversations ? `About ${usd(quote.usd)}` : "Nothing unread";
  const months = Math.max(1, Math.round((backfillDays ?? 90) / 30));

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
            Your last {months} months first, then everything new as it comes in. Files deals, objections, competitors and next steps.
          </p>

          {runnerConnected ? (
            <div className="mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-[12.5px]">
              <Check className="h-3.5 w-3.5 text-positive" strokeWidth={2.6} aria-hidden />
              <span>Reading on your own subscription. Free.</span>
            </div>
          ) : (
            <>
              {billing && (
                <div role="radiogroup" aria-label="Who reads it" className="mt-4 grid grid-cols-2 gap-2">
                  {([["subscription", "Your Claude or Codex subscription", "Free"], ["usage", "Our models", `${cost} from usage`]] as const).map(([v, label, sub]) => (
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
                  <span role="radiogroup" aria-label="How far back" className="inline-flex gap-0.5">
                    {SYNC_DAYS.map((d) => (
                      <button key={d} type="button" role="radio" aria-checked={d === days} onClick={() => setDays(d)}
                        className={cn("rounded px-1.5 py-0.5 font-medium", d === days ? "bg-muted text-foreground" : "hover:text-foreground")}>{d}d</button>
                    ))}
                  </span>
                  {quote?.conversations ? <span>{num(quote.conversations)} unread{left != null && <>, {usd(left)} usage left</>}</span> : null}
                  <span className="flex-1" />
                  {short ? (
                    <button type="button" onClick={() => { onClose(); navigate("/settings?section=billing&topup=usage"); }}
                      className="inline-flex h-7 items-center rounded-lg border border-border bg-card px-2.5 font-medium text-foreground hover:bg-hover">Top up</button>
                  ) : (
                    <button type="button" disabled={busy || !quote?.conversations} onClick={() => void startOnUsage()}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-foreground px-2.5 font-medium text-background disabled:opacity-50">
                      {busy && <Loader2 className="h-3 w-3 animate-spin" />}Start
                    </button>
                  )}
                  <p className="w-full text-[11.5px]">Everything new is then read on usage too.</p>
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
