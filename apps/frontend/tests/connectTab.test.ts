import { test } from "node:test";
import assert from "node:assert/strict";
import { connectedPageUrl, KEY_PAGE, noteConnectKind } from "../src/lib/connectTab.ts";
import { NOTES } from "../src/lib/getStarted.ts";

test("a new-tab connect ends on our own page (GET-1350)", () => {
  assert.equal(connectedPageUrl("https://app.example.test"), "https://app.example.test/connected.html");
  assert.equal(connectedPageUrl("https://app.example.test/"), "https://app.example.test/connected.html");
});

test("Wispr signs in in a new tab; every other notetaker takes its key in the row", () => {
  for (const [id] of NOTES) assert.equal(noteConnectKind(id), id === "wispr" ? "signin" : "key", id);
  for (const [id] of NOTES) if (noteConnectKind(id) === "key") assert.ok(id in KEY_PAGE, `${id} says where its key is`);
});
