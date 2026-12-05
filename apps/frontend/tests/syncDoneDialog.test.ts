// The sync-done dialog (GET-1799): it says how many days of history Root reads and starts it. No
// price, usage estimate or dollar figure, and no backfill quote.
//
// Run: node --test apps/frontend/tests/syncDoneDialog.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/components/SyncDoneDialog.tsx", import.meta.url), "utf8");
// What renders: the source less its comments.
const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("no prices, dollars, usage estimates or credits in the dialog", () => {
  assert.doesNotMatch(code, /\$\{?\s*usd|"\$|`\$[^{]/, "no dollar figures");
  assert.doesNotMatch(code, /backfill-quote/, "no quote is asked for");
  assert.doesNotMatch(code, /usageMeter|usage left|from usage|About \$|Price unavailable|Counting…/);
  assert.doesNotMatch(code, /credit/i);
  assert.doesNotMatch(code, /\bFree\b/);
});

test("it says the plan's window and starts it", () => {
  assert.match(code, /Your last \{days\} days first/);
  assert.match(code, /Root reads your last \{days\} days/);
  assert.match(code, /backfillDays \?\? 90/);
  assert.match(code, /\/api\/backfill\/confirm/);
  assert.match(code, /doesn't count toward this month's conversations/);
});
