// Deal pages (GET-1008) are open source since GET-1722: every deal opens as its own page, on every
// plan and on self-host, and the route is the public app's own.
//
// Run: node --test apps/frontend/tests/dealPages.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dealPagePath } from "../src/lib/dealPages.ts";

const src = join(dirname(fileURLToPath(import.meta.url)), "../src");

test("a deal's page is its own address under Deals; an implied deal is addressed by its account", () => {
  assert.equal(dealPagePath("acme-co", "d1"), "/deals/d1");
  assert.equal(dealPagePath("acme-co", "account"), "/deals/acme-co");
});

test("the deal page's code is in the public tree", () => {
  for (const f of ["pages/Deal.tsx", "components/deals/DealDetailView.tsx", "components/deals/DealOverviewCard.tsx", "components/deals/DealPane.tsx", "components/deals/stageChoices.ts"]) {
    assert.equal(existsSync(join(src, f)), true, `${f} is missing`);
  }
});

test("the public app routes the deal page itself, and the old address inside the account forwards to it", () => {
  const routes = readFileSync(join(src, "components/AppRoutes.tsx"), "utf8");
  assert.match(routes, /import\("@\/pages\/Deal"\)/);
  assert.match(routes, /<Route path="\/deals\/:dealId" element=\{<RequiresFeature feature="accounts"><Suspense fallback=\{<MinimalLoader \/>\}><Deal \/><\/Suspense><\/RequiresFeature>\} \/>/);
  assert.match(routes, /<Route path="\/accounts\/:id\/deals\/:dealId" element=\{<Suspense fallback=\{<MinimalLoader \/>\}><DealRedirect \/><\/Suspense>\} \/>/);
});
