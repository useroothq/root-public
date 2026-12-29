// The loader's pure parts (GET-405): a claim row becomes evidence with its attribution, and the
// worker's touch definition matches the API's. Run: node --test apps/worker/tests/closeRecords.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { evidenceFromClaim, isTouch, NOT_A_TOUCH, competitorNamesFrom, closeClaimValues } from '../src/workers/closeRecords.mjs';
import { buildCloseRecord } from '@useroothq/core';

test('a claim row becomes evidence, filed to the deal when its source conversation is', () => {
  const row = { id: 'c1', entity_id: 'p1', valid_from: '2026-07-05T00:00:00Z', supporting_observation_ids: ['o9'],
    value: { category: 'Objection', content: 'Too expensive', metadata: { quote: 'too expensive for us', occurred_at: '2026-07-03T00:00:00Z', status: 'open', hardness: 'hard' } } };
  const e = evidenceFromClaim(row, new Set(['o9']));
  assert.equal(e.category, 'objection');
  assert.equal(e.at, '2026-07-03T00:00:00Z', 'dated by when it was said, not when it was recorded');
  assert.equal(e.status, 'open');
  assert.equal(e.filedToDeal, true);
  assert.equal(evidenceFromClaim(row, new Set(['other'])).filedToDeal, false);
  // Older rows carry the source only in metadata.
  const old = { ...row, supporting_observation_ids: [], value: { ...row.value, metadata: { ...row.value.metadata, source_activity_id: 'o9' } } };
  assert.equal(evidenceFromClaim(old, new Set(['o9'])).filedToDeal, true);
});

test('the worker\'s touch definition is the API\'s, verbatim', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const api = readFileSync(join(here, '..', '..', 'api', 'src', 'lib', 'activityKinds.mjs'), 'utf8');
  const m = api.match(/const NOT_A_TOUCH = (\/.*\/);/);
  assert.ok(m, 'could not find NOT_A_TOUCH in activityKinds.mjs');
  assert.equal(NOT_A_TOUCH.source, new Function(`return ${m[1]}`)().source);
  assert.equal(isTouch({ property: 'interaction.email_received' }), true);
  assert.equal(isTouch({ property: 'interaction.email_opened' }), false);
  assert.equal(isTouch({ property: 'stage' }), false);
});

// GET-1837: a lost deal's main reason carries where it was said, and names a competitor by its Brain name.
test('evidence carries its source, and the Brain gives competitor names with their aliases', () => {
  const row = { id: 'c2', entity_id: 'p1', valid_from: '2026-07-05T00:00:00Z', value: { category: 'competitor', content: 'Going with Halvara', metadata: { source_ref: 'call:harborline-1', entity: 'Halvara' } } };
  assert.equal(evidenceFromClaim(row, new Set()).source_ref, 'call:harborline-1');
  assert.deepEqual(competitorNamesFrom([
    { title: 'Halvara', status: 'live', fields: { aliases: ['Halvara Routing'] } },
    { title: 'Pathmint', status: 'archived', fields: {} },
  ]), ['Halvara', 'Halvara Routing']);
});

// GET-1844: evidence carries who said it, so our side's words are never a lost deal's main reason.
test("evidence carries who said it, and a rep's words are not the main reason", () => {
  const row = { id: 'c3', entity_id: 'p1', valid_from: '2026-07-05T00:00:00Z',
    value: { category: 'budget', content: 'Their budget got cut', metadata: { speaker: 'Dana Reyes', voiced_by_contact_id: 'p9' } } };
  const e = evidenceFromClaim(row, new Set());
  assert.equal(e.speaker, 'Dana Reyes');
  assert.equal(e.voiced_by, 'p9');
  assert.equal(e.entity_id, 'p1');
  const input = { outcome: 'lost', openedAt: '2026-06-01T00:00:00Z', closedAt: '2026-07-10T00:00:00Z', touches: ['2026-07-09T00:00:00Z'], closeDateChanges: [], claims: [e] };
  assert.equal(buildCloseRecord(input).primary_reason.key, 'budget');
  assert.equal(buildCloseRecord({ ...input, ourNames: ['Dana Reyes'] }).primary_reason.key, 'unexplained');
  assert.equal(buildCloseRecord({ ...input, ourIds: ['p9'] }).primary_reason.key, 'unexplained');
});

test('a lost deal gets its main reason as its own fact, deal.primary_reason; a won deal only its record', () => {
  const o = { deal_id: 'deal-1', outcome: 'lost', opened_at: '2026-06-01T00:00:00Z', closed_at: '2026-08-14T00:00:00Z' };
  const record = buildCloseRecord({ outcome: 'lost', openedAt: o.opened_at, closedAt: o.closed_at, touches: ['2026-08-10T00:00:00Z'], closeDateChanges: [], repReason: 'Lost to competitor',
    claims: [{ id: 'c1', category: 'competitor', content: 'Signed with Halvara', at: '2026-08-08T00:00:00Z', entity: 'Halvara', source_ref: 'call:fernpoint-1' }] });
  const v = closeClaimValues(o, record, [{ title: 'Halvara', path: 'brain/competitors/halvara.md', status: 'live', fields: {} }]);
  assert.deepEqual(Object.keys(v), ['deal.close_record', 'deal.primary_reason']);
  const f = v['deal.primary_reason'];
  assert.equal(f.reason_kind, 'competitor');
  assert.equal(f.competitor.name, 'Halvara');
  assert.equal(f.competitor.brain_file, 'brain/competitors/halvara.md');
  assert.equal(f.crm_agrees, true);
  assert.equal(f.outcome, 'lost');
  const won = buildCloseRecord({ outcome: 'won', openedAt: o.opened_at, closedAt: o.closed_at, touches: [], closeDateChanges: [], claims: [] });
  assert.deepEqual(Object.keys(closeClaimValues({ ...o, outcome: 'won' }, won)), ['deal.close_record']);
});
