// The Intelligence report page's pure pieces (GET-1199).
//
// Run: node --experimental-strip-types --test apps/frontend/tests/intelligenceReport.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { accountHref, reportDate, sourceLabel, reportPath, reportHeader, REPORT_TITLE, SECTION_TITLES } from "../src/lib/intelligenceReport.ts";

test("every line links to its account, or the person when there is no company", () => {
  assert.equal(accountHref({ id: "c1", name: "Northwind Freight", kind: "company" }), "/companies/c1");
  assert.equal(accountHref({ id: "p1", name: "Sam Solo", kind: "person" }), "/contacts/p1");
});

test("dates read the same in every timezone", () => {
  assert.equal(reportDate("2026-11-08"), "Nov 8, 2026");
  assert.equal(reportDate("2026-01-31T23:59:00Z"), "Jan 31, 2026");
  assert.equal(reportDate(null), "");
});

test("the source link's name", () => {
  assert.equal(sourceLabel({ kind: "email", url: "https://mail.example/t1" }), "Email");
  assert.equal(sourceLabel({ kind: "meeting", url: "https://notes.example/m1" }), "Call");
  assert.equal(sourceLabel({ kind: "email", url: null }), null);
  assert.equal(sourceLabel(null), null);
});

test("the API path: one report by id, else the latest or one job's", () => {
  assert.equal(reportPath("w 1", { id: "r1" }), "/api/reports/r1?workspaceId=w%201");
  assert.equal(reportPath("w", { job: "j1" }), "/api/reports/latest?workspaceId=w&job=j1");
  assert.equal(reportPath("w"), "/api/reports/latest?workspaceId=w");
});

test("precise headings, in order", () => {
  assert.equal(REPORT_TITLE, "Account Intelligence Report");
  assert.deepEqual(Object.values(SECTION_TITLES), [
    "Executive summary", "Priority accounts", "Account engagement", "Buying signals", "Objections",
    "Competitive mentions", "Open commitments", "Relationships", "Recommended next steps",
  ]);
});

test("the header: the report's own lines, or worked out for an older report", () => {
  const header = { period: "Reporting period: Past 180 days", coverage: "Coverage: 3,600 conversations across 3 accounts" };
  assert.deepEqual(reportHeader({ header, period: { days: 1, from: "", to: "" }, totals: { conversations: 0, accounts: 0 } as never }), header);
  assert.deepEqual(reportHeader({ period: { days: 180, from: "", to: "" }, totals: { conversations: 3600, accounts: 3 } as never }), header);
});
