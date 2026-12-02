// The backfill, top right next to Get started (GET-549): a thin bar and a percentage while it
// reads, "History in" for a day after. Click it for the detail — the bar, what has been read, and
// the usage the backfill spent this period (GET-1447: nothing on a connected subscription).
import { useState } from "react";
import { Check } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Bar, useBackfillPreview } from "@/pages/GetStarted";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";
import { useBillingState } from "@/hooks/useBilling";
import { usd } from "@/lib/billingModel";

const num = (n: number) => n.toLocaleString(appLocale("en-US"));

export function BackfillProgressButton() {
  const t = useT();
  const { p } = useBackfillPreview(15_000);
  const [open, setOpen] = useState(false);
  // The backfill's share of usage, from the billing state (GET-1447).
  const billing = useBillingState(open).data;
  const spent = billing ? billing.usage.byCategory.backfill ?? 0 : null;

  if (!p || (p.state !== "running" && p.state !== "done")) return null;
  // "History in" is a moment, not a fixture: gone 30 minutes after this person's backfill finished (GET-571).
  if (p.state === "done" && (!p.finished_at || Date.now() - Date.parse(p.finished_at) > 30 * 60_000)) return null;
  const pct = p.state === "done" ? 100 : p.progress?.pct ?? 0;

  return (
    <>
      <button onClick={() => setOpen(true)}
        className="inline-flex h-8 items-center gap-2 rounded-full border border-border bg-background px-3.5 text-[12.5px] text-foreground shadow-sm transition-colors hover:bg-muted/40">
        {p.state === "done" ? (
          <><Check className="h-3.5 w-3.5 text-emerald-600" /> {t("shell.backfill.historyIn")}</>
        ) : (
          <>
            {t("shell.backfill.title")}
            <span className="block h-1 w-14 overflow-hidden rounded-full bg-muted">
              <span className="block h-full rounded-full bg-foreground/80 transition-all duration-700" style={{ width: `${Math.max(4, pct)}%` }} />
            </span>
            <span className="tabular-nums text-muted-foreground">{pct}%</span>
          </>
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[380px] gap-0 p-5">
          <DialogTitle className="text-[15px] font-semibold tracking-tight">{t("shell.backfill.title")}</DialogTitle>
          <div className="mt-4 mb-2 flex items-baseline justify-between text-[13px]">
            <span className="text-muted-foreground">
              {p.state === "done" ? t("common.done") : p.progress?.phase === "reading" ? t("shell.backfill.readingPhase") : t("shell.backfill.pulling")} · {p.window_days === 30 ? t("shell.backfill.last30") : t("shell.backfill.last3m")}
            </span>
            <span className="tabular-nums text-foreground">{pct}%</span>
          </div>
          <Bar pct={pct} />
          <dl className="mt-5 space-y-2 text-[13px]">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">{t("shell.backfill.conversationsRead")}</dt>
              <dd className="tabular-nums text-foreground">
                {num(p.progress?.read ?? 0)}{p.progress?.to_read ? <span className="text-muted-foreground"> {t("shell.backfill.of", { n: num(p.progress.to_read) })}</span> : null}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">{t("shell.backfill.creditsUsed")}</dt>
              <dd className="tabular-nums text-foreground">
                {spent == null ? "—" : billing?.aiSource === "subscription" ? t("settings.billing.onSubscription") : usd(spent)}
              </dd>
            </div>
          </dl>
        </DialogContent>
      </Dialog>
    </>
  );
}
