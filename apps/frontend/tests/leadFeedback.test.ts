// The line above a Play's lead table (GET-1524). Run: node --test tests/leadFeedback.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { feedbackLine } from "../src/lib/leadFeedback.ts";

test("before any thumb, it says what the thumbs are for", () => {
  assert.match(feedbackLine({ kept: 0, dropped: 0, total: 0, floor: 10, enough: false }), /Brain learns who to look for/);
});

test("below the floor it counts down, so three thumbs and nothing happening is expected", () => {
  assert.equal(feedbackLine({ kept: 2, dropped: 1, total: 3, floor: 10, enough: false }), "2 kept · 1 dropped. 7 more and your Brain starts suggesting who to look for.");
});

test("at the floor it says where the learning shows up", () => {
  assert.match(feedbackLine({ kept: 7, dropped: 3, total: 10, floor: 10, enough: true }), /^7 kept · 3 dropped\. .*suggestions in the Brain/);
});
