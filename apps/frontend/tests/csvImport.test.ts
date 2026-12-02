import { test } from "node:test";
import assert from "node:assert/strict";
import { csvColumns, guessType, importRows, nameColumn, objectNameOf, parseCsv } from "../src/lib/csvImport.ts";

test("parses quotes, doubled quotes, commas in cells, CRLF and a BOM; drops blank lines", () => {
  const rows = parseCsv('﻿Name,Note\r\n"Acme, Inc","He said ""hi"""\r\n\r\nBeta,"two\nlines"\n');
  assert.deepEqual(rows, [["Name", "Note"], ["Acme, Inc", 'He said "hi"'], ["Beta", "two\nlines"]]);
});

test("semicolon and tab files are read too", () => {
  assert.deepEqual(parseCsv("a;b\n1;2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseCsv("a\tb\n1\t2"), [["a", "b"], ["1", "2"]]);
});

test("types are guessed from every filled cell", () => {
  assert.equal(guessType(["1", "2,500", "", "$3.50"]), "number");
  assert.equal(guessType(["2026-01-02", "2026-11-07T10:00:00Z"]), "date");
  assert.equal(guessType(["yes", "No"]), "boolean");
  assert.equal(guessType(["acme.com", "https://beta.io/x"]), "url");
  assert.equal(guessType(["1", "two"]), "text");
  assert.equal(guessType(["", ""]), "text");
});

test("columns: blank and repeated headers get names; the name column is found", () => {
  const rows = parseCsv("Price,Title,,Title\n5,A,x,B");
  const cols = csvColumns(rows);
  assert.deepEqual(cols.map((c) => c.label), ["Price", "Title", "Column 3", "Title 2"]);
  assert.equal(nameColumn(cols), 1);
  assert.equal(nameColumn(csvColumns(parseCsv("Price,Sku\n5,a1"))), 1, "first text column");
});

test("rows become records by field key; nameless rows are left out", () => {
  const rows = parseCsv("Name,Price,Note\nA,5,\n,7,x\nB,,hi");
  assert.deepEqual(importRows(rows, 0, new Map([[1, "price"], [2, "note"]])), [
    { name: "A", values: { price: "5" } },
    { name: "B", values: { note: "hi" } },
  ]);
});

test("the file name becomes the object's name", () => {
  assert.equal(objectNameOf("product_list-2026.csv"), "Product list 2026");
  assert.equal(objectNameOf(".csv"), "Imported");
});

test("dotted numbers are not links; a Date column with day.month. is a date (GET-1187)", async () => {
  const { toIsoDate, cellValue } = await import("../src/lib/csvImport.ts");
  assert.equal(guessType(["2.11.7.234", "3.11.7.234"]), "text", "no letters after the last dot: not a link");
  assert.equal(guessType(["2.11.7.234", "3.11.7.234"], "Date First Engagement"), "date");
  assert.equal(guessType(["acme.com"]), "url");
  assert.equal(guessType(["2.11.2026", "13.1.2026"]), "date");
  assert.equal(guessType(["11/02/2026", "Nov 2, 2026", "2 November 2026"]), "date");
  assert.equal(guessType([], "Due date"), "date");
  assert.equal(guessType(["1", "2"], "Count"), "number");
  assert.equal(toIsoDate("2.11.2026"), "2026-11-02");
  assert.equal(toIsoDate("11/02/2026"), "2026-11-02");
  assert.equal(toIsoDate("13/02/2026"), "2026-02-13");
  assert.equal(toIsoDate("31.2.2026"), null);
  assert.equal(toIsoDate("2.11.7.234"), null, "not without the header's say-so");
  assert.equal(toIsoDate("2.11.7.234", true, 2026), "2026-11-02");
  assert.equal(cellValue("2.11.2026", "date"), "2026-11-02");
  assert.equal(cellValue("2.11.2026", "text"), "2.11.2026");
  const rows = parseCsv("Name,Date First Engagement\nA,2.11.2026");
  assert.deepEqual(importRows(rows, 0, new Map([[1, "d"]]), new Map([[1, "date"]])), [{ name: "A", values: { d: "2026-11-02" } }]);
});

test("email and phone columns are found and offered as types (GET-1217)", async () => {
  const { IMPORT_TYPES, cellValue } = await import("../src/lib/csvImport.ts");
  assert.ok(IMPORT_TYPES.some(([t]) => t === "email"));
  assert.ok(IMPORT_TYPES.some(([t]) => t === "phone"));
  assert.equal(guessType(["mara@northwind.example", "", "Theo@Fernpoint.example"]), "email");
  assert.equal(guessType(["mara@northwind.example", "not an email"]), "text", "mixed stays text");
  assert.equal(guessType(["+1 415 555 0123", "(415) 555-0199", "+44 20 7946 0958"]), "phone");
  assert.equal(guessType(["415-555-0123", "030 1234 5678"]), "phone");
  assert.equal(guessType(["4155550123", "4155550199"], "Mobile"), "phone", "a phone header beats a number guess");
  assert.equal(guessType(["4155550123", "4155550199"]), "number", "bare digits without a phone header stay a number");
  assert.equal(guessType(["12 345", "1 234"]), "text", "too few digits for a phone");
  assert.equal(guessType(["2026-11-02"], "Phone"), "date", "a date is never a phone");
  assert.equal(guessType([], "Phone number"), "phone");
  assert.equal(guessType([], "Work email"), "email");
  assert.equal(cellValue(" +1 415 555 0123 ", "phone"), " +1 415 555 0123 ", "the server checks it");
  const cols = csvColumns(parseCsv("Name,Email,Phone\nNorthwind,ops@northwind.example,+1 415 555 0123"));
  assert.deepEqual(cols.map((c) => c.type), ["text", "email", "phone"]);
});
