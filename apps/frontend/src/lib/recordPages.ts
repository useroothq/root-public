// A records page read from the server 100 at a time (GET-1247): the query string, when there is a next
// page, and the "Grouped" counts from the aggregate. Pure, so it is tested with node --test
// (tests/recordPages.test.ts).

import type { RecordFilter, RecordSort } from "./fieldsModel.ts";

export const RECORDS_PAGE = 100;

export interface RecordsQuery {
  archived?: boolean;
  q?: string;
  filters?: RecordFilter[];
  sorts?: RecordSort[];
}
export interface RecordPage<T = unknown> { records: T[]; total: number }
export interface AggregateGroup { group: string | null; label: string | null; count: number }

const needsValue = (op: RecordFilter["op"]) => op !== "empty" && op !== "not_empty";
const hasValue = (v: RecordFilter["value"]) => (Array.isArray(v) ? v.length > 0 : !!v && String(v).trim() !== "");

/** The filters worth sending: one that needs a value and has none applies to nothing, as on the page. */
export const liveFilters = (filters: RecordFilter[] = []) => filters.filter((f) => !needsValue(f.op) || hasValue(f.value));

/** ?limit&offset&q&filter&sort for one page of GET /api/fields/records/:object. */
export function recordsSearch(query: RecordsQuery, offset: number, limit = RECORDS_PAGE): string {
  const p = new URLSearchParams();
  p.set("limit", String(limit));
  if (offset) p.set("offset", String(offset));
  const q = query.q?.trim();
  if (q) p.set("q", q);
  const filters = liveFilters(query.filters).map(({ key, op, value }) => ({ key, op, value }));
  if (filters.length) p.set("filter", JSON.stringify(filters));
  if (query.sorts?.length) p.set("sort", query.sorts.slice(0, 3).map((s) => `${s.key}:${s.dir}`).join(","));
  if (query.archived) p.set("archived", "1");
  return p.toString();
}

/** Where the next page starts, or undefined when every record that matches is loaded. */
export function nextOffset(pages: RecordPage[]): number | undefined {
  if (!pages.length) return 0;
  const loaded = pages.reduce((n, p) => n + p.records.length, 0);
  const last = pages[pages.length - 1];
  return last.records.length > 0 && loaded < last.total ? loaded : undefined;
}

/**
 * The aggregate's groups keyed as the page's groups are (recordGroups.ts): a Select's option, Yes/No
 * for a Yes/No field, a linked record's id, and NO_VALUE for none. `noValue` is that key.
 */
export function groupCounts(groups: AggregateGroup[] | undefined, kind: "select" | "boolean" | "link" | "owner", noValue: string): Map<string, number> | null {
  if (!groups) return null;
  const out = new Map<string, number>();
  for (const g of groups) {
    const key = g.group === null ? noValue
      : kind === "boolean" ? (g.group === "true" ? "Yes" : "No")
      : g.group;
    out.set(key, (out.get(key) ?? 0) + g.count);
  }
  return out;
}
