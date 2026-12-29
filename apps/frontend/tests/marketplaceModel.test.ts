// The Integrations marketplace's sections and Recommended board (GET-1934), pinned.
//
// Run: node --test apps/frontend/tests/marketplaceModel.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MARKET_SECTIONS, OUTLOOK_SOON, marketLine, RECOMMENDED, marketSectionOf, marketplaceSections, recommendedTools, withComingSoon,
} from "../src/components/integrations/marketplaceModel.ts";

const P = (name: string, display_name: string, category: string | null, description: string | null = null) =>
  ({ name, display_name, category, description });

const CATALOGUE = [
  P("gmail_oauth", "Gmail", "communication"),
  P("google_calendar", "Google Calendar", "communication"),
  P("granola", "Granola", "meetings"),
  P("fathom", "Fathom", "meetings"),
  P("fireflies", "Fireflies.ai", "meetings"),
  P("wispr", "Wispr Flow", "meetings"),
  P("cal_com", "Cal.com", "meetings"),
  P("calendly", "Calendly", "meetings"),
  P("hubspot", "HubSpot", "crm"),
  P("pipedrive", "Pipedrive", "crm"),
  P("slack", "Slack", "communication"),
  P("smtp", "Custom SMTP / IMAP", "communication"),
  P("posthog", "PostHog", "analytics"),
  P("root", "Root", "self"),
  P("linear", "Linear", "productivity"),
  P("stripe", "Stripe", "billing"),
  P("apollo", "Apollo.io", "enrichment"),
  P("airtable", "Airtable", "database"),
];
const byName = (n: string) => CATALOGUE.find((p) => p.name === n)!;

test("each tool sits in its section", () => {
  assert.equal(marketSectionOf(byName("gmail_oauth")), "google");
  assert.equal(marketSectionOf(byName("google_calendar")), "google");
  assert.equal(marketSectionOf(byName("granola")), "notes");
  assert.equal(marketSectionOf(byName("wispr")), "notes");
  // A booking page is scheduling, not a note-taker, though the catalogue files it under meetings.
  assert.equal(marketSectionOf(byName("cal_com")), "scheduling");
  assert.equal(marketSectionOf(byName("calendly")), "scheduling");
  assert.equal(marketSectionOf(byName("hubspot")), "crm");
  assert.equal(marketSectionOf(byName("slack")), "communication");
  assert.equal(marketSectionOf(byName("smtp")), "communication");
  assert.equal(marketSectionOf(byName("posthog")), "analytics");
  assert.equal(marketSectionOf(byName("root")), "analytics");
  assert.equal(marketSectionOf(byName("linear")), "product");
  assert.equal(marketSectionOf(byName("stripe")), "billing");
  assert.equal(marketSectionOf(byName("apollo")), "enrichment");
  assert.equal(marketSectionOf(byName("airtable")), "other");
  assert.equal(marketSectionOf(OUTLOOK_SOON), "microsoft");
  assert.equal(marketSectionOf(P("mystery", "Mystery", null)), "other");
});

test("sections come in the page's order, empty ones dropped, nothing lost", () => {
  const out = marketplaceSections(CATALOGUE, "");
  const keys = out.map((s) => s.key);
  const order = MARKET_SECTIONS.map((s) => s.key);
  assert.deepEqual(keys, order.filter((k) => keys.includes(k)));
  assert.equal(keys.includes("microsoft"), false);
  assert.equal(out.reduce((n, s) => n + s.tools.length, 0), CATALOGUE.length);
  assert.deepEqual(out.find((s) => s.key === "notes")!.tools.map((t) => t.name), ["granola", "fathom", "fireflies", "wispr"]);
});

test("search narrows every section and matches a section's title", () => {
  const hub = marketplaceSections(CATALOGUE, "hub");
  assert.deepEqual(hub.map((s) => s.key), ["crm"]);
  assert.deepEqual(hub[0].tools.map((t) => t.name), ["hubspot"]);
  const notes = marketplaceSections(CATALOGUE, "note-taker");
  assert.deepEqual(notes.map((s) => s.key), ["notes"]);
  assert.equal(notes[0].tools.length, 4);
  assert.deepEqual(marketplaceSections(CATALOGUE, "zzz"), []);
});

test("Recommended is calendar, email and the note-takers, in that order, Outlook as coming soon", () => {
  assert.deepEqual(RECOMMENDED, ["google_calendar", "gmail_oauth", "outlook", "granola", "fathom"]);
  const all = withComingSoon(CATALOGUE);
  assert.deepEqual(recommendedTools(all).map((t) => t.name), RECOMMENDED);
  // A tool the catalogue does not offer (hidden on this install) is left out, not invented.
  assert.deepEqual(recommendedTools(CATALOGUE.filter((p) => p.name !== "fathom")).map((t) => t.name), ["google_calendar", "gmail_oauth", "granola"]);
  assert.equal(OUTLOOK_SOON.coming_soon, true);
});

test("Outlook is added once, and never over a real Outlook connector", () => {
  assert.equal(withComingSoon(CATALOGUE).filter((p) => p.name === "outlook").length, 1);
  const real = [...CATALOGUE, P("outlook", "Outlook", "communication")];
  const merged = withComingSoon(real);
  assert.equal(merged.filter((p) => p.name === "outlook").length, 1);
  assert.equal((merged.find((p) => p.name === "outlook") as { coming_soon?: boolean }).coming_soon, undefined);
  assert.equal(withComingSoon([...CATALOGUE, P("outlook_oauth", "Outlook", "communication")]).some((p) => p.name === "outlook"), false);
});

test("every row has a line of its own, never a bare category", () => {
  for (const p of CATALOGUE) assert.notEqual(marketLine(p), "Other", p.name);
  assert.equal(marketLine(byName("slack")), "The channels you pick, and posts from your automations");
  assert.equal(marketLine(byName("hubspot")), "Companies, contacts and deals");
  assert.equal(marketLine(P("hubspot", "HubSpot", "crm", "Our own words")), "Our own words");
  assert.equal(marketLine(P("mystery", "Mystery", null)), "Other");
});
