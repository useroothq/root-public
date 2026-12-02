// The dashboard bridge (GET-1247): ownable.aggregate counts on the server, ownable.query pages custom
// objects on the server, and nothing reads an object the dashboard didn't declare.
//
// Run: node --test apps/frontend/tests/dashboardData.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboardDataRequest } from "../src/lib/dashboardData.ts";

const sources = ["lead", "company"];

test("aggregate posts its spec to the aggregate route", () => {
  const spec = { group_by: "status", metrics: [{ fn: "count" }, { fn: "sum", field: "volume" }] };
  assert.deepEqual(dashboardDataRequest("aggregate", { object: "lead", spec }, sources), { path: "/api/fields/aggregate/lead", body: spec });
  assert.deepEqual(dashboardDataRequest("aggregate", { object: "lead" }, sources), { path: "/api/fields/aggregate/lead", body: {} });
  assert.throws(() => dashboardDataRequest("aggregate", { object: "lead", spec: { group_by: "status", html: "x" } }, sources), /Unsupported aggregate option/);
  assert.throws(() => dashboardDataRequest("aggregate", { object: "company", spec: {} }, sources), /custom objects/);
  assert.throws(() => dashboardDataRequest("aggregate", { object: "deal", spec: {} }, sources), /not declared/);
});

test("query pages a custom object on the server, and without a limit still reads every record", () => {
  assert.deepEqual(dashboardDataRequest("query", { object: "lead" }, sources), { path: "/api/fields/records/lead" });
  assert.deepEqual(dashboardDataRequest("query", { object: "lead", options: { limit: 100, offset: 200 } }, sources), { path: "/api/fields/records/lead?limit=100&offset=200" });
  const r = dashboardDataRequest("query", { object: "lead", options: { limit: 50, sort: "datum:desc", filters: [{ key: "status", op: "is", value: "Won" }], q: "anna" } }, sources);
  const url = new URL(r.path, "http://x");
  assert.equal(url.pathname, "/api/fields/records/lead");
  assert.equal(url.searchParams.get("sort"), "datum:desc");
  assert.deepEqual(JSON.parse(url.searchParams.get("filter")!), [{ key: "status", op: "is", value: "Won" }]);
  assert.equal(url.searchParams.get("q"), "anna");
  assert.throws(() => dashboardDataRequest("query", { object: "lead", options: { limit: 5000 } }, sources), /Invalid pagination/);
});

test("standard objects keep their 200-row pages and take no filters", () => {
  assert.deepEqual(dashboardDataRequest("query", { object: "company" }, sources), { path: "/api/companies/list?space=company&limit=200&offset=0" });
  assert.throws(() => dashboardDataRequest("query", { object: "company", options: { filters: [] } }, sources), /Unsupported query option/);
  assert.deepEqual(dashboardDataRequest("schema", {}, sources), { path: "/api/fields" });
});

// GET-1383: the Objections dashboard reads memory, not a table: ownable.query("objections", { since }).
test("objections read from memory, only when declared, with a period and nothing else", () => {
  const src = ["objections"];
  assert.deepEqual(dashboardDataRequest("query", { object: "objections", options: { since: "quarter" } }, src), { path: "/api/objections?since=quarter" });
  assert.deepEqual(dashboardDataRequest("query", { object: "objections", options: { since: "2026-08-01" } }, src), { path: "/api/objections?since=2026-08-01" });
  assert.deepEqual(dashboardDataRequest("query", { object: "objections" }, src), { path: "/api/objections?since=quarter" });
  assert.throws(() => dashboardDataRequest("query", { object: "objections", options: { since: "x; drop" } }, src), /Invalid period/);
  assert.throws(() => dashboardDataRequest("query", { object: "objections", options: { limit: 5 } }, src), /Unsupported query option/);
  assert.throws(() => dashboardDataRequest("aggregate", { object: "objections", spec: {} }, src), /ownable.query\("objections"/);
  assert.throws(() => dashboardDataRequest("query", { object: "objections" }, ["lead"]), /not declared|ownable.query/);
});
