// Grouping a records page (GET-1115, GET-1236): by a Select or Yes/No field, by a relationship (the
// record each row links to), or by owner. Table, List and Kanban share it. Pure, so it is tested with
// node --test (tests/recordGroups.test.ts).

import { isEmpty, valueTypeOf, type FieldDef } from "./fieldsModel.ts";
import { optionColor, type TagColor } from "./fieldTags.ts";
import { t } from "../i18n/i18n.ts";

export const NO_VALUE = "__none__";
/** The grouping key for owner, kept apart from any field's key. */
export const OWNER_GROUP = "@owner";

export interface GroupDef {
  key: string;
  label: string;
  /** A tag's colour; null draws the label plain (a linked record, a person). */
  color: TagColor | null;
  /** The "No value" group. */
  none?: boolean;
}
export interface Grouper {
  /** What the view config stores as groupBy. */
  id: string;
  label: string;
  kind: "select" | "boolean" | "link" | "owner";
  /** The groups known before any row is read, in their order (a Select's options). */
  known: GroupDef[];
  /** Which group a value falls in. */
  of: (v: unknown) => { key: string; label: string };
}

const none = (): GroupDef => ({ key: NO_VALUE, label: t("records.options.noValue"), color: null, none: true });

/** Whether a field can group the rows: one value from a fixed list. */
export const canGroupBy = (f: FieldDef) =>
  !f.archived_at && ["select", "multi_select", "boolean"].includes(valueTypeOf(f));

/** A Select, Multi-select or Yes/No field's groups. A multi-select row goes in its first value's group. */
export function fieldGrouper(field: FieldDef): Grouper {
  const bool = valueTypeOf(field) === "boolean";
  if (bool) {
    return {
      id: field.key, label: field.label, kind: "boolean",
      // The keys stay "Yes" / "No" (a dropped card takes the value from them); only the label is translated.
      known: [
        { key: "Yes", label: t("records.options.yes"), color: "green" },
        { key: "No", label: t("records.options.no"), color: "gray" },
      ],
      of: (v) => (isEmpty(v) ? { key: NO_VALUE, label: "" } : v === true || v === "true" ? { key: "Yes", label: "" } : { key: "No", label: "" }),
    };
  }
  const options = field.config?.options?.length ? field.config.options : field.options ?? [];
  return {
    id: field.key, label: field.label, kind: "select",
    known: options.map((o) => ({ key: o, label: o, color: optionColor(field, o) })),
    of: (v) => {
      if (isEmpty(v)) return { key: NO_VALUE, label: "" };
      const first = String(Array.isArray(v) ? v[0] : v);
      return { key: first, label: first };
    },
  };
}

/** A relationship's groups: one per linked record (the first, when there are several), by its name. */
export function linkGrouper(id: string, label: string): Grouper {
  return {
    id, label, kind: "link", known: [],
    of: (v) => {
      const first = Array.isArray(v) ? (v[0] as { id?: string; name?: string } | undefined) : null;
      return first?.id ? { key: first.id, label: first.name || t("records.options.untitled") } : { key: NO_VALUE, label: "" };
    },
  };
}

/** Owner: one group per person who owns rows. The value is { id, name } or empty. */
export function ownerGrouper(label: string): Grouper {
  return {
    id: OWNER_GROUP, label, kind: "owner", known: [],
    of: (v) => {
      const o = v as { id?: string | null; name?: string | null } | null | undefined;
      return o?.id ? { key: o.id, label: o.name || o.id } : { key: NO_VALUE, label: "" };
    },
  };
}

export interface GroupOptions { hiddenGroups?: string[]; hideEmpty?: boolean }
export type RowGroupOf<T> = GroupDef & { rows: T[] };

/**
 * The rows under their groups: known groups in their order, then groups only the rows name (by
 * label), then "No value" last. Hidden groups out; empty ones out when asked. Row order is kept.
 */
export function groupRows<T>(rows: T[], g: Grouper, valueOf: (row: T) => unknown, opts: GroupOptions = {}): RowGroupOf<T>[] {
  const by = new Map<string, T[]>();
  const labels = new Map<string, string>();
  for (const r of rows) {
    const { key, label } = g.of(valueOf(r));
    const list = by.get(key);
    if (list) list.push(r); else by.set(key, [r]);
    if (!labels.has(key) && label) labels.set(key, label);
  }
  const known = new Set(g.known.map((x) => x.key));
  const extra: GroupDef[] = [...by.keys()]
    .filter((k) => k !== NO_VALUE && !known.has(k))
    .map((k) => ({ key: k, label: labels.get(k) ?? k, color: g.kind === "select" ? "gray" as const : null }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
  const hidden = new Set(opts.hiddenGroups ?? []);
  return [...g.known, ...extra, none()]
    .filter((x) => !hidden.has(x.key))
    .map((x) => ({ ...x, rows: by.get(x.key) ?? [] }))
    // Groups only rows name are there because rows are; "No value" shows only when asked or filled.
    .filter((x) => x.rows.length > 0 || (!opts.hideEmpty && (known.has(x.key) || (x.none && g.known.length > 0))));
}

/** The value a row takes when dropped in a group (Kanban), for a field grouping. */
export function valueOfGroup(g: Pick<Grouper, "kind">, key: string): unknown {
  if (key === NO_VALUE) return null;
  if (g.kind === "boolean") return key === "Yes";
  return key;
}

/** Fold or unfold one group. */
export function toggleFold(folded: string[], key: string): string[] {
  return folded.includes(key) ? folded.filter((k) => k !== key) : [...folded, key];
}
