// The Data model's synced tables (GET-1617): named in words, in a steady order, with a sync line
// that says when the last finished sync ran, or that it failed.
//
// Run: node --test apps/frontend/tests/syncedTables.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { cellText, parseSyncedId, providerName, syncLine, syncedColumns, syncedLabel, syncedRows, tableIndex } from "../src/lib/syncedTables.ts";

// Six in the evening UTC: two hours back is the same calendar day in every time zone.
const NOW = Date.parse("2026-11-27T18:00:00Z");
const table = (object_type: string, rows = 10, fields = 4) => ({ provider: "hubspot", object_type, rows, fields, keys: ["name"], last_fetched_at: null });

test("a synced table is named in words: the provider's own name, then its object type", () => {
  assert.equal(providerName("hubspot"), "HubSpot");
  assert.equal(providerName("acme"), "Acme");
  assert.equal(syncedLabel("hubspot", "deals"), "HubSpot deals");
  assert.equal(syncedLabel("hubspot", "line_items"), "HubSpot line items");
});

test("the sync line: when the last finished run ended, partly, or that it failed", () => {
  assert.equal(syncLine(null, NOW), null);
  assert.deepEqual(syncLine({ status: "success", started_at: null, finished_at: "2026-11-27T16:00:00Z" }, NOW), { text: "Synced 2h ago", tone: "ok" });
  assert.deepEqual(syncLine({ status: "success", started_at: null, finished_at: "2026-11-27T17:59:40Z" }, NOW), { text: "Synced just now", tone: "ok" });
  assert.deepEqual(syncLine({ status: "success", started_at: null, finished_at: "2026-11-26T18:00:00Z" }, NOW), { text: "Synced yesterday", tone: "ok" });
  assert.deepEqual(syncLine({ status: "partial", started_at: null, finished_at: "2026-11-27T17:30:00Z" }, NOW), { text: "Synced 30m ago, partly", tone: "warn" });
  assert.deepEqual(syncLine({ status: "failed", started_at: null, finished_at: "2026-11-27T17:30:00Z" }, NOW), { text: "Last sync failed", tone: "bad" });
});

test("rows: records first, then activities, then the rest by name; each carries its provider's sync line", () => {
  const rows = syncedRows({
    tables: [table("line_items"), table("calls"), table("deals"), table("subscriptions"), table("companies"), table("contacts")],
    runs: { hubspot: { status: "success", started_at: null, finished_at: "2026-11-27T16:00:00Z" } },
  }, NOW);
  assert.deepEqual(rows.map((r) => r.label), ["HubSpot companies", "HubSpot contacts", "HubSpot deals", "HubSpot calls", "HubSpot line items", "HubSpot subscriptions"]);
  assert.deepEqual(rows[0], {
    id: "hubspot:companies", provider: "hubspot", providerName: "HubSpot", object_type: "companies", label: "HubSpot companies",
    rows: 10, fields: 4, keys: ["name"], line: { text: "Synced 2h ago", tone: "ok" },
  });
});

test("no tables, or no answer yet: no rows; a table whose provider never finished a sync has no line", () => {
  assert.deepEqual(syncedRows(undefined, NOW), []);
  assert.deepEqual(syncedRows({ tables: [], runs: {} }, NOW), []);
  assert.equal(syncedRows({ tables: [table("deals")], runs: {} }, NOW)[0].line, null);
});

test("a synced table's id is never a custom object's key", () => {
  assert.deepEqual(parseSyncedId("hubspot:deals"), { provider: "hubspot", object_type: "deals" });
  assert.equal(parseSyncedId("icp_buyer"), null);
  assert.equal(parseSyncedId(":deals"), null);
  assert.equal(parseSyncedId("hubspot:"), null);
  assert.equal(parseSyncedId(null), null);
});

const obj = (key: string, plural: string, standard: boolean, extra: Record<string, unknown> = {}) =>
  ({ key, plural, icon: "box", standard, records: 3, fields: [{}, {}, { archived_at: "2026-11-01T00:00:00Z" }], ...extra });

test("the /data index: Built-in in the app's order, Yours by name without the archived, Synced with its sync line", () => {
  const groups = tableIndex(
    [obj("deal", "Deals", true), obj("win_loss", "Win/loss", false), obj("company", "Companies", true), obj("icp_buyer", "ICP buyers", false),
      obj("person", "People", true), obj("old", "Old things", false, { archived_at: "2026-11-01T00:00:00Z" })],
    { tables: [table("deals", 9, 7)], runs: { hubspot: { status: "failed", started_at: null, finished_at: "2026-11-27T17:00:00Z" } } },
    NOW,
  );
  assert.deepEqual(groups.map((g) => g.source), ["builtIn", "yours", "synced"]);
  assert.deepEqual(groups[0].tables.map((t) => t.key), ["company", "person", "deal"]);
  assert.deepEqual(groups[1].tables.map((t) => t.label), ["ICP buyers", "Win/loss"]);
  // Columns are the live fields: the archived one is not counted.
  assert.equal(groups[0].tables[0].columns, 2);
  assert.deepEqual(groups[2].tables[0], {
    key: "hubspot:deals", label: "HubSpot deals", icon: "synced", source: "synced", records: 9, columns: 7,
    line: { text: "Last sync failed", tone: "bad" }, providerName: "HubSpot",
  });
});

test("the /data index before anything loads, or with no CRM: three groups, the empty ones empty", () => {
  assert.deepEqual(tableIndex(undefined, undefined, NOW), [{ source: "builtIn", tables: [] }, { source: "yours", tables: [] }, { source: "synced", tables: [] }]);
});

test("a synced grid opens on the names a person looks for, the rest behind Columns", () => {
  const deals = syncedColumns(["pipeline", "hs_object_id", "amount", "createdate", "dealname", "dealstage", "closedate", "zz_custom", "hubspot_owner_id"]);
  assert.deepEqual(deals.order, ["dealname", "amount", "dealstage", "pipeline", "closedate", "createdate", "hs_object_id", "hubspot_owner_id", "zz_custom"]);
  assert.deepEqual(deals.shown, ["dealname", "amount", "dealstage", "pipeline", "closedate", "createdate"]);
  // Nothing preferred: alphabetical, the first six shown.
  assert.deepEqual(syncedColumns(["b", "a"]), { order: ["a", "b"], shown: ["a", "b"] });
  assert.equal(cellText(null), "");
  assert.equal(cellText(24000), "24000");
  assert.equal(cellText({ a: 1 }), '{"a":1}');
});
