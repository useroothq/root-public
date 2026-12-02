// The website offered when a workspace has none (GET-1087), pinned.
//
// Run: node --test apps/frontend/tests/ownDomain.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestedDomain } from "../src/lib/ownDomain.ts";

test("the work domain most tools sign in on, never free mail or a school", () => {
  assert.equal(suggestedDomain([
    { account_email: "ines@fernpoint.example" }, { account_email: "ines@fernpoint.example" },
    { account_email: "ines@personal-mail.example" }, { account_email: "ih21@state.edu" }, { account_email: "ines@gmail.com" },
  ]), "fernpoint.example");
  assert.equal(suggestedDomain([{ account_email: "ines@gmail.com" }, { account_email: "ih21@state.edu" }, {}]), null);
});
