// The record Profile filters its Pulse as Memory does (GET-1358): Groups, Tags and Find, and the
// topic pane's Timeline and Key people built from the record's points.
//
// Run: node --test apps/frontend/tests/pulseFilters.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { filterTopics, groupOf, toggleGroup, topicKeyPeople, topicTimeline, type Belief, type Topic } from "../src/components/memory/pulseFilters.ts";

const belief = (id: string, text: string, at: string, extra: Partial<Belief> = {}): Belief => ({
  id, text, proof_count: 1, first_said_at: at, last_said_at: at, history: [], sources: [], ...extra,
});
const topic = (id: string, name: string, extra: Partial<Topic> = {}): Topic => ({
  id, name, description: null, last_said_at: "2026-11-01", fact_count: 1, beliefs: [], ...extra,
});

const topics: Topic[] = [
  topic("t1", "Family", { kind: "record", beliefs: [belief("b1", "Two kids at school", "2026-10-01")] }),
  topic("t2", "Pricing", { kind: "shared", group: "Product", beliefs: [belief("b2", "Wants a yearly plan", "2026-11-01", { tags: ["pricing"] })] }),
  topic("t3", "Lumen rollout", { kind: "shared", group: "Company", description: "Moving the team to Lumen", beliefs: [belief("b3", "Pilot starts in March", "2026-11-02", { tags: ["milestone"] })] }),
  topic("t4", "Misc", { kind: "shared", group: null }),
];

test("a record's own topics are Personal; a shared one without a group is Other", () => {
  assert.equal(groupOf(topics[0], "Personal", "Other"), "Personal");
  assert.equal(groupOf(topics[1], "Personal", "Other"), "Product");
  assert.equal(groupOf(topics[3], "Personal", "Other"), "Other");
});

test("Groups: null is every group; toggling the last one off returns to null", () => {
  const all = ["Company", "Personal", "Product"];
  const one = toggleGroup(null, all, "Product");
  assert.deepEqual([...one!].sort(), ["Company", "Personal"]);
  assert.equal(toggleGroup(one, all, "Product"), null);
  const ids = (g: Set<string> | null) => filterTopics(topics, { groups: g, kinds: new Set(), search: "" }).map(t => t.id);
  assert.deepEqual(ids(null), ["t1", "t2", "t3", "t4"]);
  assert.deepEqual(ids(new Set(["Personal"])), ["t1"]);
});

test("Tags keep topics with a point of that kind", () => {
  const ids = filterTopics(topics, { groups: null, kinds: new Set(["pricing", "milestone"]), search: "" }).map(t => t.id);
  assert.deepEqual(ids, ["t2", "t3"]);
});

test("Find matches a topic's name, its description, or one of its points", () => {
  const find = (s: string) => filterTopics(topics, { groups: null, kinds: new Set(), search: s }).map(t => t.id);
  assert.deepEqual(find("PRIC"), ["t2"]);
  assert.deepEqual(find("moving the team"), ["t3"]);
  assert.deepEqual(find("kids"), ["t1"]);
  assert.deepEqual(find("  "), ["t1", "t2", "t3", "t4"]);
  assert.deepEqual(find("nothing like this"), []);
});

test("Timeline: each point and its earlier versions, newest first, once each", () => {
  const t = topic("x", "Budget", { beliefs: [
    belief("a", "Budget is 40k", "2026-11-03", { history: [{ text: "Budget is 25k", last_said_at: "2026-09-01", changed_at: "2026-11-03" }] }),
    belief("b", "Finance signs off", "2026-10-01"),
    belief("c", "Budget is 25k", "2026-08-01"),
  ] });
  assert.deepEqual(topicTimeline(t), [
    { at: "2026-11-03", text: "Budget is 40k" },
    { at: "2026-10-01", text: "Finance signs off" },
    { at: "2026-09-01", text: "Budget is 25k" },
  ]);
  assert.equal(topicTimeline(t, 2).length, 2);
});

test("Key people come from who said the points, people only, most first", () => {
  const avery = { id: "p1", name: "Avery Holt", kind: "person" as const };
  const lena = { id: "p2", name: "Lena Ward", kind: "person" as const };
  const t = topic("x", "Rollout", { beliefs: [
    belief("a", "One", "2026-11-01", { from: [avery, lena] }),
    belief("b", "Two", "2026-11-02", { from: [lena, { id: "c1", name: "Harborline", kind: "company" }] }),
  ] });
  assert.deepEqual(topicKeyPeople(t).map(x => [x.person.id, x.count]), [["p2", 2], ["p1", 1]]);
  assert.deepEqual(topicKeyPeople(topic("y", "None")), []);
});
