// Inbox Commitments pure helpers (GET-1943).
// Run: node --test apps/frontend/src/tests/inboxCommitments.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLinearInput, safeHref, buildAgentPrompt, splitTaskId } from "../components/inbox/commitmentHelpers.ts";

test("parseLinearInput parses keys and Linear URLs, deduplicates, and flags invalid tokens", () => {
  assert.deepEqual(
    parseLinearInput("get-1941, https://linear.app/getassetly/issue/GET-1942/routing GET-1941 bad-token"),
    { keys: ["GET-1941", "GET-1942"], invalid: ["bad-token"] },
  );
});

test("safeHref permits only http(s) and single-slash relative URLs", () => {
  assert.equal(safeHref("https://linear.app/issue/GET-1943"), "https://linear.app/issue/GET-1943");
  assert.equal(safeHref("/documents/123"), "/documents/123");
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("//evil.example/x"), null);
});

test("splitTaskId splits on first colon only", () => {
  assert.deepEqual(splitTaskId("1111:action_item.email_a:b"), { entityId: "1111", property: "action_item.email_a:b" });
  assert.equal(splitTaskId("no-colon"), null);
});

test("buildAgentPrompt includes commitment title, linked Linear keys, and Root MCP task_id", () => {
  const out = buildAgentPrompt({
    id: "11111111-1111-4111-8111-111111111111:action_item.internal_granola_1_0_0",
    title: "Ship Inbox Commitments view",
    company: "Root",
    internal: true,
    source_title: "Product Sync",
    linear_issues: ["GET-1943"],
    progress_note: "PR 3 in flight",
    quote: "Let us close the loop inside Inbox",
  });
  assert.match(out, /Work on this commitment: Ship Inbox Commitments view/);
  assert.match(out, /Linked Linear issues: GET-1943/);
  assert.match(out, /action "update", id "11111111-1111-4111-8111-111111111111:action_item\.internal_granola_1_0_0"/);
});
