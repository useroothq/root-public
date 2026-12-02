// The quiet table the Logs drawer and the Inbox share: the Signals table's look (EventFeed, the
// records tables).
import { useState } from "react";
import type { ReactNode } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { format } from "date-fns";
import { de } from "date-fns/locale";
import { t as tr } from "@/i18n/i18n";
import { getAppLanguage } from "@/i18n/languages";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { toolLogo } from "@/lib/toolLogo";
import { HEAD_ICON, TABLE_HEAD } from "@/components/ui/data-table";

// A 34px heading row in 11.5px light text with an icon before each heading, 42px rows, hairlines
// between columns, the first column inset 20px.

/**
 * A heading that filters its column (GET-1311): click it, pick from a short list. A choice other
 * than `all` (the "everything" option) shows on the heading, so the filter is visible where it
 * applies. Without `all` (a time window) the choice always shows.
 */
export type ColFilter = { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; all?: string };
export type Col = { label: string; icon?: LucideIcon; w?: number; filter?: ColFilter };

function HeadingFilter({ c }: { c: Col & { filter: ColFilter } }) {
  const f = c.filter;
  const chosen = f.value !== f.all ? f.options.find((o) => o.value === f.value) : null;
  const active = !!chosen && f.all !== undefined;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn("inline-flex max-w-full items-center gap-1.5 rounded px-1 -mx-1 outline-none hover:bg-hover hover:text-foreground data-[state=open]:bg-hover",
        active && "text-foreground")}>
        {c.icon && <c.icon className={HEAD_ICON} strokeWidth={1.75} aria-hidden />}
        <span className="truncate">{c.label}{chosen ? `: ${chosen.label}` : ""}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[320px] min-w-[160px] overflow-y-auto">
        <DropdownMenuRadioGroup value={f.value} onValueChange={f.onChange}>
          {f.options.map((o) => <DropdownMenuRadioItem key={o.value} value={o.value} className="text-[12.5px]">{o.label}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
/**
 * The drawer's table. With `resizeKey`, a column's right edge drags to resize it, and the widths
 * are remembered in this browser.
 */
export function Grid({ cols, children, empty, loading, minWidth, resizeKey }: { cols: Col[]; children: ReactNode; empty: string; loading: boolean; minWidth?: number; resizeKey?: string }) {
  const t = useT();
  const rows = Array.isArray(children) ? children.flat().filter(Boolean) : children ? [children] : [];
  const storeKey = resizeKey ? `root.logs.widths.${resizeKey}` : null;
  const [widths, setWidths] = useState<Record<number, number>>(() => {
    if (!storeKey) return {};
    try { return JSON.parse(localStorage.getItem(storeKey) ?? "{}"); } catch { return {}; }
  });
  const drag = (i: number, e: React.MouseEvent<HTMLSpanElement>) => {
    e.preventDefault();
    const th = e.currentTarget.parentElement as HTMLElement;
    const x0 = e.clientX;
    const w0 = th.offsetWidth;
    let last = w0;
    const move = (ev: MouseEvent) => { last = Math.max(60, w0 + ev.clientX - x0); setWidths((w) => ({ ...w, [i]: last })); };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (storeKey) setWidths((w) => { const next = { ...w, [i]: last }; try { localStorage.setItem(storeKey, JSON.stringify(next)); } catch { /* storage off */ } return next; });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return (
    <table style={minWidth ? { minWidth } : undefined} className="w-full table-fixed border-collapse text-[13px] [&_td:first-child]:pl-5 [&_td:first-child]:font-medium [&_th:first-child]:pl-5 [&_td:not(:last-child)]:border-r [&_th:not(:last-child)]:border-r">
      <thead className="sticky top-0 z-[1] bg-card">
        <tr className="text-left">
          {cols.map((c, i) => (
            <th key={i} style={widths[i] ? { width: widths[i] } : c.w ? { width: c.w } : undefined}
              className={cn("relative h-9 truncate border-b border-border px-3", TABLE_HEAD)}>
              {c.filter ? <HeadingFilter c={c as Col & { filter: ColFilter }} />
                : <span className="inline-flex items-center gap-1.5">{c.icon && <c.icon className={HEAD_ICON} strokeWidth={1.75} aria-hidden />}{c.label}</span>}
              {resizeKey && i < cols.length - 1 && (
                <span role="separator" aria-orientation="vertical" aria-label={t("logs.resizeColumn", { label: c.label || t("logs.column") })} onMouseDown={(e) => drag(i, e)}
                  className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-foreground/15" />
              )}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {loading ? <tr><td colSpan={cols.length} className="px-3 py-4 text-muted-foreground/70">{t("logs.loading")}</td></tr>
          : rows.length ? rows : <tr><td colSpan={cols.length} className="px-3 py-4 text-muted-foreground/70">{empty}</td></tr>}
      </tbody>
    </table>
  );
}
export const td = "h-[42px] truncate border-b border-hairline px-3 align-middle";
export const when = (iso?: string | null) =>
  iso ? (getAppLanguage() === "de" ? format(new Date(iso), "d. MMM, HH:mm", { locale: de }) : format(new Date(iso), "MMM d, HH:mm")) : "";
// Tools by their own names; anything else title-cased from its key.
const TOOL_NAMES: Record<string, string> = {
  wispr: "Wispr Flow", wispr_flow: "Wispr Flow", fireflies: "Fireflies", granola: "Granola", fathom: "Fathom", gmail: "Gmail",
  gmail_oauth: "Gmail", google_calendar: "Google Calendar", slack: "Slack", hubspot: "HubSpot", linkedin: "LinkedIn",
};
const sourceName = (s?: string | null) => (s ? (s.toLowerCase() === "recall" ? tr("logs.meetingBot") : null) ?? TOOL_NAMES[s.toLowerCase()] ?? s.split("_").map(w => w[0]?.toUpperCase() + w.slice(1)).join(" ") : "");
/** The tool a "source://<tool>/<id>" ref names, else null. Pure. */
export const toolOfRef = (ref?: string | null) => /^source:\/\/([a-z0-9_-]+)\//i.exec(ref ?? "")?.[1] ?? null;
export function Source({ source }: { source?: string | null }) {
  const logo = source ? toolLogo(source) : null;
  return <span className="inline-flex items-center gap-1.5">{logo && <img src={logo} alt="" className="h-3.5 w-3.5 object-contain" />}{sourceName(source)}</span>;
}
export function Chip({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warn" | "ok" }) {
  return <span className={cn("inline-flex h-5 items-center rounded-md px-1.5 text-[11.5px]",
    tone === "warn" ? "bg-amber-500/10 text-amber-700 dark:text-amber-400" : tone === "ok" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-muted text-muted-foreground")}>{children}</span>;
}

