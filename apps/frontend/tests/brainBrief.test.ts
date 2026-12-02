// The pop-ups show a short line per ICP, persona and competitor, never the whole file (GET-1533).
import { test } from "node:test";
import assert from "node:assert/strict";
import { briefOf, withBrief, BRIEF_MAX } from "../src/lib/brainBrief.ts";

test("a summary in the front matter wins", () => {
  const text = '---\ntitle: CRO\nsummary: "Owns the number and the forecast."\n---\n\n## Role\n\nThe CRO, VP level.\n\n## Problems\n\n- Deals slip without warning.\n';
  assert.equal(briefOf("brain/personas/cro.md", text), "Owns the number and the forecast.");
});

test("an Overview or Summary section is used when there is one", () => {
  assert.equal(briefOf("brain/competitors/beacon.md", "# Beacon\n\n## Overview\n\nEvent analytics for product teams.\n\n## Where they're strong\n\n- Charts\n"), "Event analytics for product teams.");
});

test("a plain body: its first one or two sentences, markdown stripped", () => {
  assert.equal(briefOf("brain/notes/x.md", "# Title\n\nWe sell **usage analytics** to [product teams](https://x.example). Buyers want answers. A third sentence."),
    "We sell usage analytics to product teams. Buyers want answers.");
});

test(`a long text is cut at a sentence boundary, ${BRIEF_MAX} characters at most`, () => {
  const a = "A".repeat(120) + " ends here.";
  const b = "B".repeat(120) + " also ends.";
  assert.equal(briefOf("brain/notes/x.md", `${a} ${b}`), a, "the second sentence would go past the limit");
  const one = briefOf("brain/notes/x.md", "word ".repeat(80));
  assert.ok(one.length <= BRIEF_MAX && one.endsWith("…"), "one long sentence is cut at a word, with an ellipsis");
});

// The shapes the live research writes (packages/core/src/brain/setup.mjs, icp and competitors steps).

test("the ICP: its Best fit line", () => {
  const icp = "**Best fit:** B2B SaaS with 50 to 500 people, product-led with a sales team. They run HubSpot or Salesforce.\n\n**Buying path:** RevOps finds it, the CRO signs.\n\n**Not a fit:** Agencies.";
  assert.equal(briefOf("brain/icp/core.md", icp), "B2B SaaS with 50 to 500 people, product-led with a sales team. They run HubSpot or Salesforce.");
});

test("an ICP segment: its first line and why they buy", () => {
  const seg = "B2B SaaS · 50–200 employees, 5–20 in sales · North America\n\n## Why they buy\n\nReps stop logging calls once the team passes ten. Leaders lose the forecast.\n\n## Tools they already use\n\n- HubSpot\n";
  assert.equal(briefOf("brain/icp/series-a-saas.md", seg), "B2B SaaS · 50–200 employees, 5–20 in sales · North America. Reps stop logging calls once the team passes ten.");
});

test("a persona (fields as sections): the one problem they care about most", () => {
  const p = "## Role\n\nVP who owns the CRM, pipeline reporting and the tools budget.\n\n## Titles\n\n- Head of RevOps\n\n## Problems\n\n- Reps skip logging calls, so the pipeline is wrong by Friday.\n- Every tool wants another seat.\n\n## How they buy\n\nRuns a two-week trial.";
  assert.equal(briefOf("brain/personas/head-of-revops.md", p), "Reps skip logging calls, so the pipeline is wrong by Friday.");
  assert.equal(briefOf("brain/personas/x.md", "## Role\n\nOwns the CRM.\n"), "Owns the CRM.", "no problems: the role");
});

test("a competitor: what they are, and how we win", () => {
  const c = "Gong records and transcribes sales calls for enterprise teams.\n\n## Where they're strong\n\n- Call search\n- Coaching\n\n## Where they're weak\n\n- Price\n\n## How we win\n\nWe work in the rep's own agent, with no seat per rep. Setup takes a day.";
  assert.equal(briefOf("brain/competitors/gong.md", c), "Gong records and transcribes sales calls for enterprise teams. We work in the rep's own agent, with no seat per rep.");
});

test("editing the short line sets the summary and keeps the whole file", () => {
  const c = "---\ntitle: Gong\nsection: competitors\n---\n\nGong records calls.\n\n## How we win\n\nNo seats.\n";
  const out = withBrief(c, "Call recorder for big teams; we win on price.");
  assert.equal(briefOf("brain/competitors/gong.md", out), "Call recorder for big teams; we win on price.");
  assert.match(out, /^---\ntitle: Gong\nsection: competitors\nsummary: "Call recorder for big teams; we win on price\."\n---\n\nGong records calls\.\n\n## How we win\n\nNo seats\.\n$/);
  assert.equal(briefOf("brain/competitors/gong.md", withBrief(out, "Second edit.")), "Second edit.", "editing again replaces it");
  assert.match(withBrief("Plain body.", "Short."), /^---\nsummary: "Short\."\n---\n\nPlain body\.$/);
});
