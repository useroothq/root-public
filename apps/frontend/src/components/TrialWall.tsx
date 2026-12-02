// After the 7-day trial, or 7 days after a canceled plan ended (GET-1455), the app is this screen until
// a level is chosen (GET-1087, GET-1447). Billing, settings and admin stay open behind it. The data is
// kept for 30 days and it all comes back on a level.
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";

export function TrialWall({ reason = "trial_ended" }: { reason?: "trial_ended" | "plan_ended" }) {
  const navigate = useNavigate();
  const t = useT();
  return (
    <div className="flex h-full items-center justify-center p-6 text-center">
      <div className="max-w-[420px]">
        <h1 className="text-[20px] font-semibold tracking-[-0.02em]">{t(reason === "plan_ended" ? "shell.trial.planEndedTitle" : "shell.trial.wallTitle")}</h1>
        <p className="mt-2 text-[13px] text-muted-foreground">{t("shell.trial.wallBody")}</p>
        <Button className="mt-5" onClick={() => navigate("/settings?section=billing&change=1")}>{t("shell.trial.choosePlan")}</Button>
      </div>
    </div>
  );
}
