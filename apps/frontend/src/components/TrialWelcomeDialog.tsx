// The welcome after onboarding (GET-1735), on Home, once: the free trial and the days left (from the
// workspace's real trial end), what the trial includes (the plan catalogue's TRIAL, never a price),
// what to do next (connect your agent, run the first GTM audit), and a real person to reach.
// When it shows is lib/trialWelcome.ts; /welcome arms it, closing it marks it seen.
import { useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, ArrowUpRight, Copy, Plug, Sparkles } from "lucide-react";
import { TRIAL } from "@plan-levels";
import { useAuth } from "@/contexts/AuthContext";
import { usePlan } from "@/hooks/usePlan";
import { useBillingState } from "@/hooks/useBilling";
import { credits, usd } from "@/lib/billingModel";
import { welcomeArmedKey, welcomeSeenKey, welcomeView } from "@/lib/trialWelcome";
import { ONBOARDING_PROMPT } from "@/lib/onboardingPrompt";
import { contactUrl } from "@/config/contact";
import { ConnectMcpPanel } from "@/components/connect/ConnectMcpDialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

const read = (key: string) => { try { return localStorage.getItem(key) === "1"; } catch { return false; } };

export function TrialWelcomeDialog() {
  const { userData } = useAuth();
  const { selfHosted } = usePlan();
  const me = userData as { user?: { id?: string; created_at?: string | null; account_setup_completed_at?: string | null }; self_hosted?: boolean } | null;
  const userId = String(me?.user?.id ?? "");
  const self = !!(selfHosted || me?.self_hosted);
  const billing = useBillingState(!self);
  const [closed, setClosed] = useState(false);
  const [connecting, setConnecting] = useState(false);

  const view = userId && !closed ? welcomeView({
    onboardingCompleted: !!me?.user?.account_setup_completed_at || self,
    armed: read(welcomeArmedKey(userId)),
    accountCreatedAt: me?.user?.created_at ?? null,
    dismissed: read(welcomeSeenKey(userId)),
    selfHosted: self,
    billing: billing.isError ? null : billing.data,
    included: { usageUsd: TRIAL.usageUsd, credits: TRIAL.credits },
  }) : null;

  const close = () => {
    setClosed(true);
    try { localStorage.setItem(welcomeSeenKey(userId), "1"); localStorage.removeItem(welcomeArmedKey(userId)); } catch { /* private mode */ }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(ONBOARDING_PROMPT); toast("Copied. Paste it into your agent."); } catch { toast.error("Couldn't copy"); }
  };

  if (!view) return null;
  const trial = view.trial;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="max-w-[520px] gap-0 overflow-hidden rounded-2xl p-0">
        {connecting ? (
          <>
            <DialogTitle className="sr-only">Connect your agent</DialogTitle>
            <DialogDescription className="sr-only">Connect Claude, ChatGPT or Claude Code to Root.</DialogDescription>
            <ConnectMcpPanel />
            <div className="border-t border-hairline px-5 py-4">
              <p className="text-[12.5px] text-muted-foreground">Then paste this into your agent to run your first GTM audit:</p>
              <div className="mt-2 flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                <span className="min-w-0 flex-1 font-mono text-[12px] leading-relaxed text-foreground">{ONBOARDING_PROMPT}</span>
                <button type="button" onClick={() => void copy()} aria-label="Copy the prompt"
                  className="inline-flex h-6 flex-none items-center gap-1 rounded-md border border-border bg-card px-2 text-[11.5px] font-medium text-ink-2 hover:bg-hover hover:text-foreground">
                  <Copy className="h-3 w-3" aria-hidden />Copy
                </button>
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-hairline px-5 py-3">
              <button type="button" onClick={() => setConnecting(false)}
                className="inline-flex h-8 items-center gap-1 rounded-[9px] px-2 text-[12.5px] font-medium text-muted-foreground hover:bg-hover hover:text-foreground">
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden />Back
              </button>
              <button type="button" onClick={close}
                className="inline-flex h-8 items-center rounded-[9px] bg-foreground px-4 text-[12.5px] font-medium text-background transition-opacity hover:opacity-90">Done</button>
            </div>
          </>
        ) : (
          <>
            <div className="px-6 pb-5 pt-6">
              <DialogTitle className="text-[17px] font-semibold tracking-[-0.015em]">Welcome to Root</DialogTitle>
              <DialogDescription className="mt-1.5 text-[13px] text-muted-foreground">
                {trial
                  ? `You're on the free trial. ${trial.daysLeft === 1 ? "1 day" : `${trial.daysLeft} days`} left.`
                  : "Your workspace is ready."}
              </DialogDescription>
            </div>

            {trial && (
              <div className="flex gap-3 border-t border-hairline px-6 py-4">
                <Sparkles className="mt-0.5 h-4 w-4 flex-none text-muted-foreground" aria-hidden />
                <div>
                  <p className="text-[14px] font-medium">What your trial includes</p>
                  <p className="mt-1 text-[12.5px] leading-relaxed tabular-nums text-muted-foreground">
                    {usd(trial.usageUsd)} of usage for our models and {credits(trial.credits)} data credits. Every feature, no card.
                  </p>
                </div>
              </div>
            )}

            <div className="flex gap-3 border-t border-hairline px-6 py-4">
              <Plug className="mt-0.5 h-4 w-4 flex-none text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">Next: connect your agent</p>
                <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
                  Claude, ChatGPT or Claude Code. Then ask it to run your first GTM audit.
                </p>
                <button type="button" onClick={() => setConnecting(true)}
                  className="mt-3 inline-flex h-8 items-center rounded-[9px] bg-brand px-3 text-[12.5px] font-medium text-brand-foreground transition-opacity hover:opacity-90">
                  Connect your agent
                </button>
              </div>
            </div>

            <div className="border-t border-hairline px-6 py-4">
              <p className="text-[14px] font-medium">We're here</p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
                Stuck, or want a hand setting up? You'll reach a real person on our team.{" "}
                <a href={contactUrl()} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground">
                  Talk to us<ArrowUpRight className="h-3 w-3" aria-hidden />
                </a>
              </p>
            </div>

            <div className="flex justify-end border-t border-hairline px-6 py-3">
              <button type="button" onClick={close}
                className="inline-flex h-8 items-center rounded-[9px] bg-foreground px-4 text-[12.5px] font-medium text-background transition-opacity hover:opacity-90">Got it</button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
