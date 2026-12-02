// The 7-day trial, said at the top of the app (GET-1087, GET-1447): days left, then "Trial ended",
// when the rest of the app gives way to the wall (TrialWall). After the trial, the same strip says
// when usage or credits run low or out, each with its own Top up. The buttons open Billing.
// GET-1464: the days left show on Home only; "Trial ended" and low balances still show everywhere.
import { useLocation, useNavigate } from "react-router-dom";
import { Banner } from "@/components/shell/SystemBanner";
import { useBillingState } from "@/hooks/useBilling";
import { balanceAlerts, trialView } from "@/lib/billingModel";
import { useT } from "@/i18n";

export function TrialBanner() {
  const t = useT();
  const navigate = useNavigate();
  const state = useBillingState().data;
  const trial = trialView(state);
  // A canceled plan: its 7 more days, then ended (GET-1455).
  const access = state?.access;
  if (access?.graceUntil || access?.blocked === "plan_ended") {
    const date = access.graceUntil ? new Date(access.graceUntil).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
    return (
      <Banner tone="risk" action={{ label: t("shell.trial.choosePlan"), onClick: () => navigate("/settings?section=billing&change=1") }}>
        {access.graceUntil ? t("shell.trial.planGrace", { date }) : t("shell.trial.planEnded")}
      </Banner>
    );
  }
  // A running trial is not a strip any more (GET-1630): TrialChip says it in the top bar, beside
  // Book a call. Only the ended trial keeps the strip, because then the app has stopped.
  if (trial && !trial.ended) return null;
  if (trial) {
    return (
      <Banner tone={trial.ended ? "risk" : trial.daysLeft <= 2 ? "warning" : "neutral"}
        action={{ label: t("shell.trial.choosePlan"), onClick: () => navigate("/settings?section=billing&change=1") }}>
        {trial.ended ? t("shell.trial.ended") : t("shell.trial.daysLeft", { count: trial.daysLeft })}
      </Banner>
    );
  }
  // Paused beats low; one strip at a time, the most urgent first.
  const alert = balanceAlerts(state).sort((a, b) => (a.state === b.state ? 0 : a.state === "paused" ? -1 : 1))[0];
  if (!alert) return null;
  const text = alert.kind === "usage"
    ? (alert.state === "paused" ? t("shell.balances.usagePaused") : t("shell.balances.usageLow"))
    : (alert.state === "paused" ? t("shell.balances.creditsPaused") : t("shell.balances.creditsLow"));
  return (
    <Banner tone={alert.state === "paused" ? "risk" : "warning"}
      action={{ label: t("shell.balances.topUp"), onClick: () => navigate(`/settings?section=billing&topup=${alert.kind}`) }}>
      {text}
    </Banner>
  );
}

/** The running trial, small, in the top bar beside Book a call (GET-1630). On Home only, as the
 *  strip was (GET-1464). Opens Billing to choose a level. */
export function TrialChip() {
  const t = useT();
  const navigate = useNavigate();
  const home = useLocation().pathname === "/";
  const trial = trialView(useBillingState().data);
  if (!home || !trial || trial.ended) return null;
  return (
    <button type="button" onClick={() => navigate("/settings?section=billing&change=1")}
      className="group hidden h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[12.5px] transition-colors duration-fast hover:bg-hover sm:inline-flex">
      <span className={trial.daysLeft <= 2 ? "text-warning" : "text-muted-foreground"}>{t("shell.trial.chip", { count: trial.daysLeft })}</span>
      <span aria-hidden className="text-muted-foreground/50">·</span>
      <span className="font-medium text-foreground">{t("shell.trial.choosePlan")}</span>
    </button>
  );
}
