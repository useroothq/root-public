// Pages live only in Artifacts (GET-1379): every page opens at /artifacts/pages/:id and the old
// /pages and /docs addresses redirect there.
//
// Run: node --test apps/frontend/tests/pageLinks.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGES_LIST, fileHref, legacyPageTarget, pageHref } from "../src/lib/pageLinks.ts";

test("a page opens inside Artifacts", () => {
  assert.equal(pageHref("d1"), "/artifacts/pages/d1");
  assert.equal(pageHref("d1", "#s2"), "/artifacts/pages/d1#s2");
  assert.equal(fileHref("f1"), "/artifacts?tab=pages&file=f1");
});

test("old /pages and /docs links redirect, keeping the id, query and section", () => {
  assert.equal(legacyPageTarget("/pages/abc"), "/artifacts/pages/abc");
  assert.equal(legacyPageTarget("/pages/abc/", "?source=3", "#s1"), "/artifacts/pages/abc?source=3#s1");
  assert.equal(legacyPageTarget("/docs/abc", "", "#s4"), "/artifacts/pages/abc#s4");
  assert.equal(legacyPageTarget("/pages"), PAGES_LIST);
  assert.equal(legacyPageTarget("/docs"), PAGES_LIST);
});

test("Artifacts > Pages lists the pages agents wrote, by kind, newest first; reports are under Reports (GET-1386)", async () => {
  const { agentPageFolders, reportDocs } = await import("../src/lib/pageLinks.ts");
  const docs = [
    { id: "r1", kind: "report", series: "win_loss", title: "Win/loss, Q3", created_at: "2026-10-01T00:00:00Z" },
    { id: "r2", kind: "report", title: "Pipeline, week 46", created_at: "2026-11-10T00:00:00Z" },
    { id: "p1", kind: "report", series: "page:objection-playbook", title: "Objection playbook", created_at: "2026-11-11T00:00:00Z" },
    { id: "d1", kind: "account_summary", subject_entity_id: null, title: "Quarterly win/loss", created_at: "2026-11-02T00:00:00Z" },
    { id: "b1", kind: "brief", title: "Brief: Harborline", created_at: "2026-11-01T00:00:00Z", subject: { name: "Harborline" } },
    { id: "c1", kind: "call", title: "Call with Fernpoint", created_at: "2026-11-12T00:00:00Z" },
    { id: "r0", kind: "report", title: "Old", status: "superseded", created_at: "2026-09-01T00:00:00Z" },
  ];
  const folders = agentPageFolders(docs, "all");
  assert.deepEqual(folders.map(f => f.name), ["Pages", "Briefs"]);
  assert.deepEqual(folders[0].rows.map(r => r.key), ["doc:p1"]);
  assert.equal(folders[0].rows[0].href, "/artifacts?tab=pages&page=p1");
  assert.equal(folders[1].rows[0].type, "Workspace · Harborline");
  assert.deepEqual(agentPageFolders(docs, "private"), []);
  assert.deepEqual(reportDocs(docs).map(d => d.id), ["r2", "d1", "r1"]);
});

test("a report opens in the report view, every other page in Pages' side panel (GET-1386)", async () => {
  const { isReportDoc, docHref, pagePanelHref } = await import("../src/lib/pageLinks.ts");
  assert.equal(pagePanelHref("d1"), "/artifacts?tab=pages&page=d1");
  assert.equal(isReportDoc({ kind: "report" }), true);
  assert.equal(isReportDoc({ kind: "report", series: "page:objection-playbook" }), false);
  // What a person's agent saves stays a page (2026-11-17), unless it is a report series.
  assert.equal(isReportDoc({ kind: "report", written_by: "plugin" } as never), false);
  assert.equal(isReportDoc({ kind: "report", series: "pipeline", written_by: "plugin" } as never), true);
  assert.equal(isReportDoc({ kind: "brief", series: "forecast" }), true);
  assert.equal(isReportDoc({ kind: "account_summary", subject_entity_id: null }), true);
  assert.equal(isReportDoc({ kind: "account_summary", subject_entity_id: "e1" }), false);
  assert.equal(isReportDoc({ kind: "plan", sections: [{ blocks: [{ type: "metrics" }] }] }), true);
  assert.equal(docHref({ id: "w1", kind: "report", series: "win_loss" }), "/artifacts/pages/w1");
  assert.equal(docHref({ id: "n1", kind: "brief" }), "/artifacts?tab=pages&page=n1");
});

// GET-1382: the kind label reads what the page is. A win/loss digest saved as an account summary
// (no account) reads as a Win/loss report, not "Account summary".
test("a page's kind label names the report", async () => {
  const { pageKindLabel } = await import("../src/lib/pageLinks.ts");
  assert.equal(pageKindLabel({ kind: "report", series: "win_loss" }), "Win/loss report");
  assert.equal(pageKindLabel({ kind: "report", series: null, title: "Weekly numbers" }), "Report");
  assert.equal(pageKindLabel({ kind: "account_summary", subject_entity_id: null, title: "Quarterly win/loss" }), "Win/loss report");
  assert.equal(pageKindLabel({ kind: "account_summary", subject_entity_id: "e1", title: "Acme" }), "Account summary");
  assert.equal(pageKindLabel({ kind: "brief" }), "Brief");
  assert.equal(pageKindLabel({ kind: "report", series: "page:objection-playbook" }), "Page");
});
