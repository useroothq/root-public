// A saved view's config (GET-1167), pure so it is tested with node --test. The grouping (GET-1236)
// is part of it: groupBy holds a field's key, a relationship ("out:<link>" / "in:<link>") or "@owner".
import type { RecordFilter, RecordSort } from "./fieldsModel.ts";

export type Layout = "table" | "list" | "kanban";
export interface ViewConfig {
  layout: Layout; groupBy: string | null; hiddenGroups: string[]; hideEmpty: boolean;
  filters: RecordFilter[]; sorts: RecordSort[]; hidden: string[];
}
export const BLANK_VIEW: ViewConfig = { layout: "table", groupBy: null, hiddenGroups: [], hideEmpty: false, filters: [], sorts: [], hidden: [] };

/** A view's config with every key, in one order, so two can be compared. */
export function fullConfig(c: Partial<ViewConfig> | null | undefined): ViewConfig {
  const v = { ...BLANK_VIEW, ...(c ?? {}) };
  return {
    layout: v.layout, groupBy: v.groupBy ?? null, hiddenGroups: [...(v.hiddenGroups ?? [])].sort(), hideEmpty: !!v.hideEmpty,
    filters: v.filters ?? [], sorts: v.sorts ?? [], hidden: [...(v.hidden ?? [])].sort(),
  };
}
export const sameConfig = (a: Partial<ViewConfig> | null | undefined, b: Partial<ViewConfig> | null | undefined) =>
  JSON.stringify(fullConfig(a)) === JSON.stringify(fullConfig(b));
