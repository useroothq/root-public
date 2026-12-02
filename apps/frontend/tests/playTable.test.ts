// The table a Play's run saved (GET-1538). Run: node --test tests/playTable.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { cellLink, cellText, csvCell, csvFileName, isPersonTable, linkHref, linkText, playColumns, splitName, toCsv } from "../src/lib/playTable.ts";

// A people table as the find-people step saves it: the record's own name field first, as the API lists it.
const PEOPLE = [
  { key: "name", label: "Name" },
  { key: "title", label: "Title" },
  { key: "linkedin_url", label: "Linkedin url" },
  { key: "company", label: "Company" },
  { key: "domain", label: "Domain" },
  { key: "found_as", label: "Found as" },
  { key: "company_fit", label: "Company fit" },
  { key: "email", label: "Email" },
];

test("people read First name, Last name, then Email, the rest, and LinkedIn and Domain last; no second Name", () => {
  assert.deepEqual(playColumns(PEOPLE).map(c => c.label),
    ["First name", "Last name", "Email", "Title", "Company", "Found as", "Company fit", "Linkedin url", "Domain"]);
});

test("a company table keeps one Name, and the domain still goes last", () => {
  const cols = playColumns([{ key: "name", label: "Name" }, { key: "domain", label: "Domain" }, { key: "url", label: "Url" }, { key: "about", label: "About" }]);
  assert.equal(isPersonTable([{ key: "domain", label: "Domain" }, { key: "about", label: "About" }]), false);
  assert.deepEqual(cols.map(c => c.label), ["Name", "Url", "About", "Domain"]);
  assert.equal(cols[0].kind, "name");
});

test("a table with its own first and last name fields does not show them twice", () => {
  const cols = playColumns([{ key: "first_name", label: "First name" }, { key: "last_name", label: "Last name" }, { key: "title", label: "Title" }]);
  assert.deepEqual(cols.map(c => c.key), ["__first", "__last", "title"]);
  const row = { id: "1", name: "Ada Lovelace", values: { first_name: "Augusta Ada", last_name: "King" } };
  assert.equal(cellText(row, cols[0]), "Augusta Ada");
  assert.equal(cellText(row, cols[1]), "King");
});

test("a full name splits on the first space", () => {
  assert.deepEqual(splitName("Ada Lovelace"), { first: "Ada", last: "Lovelace" });
  assert.deepEqual(splitName("  Mary  Ann   Evans "), { first: "Mary", last: "Ann Evans" });
  assert.deepEqual(splitName("Cher"), { first: "Cher", last: "" });
  assert.deepEqual(splitName(null), { first: "", last: "" });
});

test("cells read the record's name, its values, and lists as one line", () => {
  const cols = playColumns(PEOPLE);
  const row = { id: "1", name: "Ada Lovelace", values: { title: "Head of Ops", found_as: 2, email: null, tags: ["a", "b"] } };
  const byKey = (k: string) => cols.find(c => c.key === k)!;
  assert.equal(cellText(row, cols[0]), "Ada");
  assert.equal(cellText(row, cols[1]), "Lovelace");
  assert.equal(cellText(row, byKey("title")), "Head of Ops");
  assert.equal(cellText(row, byKey("found_as")), "2");
  assert.equal(cellText(row, byKey("email")), "");
  assert.equal(cellText(row, { key: "tags", label: "Tags", kind: "field" }), "a, b");
});

test("links: http(s) as they are, a bare domain gets https://, anything else is plain text", () => {
  assert.equal(linkHref("https://www.linkedin.com/in/ada-lovelace/"), "https://www.linkedin.com/in/ada-lovelace/");
  assert.equal(linkHref("harborline.example"), "https://harborline.example");
  assert.equal(linkHref("linkedin.com/in/ada"), "https://linkedin.com/in/ada");
  assert.equal(linkHref("javascript:alert(1)"), null);
  assert.equal(linkHref("mailto:ada@harborline.example"), null);
  assert.equal(linkHref("ada@harborline.example"), null);
  assert.equal(linkHref("Head of Ops"), null);
  assert.equal(linkHref("3.5"), null);
  assert.equal(linkHref(""), null);
});

test("a link shows compactly: no scheme or www, a domain as its host", () => {
  assert.equal(linkText("https://www.linkedin.com/in/ada-lovelace/?trk=x"), "linkedin.com/in/ada-lovelace");
  assert.equal(linkText("https://fernpoint.example/about", { hostOnly: true }), "fernpoint.example");
  const cols = playColumns(PEOPLE);
  const domain = cols.find(c => c.key === "domain")!;
  assert.deepEqual(cellLink(domain, "www.fernpoint.example"), { href: "https://www.fernpoint.example", text: "fernpoint.example" });
  assert.equal(cellLink(cols[0], "harborline.example"), null, "a name is never a link");
});

test("CSV cells quote commas, quotes and line breaks, and never start a formula", () => {
  assert.equal(csvCell("Ada"), "Ada");
  assert.equal(csvCell("Lovelace, Ada"), "\"Lovelace, Ada\"");
  assert.equal(csvCell("the \"Lumen\" one"), "\"the \"\"Lumen\"\" one\"");
  assert.equal(csvCell("two\nlines"), "\"two\nlines\"");
  assert.equal(csvCell(" padded"), "\" padded\"");
  assert.equal(csvCell("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
  assert.equal(csvCell("@cmd"), "'@cmd");
  assert.equal(csvCell("-cmd"), "'-cmd");
  assert.equal(csvCell("-12.5"), "-12.5");
  assert.equal(csvCell("+1 555 0100"), "+1 555 0100");
});

test("the CSV has the shown columns in the shown order, header first", () => {
  const cols = playColumns([{ key: "name", label: "Name" }, { key: "title", label: "Title" }, { key: "email", label: "Email" }]);
  const csv = toCsv(cols, [
    { id: "1", name: "Ada Lovelace", values: { title: "Head of Ops, EMEA", email: "ada@harborline.example" } },
    { id: "2", name: "Grace", values: {} },
  ]);
  assert.equal(csv, "First name,Last name,Email,Title\r\nAda,Lovelace,ada@harborline.example,\"Head of Ops, EMEA\"\r\nGrace,,,");
});

test("the file is named after the table", () => {
  assert.equal(csvFileName("ICP buyers"), "icp-buyers.csv");
  assert.equal(csvFileName(""), "rows.csv");
  assert.equal(csvFileName(null), "rows.csv");
});
