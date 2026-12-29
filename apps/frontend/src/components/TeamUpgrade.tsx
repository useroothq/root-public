// The Team panel (GET-1864, GET-1869). On Free, the Inbox, Companies, People and the data model show
// this instead of the page: what Free keeps, what Team adds, and the one way on. Nothing is lost:
// the data synced during the trial is still there when they upgrade.
import { useNavigate } from "react-router-dom";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBillingState } from "@/hooks/useBilling";
import { trialView } from "@/lib/billingModel";
import { useT } from "@/i18n";

export function TeamUpgrade({ name }: { name: string }) {
  const t = useT();
  const navigate = useNavigate();
  const trial = trialView(useBillingState().data);
  return (
    <div className="flex h-full items-center justify-center bg-background px-6">
      <div className="max-w-[440px] text-center">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-muted/40">
          <Users className="h-5 w-5 text-foreground" />
        </div>
        <h1 className="mt-5 text-[20px] font-semibold tracking-[-0.02em] text-foreground">{t("shell.trial.teamTitle", { name })}</h1>
        <p className="mt-2 text-[13px] text-muted-foreground">{t("shell.trial.teamBody")}</p>
        {trial?.ended && <p className="mt-2 text-[13px] text-muted-foreground">{t("shell.trial.teamTrialEnded")}</p>}
        <Button className="mt-5" onClick={() => navigate("/settings?section=billing&change=1")}>{t("shell.trial.choosePlan")}</Button>
      </div>
    </div>
  );
}
