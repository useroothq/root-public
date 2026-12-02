import * as React from "react";

import { cn } from "@/lib/utils";
import { SkeletonRows } from "@/components/ui/skeleton";
import { useHotkey } from "@/lib/hotkeys";
import { ChevronRight, Plus, type LucideIcon } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AGGREGATES, aggregate, type AggregateKey } from "@/lib/fieldsModel";
import { usePref } from "@/hooks/usePref";
import { useT } from "@/i18n";
import { isColumnWidths, resizeColumn, tableWidth, type ColumnWidths } from "@/lib/columnWidths";

/**
 * The one table of the interface refresh (GET-594). Accounts, Pipeline's list, Customers,
 * Tasks, Reporting and Insights all render through it, so header height, row height,
 * hairlines, hover, grouping and totals look the same everywhere.
 *
 *  - Columns render their own cells; numbers should set `align: "right"` (cells are
 *    tabular-nums already).
 *  - `groups` draws a label row per group (stage, due bucket) with an optional count and total
 *    in `meta`, the way the ⌘K palette labels its groups: small light text, no grey band
 *    (GET-658). Pass `rows` instead for a flat table.
 *  - Quiet by default (GET-658): header labels 11.5px in the light muted tone, hairline row
 *    dividers only, no fills but the hover band.
 *  - A column's `footer` fills a totals row at the bottom.
 *  - Wide tables scroll sideways inside the table's own box, never the page.
 *  - Records tables (GET-1113, Accounts and Contacts): `grid` draws a hairline between columns,
 *    `summaryId` adds a footer where each column picks its own count (Count all, Empty, Unique,
 *    Sum…, remembered per table), and `onAddColumn` puts a "+" after the last column.
 *  - Every column resizes (GET-1187): drag the edge of its header, double-click to put the whole
 *    table back. Widths are kept per person and table (`resizeId`, else `summaryId`, else the label).
 */
/** The header row's look (GET-1644, Attio's): 12.5px medium in the secondary ink, a grey icon. Shared with the Inbox grid. */
export const TABLE_HEAD = "text-[12.5px] font-medium text-ink-2";
export const HEAD_ICON = "h-3.5 w-3.5 shrink-0 text-muted-foreground";

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  /** A small icon before the header label (GET-1113's records-table look). */
  icon?: LucideIcon;
  cell: (row: T) => React.ReactNode;
  align?: "left" | "right";
  /** CSS width, e.g. "26%" or "36px". */
  width?: string;
  className?: string;
  footer?: React.ReactNode;
  /** The value the summary footer counts. No `value`, no count for this column. */
  value?: (row: T) => unknown;
  /** The footer's count until a person picks another. */
  aggregate?: AggregateKey;
  /** Offers Sum, Average, Min and Max in the footer. */
  numeric?: boolean;
}

export interface RowGroup<T> {
  key: string;
  label: React.ReactNode;
  /** e.g. "8 · $612,500" */
  meta?: React.ReactNode;
  /** Tailwind bg class for the dot before the label. */
  swatch?: string;
  rows: T[];
}

export type Density = "compact" | "default" | "relaxed";
const rowHeight: Record<Density, string> = { compact: "h-[42px]", default: "h-12", relaxed: "h-[58px]" };

export interface DataTableProps<T> {
  columns: Column<T>[];
  rows?: T[];
  groups?: RowGroup<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  /** The pointer came onto a row, e.g. to fetch its record before the click. */
  onRowHover?: (row: T) => void;
  /** Marks the row as the current one (keyboard cursor, open in a side panel). */
  activeKey?: string;
  loading?: boolean;
  empty?: React.ReactNode;
  density?: Density;
  /** Below this width the table scrolls sideways inside its box. */
  minWidth?: number;
  /**
   * Keyboard first (GET-601): J / K move a cursor over the rows, Enter opens the row
   * (onRowClick), E marks it done (onRowDone). Only the most recently mounted table listens.
   */
  keyboard?: boolean;
  onRowDone?: (row: T) => void;
  /** A hairline between columns, like a sheet. */
  grid?: boolean;
  /** Keeps the header in view while the rows scroll (the table's box must scroll). */
  stickyHeader?: boolean;
  /** Shows the summary footer; the id keeps each column's chosen count per table. */
  summaryId?: string;
  /** A "+" after the last column, e.g. to add a field. */
  onAddColumn?: () => void;
  addColumnLabel?: string;
  /** A checkbox on every row, always shown, with select-all in the header. */
  selection?: { selected: Set<string>; onChange: (next: Set<string>) => void; label?: (row: T) => string };
  /** Where this table's column widths are kept; defaults to summaryId, then the aria-label. */
  resizeId?: string;
  /** Off: no drag handles, and no saved widths apply (the columns keep their set widths). */
  resizable?: boolean;
  /** Fits the box: fixed layout at 100% width, long cells cut with an ellipsis; below `minWidth` it scrolls sideways. */
  fit?: boolean;
  /** Groups that open and close (GET-1236): the folded ones' keys, and what a click on a group's row does. */
  foldedGroups?: string[];
  onFoldGroup?: (key: string) => void;
  className?: string;
  "aria-label"?: string;
}

export function DataTable<T>({
  columns,
  rows,
  groups,
  rowKey,
  onRowClick,
  onRowHover,
  activeKey,
  loading,
  empty,
  density = "compact",
  minWidth = 960,
  className,
  keyboard = false,
  onRowDone,
  grid = false,
  stickyHeader = false,
  summaryId,
  onAddColumn,
  addColumnLabel: addColumnLabelProp,
  selection,
  resizeId,
  resizable = true,
  fit = false,
  foldedGroups,
  onFoldGroup,
  ...aria
}: DataTableProps<T>) {
  const t = useT();
  const addColumnLabel = addColumnLabelProp ?? t("logs.components.addField");
  const sections: RowGroup<T>[] = groups ?? [{ key: "_", label: null, rows: rows ?? [] }];
  const isFolded = (key: string) => !!onFoldGroup && !!foldedGroups?.includes(key);
  const all = sections.flatMap((s) => s.rows);
  // The keyboard moves over the rows on screen; select-all and the footer count every row.
  const flat = sections.flatMap((s) => (isFolded(s.key) ? [] : s.rows));
  const box = React.useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const current = activeKey ?? cursor;
  const move = (step: number) => {
    if (!flat.length) return;
    const i = flat.findIndex((r) => rowKey(r) === current);
    const next = flat[Math.min(flat.length - 1, Math.max(0, i < 0 ? 0 : i + step))];
    const k = rowKey(next);
    setCursor(k);
    box.current?.querySelector(`[data-row="${CSS.escape(k)}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const at = () => flat.find((r) => rowKey(r) === current);
  useHotkey("j", () => move(1), keyboard);
  useHotkey("k", () => move(-1), keyboard);
  useHotkey("enter", () => { const r = at(); if (r && onRowClick) onRowClick(r); }, keyboard && !!onRowClick);
  useHotkey("e", () => { const r = at(); if (r && onRowDone) onRowDone(r); }, keyboard && !!onRowDone);
  const total = sections.reduce((n, s) => n + s.rows.length, 0);
  const hasFooter = columns.some((c) => c.footer !== undefined);
  const pad = (i: number) => (i === 0 && !selection ? "pl-5 pr-3" : "px-3");
  const allKeys = all.map(rowKey);
  const picked = selection ? allKeys.filter((k) => selection.selected.has(k)).length : 0;
  const togglePick = (k: string) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    if (next.has(k)) next.delete(k); else next.add(k);
    selection.onChange(next);
  };
  const toggleAll = () => selection?.onChange(picked === allKeys.length ? new Set() : new Set(allKeys));
  const extra = (selection ? 1 : 0) + (onAddColumn ? 1 : 0);
  const pickCell = "w-12 min-w-12 pl-5 pr-2";
  const line = grid ? "border-r border-hairline last:border-r-0" : "";
  const [aggs, setAggs] = useStoredAggregates(summaryId);
  const showSummary = !!summaryId && !hasFooter && columns.some((c) => c.value);

  // Column widths: none saved, the table lays itself out as before. Once a column is dragged, every
  // column is measured and the table switches to fixed widths, so one column moves and no other.
  const widthKey = resizeId ?? summaryId ?? aria["aria-label"];
  const [saved, setSaved] = usePref<ColumnWidths>(`table.${widthKey ?? "_"}.widths`, {}, isColumnWidths);
  const [live, setLive] = React.useState<ColumnWidths | null>(null);
  const liveRef = React.useRef<ColumnWidths | null>(null);
  const drag = React.useRef<{ key: string; x: number; base: ColumnWidths } | null>(null);
  const widths = !resizable ? {} : live ?? (widthKey ? saved : {});
  // A column added since (a new field) takes a default width.
  const fixed = columns.some((c) => widths[c.key]);
  const extraWidth = (selection ? 48 : 0) + (onAddColumn ? 44 : 0);
  const showWidths = (w: ColumnWidths | null) => { liveRef.current = w; setLive(w); };
  const measure = (): ColumnWidths => {
    const out: ColumnWidths = {};
    box.current?.querySelectorAll<HTMLElement>("thead th[data-col]").forEach((th) => { out[th.dataset.col!] = Math.round(th.getBoundingClientRect().width); });
    return { ...out, ...(fixed ? widths : {}) };
  };
  const startResize = (key: string) => (e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault(); e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { key, x: e.clientX, base: measure() };
  };
  const moveResize = (e: React.PointerEvent<HTMLSpanElement>) => {
    const d = drag.current;
    if (d) showWidths(resizeColumn(d.base, d.key, e.clientX - d.x));
  };
  const endResize = () => {
    if (!drag.current) return;
    drag.current = null;
    if (liveRef.current && widthKey) setSaved(liveRef.current);
    showWidths(null);
  };

  if (loading) return <SkeletonRows rows={4} className={className} />;
  if (total === 0 && empty) return <div className={className}>{empty}</div>;

  return (
    <div ref={box} className={cn("overflow-x-auto", className)}>
      <table className={cn("border-collapse text-[13px]", !fixed && "w-full")} aria-label={aria["aria-label"]}
        // Dragged widths still fill the page: the table is at least the box's width, and the last column
        // takes what's left, so the lines run to the edge instead of stopping where the columns end.
        style={fit ? { tableLayout: "fixed", width: "100%", minWidth } : fixed ? { tableLayout: "fixed", width: `max(100%, ${tableWidth(columns.map((c) => c.key), widths, extraWidth)}px)` } : { minWidth }}>
        <thead className={cn(stickyHeader && "sticky top-0 z-10")}>
          <tr>
            {selection && (
              <th scope="col" className={cn("h-9 border-b border-border bg-card", pickCell, grid && "border-r")}>
                <PickBox checked={picked > 0 && picked === allKeys.length} mixed={picked > 0 && picked < allKeys.length}
                  onChange={toggleAll} label={t("logs.components.selectAll")} />
              </th>
            )}
            {columns.map((c, i) => (
              <th
                key={c.key}
                scope="col"
                data-col={c.key}
                style={fixed ? (i === columns.length - 1 ? undefined : { width: widths[c.key] ?? 160 }) : c.width ? { width: c.width } : undefined}
                className={cn(
                  "relative h-9 overflow-hidden text-ellipsis whitespace-nowrap border-b border-border bg-card", TABLE_HEAD,
                  pad(i),
                  line,
                  c.align === "right" ? "text-right" : "text-left",
                )}
              >
                {c.icon ? (
                  <span className="inline-flex items-center gap-1.5">
                    <c.icon className={HEAD_ICON} strokeWidth={1.75} aria-hidden />
                    {c.header}
                  </span>
                ) : c.header}
                {resizable && <span role="separator" aria-orientation="vertical" aria-label={t("logs.components.resizeColumn")} title={t("logs.components.dragToResize")}
                  onPointerDown={startResize(c.key)} onPointerMove={moveResize} onPointerUp={endResize} onPointerCancel={endResize}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => { e.stopPropagation(); showWidths(null); setSaved({}); }}
                  className="group/resize absolute inset-y-0 right-0 z-[1] flex w-2 cursor-col-resize touch-none select-none justify-end">
                  <span className={cn("h-full w-px bg-transparent transition-colors group-hover/resize:bg-foreground/30", drag.current?.key === c.key && "bg-foreground/40")} />
                </span>}
              </th>
            ))}
            {onAddColumn && (
              <th scope="col" className="h-9 w-11 border-b border-border bg-card px-2 text-left">
                <button type="button" onClick={onAddColumn} aria-label={addColumnLabel} title={addColumnLabel}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-hover hover:text-foreground">
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {sections.map((s) => (
            <React.Fragment key={s.key}>
              {groups && (
                <tr>
                  <td colSpan={columns.length + extra} className="h-10 pb-1.5 pl-5 pt-4 align-bottom text-[12px] font-medium text-muted-foreground/80">
                    {onFoldGroup ? (
                      <button type="button" aria-expanded={!isFolded(s.key)} onClick={() => onFoldGroup(s.key)}
                        className="sticky left-5 inline-flex items-center gap-2 rounded-md py-0.5 pr-1.5 text-left hover:bg-hover">
                        <ChevronRight className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", !isFolded(s.key) && "rotate-90")} />
                        {s.label}
                        {s.meta && <span className="font-normal tabular-nums text-muted-foreground/70">{s.meta}</span>}
                      </button>
                    ) : (
                    <span className="inline-flex items-center gap-2">
                      {s.swatch && <span className={cn("size-1.5 rounded-full", s.swatch)} />}
                      {s.label}
                      {s.meta && <span className="ml-0.5 font-normal tabular-nums text-muted-foreground/60">{s.meta}</span>}
                    </span>
                    )}
                  </td>
                </tr>
              )}
              {!isFolded(s.key) && s.rows.map((row) => {
                const k = rowKey(row);
                return (
                  <tr
                    key={k}
                    data-row={k}
                    data-active={current === k || undefined}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onMouseEnter={onRowHover ? () => onRowHover(row) : undefined}
                    onKeyDown={onRowClick ? (e) => e.key === "Enter" && onRowClick(row) : undefined}
                    data-picked={selection?.selected.has(k) || undefined}
                    className={cn(
                      "group transition-colors duration-fast hover:bg-hover data-[active]:bg-hover data-[picked]:bg-link/[0.06]",
                      onRowClick && "cursor-pointer",
                    )}
                  >
                    {selection && (
                      <td className={cn(rowHeight[density], "border-b border-hairline", pickCell, grid && "border-r")}
                        onClick={(e) => { e.stopPropagation(); togglePick(k); }}>
                        <PickBox checked={selection.selected.has(k)} onChange={() => togglePick(k)} label={selection.label?.(row) ?? t("logs.components.selectRow")} />
                      </td>
                    )}
                    {columns.map((c, i) => (
                      <td
                        key={c.key}
                        className={cn(
                          rowHeight[density],
                          "border-b border-hairline tabular-nums",
                          density === "relaxed" ? "py-3 align-top" : "whitespace-nowrap",
                          pad(i),
                          line,
                          (fixed || fit) && "overflow-hidden text-ellipsis",
                          c.align === "right" && "text-right",
                          c.className,
                        )}
                      >
                        {c.cell(row)}
                      </td>
                    ))}
                    {onAddColumn && <td className={cn(rowHeight[density], "border-b border-hairline")} />}
                  </tr>
                );
              })}
            </React.Fragment>
          ))}
        </tbody>
        {hasFooter && (
          <tfoot>
            <tr>
              {selection && <td />}
              {columns.map((c, i) => (
                <td
                  key={c.key}
                  className={cn("h-10 tabular-nums", pad(i), c.align === "right" ? "text-right" : "text-[11.5px] text-muted-foreground/70")}
                >
                  {c.footer}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
        {showSummary && (
          <tfoot className={cn(stickyHeader && "sticky bottom-0 z-10")}>
            <tr>
              {selection && <td className={cn("h-9 border-t border-hairline bg-card", pickCell)} />}
              {columns.map((c, i) => (
                <td key={c.key} className={cn("h-9 border-t border-hairline bg-card", pad(i), line, c.align === "right" && "text-right")}>
                  {c.value && (
                    <SummaryCell
                      kind={aggs[c.key] ?? c.aggregate ?? "none"}
                      numeric={!!c.numeric}
                      values={() => all.map((r) => c.value!(r))}
                      onPick={(k) => setAggs({ ...aggs, [c.key]: k })}
                      align={c.align}
                    />
                  )}
                </td>
              ))}
              {onAddColumn && <td className="h-9 border-t border-hairline bg-card" />}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function useStoredAggregates(id?: string): [Record<string, AggregateKey>, (v: Record<string, AggregateKey>) => void] {
  const storageKey = id ? `root.table.${id}.summary` : "";
  const [value, setValue] = React.useState<Record<string, AggregateKey>>(() => {
    if (!storageKey) return {};
    try { return JSON.parse(localStorage.getItem(storageKey) ?? "{}") ?? {}; } catch { return {}; }
  });
  const set = (v: Record<string, AggregateKey>) => {
    setValue(v);
    if (storageKey) try { localStorage.setItem(storageKey, JSON.stringify(v)); } catch { /* storage off */ }
  };
  return [value, set];
}

/** One column's footer: its count, or a quiet "Calculate" that opens the choices. */
function SummaryCell({ kind, numeric, values, onPick, align }: {
  kind: AggregateKey; numeric: boolean; values: () => unknown[]; onPick: (k: AggregateKey) => void; align?: "left" | "right";
}) {
  const t = useT();
  const choice = AGGREGATES.find((a) => a.key === kind) ?? AGGREGATES[0];
  const result = kind === "none" ? "" : aggregate(kind, values());
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button"
          className={cn(
            "group/sum inline-flex h-7 max-w-full items-center gap-1.5 rounded-md px-1.5 text-[11.5px] text-muted-foreground/70 transition-colors hover:bg-hover hover:text-foreground",
            align === "right" ? "-mr-1.5" : "-ml-1.5",
          )}>
          {kind === "none"
            ? <span className="opacity-0 transition-opacity group-hover/sum:opacity-100 group-focus-visible/sum:opacity-100">{t("logs.components.calculate")}</span>
            : <><span className="truncate">{t(`logs.components.aggregateShort.${choice.key as Exclude<AggregateKey, "none">}`)}</span><span className="font-medium tabular-nums text-foreground">{result}</span></>}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align === "right" ? "end" : "start"} className="w-48">
        {AGGREGATES.filter((a) => numeric || !a.numeric).map((a) => (
          <DropdownMenuItem key={a.key} onSelect={() => onPick(a.key)} className={cn(a.key === kind && "font-medium")}>
            {t(`logs.components.aggregate.${a.key}`)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The row checkbox: always visible, 14px, with a mixed state for select-all. */
export function PickBox({ checked, mixed = false, onChange, label }: { checked: boolean; mixed?: boolean; onChange: () => void; label: string }) {
  const ref = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => { if (ref.current) ref.current.indeterminate = mixed; }, [mixed]);
  return (
    <input ref={ref} type="checkbox" aria-label={label} checked={checked} onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      className="block h-3.5 w-3.5 cursor-pointer rounded-[4px] accent-foreground" />
  );
}
