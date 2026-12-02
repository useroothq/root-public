// A records page's layouts (GET-1115), like Twenty's: Table, List or Kanban, chosen in Options. Every
// layout groups (GET-1236): by a Select or Yes/No field, by a relationship, or by owner (Kanban by a
// field only, since a card dragged to another column takes that column's value). Each group can be
// hidden or folded, empty groups can go. What a person picks is remembered per object in their
// browser, and the grouping is part of a saved view. The grouping rules are in lib/recordGroups.ts.
import { useCallback, useState, type ReactNode } from "react";
import {
  ChevronDown, ChevronLeft, ChevronRight, Columns3, Eye, EyeOff, LayoutList, Plus, Rows3, Settings2, Table2, X, type LucideIcon,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { displayValue, valueTypeOf, type FieldDef } from "@/lib/fieldsModel";
import { NO_VALUE, toggleFold, type GroupDef, type Grouper } from "@/lib/recordGroups";
import type { Layout } from "@/lib/viewConfig";
import { Tag, OptionTags } from "@/components/table/Tag";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { t, useT, type TFn, type TKey } from "@/i18n";

export type { Layout } from "@/lib/viewConfig";
export interface ViewState {
  layout: Layout; groupBy: string | null; hiddenGroups: string[]; hideEmpty: boolean;
  /** The groups folded shut on this page, in this browser only (GET-1236). */
  folded?: string[];
}
const DEFAULT_VIEW: ViewState = { layout: "table", groupBy: null, hiddenGroups: [], hideEmpty: false, folded: [] };
export { NO_VALUE };

/** The view a person chose for this object, kept in their browser. */
export function useViewState(id: string) {
  const key = `root.view.${id}`;
  const [view, setView] = useState<ViewState>(() => {
    try { return { ...DEFAULT_VIEW, ...JSON.parse(localStorage.getItem(key) ?? "{}") }; } catch { return DEFAULT_VIEW; }
  });
  const update = useCallback((patch: Partial<ViewState>) => {
    setView((v) => {
      const next = { ...v, ...patch };
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* storage off */ }
      return next;
    });
  }, [key]);
  return [view, update] as const;
}

/** A group's name as it reads in a header, a column or a menu: an option's coloured tag, a linked
 *  record's or a person's name, or the dashed "No value". */
export function GroupLabel({ group }: { group: GroupDef }) {
  if (group.none || group.color) return <Tag color={group.none ? null : group.color}>{group.label}</Tag>;
  return <span className="truncate text-[12.5px] font-medium text-foreground">{group.label}</span>;
}

/** The toolbar chip that says what the rows are grouped by, with an x to stop. */
export function GroupedChip({ label, onClear }: { label: string; onClear: () => void }) {
  const tr = useT();
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-card pl-2 pr-0.5 text-[12px] text-foreground">
      <Rows3 className="h-3.5 w-3.5 text-muted-foreground" />
      {tr("records.options.groupedBy", { field: label })}
      <button type="button" onClick={onClear} aria-label={tr("records.options.removeGrouping")} title={tr("records.options.removeGrouping")}
        className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-hover hover:text-foreground">
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

const LAYOUTS: { id: Layout; label: TKey; icon: LucideIcon }[] = [
  { id: "table", label: "records.table.layoutTable", icon: Table2 },
  { id: "list", label: "records.table.layoutList", icon: LayoutList },
  { id: "kanban", label: "records.table.layoutKanban", icon: Columns3 },
];
/** A layout's name, in the reader's language. */
export const layoutLabel = (l: Layout, tr: TFn = t) => tr(LAYOUTS.find((x) => x.id === l)?.label ?? "records.table.layoutTable");
export const layoutIcon = (l: Layout) => LAYOUTS.find((x) => x.id === l)?.icon ?? Table2;

const rowCls = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors hover:bg-hover";

/** Options: the layout, the grouping and its groups, the fields shown. One menu with pages, like Twenty's. */
export function ViewOptions({ view, onChange, groupers, groups, columns, hidden, onToggleColumn, onAddField }: {
  view: ViewState; onChange: (patch: Partial<ViewState>) => void;
  /** What the rows can be grouped by. Kanban takes only the field ones. */
  groupers: Grouper[];
  /** The current grouping's groups, hidden ones included, for the Visible groups list. */
  groups: GroupDef[];
  columns: { key: string; label: string }[]; hidden: Set<string>; onToggleColumn: (key: string) => void;
  onAddField?: () => void;
}) {
  const tr = useT();
  const navigate = useNavigate();
  const [page, setPage] = useState<"main" | "layout" | "group" | "fields">("main");
  const by = view.layout === "kanban" ? groupers.filter((g) => g.kind === "select" || g.kind === "boolean") : groupers;
  const groupField = by.find((g) => g.id === view.groupBy);
  const Current = layoutIcon(view.layout);
  const head = (title: string) => (
    <button type="button" onClick={() => setPage("main")} className="mb-1 flex h-8 w-full items-center gap-1.5 border-b border-hairline px-2 pb-1 text-[13px] font-medium text-foreground">
      <ChevronLeft className="h-3.5 w-3.5 text-muted-foreground" /> {title}
    </button>
  );
  return (
    <Popover onOpenChange={(o) => { if (!o) setPage("main"); }}>
      <PopoverTrigger asChild>
        <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
          <Settings2 className="h-3.5 w-3.5" /> {tr("records.options.options")}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1.5">
        {page === "main" && (
          <div className="flex flex-col">
            <button type="button" className={rowCls} onClick={() => setPage("layout")}>
              <Current className="h-3.5 w-3.5 text-muted-foreground" /> {tr("records.options.layout")}
              <span className="flex-1" /><span className="text-muted-foreground">{layoutLabel(view.layout, tr)}</span>
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
            <button type="button" className={rowCls} onClick={() => setPage("group")}>
              <Rows3 className="h-3.5 w-3.5 text-muted-foreground" /> {tr("records.options.group")}
              <span className="flex-1" /><span className="truncate text-muted-foreground">{groupField?.label ?? tr("records.options.none")}</span>
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
            <button type="button" className={rowCls} onClick={() => setPage("fields")}>
              <Eye className="h-3.5 w-3.5 text-muted-foreground" /> {tr("records.options.fields")}
              <span className="flex-1" /><span className="text-muted-foreground">{tr("records.options.shown", { count: columns.length - hidden.size })}</span>
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
            <div className="mt-1 border-t border-hairline pt-1">
              {onAddField && <button type="button" onClick={onAddField} className={rowCls}><Plus className="h-3.5 w-3.5" /> {tr("records.options.addField")}</button>}
              <button type="button" onClick={() => navigate("/settings?section=data-model")} className={cn(rowCls, "text-muted-foreground hover:text-foreground")}>
                <Settings2 className="h-3.5 w-3.5" /> {tr("records.options.dataModel")}
              </button>
            </div>
          </div>
        )}
        {page === "layout" && (
          <div className="flex flex-col">
            {head(tr("records.options.layout"))}
            {LAYOUTS.map((l) => (
              <button key={l.id} type="button" className={rowCls}
                onClick={() => {
                  // A board needs a field to group by; a table or list keeps whatever grouping there is.
                  const fieldGroups = groupers.filter((g) => g.kind === "select" || g.kind === "boolean");
                  const groupBy = l.id === "kanban" && !fieldGroups.some((g) => g.id === view.groupBy) ? fieldGroups[0]?.id ?? null
                    : l.id === "list" && !view.groupBy ? fieldGroups[0]?.id ?? null : view.groupBy;
                  onChange({ layout: l.id, groupBy, ...(groupBy !== view.groupBy ? { hiddenGroups: [] } : {}) }); setPage("main");
                }}>
                <l.icon className="h-3.5 w-3.5 text-muted-foreground" /> {tr(l.label)}
                <span className="flex-1" />{view.layout === l.id && <span aria-hidden>✓</span>}
              </button>
            ))}
          </div>
        )}
        {page === "group" && (
          <div className="flex flex-col">
            {head(tr("records.options.group"))}
            <label className={cn(rowCls, "cursor-default hover:bg-transparent")}>
              <Rows3 className="h-3.5 w-3.5 text-muted-foreground" /> {tr("records.options.groupBy")}
              <span className="flex-1" />
              <select value={view.groupBy ?? ""} onChange={(e) => onChange({ groupBy: e.target.value || null, hiddenGroups: [] })}
                className="max-w-[120px] rounded-md bg-transparent text-right text-[12.5px] text-muted-foreground outline-none">
                <option value="">{tr("records.options.none")}</option>
                {by.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
              </select>
            </label>
            {by.length === 0 && <p className="px-2 py-1.5 text-[12px] text-muted-foreground">{tr("records.options.addSelectToGroup")}</p>}
            {groupField && (
              <>
                <label className={cn(rowCls, "cursor-pointer")}>
                  <EyeOff className="h-3.5 w-3.5 text-muted-foreground" /> {tr("records.options.hideEmptyGroups")}
                  <span className="flex-1" />
                  <input type="checkbox" checked={view.hideEmpty} onChange={(e) => onChange({ hideEmpty: e.target.checked })} className="h-3.5 w-3.5 accent-foreground" />
                </label>
                <div className="mt-1 border-t border-hairline px-2 pb-1 pt-2 text-[11.5px] text-muted-foreground/80">{tr("records.options.visibleGroups")}</div>
                <div className="max-h-60 overflow-y-auto">
                {groups.map((g) => {
                  const shown = !view.hiddenGroups.includes(g.key);
                  return (
                    <label key={g.key} className={cn(rowCls, "cursor-pointer")}>
                      <input type="checkbox" checked={shown} className="h-3.5 w-3.5 accent-foreground"
                        onChange={() => onChange({ hiddenGroups: shown ? [...view.hiddenGroups, g.key] : view.hiddenGroups.filter((x) => x !== g.key) })} />
                      <GroupLabel group={g} />
                    </label>
                  );
                })}
                </div>
              </>
            )}
          </div>
        )}
        {page === "fields" && (
          <div className="flex flex-col">
            {head(tr("records.options.fields"))}
            <div className="max-h-72 overflow-y-auto">
              {columns.map((c) => (
                <label key={c.key} className={cn(rowCls, "cursor-pointer")}>
                  <input type="checkbox" checked={!hidden.has(c.key)} onChange={() => onToggleColumn(c.key)} className="h-3.5 w-3.5 accent-foreground" />
                  <span className="truncate">{c.label}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export interface CardRow { id: string; name: string; archived?: boolean; values: Record<string, unknown> }
/** `count` is how many records the group holds on the server when only some are loaded (GET-1247). */
export type GroupOf<T> = GroupDef & { rows: T[]; count?: number };

/** A card's few values: the shown fields that have one. */
function Values({ row, fields }: { row: CardRow; fields: FieldDef[] }) {
  const vals = fields.map((f) => [f, displayValue(f, row.values[f.key])] as const).filter(([, v]) => v);
  if (!vals.length) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-0.5">
      {vals.slice(0, 4).map(([f, v]) => (
        <div key={f.key} className="flex min-w-0 items-center gap-2 text-[12px]">
          <span className="w-20 shrink-0 truncate text-muted-foreground">{f.label}</span>
          <span className="min-w-0 truncate text-foreground/85">{["select", "multi_select"].includes(valueTypeOf(f)) ? <OptionTags field={f} value={row.values[f.key]} /> : v}</span>
        </div>
      ))}
    </div>
  );
}

/** Kanban: one column per group, cards dragged between them. */
export function KanbanBoard<T extends CardRow>({ groups, fields, onOpen, onMove, renderNew }: {
  groups: GroupOf<T>[];
  /** The fields a card shows, besides its name. */
  fields: FieldDef[];
  onOpen: (row: T) => void;
  onMove: (row: T, groupKey: string) => Promise<void>;
  renderNew?: (groupKey: string) => ReactNode;
}) {
  const [over, setOver] = useState<string | null>(null);
  const all = groups.flatMap((g) => g.rows);
  return (
    <div className="flex h-full min-h-0 gap-3 overflow-x-auto p-4">
      {groups.map((g) => (
        <div key={g.key}
          onDragOver={(e) => { e.preventDefault(); setOver(g.key); }}
          onDragLeave={() => setOver((o) => (o === g.key ? null : o))}
          onDrop={async (e) => {
            e.preventDefault(); setOver(null);
            const row = all.find((r) => r.id === e.dataTransfer.getData("text/record"));
            if (row && !g.rows.some((r) => r.id === row.id)) await onMove(row, g.key).catch(() => {});
          }}
          className={cn("flex w-[272px] shrink-0 flex-col rounded-xl transition-colors", over === g.key ? "bg-hover/80" : "bg-hover/35")}>
          <div className="flex h-10 items-center gap-2 px-3">
            <GroupLabel group={g} />
            <span className="text-[12px] tabular-nums text-muted-foreground">{(g.count ?? g.rows.length).toLocaleString(appLocale())}</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
            {g.rows.map((r) => (
              <button key={r.id} type="button" draggable
                onDragStart={(e) => { e.dataTransfer.setData("text/record", r.id); e.dataTransfer.effectAllowed = "move"; }}
                onClick={() => onOpen(r)}
                className="cursor-grab rounded-lg border border-border bg-card px-3 py-2.5 text-left shadow-[0_1px_2px_rgba(20,20,18,0.05)] transition-colors hover:border-foreground/25 active:cursor-grabbing">
                <div className={cn("truncate text-[13px] font-medium text-foreground", r.archived && "text-muted-foreground line-through")}>{r.name || t("records.options.untitled")}</div>
                <Values row={r} fields={fields} />
              </button>
            ))}
            {renderNew?.(g.key)}
          </div>
        </div>
      ))}
    </div>
  );
}

/** List: compact rows under a heading per group, each group folding. Without a grouping, one list. */
export function GroupedList<T extends CardRow>({ groups, rows, fields, onOpen, folded = [], onFold }: {
  groups: GroupOf<T>[] | null; rows: T[]; fields: FieldDef[]; onOpen: (row: T) => void;
  folded?: string[]; onFold?: (folded: string[]) => void;
}) {
  const line = (r: T) => (
    <button key={r.id} type="button" onClick={() => onOpen(r)}
      className="flex h-10 w-full items-center gap-4 border-b border-hairline px-5 text-left text-[13px] transition-colors last:border-b-0 hover:bg-hover/60">
      <span className={cn("w-56 shrink-0 truncate font-medium text-foreground", r.archived && "text-muted-foreground line-through")}>{r.name || t("records.options.untitled")}</span>
      {fields.slice(0, 4).map((f) => (
        <span key={f.key} className="min-w-0 flex-1 truncate text-foreground/80">{["select", "multi_select"].includes(valueTypeOf(f)) && r.values[f.key] != null
          ? <OptionTags field={f} value={r.values[f.key]} />
          : displayValue(f, r.values[f.key]) || <span className="text-muted-foreground/50">—</span>}</span>
      ))}
    </button>
  );
  if (!groups) return <div className="flex flex-col">{rows.map(line)}</div>;
  return (
    <div className="flex flex-col">
      {groups.map((g) => {
        const isFolded = folded.includes(g.key);
        return (
          <section key={g.key}>
            <button type="button" aria-expanded={!isFolded} onClick={() => onFold?.(toggleFold(folded, g.key))}
              className="flex h-10 w-full items-center gap-2 border-b border-hairline bg-hover/30 px-4 text-left">
              <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", isFolded && "-rotate-90")} />
              <GroupLabel group={g} />
              <span className="text-[12px] tabular-nums text-muted-foreground">{(g.count ?? g.rows.length).toLocaleString(appLocale())}</span>
            </button>
            {!isFolded && g.rows.map(line)}
          </section>
        );
      })}
    </div>
  );
}
