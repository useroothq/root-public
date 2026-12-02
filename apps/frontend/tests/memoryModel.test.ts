// The Memory tab's table (GET-1152): the source filters and their counts, the standing dot, the
// source's tool, where a row opens and the date. Invented names only.
//
// Run: node --test apps/frontend/tests/memoryModel.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterMemory, memoryCounts, memoryWhen, mentionStanding, newestFirst, quoteTitle, sourceHref, sourceSystem, sourceTitle,
  type MemoryRowView,
} from "../src/components/memory/memoryModel.ts";

const row = (over: Partial<MemoryRowView> = {}): MemoryRowView => ({
  id: "m1", about_entity_id: "p1", spoken_name: "Thea", said_at: "2026-10-29T09:55:00Z", share: "main", standing: "first_hand",
  why: "Owns the renewal", quote: "Thea wants the draft", speaker: "Avery", lines: { start: 41, end: 44 }, tier: "linked",
  source: { kind: "meeting", id: "source://fireflies/abc", channel: "call", title: "Renewal sync", document_id: "d1" }, ...over,
});

test("filters by source, with a count for each tab", () => {
  const rows = [row(), row({ id: "m2", source: { kind: "activity", id: "a1", channel: "email", title: null } }), row({ id: "m3", source: { kind: "activity", id: "a2", channel: "slack", title: "#deals" } })];
  assert.deepEqual(filterMemory(rows, "email").map((r) => r.id), ["m2"]);
  assert.deepEqual(filterMemory(rows, "all").map((r) => r.id), ["m1", "m2", "m3"]);
  assert.deepEqual(memoryCounts(rows), { all: 3, calls: 1, email: 1, dms: 0, slack: 1, agents: 0 });
});

test("newest first, a row with no date last", () => {
  const rows = [row({ id: "a", said_at: "2026-10-01T00:00:00Z" }), row({ id: "b", said_at: null }), row({ id: "c", said_at: "2026-10-30T00:00:00Z" })];
  assert.deepEqual(newestFirst(rows).map((r) => r.id), ["c", "a", "b"]);
});

test("the dot says Main, Aside or Hearsay", () => {
  assert.equal(mentionStanding({ share: "main", standing: "first_hand" }), "Main");
  assert.equal(mentionStanding({ share: "aside", standing: "first_hand" }), "Aside");
  assert.equal(mentionStanding({ share: "main", standing: "hearsay" }), "Hearsay");
  assert.equal(mentionStanding({ share: "aside", standing: "relayed" }), "Hearsay");
});

test("the source shows its tool and its title", () => {
  assert.equal(sourceSystem(row().source), "Fireflies");
  assert.equal(sourceSystem({ kind: "meeting", id: "source://wispr/x", channel: "call", title: null }), "Wispr Flow");
  assert.equal(sourceSystem({ kind: "activity", id: "a1", channel: "email", title: null }), "Gmail");
  assert.equal(sourceSystem({ kind: "activity", id: "a1", channel: "agent", title: null }), "Agent");
  assert.equal(sourceTitle({ kind: "activity", id: "a1", channel: "email", title: null }), "Email");
  assert.equal(sourceTitle(row().source), "Renewal sync");
});

test("a row opens its document at the lines; without one it opens nothing", () => {
  assert.equal(sourceHref(row()), "/artifacts/pages/d1#L41");
  assert.equal(sourceHref(row({ lines: null })), "/artifacts/pages/d1");
  assert.equal(sourceHref(row({ source: { kind: "activity", id: "a1", channel: "email", title: null } })), null);
});

test("the full quote on hover, with who and where; the date as the Signals table writes it", () => {
  assert.equal(quoteTitle(row()), "“Thea wants the draft” · Avery · Lines 41–44");
  assert.equal(quoteTitle(row({ quote: null, speaker: null, lines: null })), undefined);
  assert.match(memoryWhen("2026-10-29T09:55:00"), /^Oct 29, \d{2}:\d{2} (AM|PM)$/);
  assert.equal(memoryWhen(null), "");
});
