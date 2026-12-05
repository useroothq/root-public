// The conversations meter (GET-1795): one number a customer sees, counted from the read ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isCountedRead, conversationKind, countConversations, conversationMeter, ceilingUsd, CEILING_USD_PER_CONVERSATION, usageFromDailyRows,
} from '../src/meters.mjs';
import { LEVELS, TRIAL, allowanceOf, resolvePlan, planDisplayName } from '../src/planLevels.mjs';

const START = '2026-12-01T00:00:00.000Z';
const END = '2027-01-01T00:00:00.000Z';
const row = (over) => ({ source: 'gmail', external_id: 'gmail_t1', observed_at: '2026-12-05T10:00:00Z', ...over });

test('each conversation counts once, whatever its kind or length', () => {
  const rows = [
    row({ external_id: 'gmail_t1', last_message_at: '2026-12-05T09:00:00Z' }),
    row({ source: 'slack', external_id: 'slack_read_a' }),
    row({ source: 'fellow', external_id: 'read_source://fellow/1', kind: 'meeting', said_at: '2026-12-04T15:00:00Z' }),
    row({ source: 'ringcentral', external_id: 'read_source://ringcentral/9', kind: 'call' }),
    // The same thread twice (two workspaces' pages, an overlap): still one.
    row({ external_id: 'gmail_t1' }),
  ];
  const c = countConversations(rows, START, END);
  assert.equal(c.used, 4);
  assert.deepEqual(c.byKind, { email: 1, slack: 1, meeting: 1, call: 1 });
});

test('own-plan reads and the history backfill do not count', () => {
  assert.equal(isCountedRead(row({ own_model: true })), false);
  assert.equal(isCountedRead(row({ own_model: 'true' })), false);
  assert.equal(isCountedRead(row({ backfill: 'true' })), false);
  // A thread that went quiet in September and was read now is history.
  assert.equal(isCountedRead(row({ last_message_at: '2026-09-01T00:00:00Z' })), false);
  assert.equal(isCountedRead(row({ said_at: '2026-10-01T00:00:00Z', source: 'fellow' })), false);
  // A reply a few days ago is this month's.
  assert.equal(isCountedRead(row({ last_message_at: '2026-12-01T00:00:00Z' })), true);
  // An old ledger row with no dates still counts.
  assert.equal(isCountedRead(row({})), true);
});

test('only reads inside the window count', () => {
  const rows = [row({ external_id: 'a', observed_at: '2026-11-30T23:59:59Z' }), row({ external_id: 'b' }), row({ external_id: 'c', observed_at: END })];
  assert.equal(countConversations(rows, START, END).used, 1);
});

test('kinds', () => {
  assert.equal(conversationKind({ source: 'gmail' }), 'email');
  assert.equal(conversationKind({ source: 'slack' }), 'slack');
  assert.equal(conversationKind({ source: 'hubspot', kind: 'call' }), 'call');
  assert.equal(conversationKind({ source: 'granola', kind: 'meeting' }), 'meeting');
});

test('the meter pauses at the allowance, and null is no limit', () => {
  assert.deepEqual(
    { ...conversationMeter({ included: 500, used: 120 }), byKind: undefined },
    { included: 500, used: 120, remaining: 380, paused: false, unlimited: false, byKind: undefined },
  );
  assert.equal(conversationMeter({ included: 500, used: 500 }).paused, true);
  assert.equal(conversationMeter({ included: 0, used: 0 }).paused, true);
  const open = conversationMeter({ included: null, used: 9000 });
  assert.equal(open.unlimited, true);
  assert.equal(open.paused, false);
});

test('the hidden ceiling: $0.15 a conversation plus the level\'s usage room, none where conversations are unlimited', () => {
  assert.equal(CEILING_USD_PER_CONVERSATION, 0.15);
  assert.equal(ceilingUsd({ conversations: 500, usageUsd: 20 }), 95);     // Starter
  assert.equal(ceilingUsd({ conversations: 2_000, usageUsd: 80 }), 380);  // Team
  assert.equal(ceilingUsd({ conversations: null, usageUsd: 500 }), null); // Managed
  assert.equal(ceilingUsd({ conversations: 0, usageUsd: 0 }), 0);          // no plan
  assert.equal(ceilingUsd(null), null);
  // Every category counts against it, own-model runs at zero.
  const u = usageFromDailyRows([
    { day: '2026-12-02', feature: 'meeting-signals-extract', request_kind: null, model: 'kimi', cost_usd: 1 },
    { day: '2026-12-02', feature: 'meeting-signals-extract', request_kind: 'backfill', model: 'kimi', cost_usd: 1 },
    { day: '2026-12-02', feature: 'automation-handoff', request_kind: 'automation-run', model: 'kimi', cost_usd: 1 },
    { day: '2026-12-02', feature: 'meeting-signals-extract', request_kind: null, model: 'own-model', cost_usd: 3 },
  ], Date.parse('2026-12-05T00:00:00Z'));
  assert.equal(u.spends.reduce((s, x) => s + x.amount, 0), 15, 'three $1 calls at 5x, the own-model run free');
});

test('the catalogue: Starter 500, Team 2,000 at $199, Managed set per customer', () => {
  const by = Object.fromEntries(LEVELS.map((l) => [l.id, l]));
  assert.equal(by.level_1.name, 'Starter');
  assert.equal(by.level_1.includedConversations, 500);
  assert.equal(by.level_2.name, 'Team');
  assert.equal(by.level_2.priceUsd, 199);
  assert.equal(by.level_2.includedConversations, 2_000);
  assert.equal(by.white_glove.includedConversations, null);
  assert.equal(planDisplayName('white_glove'), 'Managed');
  assert.deepEqual(LEVELS.filter((l) => l.selfServe).map((l) => l.id), ['level_1', 'level_2']);
  assert.equal(TRIAL.conversations, 500);
  assert.equal(allowanceOf({ kind: 'trial' }).conversations, 500);
  assert.equal(allowanceOf(resolvePlan({ status: 'active', plan_id: 'level_2' })).conversations, 2_000);
  assert.equal(allowanceOf(resolvePlan({ status: 'active', plan_id: 'white_glove' })).conversations, null);
  assert.equal(allowanceOf(null).conversations, 0);
});
