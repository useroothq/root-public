// The sidebar's "Logs" row (GET-1155): a switch that opens the Logs drawer along the bottom of the
// page, as Twenty's does. Collapsed, the icon alone switches it.
import { SquareTerminal } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { RAIL_STROKE, railIcon, railIdle, railLabel, railRow } from "@/components/shell/rail";
import { cn } from "@/lib/utils";
import { useLogs } from "./logsState";
import { useT } from "@/i18n";

export function LogsRow({ collapsed = false }: { collapsed?: boolean }) {
  const { open, setOpen } = useLogs();
  const t = useT();
  if (collapsed) {
    return (
      <button type="button" aria-label={open ? t("logs.hideLogs") : t("logs.showLogs")} aria-pressed={open} onClick={() => setOpen(!open)}
        className={cn(railRow, railIdle, "mt-0.5 justify-center px-0 py-[7px]")}>
        <SquareTerminal className={cn("h-[15px] w-[15px]", open ? "text-foreground" : railIcon)} strokeWidth={RAIL_STROKE} />
      </button>
    );
  }
  return (
    <label className={cn(railRow, railIdle, "mt-0.5 cursor-pointer gap-2.5 px-2 py-[6px] text-[13px]", railLabel)}>
      <SquareTerminal className={cn("h-[15px] w-[15px] flex-shrink-0", railIcon)} strokeWidth={RAIL_STROKE} />
      <span className="flex-1">{t("logs.title")}</span>
      <Switch checked={open} onCheckedChange={setOpen} aria-label={t("logs.title")} className="h-4 w-7 [&>span]:h-3 [&>span]:w-3 [&>span]:data-[state=checked]:translate-x-3" />
    </label>
  );
}
