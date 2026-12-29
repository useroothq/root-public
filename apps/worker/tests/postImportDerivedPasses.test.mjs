// Unit tests for automatic post-import derived passes (Gap #5) and commercial-terms prompt rules (Gap #2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPostImportDerivedPasses } from '../src/workers/postImportDerivedPasses.mjs';
import { OUR_SIDE_RULES } from '../src/signals/ourSide.mjs';

test('OUR_SIDE_RULES explicitly requires extracting price document & attachment figures', () => {
  assert.match(OUR_SIDE_RULES, /price document/i);
  assert.match(OUR_SIDE_RULES, /list price/i);
  assert.match(OUR_SIDE_RULES, /discount/i);
  assert.match(OUR_SIDE_RULES, /price agreed/i);
  assert.match(OUR_SIDE_RULES, /Distinguish an offer from an accepted price/i);
});

test('runPostImportDerivedPasses runs closeRecords + promise_check + themes and persists derived_passes state', async () => {
  const patches = [];
  const report = await runPostImportDerivedPasses({}, 'ws-1', {
    jobId: 'job-1',
    patchState: async (_sb, jobId, patch) => { patches.push({ jobId, patch }); },
    runClose: async ({ workspaceId }) => {
      assert.equal(workspaceId, 'ws-1');
      return { closed: 12, todo: 12, written: 12, explained: 10, unexplained: 2, failed: 0 };
    },
    promiseOptsFor: async () => ({ ask: async () => ({}), model: 'openai/gpt-6-luna', ourCompany: 'Acme', whatWeSell: 'SaaS' }),
    runPromises: async (_db, ws) => {
      assert.equal(ws, 'ws-1');
      return { promises: 8, checked: 6, current: 2, failed: 0 };
    },
    canRead: async () => ({ allowed: true }),
    makeThemesAsker: () => async () => ({}),
    withLock: async (_ws, _key, fn) => fn(),
    runThemes: async () => ({ counts: { assigned: 45 }, unthemed: 0, failed_batches: 0 }),
    log: () => {},
  });

  assert.equal(report.close_records.status, 'ok');
  assert.equal(report.close_records.written, 12);
  assert.equal(report.promise_check.status, 'ok');
  assert.equal(report.promise_check.checked, 6);
  assert.equal(report.promise_check.current, 2);
  assert.equal(report.themes.status, 'ok');
  assert.equal(report.themes.assigned, 45);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].jobId, 'job-1');
  assert.equal(patches[0].patch.derived_passes.close_records.written, 12);
  assert.equal(patches[0].patch.derived_passes.promise_check.checked, 6);
});

test('runPostImportDerivedPasses surfaces provider 400/402 errors on themes and partial failures on promise_check without crashing', async () => {
  const report = await runPostImportDerivedPasses({}, 'ws-2', {
    runClose: async () => ({ closed: 5, todo: 5, written: 5, explained: 4, unexplained: 1, failed: 0 }),
    promiseOptsFor: async () => ({ ask: async () => ({}), model: 'm', ourCompany: 'Acme', whatWeSell: 'SaaS' }),
    runPromises: async () => ({ promises: 3, checked: 2, current: 0, failed: 1 }),
    canRead: async () => ({ allowed: true }),
    makeThemesAsker: (_ws, { onError }) => {
      return async () => {
        onError?.({ step: 'themes_assign', status: 402, message: 'Insufficient credits' });
        return null;
      };
    },
    withLock: async (_ws, _key, fn) => fn(),
    runThemes: async (_db, _ws, asker) => {
      await asker('themes_assign', 'sys', 'usr');
      return { counts: { assigned: 0 }, unthemed: 14, failed_batches: 1 };
    },
    log: () => {},
  });

  assert.equal(report.close_records.status, 'ok');
  assert.equal(report.promise_check.status, 'partial');
  assert.equal(report.promise_check.failed, 1);
  assert.equal(report.themes.status, 'failed');
  assert.equal(report.themes.failed_batches, 1);
  assert.equal(report.themes.provider_errors[0].status, 402);
});

test('runPostImportDerivedPasses skips promise_check and themes cleanly when credit gate blocks reading', async () => {
  let themesCalled = false;
  let promisesCalled = false;
  const report = await runPostImportDerivedPasses({}, 'ws-3', {
    runClose: async () => ({ closed: 2, todo: 2, written: 2, explained: 2, unexplained: 0, failed: 0 }),
    promiseOptsFor: async () => null,
    runPromises: async () => { promisesCalled = true; return {}; },
    canRead: async () => ({ allowed: false, reason: 'own_plan' }),
    runThemes: async () => { themesCalled = true; return {}; },
    log: () => {},
  });

  assert.equal(promisesCalled, false);
  assert.equal(themesCalled, false);
  assert.equal(report.close_records.status, 'ok');
  assert.equal(report.promise_check.status, 'skipped');
  assert.equal(report.promise_check.reason, 'credit_gate');
  assert.equal(report.themes.status, 'skipped');
  assert.equal(report.themes.reason, 'own_plan');
});
