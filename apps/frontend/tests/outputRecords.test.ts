// The people a Play's run touched, as rows (GET-1511). Run: node --test tests/outputRecords.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { outputRecords, deliversDraft, linkedInHandle, type RecordEntity } from "../src/lib/workflowView.ts";

const person = (id: string, name: string, domain: string | null, title: string | null, email: string | null): RecordEntity =>
  ({ id, type: "person", name, domain, title, email });
const company = (id: string, name: string, domain: string): RecordEntity =>
  ({ id, type: "company", name, domain, title: null, email: null });

test("one row per person, each with the company it belongs to", () => {
  const dana = person("p1", "Dana Mercer", "fernpoint.example", "Head of Revenue", "dana@fernpoint.example");
  const fern = company("c1", "Fernpoint", "fernpoint.example");
  const rows = outputRecords(dana, [fern]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].person?.name, "Dana Mercer");
  assert.equal(rows[0].company?.name, "Fernpoint");
  assert.equal(rows[0].person?.title, "Head of Revenue");
});

test("a person is matched to their own company by domain, not just the first one", () => {
  const dana = person("p1", "Dana Mercer", "fernpoint.example", null, null);
  const rows = outputRecords(dana, [company("c9", "Harborline", "harborline.example"), company("c1", "Fernpoint", "www.fernpoint.example")]);
  assert.equal(rows[0].company?.name, "Fernpoint", "www. must not break the match");
});

test("a page about a company alone is one row with no person", () => {
  const rows = outputRecords(company("c1", "Fernpoint", "fernpoint.example"), []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].person, null);
  assert.equal(rows[0].company?.name, "Fernpoint");
});

test("the same entity twice is one row, and a nameless entity is none", () => {
  const dana = person("p1", "Dana Mercer", null, null, null);
  assert.equal(outputRecords(dana, [dana]).length, 1);
  assert.equal(outputRecords(null, []).length, 0);
  assert.equal(outputRecords({ id: "p2", type: "person", name: null, domain: null, title: null, email: null }, []).length, 0);
});

test("a Play that ends in a draft is recognised, one that does not is left alone", () => {
  assert.equal(deliversDraft([{ type: "memory" }, { type: "agent" }, { type: "gmail" }] as never), true);
  assert.equal(deliversDraft([{ type: "agent", config: { job: "follow_up" } }] as never), true, "Draft follow-up drafts in Gmail itself");
  assert.equal(deliversDraft([{ type: "memory" }, { type: "agent" }, { type: "save_rows" }] as never), false);
  assert.equal(deliversDraft([{ type: "agent", config: { job: "win_loss_report" } }] as never), false);
});

test("a LinkedIn URL shows as its handle, and only when it opens something (GET-1512)", () => {
  assert.equal(linkedInHandle("https://www.linkedin.com/in/marcusdelgado"), "in/marcusdelgado");
  assert.equal(linkedInHandle("linkedin.com/in/marcusdelgado/"), "in/marcusdelgado");
  assert.equal(linkedInHandle("https://linkedin.com/company/fernpoint?trk=x"), "company/fernpoint");
  assert.equal(linkedInHandle("https://de.linkedin.com/in/dana-mercer-12ab"), "in/dana-mercer-12ab");
  // The member-URN form is not a page anyone can open, so it is not a handle.
  assert.equal(linkedInHandle("https://www.linkedin.com/in/ACoAAB1QxYzC2dEfGhIjKlM"), null);
  // Not LinkedIn, empty, missing.
  assert.equal(linkedInHandle("https://fernpoint.example/team"), null);
  assert.equal(linkedInHandle(""), null);
  assert.equal(linkedInHandle(null), null);
});
