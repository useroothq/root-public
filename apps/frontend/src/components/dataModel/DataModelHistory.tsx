// Data model > History (GET-1173): every change to the model, newest first, from
// Settings or an agent. Admins undo a change; the undo is itself a row, so it can be undone too.
import { useState } from "react";
import { Bot, History, Settings2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { useModelVersions, useUndoVersion, type ModelVersion } from "@/hooks/useFields";
import { cn } from "@/lib/utils";
import { SettingsEmpty, settingsCardCls } from "@/components/settings/SettingsKit";
import { appLocale } from "@/i18n/languages";
import { t, useT } from "@/i18n";

const when = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return t("dataModel.history.justNow");
  if (s < 3600) return t("dataModel.history.minutesAgo", { count: Math.floor(s / 60) });
  if (s < 86400) return t("dataModel.history.hoursAgo", { count: Math.floor(s / 3600) });
  if (s < 7 * 86400) return t("dataModel.history.daysAgo", { count: Math.floor(s / 86400) });
  return new Date(iso).toLocaleDateString(appLocale(), { month: "short", day: "numeric", year: "numeric" });
};

function By({ v }: { v: ModelVersion }) {
  const t = useT();
  const Icon = v.via === "agent" ? Bot : Settings2;
  return (
    <span className="inline-flex items-center gap-1.5 text-foreground/85">
      <Icon className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.75} />
      {v.via === "agent" ? t("dataModel.history.agent") : t("dataModel.history.settings")}
    </span>
  );
}

export function DataModelHistory({ isAdmin }: { isAdmin: boolean }) {
  const t = useT();
  const history = useModelVersions();
  const undo = useUndoVersion();
  const [busy, setBusy] = useState<string | null>(null);
  const versions = history.data?.versions ?? [];

  const run = async (v: ModelVersion) => {
    setBusy(v.id);
    try { await undo(v.id); toast.success(t("dataModel.history.undone")); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };

  if (history.isSuccess && (!history.data.set_up || !versions.length)) {
    return (
      <SettingsEmpty icon={<History className="h-5 w-5" />} title={history.data.set_up ? t("dataModel.history.noChanges") : t("dataModel.history.notSetUp")} />
    );
  }

  const cols = "minmax(0,1fr) 110px 100px 84px";
  return (
    <div role="table" className={cn(settingsCardCls, "w-full text-[13px]")}>
      <div role="row" className="grid h-10 items-center border-b border-border/60 bg-muted/30 px-5 text-[12px] font-medium text-muted-foreground" style={{ gridTemplateColumns: cols }}>
        <div role="columnheader">{t("dataModel.history.change")}</div><div role="columnheader">{t("dataModel.history.by")}</div><div role="columnheader">{t("dataModel.history.when")}</div><div role="columnheader" />
      </div>
      {history.isLoading && <div className="px-5 py-5 text-muted-foreground">{t("dataModel.loading")}</div>}
      {versions.map((v) => (
        <div key={v.id} role="row" title={v.note ?? undefined}
          className="grid h-[52px] items-center border-b border-border/50 px-5 transition-colors duration-fast last:border-b-0 hover:bg-hover/60"
          style={{ gridTemplateColumns: cols }}>
          <div role="cell" className={cn("min-w-0 truncate pr-3 text-foreground", v.undone_by && "text-muted-foreground line-through")}>{v.summary}</div>
          <div role="cell"><By v={v} /></div>
          <div role="cell" className="text-muted-foreground" title={new Date(v.created_at).toLocaleString(appLocale())}>{when(v.created_at)}</div>
          <div role="cell" className="flex justify-end">
            {v.undone_by ? <span className="text-[12px] text-muted-foreground">{t("dataModel.history.undone")}</span>
              : isAdmin && (
                <button type="button" disabled={busy === v.id} onClick={() => run(v)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-medium text-foreground/80 transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50">
                  <Undo2 className="h-3.5 w-3.5" strokeWidth={2} />{t("dataModel.history.undo")}
                </button>
              )}
          </div>
        </div>
      ))}
    </div>
  );
}
