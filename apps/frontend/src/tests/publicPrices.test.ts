// No old public prices (GET-1443). Prices stay off until the new model launches, so the page
// search engines read, the Terms and the Get started plan line carry no price and no old billing
// unit (operations, records per month, active accounts).
//
// Run: node --test apps/frontend/src/tests/publicPrices.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { planFitLine } from "../lib/getStarted.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const html = read("../../index.html");
const terms = read("../pages/legal/TermsOfService.tsx");

const PRICE = /\$\s?\d|"price"\s*:|priceCurrency|"offers"/i;
const OLD_UNITS = /active accounts?|records per month|operations and records|\bops\b/i;

test("index.html has no prices, offers or old billing units", () => {
  assert.doesNotMatch(html, PRICE);
  assert.doesNotMatch(html, OLD_UNITS);
  assert.doesNotMatch(html, /How much does Root cost/);
});

test("index.html JSON-LD still parses", () => {
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  assert.ok(ld.find((o) => o["@type"] === "SoftwareApplication"));
  assert.ok(ld.find((o) => o["@type"] === "FAQPage"));
});

test("the Terms bill per workspace, with no old unit", () => {
  assert.doesNotMatch(terms, OLD_UNITS);
  assert.doesNotMatch(terms, /\$\s?\d/);
  assert.match(terms, /billed per workspace for the plan you choose/);
});

const SIZES = [{ id: "level_1", name: "Starter", conversations: 500 }, { id: "level_2", name: "Team", conversations: 2000 }];

test("the plan line recommends a plan by conversations, without a price or credits (GET-1799)", () => {
  const line = planFitLine({ monthly_conversations: 1600, sizes: SIZES, recommended: "level_2" });
  assert.ok(line);
  assert.equal(line.lead, "About 1,600 conversations a month.");
  assert.equal(line.rec, "Team fits.");
  assert.equal(line.level, "level_2");
  assert.doesNotMatch(`${line.lead} ${line.rec}`, /\$|credit/i);
});

test("the plan line sends a bigger month to Managed, and says nothing with nothing synced", () => {
  assert.deepEqual(planFitLine({ monthly_conversations: 3200, sizes: SIZES, recommended: "white_glove" })?.level, null);
  assert.equal(planFitLine({ monthly_conversations: 3200, sizes: SIZES, recommended: "white_glove" })?.rec, "Managed fits. Talk to us.");
  assert.equal(planFitLine({ monthly_conversations: 0, sizes: SIZES, recommended: "level_1" }), null);
});
