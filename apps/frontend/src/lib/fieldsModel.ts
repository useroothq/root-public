// Custom data model 1 (GET-1113): the pure half of the tables' fields. The footer's counts, how a
// value reads in a cell, what an editor starts from, and which columns a person hid. No React here,
// so it is tested with node --test (tests/fieldsModel.test.ts).

import { appLocale } from "../i18n/languages.ts";
import { t } from "../i18n/i18n.ts";
import type { TKey } from "../i18n/keys.ts";
import { currencyOf, formatCurrency } from "./fieldTags.ts";

/** A label map read in the current language (GET-1216): each value is looked up when it is read,
 *  so a module-level map still follows a language change. */
function labels<K extends string>(keys: Record<K, TKey>): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const k of Object.keys(keys) as K[]) Object.defineProperty(out, k, { get: () => t(keys[k]), enumerable: true });
  return out;
}
export type FieldType = "text" | "number" | "currency" | "date" | "boolean" | "select" | "multi_select" | "url" | "email" | "phone" | "lookup" | "rollup";
/** The kinds a value can be stored as; a lookup or rollup reads as one of these. */
export type ValueType = Exclude<FieldType, "lookup" | "rollup">;
export type RollupFn = "count" | "sum" | "avg" | "min" | "max" | "latest" | "earliest";
/** What a lookup or rollup reads through (GET-1113, GET-1114). */
export interface ComputedConfig {
  link: string; dir: "out" | "in"; to: string; many: boolean;
  field: string | null; fn: RollupFn | null; result_type: ValueType; property: string | null; options?: string[];
  /** A rollup's "Only where" (GET-1234): only linked records whose select `field` is one of `in`. */
  where?: { field: string; property?: string; in: string[] } | null;
  /** A select's option colours and a currency field's ISO code (GET-1236); a lookup or rollup carries
   *  the ones of the field it reads. */
  option_colors?: Record<string, string>; currency?: string;
}

/** The fields a rollup's "Only where" can test: the linked object's selects that have options. */
export function whereCandidates(fields: Pick<FieldDef, "key" | "label" | "type" | "options" | "archived_at">[] = []) {
  return fields.filter((f) => (f.type === "select" || f.type === "multi_select") && !f.archived_at && (f.options?.length ?? 0) > 0);
}

/** The PATCH body for a rollup's "Only where": null clears it; a field with no values picked is not sent. */
export function whereBody(field: string, values: string[]): { where: { field: string; in: string[] } | null } | null {
  if (!field) return { where: null };
  return values.length ? { where: { field, in: values } } : null;
}
export type FilledBy = "person" | "ai" | "crm";
export type EditPolicy = "editable" | "ai_only" | "read_only";
export type FieldObject = "company" | "person" | "deal";

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
  description?: string;
  filled_by?: FilledBy;
  edit_policy?: EditPolicy;
  /** The body key of the record's PATCH route, for a standard field a person may change. */
  patch?: string;
  standard?: boolean;
  config?: ComputedConfig;
  created_by?: string | null;
  created_at?: string | null;
  archived_at?: string | null;
}

export const TYPE_LABEL: Record<FieldType, string> = labels({
  text: "dataModel.fieldType.text", number: "dataModel.fieldType.number", currency: "dataModel.fieldType.currency",
  date: "dataModel.fieldType.date", boolean: "dataModel.fieldType.boolean", select: "dataModel.fieldType.select",
  multi_select: "dataModel.fieldType.multi_select", url: "dataModel.fieldType.url", email: "dataModel.fieldType.email",
  phone: "dataModel.fieldType.phone", lookup: "dataModel.fieldType.lookup", rollup: "dataModel.fieldType.rollup",
});
export const ROLLUP_LABEL: Record<RollupFn, string> = labels({
  count: "dataModel.rollup.count", sum: "dataModel.rollup.sum", avg: "dataModel.rollup.avg", min: "dataModel.rollup.min",
  max: "dataModel.rollup.max", latest: "dataModel.rollup.latest", earliest: "dataModel.rollup.earliest",
});
export const isComputed = (f: Pick<FieldDef, "type">) => f.type === "lookup" || f.type === "rollup";
/** The type a field's value reads as: a lookup's or rollup's result, else its own. */
export function valueTypeOf(f: Pick<FieldDef, "type" | "config">): ValueType {
  return isComputed(f) ? (f.config?.result_type ?? "text") : (f.type as ValueType);
}
export const FILLED_BY_LABEL: Record<FilledBy, string> = labels({
  person: "dataModel.filledBy.person", ai: "dataModel.filledBy.ai", crm: "dataModel.filledBy.crm",
});
export const EDIT_POLICY_LABEL: Record<EditPolicy, string> = labels({
  editable: "dataModel.editPolicy.editable", ai_only: "dataModel.editPolicy.ai_only", read_only: "dataModel.editPolicy.read_only",
});

export function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

export type AggregateKey =
  | "none" | "count" | "empty" | "not_empty" | "percent_empty" | "percent_not_empty" | "unique"
  | "sum" | "avg" | "min" | "max";

/** The footer's choices, in menu order. `short` labels the result ("Empty 12"). */
const agg = (key: AggregateKey, label: TKey, short: TKey | null, numeric?: boolean) => ({
  key, ...(numeric ? { numeric } : {}),
  get label() { return t(label); },
  get short() { return short ? t(short) : ""; },
});
export const AGGREGATES: { key: AggregateKey; label: string; short: string; numeric?: boolean }[] = [
  agg("none", "dataModel.aggregate.none", null),
  agg("count", "dataModel.aggregate.countAll", "dataModel.aggregate.shortCount"),
  agg("empty", "dataModel.aggregate.countEmpty", "dataModel.aggregate.shortEmpty"),
  agg("not_empty", "dataModel.aggregate.countNotEmpty", "dataModel.aggregate.shortNotEmpty"),
  agg("unique", "dataModel.aggregate.countUnique", "dataModel.aggregate.shortUnique"),
  agg("percent_empty", "dataModel.aggregate.percentEmpty", "dataModel.aggregate.shortEmpty"),
  agg("percent_not_empty", "dataModel.aggregate.percentNotEmpty", "dataModel.aggregate.shortNotEmpty"),
  agg("sum", "dataModel.aggregate.sum", "dataModel.aggregate.shortSum", true),
  agg("avg", "dataModel.aggregate.average", "dataModel.aggregate.shortAvg", true),
  agg("min", "dataModel.aggregate.min", "dataModel.aggregate.shortMin", true),
  agg("max", "dataModel.aggregate.max", "dataModel.aggregate.shortMax", true),
];

// Built per locale on first use, so a language change reformats (GET-1216).
const fmtCache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
const nf = { format: (n: number) => {
  const loc = appLocale("en-US") ?? "en-US";
  let f = fmtCache.get(`n:${loc}`) as Intl.NumberFormat | undefined;
  if (!f) { f = new Intl.NumberFormat(loc, { maximumFractionDigits: 2 }); fmtCache.set(`n:${loc}`, f); }
  return f.format(n);
} };
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
const keyOf = (v: unknown) => (Array.isArray(v) ? JSON.stringify([...v].map(String).sort()) : String(v).trim().toLowerCase());

/** One column's footer number over the rows on screen. */
export function aggregate(kind: AggregateKey, values: unknown[]): string {
  const filled = values.filter((v) => !isEmpty(v));
  switch (kind) {
    case "none": return "";
    case "count": return nf.format(values.length);
    case "empty": return nf.format(values.length - filled.length);
    case "not_empty": return nf.format(filled.length);
    case "percent_empty": return pct(values.length - filled.length, values.length);
    case "percent_not_empty": return pct(filled.length, values.length);
    case "unique": return nf.format(new Set(filled.map(keyOf)).size);
    default: {
      const nums = filled.map((v) => (typeof v === "number" ? v : Number(v))).filter((n) => Number.isFinite(n));
      if (!nums.length) return "—";
      const sum = nums.reduce((a, b) => a + b, 0);
      const n = kind === "sum" ? sum : kind === "avg" ? sum / nums.length : kind === "min" ? Math.min(...nums) : Math.max(...nums);
      return nf.format(n);
    }
  }
}

const dateFmt = { format: (d: Date) => {
  const loc = appLocale("en-US") ?? "en-US";
  let f = fmtCache.get(`d:${loc}`) as Intl.DateTimeFormat | undefined;
  if (!f) { f = new Intl.DateTimeFormat(loc, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }); fmtCache.set(`d:${loc}`, f); }
  return f.format(d);
} };

/** How a value reads in a cell. */
export function displayValue(field: Pick<FieldDef, "type"> & { config?: ComputedConfig }, v: unknown): string {
  if (isEmpty(v)) return "";
  if (isComputed(field)) {
    const inner = { type: valueTypeOf(field), config: field.config };
    return Array.isArray(v) && inner.type !== "multi_select" ? v.map((x) => displayValue(inner, x)).join(", ") : displayValue(inner, v);
  }
  switch (field.type) {
    case "boolean": return v === true || v === "true" ? t("common.yes") : t("common.no");
    case "number": return typeof v === "number" ? nf.format(v) : String(v);
    case "currency": return typeof v === "number" ? formatCurrency(v, currencyOf(field), appLocale("en-US") ?? "en-US") : String(v);
    case "multi_select": return Array.isArray(v) ? v.join(", ") : String(v);
    case "url": return String(v).replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
    case "phone": return formatPhone(String(v));
    case "date": {
      const t = Date.parse(String(v));
      return Number.isNaN(t) ? String(v) : dateFmt.format(new Date(t));
    }
    default: return String(v);
  }
}

// ---- Email and Phone (GET-1217) ----

// Country codes one or two digits long (ITU E.164); every other code has three.
const CC_SHORT = new Set(["1", "7", "20", "27", "30", "31", "32", "33", "34", "36", "39", "40", "41", "43", "44", "45", "46", "47", "48", "49",
  "51", "52", "53", "54", "55", "56", "57", "58", "60", "61", "62", "63", "64", "65", "66", "81", "82", "84", "86", "90", "91", "92", "93", "94", "95", "98"]);

/** Digits in groups of three, the last one or two groups of four: 415 555 0123, 1234 5678. */
function groupDigits(d: string): string {
  if (d.length <= 4) return d;
  if (d.length === 5) return `${d.slice(0, 2)} ${d.slice(2)}`;
  const tail = d.length % 3 === 1 ? [4] : d.length % 3 === 2 ? [4, 4] : [];
  const headLen = d.length - tail.reduce((a, b) => a + b, 0);
  const out: string[] = [...(d.slice(0, headLen).match(/\d{3}/g) ?? [])];
  let at = headLen;
  for (const n of tail) { out.push(d.slice(at, at + n)); at += n; }
  return out.join(" ");
}

/** A stored phone number in the one way it reads everywhere: +1 415 555 0123, 030 1234 5678. Anything
 *  that isn't a stored number (an older value) reads as written. */
export function formatPhone(raw: string): string {
  const m = String(raw).trim().match(/^(\+?)(\d{7,15})(?:;ext=(\d{1,6}))?$/);
  if (!m) return String(raw);
  const [, plus, digits, ext] = m;
  let out: string;
  if (plus) {
    const cc = CC_SHORT.has(digits.slice(0, 1)) ? digits.slice(0, 1) : CC_SHORT.has(digits.slice(0, 2)) ? digits.slice(0, 2) : digits.slice(0, 3);
    out = `+${cc} ${groupDigits(digits.slice(cc.length))}`;
  } else out = groupDigits(digits);
  return ext ? `${out} ext. ${ext}` : out;
}

/** Where clicking a value goes: a mail draft for an email, a call for a phone number. Null otherwise. */
export function hrefOf(field: Pick<FieldDef, "type"> & { config?: ComputedConfig }, v: unknown): string | null {
  if (isEmpty(v) || Array.isArray(v)) return null;
  const s = String(v).trim();
  switch (valueTypeOf(field)) {
    case "email": return `mailto:${s}`;
    case "phone": return `tel:${s.replace(/[^\d+;=a-z]/gi, "")}`;
    default: return null;
  }
}

/** What a text editor starts from. */
export function draftOf(field: Pick<FieldDef, "type">, v: unknown): string {
  if (isEmpty(v)) return "";
  if (field.type === "date") return String(v).slice(0, 10);
  if (field.type === "phone") return formatPhone(String(v));
  if (Array.isArray(v)) return v.join(", ");
  return String(v);
}

export function parseHidden(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const v = JSON.parse(raw);
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch { return new Set(); }
}

export function toggleHidden(hidden: Set<string>, key: string): Set<string> {
  const next = new Set(hidden);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}

// ---- Filters (GET-1113): pick a field, a condition, a value; every filter applies at once ----

export type FilterOp =
  | "contains" | "not_contains" | "is" | "is_not" | "empty" | "not_empty" | "gt" | "lt" | "after" | "before";

export interface RecordFilter {
  key: string;
  type: FieldType;
  op: FilterOp;
  value?: string | string[];
}

export const OP_LABEL: Record<FilterOp, string> = labels({
  contains: "dataModel.op.contains", not_contains: "dataModel.op.not_contains", is: "dataModel.op.is", is_not: "dataModel.op.is_not",
  empty: "dataModel.op.empty", not_empty: "dataModel.op.not_empty", gt: "dataModel.op.gt", lt: "dataModel.op.lt",
  after: "dataModel.op.after", before: "dataModel.op.before",
});

export function opsFor(type: FieldType): FilterOp[] {
  switch (type) {
    case "number": case "currency": return ["is", "gt", "lt", "empty", "not_empty"];
    case "select": case "multi_select": case "boolean": return ["is", "is_not", "empty", "not_empty"];
    case "date": return ["after", "before", "empty", "not_empty"];
    default: return ["contains", "not_contains", "is", "empty", "not_empty"];
  }
}

const needsValue = (op: FilterOp) => op !== "empty" && op !== "not_empty";
const hasValue = (v: RecordFilter["value"]) => (Array.isArray(v) ? v.length > 0 : !!v && String(v).trim() !== "");
const asText = (v: unknown) => (Array.isArray(v) ? v.join(" ") : v === null || v === undefined ? "" : String(v)).toLowerCase();
const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : isEmpty(v) ? [] : [String(v)]);
const toNum = (v: unknown) => (typeof v === "number" ? v : Number(String(v ?? "").replace(/[,\s$]/g, "")));

function passes(f: RecordFilter, v: unknown): boolean {
  if (f.op === "empty") return isEmpty(v);
  if (f.op === "not_empty") return !isEmpty(v);
  if (!hasValue(f.value)) return true;
  const want = f.value!;
  switch (f.op) {
    case "contains": return asText(v).includes(String(want).trim().toLowerCase());
    case "not_contains": return !asText(v).includes(String(want).trim().toLowerCase());
    case "is":
    case "is_not": {
      const wanted = (Array.isArray(want) ? want : [want]).map((w) => String(w).toLowerCase());
      const typed = f.type === "number" || f.type === "currency";
      const hit = typed
        ? wanted.some((w) => toNum(v) === toNum(w))
        : asList(v === true ? "Yes" : v === false ? "No" : v).some((x) => wanted.includes(x.toLowerCase()));
      return f.op === "is" ? hit : !hit;
    }
    case "gt": return !isEmpty(v) && toNum(v) > toNum(want);
    case "lt": return !isEmpty(v) && toNum(v) < toNum(want);
    case "after": return !isEmpty(v) && Date.parse(String(v)) > Date.parse(String(want));
    case "before": return !isEmpty(v) && Date.parse(String(v)) < Date.parse(String(want));
    default: return true;
  }
}

export function applyFilters<T>(rows: T[], filters: RecordFilter[], valueOf: (key: string, row: T) => unknown): T[] {
  const live = filters.filter((f) => !needsValue(f.op) || hasValue(f.value));
  if (!live.length) return rows;
  return rows.filter((r) => live.every((f) => passes(f, valueOf(f.key, r))));
}

export function filterLabel(label: string, f: RecordFilter): string {
  if (f.op === "empty") return t("dataModel.filterEmpty", { label });
  if (f.op === "not_empty") return t("dataModel.filterNotEmpty", { label });
  const v = Array.isArray(f.value) ? f.value.join(", ") : f.value ?? "";
  switch (f.op) {
    case "contains": case "is": return `${label}: ${v}`;
    case "gt": return `${label} > ${v}`;
    case "lt": return `${label} < ${v}`;
    default: return `${label} ${OP_LABEL[f.op]} ${v}`;
  }
}

// ---- Sorting on several fields (GET-1167): the first sort decides, the next breaks ties ----
export interface RecordSort { key: string; dir: "asc" | "desc" }

const sortable = (v: unknown): number | string | null => {
  if (isEmpty(v)) return null;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (Array.isArray(v)) return v.map(String).join(", ").toLowerCase();
  return String(v).toLowerCase();
};

/** Rows in the order of `sorts`; empty values go last either way. Stable. */
export function applySorts<T>(rows: T[], sorts: RecordSort[], valueOf: (key: string, row: T) => unknown): T[] {
  if (!sorts.length) return rows;
  return rows.map((r, i) => ({ r, i })).sort((a, b) => {
    for (const s of sorts) {
      const x = sortable(valueOf(s.key, a.r));
      const y = sortable(valueOf(s.key, b.r));
      if (x === y) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      if (c !== 0) return s.dir === "desc" ? -c : c;
    }
    return a.i - b.i;
  }).map((x) => x.r);
}
