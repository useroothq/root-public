// Connect a source from the chat (GET-1676): the first-run gate lets /connect/:slug through, the slugs
// the API hands out all resolve, and a signed-out visitor comes back to the same link.
//
// Run: node --test apps/frontend/src/tests/connectSources.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstRunAllows, isConnectPath, resolveConnectSlug, signInPathFor } from "../lib/connectSources.ts";
import { CONNECT_CHOICES } from "../../../api/src/lib/setupSteps.mjs";

test("the first-run gate lets a connect link through, and nothing else but /welcome", () => {
  assert.equal(firstRunAllows("/welcome"), true);
  assert.equal(firstRunAllows("/connect/gmail"), true);
  assert.equal(firstRunAllows("/connect/notetaker/"), true);
  for (const p of ["/", "/settings", "/connect", "/connect/", "/connect/gmail/extra", "/brain", "/welcome/x"]) {
    assert.equal(firstRunAllows(p), false, p);
  }
});

test("every link the API hands out resolves to a source or a choice", () => {
  const groups = CONNECT_CHOICES as Record<string, { open: string; choices: [string, string][] }>;
  for (const g of Object.values(groups)) {
    assert.ok(resolveConnectSlug(g.open), g.open);
    for (const [slug, label] of g.choices) {
      const r = resolveConnectSlug(slug);
      assert.equal(r?.kind, "source", slug);
      assert.equal(r && r.kind === "source" ? r.label : null, label);
    }
  }
});

test("a slug names the catalogue's provider; aliases and case are forgiven", () => {
  const provider = (s: string) => { const r = resolveConnectSlug(s); return r?.kind === "source" ? r.provider : null; };
  assert.equal(provider("gmail"), "gmail_oauth");
  assert.equal(provider("Google"), "gmail_oauth");
  assert.equal(provider("calendar"), "google_calendar");
  assert.equal(provider("google-calendar"), "google_calendar");
  assert.equal(provider("hubspot"), "hubspot");
  assert.equal(provider("fireflies"), "fireflies");
});

test("a kind of source asks which one; an unknown slug is null", () => {
  const g = resolveConnectSlug("notetaker");
  assert.equal(g?.kind, "group");
  assert.deepEqual(g?.kind === "group" ? g.choices.map((c) => c.slug) : [], ["granola", "fireflies", "fathom"]);
  assert.equal(resolveConnectSlug("myspace"), null);
  assert.equal(resolveConnectSlug(""), null);
  assert.equal(resolveConnectSlug(undefined), null);
});

test("signed out on a connect link: sign in, then back to the same link", () => {
  assert.equal(signInPathFor("/connect/hubspot", "?from=chat"), `/login?redirect=${encodeURIComponent("/connect/hubspot?from=chat")}`);
  assert.equal(signInPathFor("/settings"), "/login");
  assert.ok(isConnectPath("/connect/granola"));
});
