// Home's lists, a selection at a time (GET-1143): share the picked accounts or people with the
// company, or take them back. Shown only while something is picked.
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";

export function ShareSelectionBar({ count, busy, onShare, onClear }: {
  count: number;
  busy: boolean;
  onShare: (on: boolean) => void;
  onClear: () => void;
}) {
  const t = useT();
  if (!count) return null;
  return (
    <div role="toolbar" aria-label={t("records.rowMenu.selection")} className="flex flex-shrink-0 items-center gap-2 border-b border-hairline bg-card px-5 py-2 text-[13px]">
      <span className="tabular-nums text-foreground">{t("records.rowMenu.selected", { count })}</span>
      <span className="flex-1" />
      <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => onShare(true)}>{t("records.rowMenu.shareWithCompany")}</Button>
      <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => onShare(false)}>{t("records.rowMenu.undoShare")}</Button>
      <button type="button" aria-label={t("records.rowMenu.clearSelection")} onClick={onClear}
        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast hover:bg-hover hover:text-foreground">
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** One row's checkbox. Stops the click so the row does not open. */
export function SelectCell({ checked, onToggle, label, picking = false }: { checked: boolean; onToggle: () => void; label: string; picking?: boolean }) {
  return (
    <td className="w-8 !pl-5 !pr-0" onClick={(e) => { e.stopPropagation(); onToggle(); }}>
      <input type="checkbox" aria-label={label} checked={checked} onChange={onToggle} onClick={(e) => e.stopPropagation()}
        className={`h-3.5 w-3.5 cursor-pointer accent-foreground ${checked || picking ? "" : "opacity-0 group-hover:opacity-100 focus:opacity-100"}`} />
    </td>
  );
}
