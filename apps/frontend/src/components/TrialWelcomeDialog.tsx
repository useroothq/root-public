// The Team trial's two pop-ups (GET-1871). When they show is lib/trialWelcome.ts.
//
// TrialWelcomeDialog, on Home: once onboarding is done (the Brain, the audit and the roadmap, done in
// the agent), "you have Team for N days", what Team adds, and Connect your data. Once per person.
// TrialEndedDialog, everywhere in the app: the 14 days are over and nothing was bought, so the
// workspace is on Free. Upgrade to Team, or continue on Free. Once per browser session.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, Lock } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { usePlan } from "@/hooks/usePlan";
import { useBillingState } from "@/hooks/useBilling";
import { paywallSeenKey, paywallView, welcomeSeenKey, welcomeView } from "@/lib/trialWelcome";
import { contactUrl } from "@/config/contact";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const readLocal = (key: string) => { try { return localStorage.getItem(key) === "1"; } catch { return false; } };
const readSession = (key: string) => { try { return sessionStorage.getItem(key) === "1"; } catch { return false; } };

const TEAM_ADDS = "The Inbox, Companies, People and the data model, with your CRM, calls and email read in and joined to the right accounts, people and deals.";

function useMe() {
  const { userData, session } = useAuth();
  const { selfHosted } = usePlan();
  const me = userData as { user?: { id?: string }; workspace?: { id?: string }; self_hosted?: boolean } | null;
  return {
    userId: String(me?.user?.id ?? ""),
    workspaceId: String(me?.workspace?.id ?? ""),
    token: session?.access_token ?? "",
    self: !!(selfHosted || me?.self_hosted),
  };
}

/** GET /api/onboarding/done: when this workspace finished onboarding, or null. */
function useOnboardingDoneAt(token: string, workspaceId: string, enabled: boolean) {
  return useQuery<string | null>({
    queryKey: ["onboarding-done", workspaceId],
    queryFn: () => fetch(`${apiUrl}/api/onboarding/done${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ""}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : { done_at: null })).then((b) => b?.done_at ?? null).catch(() => null),
    enabled: enabled && !!token,
    staleTime: 60_000,
  });
}

function useBrainReady(token: string, workspaceId: string, enabled: boolean) {
  return useQuery<boolean>({
    queryKey: ["brain-ready", workspaceId],
    queryFn: () => fetch(`${apiUrl}/api/brain/files?workspaceId=${encodeURIComponent(workspaceId)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : { files: [] }))
      .then((b) => Array.isArray(b?.files) ? b.files.length > 0 : Array.isArray(b) && b.length > 0)
      .catch(() => false),
    enabled: enabled && !!token && !!workspaceId,
    staleTime: 60_000,
  });
}

const primaryBtn = "inline-flex h-8 items-center rounded-[9px] bg-foreground px-4 text-[12.5px] font-medium text-background transition-opacity hover:opacity-90";
const quietBtn = "inline-flex h-8 items-center rounded-[9px] px-3 text-[12.5px] font-medium text-muted-foreground hover:bg-hover hover:text-foreground";

export function TrialWelcomeDialog() {
  const navigate = useNavigate();
  const { userId, workspaceId, token, self } = useMe();
  const billing = useBillingState(!self);
  const doneAt = useOnboardingDoneAt(token, workspaceId, !self && !!userId);
  const brain = useBrainReady(token, workspaceId, !self && !!userId && !doneAt.data);
  const [closed, setClosed] = useState(false);

  const seenKey = welcomeSeenKey(userId, workspaceId);
  const view = userId && !closed ? welcomeView({
    onboardingDoneAt: doneAt.data,
    brainReady: brain.data === true,
    dismissed: readLocal(seenKey),
    selfHosted: self,
    billing: billing.isError ? null : billing.data,
  }) : null;

  const close = (nudgeConfig = true) => {
    setClosed(true);
    try {
      localStorage.setItem(seenKey, "1");
      if (nudgeConfig && workspaceId) {
        localStorage.setItem(`root.config.nudge:${workspaceId}`, "1");
        window.dispatchEvent(new CustomEvent("root-config-nudge"));
      }
    } catch { /* private mode */ }
  };
  if (!view) return null;
  const days = view.daysLeft === 1 ? "1 day" : `${view.daysLeft} days`;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(true); }}>
      <DialogContent className="max-w-[440px] gap-0 overflow-hidden rounded-2xl border-border/80 p-0 shadow-2xl">
        <div className="px-7 pb-6 pt-7">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/50 px-2.5 py-0.5 text-[11px] font-medium tracking-wide text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {days} free trial
          </div>
          <DialogTitle className="mt-3.5 text-[19px] font-semibold tracking-[-0.02em] text-foreground">
            Welcome to Root Team
          </DialogTitle>
          <DialogDescription className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
            Your Company Brain is ready. Use Root Team free for {days}, no card required.
          </DialogDescription>

          <ul className="mt-5 space-y-2.5 text-[13px] text-foreground/90">
            {[
              "Voice of Customer, Companies, People, and Data Model",
              "CRM, calls, and email joined to every account",
              "Shared team memory with per-person privacy",
            ].map((item) => (
              <li key={item} className="flex items-start gap-2.5">
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/70" strokeWidth={2.2} />
                <span className="leading-snug">{item}</span>
              </li>
            ))}
          </ul>

          <div className="mt-6 flex items-center justify-between gap-3 pt-1">
            <button type="button" onClick={() => close(true)} className={quietBtn}>
              Later
            </button>
            <button
              type="button"
              onClick={() => { close(false); navigate("/settings?section=integrations"); }}
              className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-foreground px-4 text-[13px] font-medium text-background transition-opacity hover:opacity-90"
            >
              <span>Connect your sources</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function TrialEndedDialog() {
  const navigate = useNavigate();
  const { userId, self } = useMe();
  const billing = useBillingState(!self);
  const [closed, setClosed] = useState(false);

  const view = userId && !closed ? paywallView({
    selfHosted: self,
    billing: billing.isError ? null : billing.data,
    closedThisSession: readSession(paywallSeenKey(userId)),
  }) : null;

  const close = () => {
    setClosed(true);
    try { sessionStorage.setItem(paywallSeenKey(userId), "1"); } catch { /* private mode */ }
  };
  if (!view) return null;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="max-w-[480px] gap-0 overflow-hidden rounded-2xl p-0">
        <div className="px-6 pb-5 pt-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-muted/40">
            <Lock className="h-[18px] w-[18px] text-foreground" aria-hidden />
          </div>
          <DialogTitle className="mt-4 text-[17px] font-semibold tracking-[-0.015em]">Your Team trial has ended</DialogTitle>
          <DialogDescription className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
            Upgrade to Team to keep the Inbox, Companies, People and the data model, and to keep your CRM, calls and email reading in. Everything you synced is still here and comes back the moment you upgrade.
          </DialogDescription>
          <p className="mt-3 text-[13px] text-foreground"><span className="font-semibold">Team</span> · $149 a month</p>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-hairline px-6 py-3">
          <button type="button" onClick={close} className={quietBtn}>Continue on Free</button>
          <button type="button" onClick={() => { close(); navigate("/settings?section=billing&change=1"); }} className={primaryBtn}>Upgrade to Team</button>
        </div>
        <p className="border-t border-hairline px-6 py-3 text-[12px] text-muted-foreground">On Free your GTM Brain, audits and roadmaps keep working.</p>
      </DialogContent>
    </Dialog>
  );
}
