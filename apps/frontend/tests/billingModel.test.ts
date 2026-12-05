// Billing, Usage, the sidebar balances and the trial banner (GET-1447), pinned against the GET-1446
// contract's preview fixtures.
//
// Run: node --test apps/frontend/tests/billingModel.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  balanceAlerts, billingOff, breakdown, checkoutError, conversationsView, creditMeter, unlimited, credits, fillDays, levelOptions, meter, recentDays,
  totals, trialEnded, trialView, trialWallApplies, usageMeter, usd,
} from "../src/lib/billingModel.ts";
import { CONVERSATION_KINDS, CREDIT_CATEGORIES, USAGE_CATEGORIES, type BillingState } from "../src/lib/billingApi.ts";
import { LEVELS } from "../../../packages/core/src/planLevels.mjs";
import { billingState, usageDaily, PREVIEW_LEVELS } from "../preview/fixtures/billing.mjs";

const NOW = new Date(2026, 10, 19, 12, 0).getTime();
const DAY = 86_400_000;
const state = (kind?: string) => billingState(kind, NOW) as BillingState;

test("dollars: whole without cents, cents when there are any, a dash when missing", () => {
  assert.equal(usd(20), "$20");
  assert.equal(usd(3000), "$3,000");
  assert.equal(usd(12.4), "$12.40");
  assert.equal(usd(0.07), "$0.07");
  assert.equal(usd(26.599999), "$26.60");
  assert.equal(usd(null), "—");
  assert.equal(credits(32000), "32,000");
});

test("a meter: what is left of included plus top-up, low at a fifth, paused when out or told so", () => {
  const m = usageMeter(state().usage);
  assert.deepEqual(m, { total: 50, used: 23.4, remaining: 26.6, pct: 46.8, low: false, paused: false });
  assert.equal(meter({ included: 100, topup: 0, used: 85, remaining: 15, paused: false }).low, true);
  assert.equal(meter({ included: 100, topup: 0, used: 100, remaining: 0, paused: false }).paused, true);
  assert.equal(meter({ included: 100, topup: 0, used: 120, remaining: 0, paused: false }).pct, 100, "capped for the bar");
  assert.equal(meter({ included: 0, topup: 0, used: 0, remaining: 0, paused: false }).pct, 0);
  const low = state("low");
  assert.equal(usageMeter(low.usage).paused, true);
  assert.equal(creditMeter(low.credits).low, true);
});

test("breakdowns keep the contract's order, zero rows included, with shares", () => {
  const u = breakdown(state().usage.byCategory, USAGE_CATEGORIES);
  assert.deepEqual(u.rows.map((r) => r.key), ["reading", "backfill", "workflows", "brain", "signals"]);
  assert.equal(Math.round(u.total * 10) / 10, 23.4);
  assert.equal(u.rows[0].share, 47.9);
  const c = breakdown({ enrichment: 10 }, CREDIT_CATEGORIES);
  assert.deepEqual(c.rows.map((r) => [r.key, r.value, r.share]), [["enrichment", 10, 100], ["signals", 0, 0], ["research", 0, 0]]);
  assert.equal(breakdown(null, CREDIT_CATEGORIES).total, 0);
});

test("the trial: days left rounded up, then ended; a level means no trial", () => {
  const t = trialView(state("trial"), NOW);
  assert.equal(t?.daysLeft, 4);
  assert.equal(t?.ended, false);
  assert.equal(t?.usageUsd, 10);
  assert.equal(t?.credits, 1000);
  assert.equal(t?.conversations, 500);
  assert.equal(trialView({ level: null, trial: { active: true, endsAt: new Date(NOW + 2 * 3_600_000).toISOString(), usageUsd: 10, credits: 1000 } }, NOW)?.daysLeft, 1, "the last day reads 1");
  assert.equal(trialEnded(state("ended"), NOW), true);
  assert.equal(trialEnded({ level: null, trial: { active: true, endsAt: new Date(NOW - 1).toISOString(), usageUsd: 10, credits: 1000 } }, NOW), true, "past its end even if still marked active");
  assert.equal(trialView(state(), NOW), null);
  assert.equal(trialView({ level: PREVIEW_LEVELS[0], trial: { active: false, endsAt: "2026-01-01", usageUsd: 10, credits: 1000 } }, NOW), null);
  assert.equal(trialEnded(null), false);
});

test("the wall leaves Billing, Usage, Settings and Admin open", () => {
  for (const p of ["/billing", "/usage", "/settings", "/company/billing", "/admin/support"]) assert.equal(trialWallApplies(p), false, p);
  for (const p of ["/", "/companies", "/workflows"]) assert.equal(trialWallApplies(p), true, p);
});

test("Change level: catalogue order, current marked, up and down from here, Managed is a conversation", () => {
  const opts = levelOptions(state().levels, state().level, LEVELS);
  assert.deepEqual(opts.map((o) => [o.id, o.action]), [
    ["level_1", "downgrade"], ["level_2", "current"], ["white_glove", "talk"],
  ]);
  assert.equal(opts.find((o) => o.id === "white_glove")?.minimumMonths, 3);
  assert.equal(opts.find((o) => o.id === "level_2")?.priceUsd, 199);
  // Starter's way up is Team; past Team is a conversation (GET-1795).
  assert.deepEqual(levelOptions(state().levels, state("low").level, LEVELS).map((o) => o.action), ["current", "upgrade", "talk"]);
  // On the trial every self-serve level is an upgrade.
  assert.ok(levelOptions(state("trial").levels, null, LEVELS).filter((o) => o.id.startsWith("level_")).every((o) => o.action === "upgrade"));
  // Enterprise is drawn apart, never in the list.
  assert.ok(!levelOptions([...state().levels, { id: "enterprise", name: "Enterprise", priceUsd: null, includedUsageUsd: null, includedCredits: null }], null, LEVELS).some((o) => o.id === "enterprise"));
});

test("the preview levels are the catalogue's numbers", () => {
  for (const l of PREVIEW_LEVELS) {
    const c = LEVELS.find((x) => x.id === l.id)!;
    assert.deepEqual([l.name, l.priceUsd, l.includedConversations, l.includedUsageUsd, l.includedCredits], [c.name, c.priceUsd, c.includedConversations, c.includedUsageUsd, c.includedCredits], l.id);
  }
});

test("30 days: gaps filled with zeros, oldest first, totals and the latest days with spend", () => {
  const days = fillDays([{ date: "2026-11-19", usageUsd: 2, credits: 40 }, { date: "2026-11-10", usageUsd: 1.5, credits: 0 }], 30, NOW);
  assert.equal(days.length, 30);
  assert.equal(days[0].date, "2026-10-21");
  assert.equal(days[29].date, "2026-11-19");
  assert.deepEqual(totals(days), { usageUsd: 3.5, credits: 40 });
  assert.deepEqual(recentDays(days).map((d) => d.date), ["2026-11-19", "2026-11-10"]);
  const fixture = fillDays(usageDaily(30, NOW).days, 30, NOW);
  assert.equal(fixture.length, 30);
  assert.ok(totals(fixture).usageUsd > 0);
  assert.equal(recentDays(fixture, 7).length, 7);
});

test("alerts: the conversations meter only, paused at the allowance, low at 80%; dollars and credits never alert (GET-1795)", () => {
  assert.deepEqual(balanceAlerts(state()), []);
  assert.deepEqual(balanceAlerts(state("low")), [{ kind: "conversations", state: "paused" }]);
  const near = { ...state(), conversations: { ...state().conversations!, used: 1700, remaining: 300 } };
  assert.deepEqual(balanceAlerts(near), [{ kind: "conversations", state: "low" }]);
  // Usage spent and credits low on their own say nothing.
  assert.deepEqual(balanceAlerts({ ...state(), usage: state("low").usage, credits: { ...state().credits, remaining: 1 } }), []);
  assert.deepEqual(balanceAlerts({ ...state(), conversations: undefined }), [], "an older server: no alert");
  assert.deepEqual(balanceAlerts(null), []);
});

test("conversations: N of M this month, by kind in the contract's order, unlimited has no total (GET-1795)", () => {
  const c = conversationsView(state())!;
  assert.deepEqual([c.used, c.total, c.remaining, c.paused, c.low, c.unlimited], [312, 2000, 1688, false, false, false]);
  assert.equal(c.pct, 15.6);
  assert.equal(conversationsView(state("low"))!.paused, true);
  assert.equal(conversationsView(state("unlimited"))!.unlimited, true);
  assert.equal(conversationsView({ conversations: undefined }), null);
  const k = breakdown(state().conversations!.byKind, CONVERSATION_KINDS);
  assert.deepEqual(k.rows.map((r) => r.key), ["email", "slack", "meeting", "call"]);
  assert.equal(k.total, 312);
});

test("fixtures stay in the invented world", () => {
  const text = JSON.stringify([billingState("level", NOW), billingState("trial", NOW), usageDaily(30, NOW)]);
  assert.ok(!/@(?!.*\.example)/.test(text.replace(/"[^"]*\.example[^"]*"/g, "")), "no real email addresses");
  assert.ok(Date.parse(state("trial").trial!.endsAt) - NOW < 4 * DAY);
});

test("billing off, self-host and Enterprise: no balances to alert on, no top-ups (GET-1446 fields)", () => {
  assert.equal(billingOff(state("off")), true);
  assert.equal(billingOff({ self_hosted: true }), true);
  assert.equal(billingOff(state()), false);
  assert.equal(unlimited(state("unlimited")), true);
  assert.equal(unlimited(state()), false);
  assert.deepEqual(balanceAlerts(state("unlimited")), []);
  assert.deepEqual(balanceAlerts(state("off")), []);
  assert.deepEqual(balanceAlerts({ ...state("low"), unlimited: true }), []);
});

test("a refused checkout says why: White Glove and Enterprise are a conversation, a level with no price is not on sale", () => {
  assert.equal(checkoutError({ code: "talk_to_us", status: 400 }), "talkToUsError");
  assert.equal(checkoutError({ code: "level_not_configured", status: 503 }), "notOnSale");
  assert.equal(checkoutError({ code: "plan_not_configured", status: 503 }), "notOnSale");
  assert.equal(checkoutError({ code: "billing_disabled", status: 403 }), "notOnSale", "Stripe not connected yet");
  assert.equal(checkoutError({ code: "request_failed", status: 500 }), "checkoutFailed");
  assert.equal(checkoutError(null), "checkoutFailed");
});
