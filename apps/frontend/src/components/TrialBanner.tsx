// The 14-day Team trial, said at the top of the app (GET-1087, GET-1447, GET-1869): days left, then
// "you're on Free" once it ends (nothing is walled; the Team pages show the Team panel). After, the strip says
// when this month's conversations run low or out (GET-1795). The buttons open Change plan.
// GET-1464: the days left show on Home only; "Trial ended" and low balances still show everywhere.
import { useLocation, useNavigate } from "react-router-dom";
import { Banner } from "@/components/shell/SystemBanner";
import { useBillingState } from "@/hooks/useBilling";
import { usePlan } from "@/hooks/usePlan";
import { balanceAlerts, conversationsView, trialView } from "@/lib/billingModel";
import { num } from "@/lib/format";
import { useT } from "@/i18n";

export function TrialBanner() {
  const t = useT();
  const navigate = useNavigate();
  const { selfHosted } = usePlan();
  const state = useBillingState(!selfHosted).data;
  if (selfHosted) return null;
  const trial = trialView(state);
  // A canceled plan: its 7 more days, then ended (GET-1455).
  const access = state?.access;
  if (access?.graceUntil) {
    const date = access.graceUntil ? new Date(access.graceUntil).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
    return (
      <Banner tone="risk" action={{ label: t("shell.trial.choosePlan"), onClick: () => navigate("/settings?section=billing&change=1") }}>
        {t("shell.trial.planGrace", { date })}
      </Banner>
    );
  }
  // A canceled plan past its 7 more days: on Free now (GET-1869).
  if (state?.free && !trial && state.subscription?.status === "canceled") {
    return (
      <Banner tone="neutral" action={{ label: t("shell.trial.choosePlan"), onClick: () => navigate("/settings?section=billing&change=1") }}>
        {t("shell.trial.planEnded")}
      </Banner>
    );
  }
  // A running trial is not a strip any more (GET-1630): TrialChip says it in the top bar, beside
  // Book a call. Only the ended trial keeps the strip: the workspace is on Free now.
  if (trial && !trial.ended) return null;
  if (trial) {
    return (
      <Banner tone={trial.ended ? "neutral" : trial.daysLeft <= 2 ? "warning" : "neutral"}
        action={{ label: t("shell.trial.choosePlan"), onClick: () => navigate("/settings?section=billing&change=1") }}>
        {trial.ended ? t("shell.trial.ended") : t("shell.trial.daysLeft", { count: trial.daysLeft })}
      </Banner>
    );
  }
  // The conversations meter only (GET-1795): low at 80%, paused at the allowance. Nothing to top
  // up; the way on is a bigger plan, or next month.
  const alert = balanceAlerts(state)[0];
  const c = conversationsView(state);
  if (!alert || !c) return null;
  const resets = c.resetsAt ? new Date(c.resetsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
  const text = alert.state === "paused"
    ? t("shell.balances.conversationsPaused", { total: num(c.total), date: resets })
    : t("shell.balances.conversationsLow", { left: num(c.remaining), total: num(c.total) });
  return (
    <Banner tone={alert.state === "paused" ? "risk" : "warning"}
      action={{ label: t("shell.balances.seePlans"), onClick: () => navigate("/settings?section=billing&change=1") }}>
      {text}
    </Banner>
  );
}

/** The running Team trial, small, in the top bar beside Book a call (GET-1630). On Home only, as the
 *  strip was (GET-1464). Opens Billing to upgrade to Team. */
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
