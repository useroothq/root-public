// The welcome after onboarding (GET-1735): one pop-up on Home the first time someone lands there from
// /welcome. It says they are on the free trial and how long is left, what the trial includes, what to
// do next (connect your agent, run the first GTM audit), and who to reach.
//
// /welcome arms it when the first run ends; dismissing it marks it seen, so it never shows again.
// Both are per person in localStorage: there is no per-user flag on the server to put it in, and a
// person who signed up before this shipped is never armed, so they never see it. Self-host has no
// /welcome (the first-run gate skips it), so there a new account (under SELF_HOST_NEW_DAYS old) arms it.
//
// Pure: no React, no storage, an injectable `now`. Pinned by tests/trialWelcome.test.ts.
import { billingOff, trialView } from "./billingModel.ts";
import type { BillingState } from "./billingApi.ts";

export const welcomeArmedKey = (userId: string) => `root.welcome.armed:${userId}`;
export const welcomeSeenKey = (userId: string) => `root.welcome.seen:${userId}`;

export type WelcomeInput = {
  /** The first run is done: users.account_setup_completed_at (the /welcome gate), or self-host. */
  onboardingCompleted: boolean;
  /** /welcome finished on this browser. */
  armed: boolean;
  /** users.created_at: arms it on self-host, which has no /welcome. */
  accountCreatedAt?: string | null;
  /** Dismissed before. */
  dismissed: boolean;
  selfHosted: boolean;
  /** The billing state: undefined while it loads, null when unreadable or nothing is billed. */
  billing: (Pick<BillingState, "trial" | "level"> & Partial<Pick<BillingState, "billing_disabled" | "self_hosted">>) | null | undefined;
  /** What the trial includes: the plan catalogue's TRIAL (packages/core/src/planLevels.mjs). */
  included: { usageUsd: number; credits: number };
  now?: number | Date;
};

/** How new a self-host account must be for the welcome to show without /welcome arming it. */
export const SELF_HOST_NEW_DAYS = 7;

export type WelcomeView = { trial: { daysLeft: number; usageUsd: number; credits: number } | null };

/** Null: do not show it (yet). Otherwise what to show, the trial lines only on a running trial. */
export function welcomeView(i: WelcomeInput): WelcomeView | null {
  if (!i.onboardingCompleted || i.dismissed) return null;
  const created = Date.parse(i.accountCreatedAt ?? "");
  const newOnSelfHost = i.selfHosted && Number.isFinite(created) && +(i.now ?? Date.now()) - created < SELF_HOST_NEW_DAYS * 86_400_000;
  if (!i.armed && !newOnSelfHost) return null;
  // Self-host bills nothing and has no trial: show straight away, no trial lines.
  if (i.selfHosted) return { trial: null };
  // Hosted: wait for the billing state, so the trial lines never appear after the pop-up has opened.
  if (i.billing === undefined) return null;
  if (!i.billing || billingOff(i.billing)) return { trial: null };
  const t = trialView(i.billing, i.now);
  if (!t || t.ended) return { trial: null };
  return { trial: { daysLeft: t.daysLeft, usageUsd: i.included.usageUsd, credits: i.included.credits } };
}
