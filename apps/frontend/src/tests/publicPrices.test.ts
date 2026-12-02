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

test("the plan line recommends a size without a price", () => {
  const line = planFitLine({ monthly_credits: 1600, sizes: [{ credits: 2000, price_usd: 99 }], recommended_credits: 2000 });
  assert.ok(line);
  assert.equal(line.credits, 2000);
  assert.doesNotMatch(`${line.lead} ${line.rec}`, /\$/);
});

test("the plan line still shows when the API sends no price", () => {
  const line = planFitLine({ monthly_credits: 1600, sizes: [{ credits: 2000 }], recommended_credits: 2000 });
  assert.ok(line);
  assert.equal(line.rec, "Recommended: 2,000 credits.");
});
