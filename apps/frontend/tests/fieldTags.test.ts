// GET-1236: coloured option tags, currency per field, and grouping a records table.
//
// Run: node --test apps/frontend/tests/fieldTags.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TAG_COLORS, TAG_CLS, autoColor, optionColor, cleanOptionColors, normalizeCurrency, currencyOf, formatCurrency, DEFAULT_CURRENCY,
} from "../src/lib/fieldTags.ts";
import {
  NO_VALUE, OWNER_GROUP, canGroupBy, fieldGrouper, groupRows, linkGrouper, ownerGrouper, toggleFold, valueOfGroup,
} from "../src/lib/recordGroups.ts";
import { displayValue, type FieldDef } from "../src/lib/fieldsModel.ts";
import { fullConfig } from "../src/lib/viewConfig.ts";

const sp = (s: string) => s.replace(/[  ]/g, " ");

test("every option has a stable automatic colour, never gray, the same after a reorder", () => {
  for (const o of ["Harborline", "Fernpoint", "Website", "Referral", "a", ""]) {
    const c = autoColor(o);
    assert.ok(TAG_COLORS.includes(c));
    assert.notEqual(c, "gray");
    assert.equal(autoColor(o), c);
  }
  assert.equal(autoColor(" Harborline "), autoColor("harborline"));
  const f = { config: { option_colors: {} } };
  assert.equal(optionColor(f, "Harborline"), autoColor("Harborline"));
});

test("a picked colour wins; an unknown colour falls back to the automatic one", () => {
  const f = { config: { option_colors: { Harborline: "red", Web: "magenta" } } };
  assert.equal(optionColor(f, "Harborline"), "red");
  assert.equal(optionColor(f, "Web"), autoColor("Web"));
  assert.equal(optionColor(undefined, "x"), autoColor("x"));
  assert.equal(optionColor({ config: null }, "x"), autoColor("x"));
});

test("every colour has a light and a dark look", () => {
  for (const c of TAG_COLORS) assert.match(TAG_CLS[c], /dark:text-/);
});

test("stored colours keep only real options and real colours", () => {
  assert.deepEqual(cleanOptionColors(["A", "B"], { A: "blue", B: "nope", C: "red" }), { A: "blue" });
  assert.deepEqual(cleanOptionColors(["A"], null), {});
});

test("a currency is an ISO 4217 code; none is USD, as before", () => {
  assert.equal(normalizeCurrency("eur"), "EUR");
  assert.equal(normalizeCurrency(" chf "), "CHF");
  assert.equal(normalizeCurrency("EURO"), null);
  assert.equal(normalizeCurrency("XYZ"), null);
  assert.equal(normalizeCurrency(12), null);
  assert.equal(currencyOf({}), DEFAULT_CURRENCY);
  assert.equal(currencyOf({ config: { currency: "gbp" } }), "GBP");
  assert.equal(currencyOf({ config: { currency: "bad" } }), "USD");
});

test("an amount reads in the field's currency and the reader's number format", () => {
  assert.equal(sp(formatCurrency(13.38, "EUR", "de-DE")), "13,38 €");
  assert.equal(formatCurrency(13.38, "EUR", "en-US"), "€13.38");
  assert.equal(formatCurrency(1000, "USD", "en-US"), "$1,000");
  assert.equal(sp(formatCurrency(1000, "USD", "de-DE")), "1.000 $");
  assert.equal(formatCurrency(13.5, "GBP", "en-US"), "£13.50");
  assert.match(formatCurrency(5, "CHF", "en-US"), /CHF\s?5/);
});

test("a currency cell shows its field's currency; a rollup of one keeps it", () => {
  assert.equal(displayValue({ type: "currency" } as FieldDef, 1200), "$1,200");
  assert.equal(displayValue({ type: "currency", config: { currency: "EUR" } } as FieldDef, 13.38), "€13.38");
  const rollup = { type: "rollup", config: { result_type: "currency", currency: "EUR", fn: "sum" } } as unknown as FieldDef;
  assert.equal(displayValue(rollup, 2500), "€2,500");
  const lookup = { type: "lookup", config: { result_type: "currency", currency: "GBP", many: true } } as unknown as FieldDef;
  assert.equal(displayValue(lookup, [1, 2.5]), "£1, £2.50");
});

// ---- Grouping ----

const select: FieldDef = { key: "source", label: "Source", type: "select", options: ["Harborline", "Website"], config: { option_colors: { Harborline: "red" } } as never };
const yes: FieldDef = { key: "paid", label: "Paid", type: "boolean" };
type Row = { id: string; values: Record<string, unknown>; links: Record<string, { id: string; name: string }[]>; owner?: { id: string; name: string } | null };
const rows: Row[] = [
  { id: "1", values: { source: "Harborline", paid: true }, links: { "out:origin": [{ id: "q1", name: "Harborline" }] }, owner: { id: "u1", name: "Ana" } },
  { id: "2", values: { source: "Website", paid: false }, links: { "out:origin": [{ id: "q2", name: "Ads" }] }, owner: null },
  { id: "3", values: { source: "Harborline" }, links: { "out:origin": [{ id: "q1", name: "Harborline" }, { id: "q2", name: "Ads" }] }, owner: { id: "u1", name: "Ana" } },
  { id: "4", values: { source: "Old option" }, links: {} },
  { id: "5", values: {}, links: { "out:origin": [] } },
];
const summary = (gs: { key: string; label: string; rows: Row[] }[]) => gs.map((g) => `${g.label} (${g.rows.map((r) => r.id).join(",")})`);

test("only Select, Multi-select and Yes/No fields group (relationships and owner group on their own)", () => {
  assert.equal(canGroupBy(select), true);
  assert.equal(canGroupBy(yes), true);
  assert.equal(canGroupBy({ key: "n", label: "N", type: "number" }), false);
  assert.equal(canGroupBy({ ...select, archived_at: "2026-01-01" }), false);
  assert.equal(canGroupBy({ key: "l", label: "L", type: "lookup", config: { result_type: "select" } as never }), true);
});

test("grouping by a select: options in order with their colours and counts, an old value, then No value", () => {
  const gs = groupRows(rows, fieldGrouper(select), (r) => r.values.source);
  assert.deepEqual(summary(gs), ["Harborline (1,3)", "Website (2)", "Old option (4)", "No value (5)"]);
  assert.equal(gs[0].color, "red");
  assert.equal(gs.at(-1)?.key, NO_VALUE);
});

test("grouping by yes/no keeps Yes and No as keys and takes the value back on a drop", () => {
  const g = fieldGrouper(yes);
  assert.deepEqual(summary(groupRows(rows, g, (r) => r.values.paid)), ["Yes (1)", "No (2)", "No value (3,4,5)"]);
  assert.equal(valueOfGroup(g, "Yes"), true);
  assert.equal(valueOfGroup(g, "No"), false);
  assert.equal(valueOfGroup(g, NO_VALUE), null);
  assert.equal(valueOfGroup(fieldGrouper(select), "Website"), "Website");
});

test("grouping by a relationship: one group per linked record, by name, then No value", () => {
  const gs = groupRows(rows, linkGrouper("out:origin", "Origin"), (r) => r.links["out:origin"]);
  assert.deepEqual(summary(gs), ["Ads (2)", "Harborline (1,3)", "No value (4,5)"]);
  assert.equal(gs[1].key, "q1");
  assert.equal(gs[1].color, null);
});

test("grouping by owner", () => {
  const g = ownerGrouper("Owner");
  assert.equal(g.id, OWNER_GROUP);
  assert.deepEqual(summary(groupRows(rows, g, (r) => r.owner)), ["Ana (1,3)", "No value (2,4,5)"]);
});

test("hidden groups go, empty groups go when asked, an unused option stays otherwise", () => {
  const g = fieldGrouper({ ...select, options: ["Harborline", "Website", "Fair"] });
  const v = (r: Row) => r.values.source;
  assert.ok(summary(groupRows(rows, g, v)).includes("Fair ()"));
  assert.ok(!summary(groupRows(rows, g, v, { hideEmpty: true })).includes("Fair ()"));
  assert.deepEqual(summary(groupRows(rows, g, v, { hiddenGroups: ["Harborline", NO_VALUE] })), ["Website (2)", "Fair ()", "Old option (4)"]);
  // No rows at all: a relationship has nothing to show, not an empty "No value".
  assert.deepEqual(groupRows([], linkGrouper("out:origin", "Origin"), () => null), []);
});

test("groups fold and unfold", () => {
  assert.deepEqual(toggleFold([], "a"), ["a"]);
  assert.deepEqual(toggleFold(["a", "b"], "a"), ["b"]);
});

test("the grouping is part of a saved view's config and comes back as it was", () => {
  const saved = JSON.parse(JSON.stringify({ layout: "table", groupBy: "out:origin", hiddenGroups: ["q2"], hideEmpty: true }));
  const c = fullConfig(saved);
  assert.equal(c.layout, "table");
  assert.equal(c.groupBy, "out:origin");
  assert.deepEqual(c.hiddenGroups, ["q2"]);
  assert.equal(c.hideEmpty, true);
  assert.equal(fullConfig({}).groupBy, null);
});

// GET-1237: Tailwind only builds opacity steps it knows (5, 10, 15, …). A "/12" background never
// rendered, so tags read as coloured text. Every tag background must use a real step.
test("tag backgrounds use Tailwind opacity steps that exist", async () => {
  const { TAG_CLS } = await import("../src/lib/fieldTags.ts");
  for (const cls of Object.values(TAG_CLS)) {
    for (const m of cls.matchAll(/bg-[a-z]+-\d+\/(\d+)/g)) assert.equal(Number(m[1]) % 5, 0, `${m[0]} is not a Tailwind opacity step`);
  }
});
