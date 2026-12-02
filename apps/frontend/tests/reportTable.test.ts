// A Play's report as a table (GET-1477). Run: node --test tests/reportTable.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { reportTable, isDataOnly } from "../src/lib/workflowView.ts";

test("JSON rows are the table; an object holding rows keeps its summary", () => {
  const t = reportTable('```json\n[{"account":"Brightwater","stage":"Proposal","next_step":["Send pricing","Book demo"]}]\n```');
  assert.deepEqual(t?.columns, ["Account", "Stage", "Next step"]);
  assert.deepEqual(t?.rows, [["Brightwater", "Proposal", "Send pricing, Book demo"]]);
  const u = reportTable('{"summary":"3 deals went quiet.","rows":[{"deal":"A"}]}');
  assert.equal(u?.summary, "3 deals went quiet.");
  assert.deepEqual(u?.rows, [["A"]]);
});

test("a markdown table with a line above it", () => {
  const t = reportTable("# Weekly\n\n3 deals have no next meeting.\n\n| Deal | **Owner** | Last words |\n|---|:--|---|\n| Brightwater | Dana | \"Send me pricing\" |\n| Fernpoint | Leo | [Call](https://x) |\n\nMore notes.");
  assert.equal(t?.summary, "3 deals have no next meeting.");
  assert.deepEqual(t?.columns, ["Deal", "Owner", "Last words"]);
  assert.deepEqual(t?.rows[1], ["Fernpoint", "Leo", "Call"]);
  assert.equal(t?.after, "More notes.");
});

test("a report of sections is one row per section; plain text is not a table", () => {
  const t = reportTable("# Win/loss\n\nNovember.\n\n## Why we won\n- Fast setup\n- **Price**\n\n## Why we lost\nTallyline was cheaper.");
  assert.deepEqual(t?.columns, ["Section", "Detail"]);
  assert.deepEqual(t?.rows, [["Why we won", "Fast setup · Price"], ["Why we lost", "Tallyline was cheaper."]]);
  assert.equal(t?.summary, "November.");
  assert.equal(reportTable("Just a paragraph."), null);
  assert.equal(reportTable("[1, 2]"), null);
});

test("a heading over raw data is data: an empty list hides, rows are a table (GET-1481)", () => {
  assert.equal(isDataOnly("## Summary\n\n[]"), true);
  assert.equal(reportTable("## Summary\n\n[]"), null);
  assert.deepEqual(reportTable('# Quiet deals\n\n```json\n[{"deal":"A","days":12}]\n```')?.rows, [["A", "12"]]);
  assert.equal(isDataOnly("## Summary\n\nTwo deals went quiet."), false);
});

test("column headers are short: possessives dropped, acronyms capitalised, long phrases mapped (GET-1490)", () => {
  const t = reportTable('[{"your_calls":1,"your_emails":2,"waiting_on_you":"yes","icp_fit":"strong","account":"Harborline"}]');
  assert.deepEqual(t?.columns, ["Calls", "Emails", "Waiting", "ICP", "Account"]);
  // An unknown long key keeps its own wording rather than being cut to something wrong.
  const u = reportTable('[{"reason_the_deal_stalled":"budget"}]');
  assert.deepEqual(u?.columns, ["Reason the deal stalled"]);
  // Acronyms inside a longer header, and a key that arrives with spaces.
  const v = reportTable('[{"mrr_at_risk":1,"ICP Tier":"A"}]');
  assert.deepEqual(v?.columns, ["MRR at risk", "Tier"]);
});

test("one section is a table too, but a heading over raw data still is not (GET-1496)", () => {
  const t = reportTable("## Summary\n\nI don't have any deal data yet.");
  assert.deepEqual(t?.columns, ["Section", "Detail"]);
  assert.deepEqual(t?.rows, [["Summary", "I don't have any deal data yet."]]);
  assert.equal(reportTable("## Summary\n\n[]"), null);
  assert.equal(reportTable("Just a paragraph."), null);
});

test("a lone object is a one-row table of its own fields, not Section/Detail (GET-1509)", () => {
  // What a built-in job answers with: one record wrapped in an envelope.
  const t = reportTable('{"kind":"email","id":"a7ce134e","title":"This account — follow-up","subject":"Pricing and next steps","body":"Hi Dana, here is the recap."}');
  assert.deepEqual(t?.columns, ["Subject", "Body"]);
  assert.deepEqual(t?.rows, [["Pricing and next steps", "Hi Dana, here is the recap."]]);
  // The envelope alone is not a report.
  assert.equal(reportTable('{"kind":"email","id":"a7ce134e"}'), null);
  // An object that holds a list still reports the list, not itself.
  const l = reportTable('{"summary":"Two accounts","rows":[{"account":"Fernpoint"},{"account":"Harborline"}]}');
  assert.deepEqual(l?.columns, ["Account"]);
  assert.equal(l?.summary, "Two accounts");
  assert.equal(l?.rows.length, 2);
});

test("a column's kind comes from its name and its values, for the header glyph (GET-1509)", () => {
  const t = reportTable('[{"account":"Fernpoint","email":"dana@fernpoint.example","website":"https://fernpoint.example","seats":42}]');
  assert.deepEqual(t?.kinds, ["text", "email", "url", "number"]);
  // A name that looks like an address but holds prose stays text.
  const u = reportTable('[{"to":"the whole buying committee"}]');
  assert.deepEqual(u?.kinds, ["email"]);
  // Every tier carries kinds, so the header never reads undefined.
  assert.deepEqual(reportTable("## Summary\n\nNothing yet.")?.kinds, ["text", "text"]);
});

test("a report about one account leads with that account (GET-1510)", () => {
  const acc = { name: "Fernpoint", href: "/companies/e1" };
  const t = reportTable('{"kind":"email","subject":"Pricing and next steps","to":"dana@fernpoint.example"}', { account: acc });
  assert.deepEqual(t?.columns, ["Account", "Subject", "To"]);
  assert.deepEqual(t?.rows, [["Fernpoint", "Pricing and next steps", "dana@fernpoint.example"]]);
  assert.equal(t?.accountHref, "/companies/e1");
  // Every row of a multi-row report about one account gets it.
  const m = reportTable('[{"topic":"Pricing"},{"topic":"Timeline"}]', { account: acc });
  assert.deepEqual(m?.rows, [["Fernpoint", "Pricing"], ["Fernpoint", "Timeline"]]);
  // Sections tier too, so the column is there whatever shape the model answered in.
  assert.deepEqual(reportTable("## Summary\n\nNothing yet.", { account: acc })?.columns, ["Account", "Section", "Detail"]);
});

test("a report whose rows carry their own account is left alone (GET-1510)", () => {
  const acc = { name: "Fernpoint", href: "/companies/e1" };
  // Many accounts, one per row: stamping one name down the column would be a lie.
  const t = reportTable('[{"account":"Harborline","reason":"price"},{"account":"Fernpoint","reason":"timing"}]', { account: acc });
  assert.deepEqual(t?.columns, ["Account", "Reason"]);
  assert.deepEqual(t?.rows[0], ["Harborline", "price"]);
  assert.equal(t?.accountHref, undefined);
  // "company" anchors a row just as well as "account".
  assert.deepEqual(reportTable('[{"company":"Harborline","seats":9}]', { account: acc })?.columns, ["Company", "Seats"]);
  // No account on the page: nothing is prepended.
  assert.deepEqual(reportTable('[{"topic":"Pricing"}]')?.columns, ["Topic"]);
  assert.deepEqual(reportTable('[{"topic":"Pricing"}]', { account: { name: "  ", href: null } })?.columns, ["Topic"]);
});
