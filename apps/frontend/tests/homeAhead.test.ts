// Run: node --test apps/frontend/tests/homeAhead.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { newestTasks, nextMeetings } from "../src/lib/homeAhead.ts";

const NOW = Date.parse("2026-11-02T12:00:00Z");

test("meetings: past ones drop, soonest first, five at most", () => {
  const at = (h: number) => ({ when: new Date(NOW + h * 3_600_000).toISOString(), id: h });
  const got = nextMeetings([at(5), at(-1), at(1), at(2), at(3), at(4), at(6)], NOW);
  assert.deepEqual(got.map((m) => m.id), [1, 2, 3, 4, 5]);
});

test("tasks: the five newest, and the input is left alone", () => {
  const at = (d: number) => ({ recorded_at: `2026-10-0${d}T00:00:00Z`, id: d });
  const input = [at(1), at(6), at(3), at(2), at(5), at(4)];
  assert.deepEqual(newestTasks(input).map((t) => t.id), [6, 5, 4, 3, 2]);
  assert.equal(input[0].id, 1);
});

test("a coming meeting opens its account, else the person, else nothing (GET-1141)", async () => {
  const { meetingHref } = await import("../src/lib/homeAhead.ts");
  assert.equal(meetingHref({ company_id: "c1", entity_id: "p1" }), "/companies/c1");
  assert.equal(meetingHref({ company_id: null, entity_id: "p1" }), "/contacts/p1");
  assert.equal(meetingHref({}), null);
});
