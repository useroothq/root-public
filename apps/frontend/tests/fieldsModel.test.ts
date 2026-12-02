// Custom data model 1 (GET-1113): the pure half of the tables' fields — the footer's counts, how a
// value reads in a cell, what an editor sends back, and which columns a person hid.
//
// Run: node --test apps/frontend/tests/fieldsModel.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aggregate, AGGREGATES, displayValue, draftOf, parseHidden, toggleHidden, isEmpty, applySorts,
} from "../src/lib/fieldsModel.ts";

test("the footer counts every row, the empty ones, the filled ones and the distinct values", () => {
  const values = ["a", "", null, "b", "a", undefined, [], ["x"]];
  assert.equal(aggregate("count", values), "8");
  assert.equal(aggregate("empty", values), "4");
  assert.equal(aggregate("not_empty", values), "4");
  assert.equal(aggregate("percent_empty", values), "50%");
  assert.equal(aggregate("percent_not_empty", values), "50%");
  assert.equal(aggregate("unique", values), "3");
  assert.equal(aggregate("percent_empty", []), "—");
  assert.equal(aggregate("none", values), "");
  assert.ok(AGGREGATES.every((a) => a.label && a.short !== undefined));
});

test("numbers sum, average, min and max; other values have no sum", () => {
  const values = [10, "20", null, 30];
  assert.equal(aggregate("sum", values), "60");
  assert.equal(aggregate("avg", values), "20");
  assert.equal(aggregate("min", values), "10");
  assert.equal(aggregate("max", values), "30");
  assert.equal(aggregate("sum", ["a", "b"]), "—");
  assert.equal(aggregate("sum", [1200000, 300000]), "1,500,000");
});

test("what is empty", () => {
  for (const v of [null, undefined, "", "  ", []]) assert.equal(isEmpty(v), true, JSON.stringify(v));
  for (const v of [0, false, "x", ["a"]]) assert.equal(isEmpty(v), false, JSON.stringify(v));
});

test("a value reads by its type", () => {
  assert.equal(displayValue({ type: "boolean" }, true), "Yes");
  assert.equal(displayValue({ type: "boolean" }, false), "No");
  assert.equal(displayValue({ type: "number" }, 12000), "12,000");
  assert.equal(displayValue({ type: "currency" }, 12000), "$12,000");
  assert.equal(displayValue({ type: "multi_select" }, ["A", "B"]), "A, B");
  assert.equal(displayValue({ type: "url" }, "https://www.acme.example/"), "acme.example");
  assert.equal(displayValue({ type: "date" }, "2026-11-03"), "Nov 3, 2026");
  assert.equal(displayValue({ type: "text" }, null), "");
});

test("an editor starts from the value as text, and an untouched draft is not a change", () => {
  assert.equal(draftOf({ type: "number" }, 12), "12");
  assert.equal(draftOf({ type: "text" }, null), "");
  assert.equal(draftOf({ type: "date" }, "2026-11-03T10:00:00Z"), "2026-11-03");
});

test("hidden columns are remembered per table and survive bad storage", () => {
  assert.deepEqual([...parseHidden(null)], []);
  assert.deepEqual([...parseHidden("not json")], []);
  assert.deepEqual([...parseHidden('["icp","owner"]')], ["icp", "owner"]);
  const once = toggleHidden(new Set(["icp"]), "owner");
  assert.deepEqual([...once].sort(), ["icp", "owner"]);
  assert.deepEqual([...toggleHidden(once, "icp")], ["owner"]);
});

// ---- filters (Twenty-style: pick a field, a condition, a value) ----
import { applyFilters, opsFor, filterLabel, type RecordFilter } from "../src/lib/fieldsModel.ts";

test("each kind of field offers its own conditions", () => {
  assert.deepEqual(opsFor("text"), ["contains", "not_contains", "is", "empty", "not_empty"]);
  assert.deepEqual(opsFor("number"), ["is", "gt", "lt", "empty", "not_empty"]);
  assert.deepEqual(opsFor("select"), ["is", "is_not", "empty", "not_empty"]);
  assert.deepEqual(opsFor("date"), ["after", "before", "empty", "not_empty"]);
});

test("filters narrow the rows, every filter at once", () => {
  const rows = [
    { id: "a", owner: "Mara Fenwick", icp: 82, stage: "Won", seen: "2026-10-01" },
    { id: "b", owner: "Theo Lind", icp: 40, stage: "Lost", seen: "2026-11-01" },
    { id: "c", owner: null, icp: null, stage: null, seen: null },
  ];
  const value = (key: string, r: (typeof rows)[number]) => (r as Record<string, unknown>)[key];
  const run = (fs: RecordFilter[]) => applyFilters(rows, fs, value).map((r) => r.id);
  assert.deepEqual(run([]), ["a", "b", "c"]);
  assert.deepEqual(run([{ key: "owner", type: "text", op: "contains", value: "mara" }]), ["a"]);
  assert.deepEqual(run([{ key: "owner", type: "text", op: "not_contains", value: "mara" }]), ["b", "c"]);
  assert.deepEqual(run([{ key: "owner", type: "text", op: "empty" }]), ["c"]);
  assert.deepEqual(run([{ key: "icp", type: "number", op: "gt", value: "50" }]), ["a"]);
  assert.deepEqual(run([{ key: "icp", type: "number", op: "lt", value: "50" }]), ["b"]);
  assert.deepEqual(run([{ key: "stage", type: "select", op: "is", value: ["Won", "Lost"] }]), ["a", "b"]);
  assert.deepEqual(run([{ key: "stage", type: "select", op: "is_not", value: ["Won"] }]), ["b", "c"]);
  assert.deepEqual(run([{ key: "seen", type: "date", op: "after", value: "2026-10-15" }]), ["b"]);
  assert.deepEqual(run([{ key: "owner", type: "text", op: "not_empty" }, { key: "icp", type: "number", op: "gt", value: "50" }]), ["a"]);
  // A filter still being written (no value yet) narrows nothing.
  assert.deepEqual(run([{ key: "owner", type: "text", op: "contains", value: "" }]), ["a", "b", "c"]);
});

test("a filter reads as a short chip", () => {
  assert.equal(filterLabel("Owner", { key: "owner", type: "text", op: "contains", value: "mara" }), "Owner: mara");
  assert.equal(filterLabel("ICP", { key: "icp", type: "number", op: "gt", value: "50" }), "ICP > 50");
  assert.equal(filterLabel("Owner", { key: "owner", type: "text", op: "empty" }), "Owner is empty");
  assert.equal(filterLabel("Stage", { key: "stage", type: "select", op: "is", value: ["Won", "Lost"] }), "Stage: Won, Lost");
});

// Sorting on several fields (GET-1167).
{
  const rows = [
    { name: "Bravo", status: "Active", price: 20 },
    { name: "alpha", status: "Retired", price: null },
    { name: "Charlie", status: "Active", price: 5 },
  ];
  const at = (k: string, r: (typeof rows)[number]) => r[k as keyof typeof r];
  const names = (s: Parameters<typeof applySorts>[1]) => applySorts(rows, s, at).map((r) => r.name);
  test("sorts: the first decides and the next breaks ties", () => {
    assert.deepEqual(names([{ key: "status", dir: "asc" }, { key: "price", dir: "desc" }]), ["Bravo", "Charlie", "alpha"]);
  });
  test("sorts: empty values go last either way, letters ignore case", () => {
    assert.deepEqual(names([{ key: "price", dir: "desc" }]), ["Bravo", "Charlie", "alpha"]);
    assert.deepEqual(names([{ key: "price", dir: "asc" }]), ["Charlie", "Bravo", "alpha"]);
    assert.deepEqual(names([{ key: "name", dir: "asc" }]), ["alpha", "Bravo", "Charlie"]);
  });
}

test("email and phone read cleanly and open a mail draft or a call (GET-1217)", async () => {
  const { formatPhone, hrefOf, TYPE_LABEL, opsFor } = await import("../src/lib/fieldsModel.ts");
  assert.equal(TYPE_LABEL.email, "Email");
  assert.equal(TYPE_LABEL.phone, "Phone");
  assert.equal(displayValue({ type: "email" }, "mara@northwind.example"), "mara@northwind.example");
  assert.equal(formatPhone("+14155550123"), "+1 415 555 0123");
  assert.equal(formatPhone("+442079460958"), "+44 207 946 0958");
  assert.equal(formatPhone("+493012345678"), "+49 301 234 5678");
  assert.equal(formatPhone("+35312345678"), "+353 1234 5678");
  assert.equal(formatPhone("03012345678"), "030 1234 5678");
  assert.equal(formatPhone("+14155550123;ext=42"), "+1 415 555 0123 ext. 42");
  assert.equal(formatPhone("call me"), "call me", "anything else reads as written");
  assert.equal(displayValue({ type: "phone" }, "+14155550123"), "+1 415 555 0123");
  assert.equal(hrefOf({ type: "email" }, "mara@northwind.example"), "mailto:mara@northwind.example");
  assert.equal(hrefOf({ type: "phone" }, "+14155550123;ext=42"), "tel:+14155550123;ext=42");
  assert.equal(hrefOf({ type: "text" }, "hi"), null);
  assert.equal(hrefOf({ type: "email" }, ""), null);
  assert.equal(hrefOf({ type: "lookup", config: { result_type: "email" } as never }, "ops@northwind.example"), "mailto:ops@northwind.example");
  assert.equal(hrefOf({ type: "lookup", config: { result_type: "email" } as never }, ["a@northwind.example", "b@northwind.example"]), null, "a list has no one link");
  assert.equal(draftOf({ type: "phone" }, "+14155550123"), "+1 415 555 0123");
  assert.deepEqual(opsFor("email"), ["contains", "not_contains", "is", "empty", "not_empty"]);
});
