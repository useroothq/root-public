// Filter, the way Twenty does it (GET-1113): search the fields (the ones on screen first, then the
// hidden ones), pick one, pick a condition, type or tick a value. Each filter shows as a chip under
// the toolbar; click it to change it, × to drop it. Every filter applies at once.
import { toolbarButtonCls } from "@/components/ui/button";
import { useMemo, useState } from "react";
import { ArrowLeft, Check, ListFilter, Search, X, type LucideIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { opsFor, type FieldType, type FilterOp, type RecordFilter } from "@/lib/fieldsModel";
import { cn } from "@/lib/utils";
import { OptionTag } from "@/components/table/Tag";
import { appLocale } from "@/i18n/languages";
import { useT, type TFn } from "@/i18n";
import { countResults, type ActionResult } from "@/lib/selectionActions";

export interface FilterField {
  key: string;
  label: string;
  type: FieldType;
  icon?: LucideIcon;
  options?: string[];
  /** The options' colours (GET-1236): the field's config, so each choice reads as its tag. */
  config?: { option_colors?: Record<string, string> };
  hidden?: boolean;
}

/** The filters on one table, kept for the session. */
export function useRecordFilters(tableId: string) {
  const storageKey = `root.table.${tableId}.filters`;
  const [filters, setFiltersState] = useState<RecordFilter[]>(() => {
    try { return JSON.parse(sessionStorage.getItem(storageKey) ?? "[]"); } catch { return []; }
  });
  const setFilters = (next: RecordFilter[]) => {
    setFiltersState(next);
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* storage off */ }
  };
  return [filters, setFilters] as const;
}

/** A filter chip's words, in the reader's language (lib/fieldsModel's filterLabel, translated). */
function chipLabel(t: TFn, label: string, f: RecordFilter): string {
  if (f.op === "empty") return t("records.filter.chipEmpty", { label });
  if (f.op === "not_empty") return t("records.filter.chipNotEmpty", { label });
  const v = Array.isArray(f.value) ? f.value.join(", ") : f.value ?? "";
  switch (f.op) {
    case "contains": case "is": return `${label}: ${v}`;
    case "gt": return `${label} > ${v}`;
    case "lt": return `${label} < ${v}`;
    default: return t("records.filter.chipOp", { label, op: t(`records.filter.ops.${f.op}`), value: v });
  }
}

const row = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover";
const section = "px-2 pb-1 pt-2 text-[11.5px] text-muted-foreground/70";

/** The Filter button and its field picker. */
export function FilterButton({ fields, filters, onChange }: {
  fields: FilterField[]; filters: RecordFilter[]; onChange: (f: RecordFilter[]) => void;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return fields.filter((f) => !t || f.label.toLowerCase().includes(t));
  }, [fields, q]);

  const pick = (f: FilterField) => {
    const next = [...filters, { key: f.key, type: f.type, op: opsFor(f.type)[0] } as RecordFilter];
    onChange(next);
    setEditing(next.length - 1);
  };
  const close = (o: boolean) => { setOpen(o); if (!o) { setEditing(null); setQ(""); } };

  return (
    <Popover open={open} onOpenChange={close}>
      <PopoverTrigger asChild>
        <button type="button" className={cn(toolbarButtonCls, filters.length > 0 && "border-link/40 bg-link/[0.06] text-link hover:text-link")}>
          <ListFilter className="h-3.5 w-3.5" /> {tr("records.filter.filter")}
          {filters.length > 0 && <span className="tabular-nums text-muted-foreground">{filters.length}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1.5">
        {editing !== null && filters[editing] ? (
          <FilterEditor
            field={fields.find((f) => f.key === filters[editing].key)}
            filter={filters[editing]}
            onBack={() => setEditing(null)}
            onChange={(f) => onChange(filters.map((x, i) => (i === editing ? f : x)))}
            onRemove={() => { onChange(filters.filter((_, i) => i !== editing)); setEditing(null); }}
          />
        ) : (
          <>
            <label className="flex h-8 items-center gap-2 border-b border-hairline px-2 pb-1.5">
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("records.filter.searchFields")}
                className="h-full w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/60" />
            </label>
            <div className="max-h-80 overflow-y-auto">
              {[false, true].map((hidden) => {
                const list = shown.filter((f) => !!f.hidden === hidden);
                if (!list.length) return null;
                return (
                  <div key={String(hidden)}>
                    <div className={section}>{hidden ? tr("records.filter.hiddenFields") : tr("records.filter.visibleFields")}</div>
                    {list.map((f) => {
                      const Icon = f.icon;
                      return (
                        <button key={f.key} type="button" onClick={() => pick(f)} className={row}>
                          {Icon ? <Icon className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.75} /> : <span className="w-3.5" />}
                          <span className="truncate">{f.label}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
              {!shown.length && <div className="px-2 py-3 text-[12.5px] text-muted-foreground">{tr("records.filter.noFieldMatches")}</div>}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function FilterEditor({ field, filter, onBack, onChange, onRemove }: {
  field?: FilterField; filter: RecordFilter; onBack: () => void; onChange: (f: RecordFilter) => void; onRemove: () => void;
}) {
  const t = useT();
  const ops = opsFor(filter.type);
  const needs = filter.op !== "empty" && filter.op !== "not_empty";
  const choice = !!field?.options?.length && (filter.op === "is" || filter.op === "is_not");
  const picked = Array.isArray(filter.value) ? filter.value : filter.value ? [filter.value] : [];
  return (
    <div>
      <div className="flex h-8 items-center gap-1.5 border-b border-hairline px-1 pb-1.5">
        <button type="button" onClick={onBack} aria-label={t("records.filter.backToFields")} className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground">
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <span className="flex-1 truncate text-[13px] font-medium">{field?.label ?? filter.key}</span>
        <button type="button" onClick={onRemove} className="h-6 rounded-md px-1.5 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground">{t("records.filter.remove")}</button>
      </div>
      <div className="flex flex-wrap gap-1 px-1 py-2">
        {ops.map((op) => (
          <button key={op} type="button" onClick={() => onChange({ ...filter, op: op as FilterOp, value: op === "empty" || op === "not_empty" ? undefined : filter.value })}
            className={cn("h-6 rounded-md border px-1.5 text-[11.5px] transition-colors",
              filter.op === op ? "border-foreground/40 bg-hover text-foreground" : "border-border text-muted-foreground hover:bg-hover")}>
            {t(`records.filter.ops.${op as FilterOp}`)}
          </button>
        ))}
      </div>
      {needs && (choice ? (
        <div className="max-h-56 overflow-y-auto">
          {field!.options!.map((o) => {
            const on = picked.includes(o);
            return (
              <button key={o} type="button" className={row}
                onClick={() => onChange({ ...filter, value: on ? picked.filter((p) => p !== o) : [...picked, o] })}>
                <span className={cn("flex h-3.5 w-3.5 items-center justify-center rounded border border-border", on && "border-foreground bg-foreground text-background")}>
                  {on && <Check className="h-2.5 w-2.5" />}
                </span>
                <OptionTag field={field} option={o} />
              </button>
            );
          })}
        </div>
      ) : (
        <input autoFocus type={filter.type === "date" ? "date" : "text"}
          inputMode={filter.type === "number" || filter.type === "currency" ? "decimal" : undefined}
          value={Array.isArray(filter.value) ? filter.value.join(", ") : filter.value ?? ""}
          onChange={(e) => onChange({ ...filter, value: e.target.value })}
          placeholder={t("records.filter.value")}
          className="mx-1 mb-1 h-8 w-[calc(100%-0.5rem)] rounded-lg border border-border bg-card px-2.5 text-[13px] outline-none focus-visible:border-foreground/30" />
      ))}
    </div>
  );
}

/** The live filters as chips. */
export function FilterChips({ fields, filters, onChange }: {
  fields: FilterField[]; filters: RecordFilter[]; onChange: (f: RecordFilter[]) => void;
}) {
  const t = useT();
  if (!filters.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2 pt-1">
      {filters.map((f, i) => {
        const field = fields.find((x) => x.key === f.key);
        return (
          <span key={`${f.key}-${i}`} className="inline-flex h-6 items-center gap-1 rounded-md bg-blue-500/10 pl-2 pr-1 text-[12px] text-blue-700 dark:text-blue-300">
            {chipLabel(t, field?.label ?? f.key, f)}
            <button type="button" aria-label={t("records.filter.removeFilter")} onClick={() => onChange(filters.filter((_, j) => j !== i))}
              className="inline-flex h-4 w-4 items-center justify-center rounded hover:bg-blue-500/15"><X className="h-3 w-3" /></button>
          </span>
        );
      })}
      <button type="button" onClick={() => onChange([])} className="h-6 rounded-md px-1.5 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground">{t("records.filter.clear")}</button>
    </div>
  );
}

/** One action on a selection: live, or greyed out with a short reason. */
export interface SelectionAction { onRun: () => void | Promise<void>; disabledReason?: string | null }

/**
 * How many rows are ticked, and what can be done with them (GET-1233): Take back and Delete in
 * Company Brain. Delete asks first. A list with no bulk action passes neither and shows the count.
 */
export function SelectedBar({ count, onClear, takeBack, onDelete, busy = false }: {
  count: number; onClear: () => void; takeBack?: SelectionAction; onDelete?: SelectionAction; busy?: boolean;
}) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const act = (a: SelectionAction, label: string, danger = false, onClick?: () => void) => (
    <button type="button" disabled={busy || !!a.disabledReason} title={a.disabledReason ?? undefined}
      onClick={onClick ?? (() => void a.onRun())}
      className={cn("h-6 rounded-md px-1.5 text-[12.5px] transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-50",
        danger ? "text-risk hover:bg-risk/10" : "text-foreground hover:bg-hover")}>
      {label}{a.disabledReason ? <span className="ml-1 text-muted-foreground">· {a.disabledReason}</span> : null}
    </button>
  );
  return (
    <div className="flex h-9 items-center gap-3 border-b border-hairline px-5 text-[12.5px]">
      <span className="tabular-nums text-foreground">{t("records.filter.selected", { n: count.toLocaleString(appLocale()) })}</span>
      {takeBack && act(takeBack, t("records.selection.takeBack"))}
      {onDelete && act(onDelete, t("records.selection.delete"), true, () => setConfirming(true))}
      <button type="button" onClick={onClear} className="text-muted-foreground hover:text-foreground">{t("records.filter.clear")}</button>
      {onDelete && (
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("records.selection.confirmTitle", { count })}</AlertDialogTitle>
              <AlertDialogDescription>{t("records.selection.confirmBody")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction className="bg-risk text-white hover:bg-risk/90" onClick={() => { setConfirming(false); void onDelete.onRun(); }}>
                {t("records.selection.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

/** "2 taken back · 1 isn't yours": what a selection's action did, from the server's per-id answer. */
export function selectionOutcome(t: TFn, verb: "takenBack" | "deleted", results: ActionResult[] = []): string {
  const { done, notYours, missing } = countResults(results);
  return [
    t(`records.selection.${verb}`, { count: done }),
    notYours ? t("records.selection.notYours", { count: notYours }) : null,
    missing ? t("records.selection.missing", { count: missing }) : null,
  ].filter(Boolean).join(" · ");
}
