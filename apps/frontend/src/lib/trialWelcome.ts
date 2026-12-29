// The Team trial's two pop-ups (GET-1871, GET-1869), pure: no React, no storage, an injectable `now`.
// Pinned by tests/trialWelcome.test.ts.
//
// 1. The welcome to Team: once onboarding is done (the Brain, the audit and the roadmap, stamped on the
//    workspace by whoami, GET-1865), one pop-up on Home: you have Team for the days left, what it adds,
//    and Connect your data. Dismissing it marks it seen for this person, so it shows once.
// 2. The paywall: when the 14 days are over and nothing was bought, the workspace is on Free and the
//    app says so with Upgrade to Team in front of everything, once per browser session. "Continue on
//    Free" closes it: the Brain, audits and roadmaps keep working; the Team pages stay behind the
//    Team panel until they upgrade.
import { billingOff, trialView } from "./billingModel.ts";
import type { BillingState } from "./billingApi.ts";

export const welcomeSeenKey = (userId: string, workspaceId?: string) =>
  workspaceId ? `root.welcome.seen:${userId}:${workspaceId}` : `root.welcome.seen:${userId}`;
/** sessionStorage: the paywall was closed in this browser session. */
export const paywallSeenKey = (userId: string) => `root.paywall.seen:${userId}`;

type Billing = (Pick<BillingState, "trial" | "level"> & Partial<Pick<BillingState, "billing_disabled" | "self_hosted" | "free">>) | null | undefined;

export type WelcomeInput = {
  /** workspaces.onboarding_progress.done_at (GET /api/onboarding/done): undefined while it loads. */
  onboardingDoneAt: string | null | undefined;
  /** True once the workspace's GTM Brain has been created (in-app setup or agent onboarding). */
  brainReady?: boolean;
  /** Dismissed before. */
  dismissed: boolean;
  selfHosted: boolean;
  /** The billing state: undefined while it loads, null when unreadable or nothing is billed. */
  billing: Billing;
  now?: number | Date;
};

export type WelcomeView = { daysLeft: number };

/** Null: do not show it (yet). Only on a running Team trial, once onboarding or Brain setup is done. */
export function welcomeView(i: WelcomeInput): WelcomeView | null {
  if (i.selfHosted || i.dismissed || (!i.onboardingDoneAt && !i.brainReady)) return null;
  if (!i.billing || billingOff(i.billing)) return null;
  const t = trialView(i.billing, i.now);
  if (!t || t.ended) return null;
  return { daysLeft: t.daysLeft };
}

export type PaywallInput = { selfHosted: boolean; billing: Billing; closedThisSession: boolean; now?: number | Date };

/** Null: no paywall. Otherwise the trial ended and the workspace is on Free. */
export function paywallView(i: PaywallInput): { endedAt: string } | null {
  if (i.selfHosted || i.closedThisSession || !i.billing || billingOff(i.billing)) return null;
  if (i.billing.level) return null;
  const t = trialView(i.billing, i.now);
  if (!t?.ended) return null;
  return { endedAt: t.endsAt };
}
