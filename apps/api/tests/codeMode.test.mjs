// Code Mode (GET-1636): an agent's script runs in a QuickJS sandbox against the typed read API.
// What these pin: the script can only reach the catalog (no fetch, process, require), it can't
// run forever, it can't make unlimited calls, it can't write, and big answers are cut.
//
// Run: node --test apps/api/tests/codeMode.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runScript } from '../src/lib/codeMode/sandbox.mjs';
import { CATALOG, findApi, buildRequest, declarations } from '../src/lib/codeMode/catalog.mjs';

/** A host that answers from a table and records what it was asked. */
function fakeHost(answers = {}) {
  const calls = [];
  const call = async (name, args) => {
    calls.push({ name, args });
    const a = answers[name];
    if (a instanceof Error) throw a;
    return typeof a === 'function' ? a(args) : (a ?? { ok: true });
  };
  return { call, calls };
}

test('a script returns what it returns, as JSON', async () => {
  const r = await runScript('return { n: 1 + 2, list: [1, 2] };', { call: fakeHost().call });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result, { n: 3, list: [1, 2] });
});

test('api calls reach the host and their answers come back into the script', async () => {
  const host = fakeHost({
    deals: () => ({ deals: [{ id: 'd1', amount: 10 }, { id: 'd2', amount: 30 }] }),
  });
  const r = await runScript(
    `const { deals } = await api.deals({ status: 'open' });
     return deals.reduce((s, d) => s + d.amount, 0);`,
    { call: host.call },
  );
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result, 40);
  assert.deepEqual(host.calls, [{ name: 'deals', args: { status: 'open' } }]);
});

test('calls run in parallel with Promise.all', async () => {
  let inFlight = 0, peak = 0;
  const call = async (name, args) => {
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 20));
    inFlight--;
    return { id: args.id };
  };
  const r = await runScript(
    `const ids = ['a','b','c','d'];
     const out = await Promise.all(ids.map((id) => api.account({ id })));
     return out.map((o) => o.id).join('');`,
    { call },
  );
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result, 'abcd');
  assert.ok(peak > 1, `expected parallel calls, peak was ${peak}`);
});

test('a host error is a catchable error inside the script', async () => {
  const host = fakeHost({ account: new Error('not_found: no such account') });
  const r = await runScript(
    `try { await api.account({ id: 'x' }); return 'no'; } catch (e) { return 'caught: ' + e.message; }`,
    { call: host.call },
  );
  assert.equal(r.result, 'caught: not_found: no such account');
});

test('the sandbox has no fetch, process, require or import', async () => {
  const r = await runScript(
    `return [typeof fetch, typeof process, typeof require, typeof XMLHttpRequest, typeof setTimeout];`,
    { call: fakeHost().call },
  );
  assert.deepEqual(r.result, ['undefined', 'undefined', 'undefined', 'undefined', 'undefined']);
  const imp = await runScript(`const m = await import('node:fs'); return 1;`, { call: fakeHost().call });
  assert.equal(imp.ok, false);
});

test('only catalog names can be called', async () => {
  const host = fakeHost();
  const r = await runScript(`return await api.__call('record', '{}');`, { call: host.call });
  assert.equal(r.ok, false);
  assert.equal(host.calls.length, 0);
});

test('an endless loop is stopped by the time limit', async () => {
  const t0 = Date.now();
  const r = await runScript('while (true) {}', { call: fakeHost().call, timeoutMs: 300 });
  assert.equal(r.ok, false);
  assert.match(r.error, /time/i);
  assert.ok(Date.now() - t0 < 3000);
});

test('a script waiting on a slow call is stopped by the time limit too', async () => {
  const call = () => new Promise(() => {}); // never answers
  const r = await runScript('await api.pulse({}); return 1;', { call, timeoutMs: 200 });
  assert.equal(r.ok, false);
  assert.match(r.error, /time/i);
});

test('the call cap stops a script that fans out too far', async () => {
  const host = fakeHost();
  const r = await runScript(
    `for (let i = 0; i < 50; i++) await api.whoami({}); return 'done';`,
    { call: host.call, maxCalls: 5 },
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /calls/i);
  assert.equal(host.calls.length, 5);
});

test('console.log lines come back as logs', async () => {
  const r = await runScript(`console.log('hello', { a: 1 }); return null;`, { call: fakeHost().call });
  assert.deepEqual(r.logs, ['hello {"a":1}']);
});

test('a huge answer is cut, and says so', async () => {
  const r = await runScript(`return 'x'.repeat(200000);`, { call: fakeHost().call, maxResultBytes: 1000 });
  assert.equal(r.ok, true);
  assert.equal(r.truncated, true);
  assert.ok(JSON.stringify(r.result).length <= 1100);
});

test('a syntax error comes back as an error, not a crash', async () => {
  const r = await runScript('return (', { call: fakeHost().call });
  assert.equal(r.ok, false);
  assert.match(r.error, /syntax|expect/i);
});

test('the catalog is read only: GET, plus the two read POSTs', () => {
  for (const e of CATALOG) {
    if (e.method === 'POST') assert.ok(['/v2/context', '/v2/query', '/v2/sql'].includes(e.path), `${e.name} posts to ${e.path}`);
    else assert.equal(e.method, 'GET', e.name);
    assert.ok(!/observations|record|rollback|remove|status|setup|proposals|tidy|learn/.test(e.path), `${e.name} looks like a write`);
  }
});

test('buildRequest puts path params in the path and the rest in the query or body', () => {
  const acct = buildRequest(findApi('account'), { id: 'acme.com', intent: 'meeting_prep' });
  assert.equal(acct.method, 'GET');
  assert.equal(acct.path, '/v2/accounts/acme.com');
  assert.deepEqual(acct.query, { intent: 'meeting_prep', compress: '1' });
  const ctx = buildRequest(findApi('context'), { focus: 'a@b.example', intent: 'follow_up' });
  assert.equal(ctx.method, 'POST');
  assert.deepEqual(ctx.body, { focus: 'a@b.example', intent: 'follow_up' });
  assert.throws(() => buildRequest(findApi('account'), {}), /id/);
  const ppl = buildRequest(findApi('people'), { stage: 'demo', include_all: true });
  assert.deepEqual(ppl.query, { pipeline_stage: 'demo', include: 'all' });
});

test('declarations filter by what the agent asks for', () => {
  const all = declarations();
  assert.match(all, /deals\(/);
  const some = declarations('transcript call');
  assert.match(some, /conversations/);
  assert.ok(some.length < all.length);
});

test('the raw host hook is not reachable from the script', async () => {
  const host = fakeHost();
  const r = await runScript(`return [typeof __call, typeof globalThis.__call, typeof __log];`, { call: host.call });
  assert.deepEqual(r.result, ['undefined', 'undefined', 'undefined']);
});

test('api is frozen: a script cannot add a write to it', async () => {
  const host = fakeHost();
  const r = await runScript(`'use strict'; try { api.record = () => 1; } catch (e) { return 'frozen'; } return typeof api.record;`, { call: host.call });
  assert.ok(r.result === 'frozen' || r.result === 'undefined');
});

test('the engine still runs scripts after one timed out mid-call', async () => {
  await runScript('await api.pulse({}); return 1;', { call: () => new Promise(() => {}), timeoutMs: 50 });
  await runScript('while (true) {}', { call: fakeHost().call, timeoutMs: 50 });
  const r = await runScript('return (await api.whoami({})).ok;', { call: fakeHost().call });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result, true);
});

// GET-1646: api.sql() is POST /v2/sql, a read with a body like context and query.
test('api.sql: a POST with the query and limit in the body, found by api_search', async () => {
  const req = buildRequest(findApi('sql'), { query: 'select stage, count(*) from deals group by 1', limit: 20 });
  assert.deepEqual(req, { method: 'POST', path: '/v2/sql', body: { query: 'select stage, count(*) from deals group by 1', limit: 20 } });
  const found = declarations('sql deals');
  assert.match(found, /sql\(a: \{ query: string, limit\?: number \}\)/);
  for (const view of ['accounts', 'people', 'deals', 'activities', 'deal_stage_history', 'sync_runs']) assert.match(findApi('sql').about, new RegExp(`\\b${view}\\(`), view);
  assert.ok(declarations('warehouse cohort').includes('sql('));
});

test('api.sql runs from a script and counts toward the call budget like any call', async () => {
  const host = fakeHost({ sql: () => ({ columns: ['stage', 'n'], rows: [['closed_won', 3], ['discovery', 5]], row_count: 2, truncated: false, ms: 4 }) });
  const r = await runScript(
    `const { rows } = await api.sql({ query: 'select stage, count(*) as n from deals group by 1' });
     return rows.reduce((s, [, n]) => s + n, 0);`,
    { call: host.call },
  );
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result, 8);
  assert.deepEqual(host.calls, [{ name: 'sql', args: { query: 'select stage, count(*) as n from deals group by 1' } }]);
  const capped = fakeHost({ sql: () => ({ rows: [] }) });
  const c = await runScript(`for (let i = 0; i < 10; i++) await api.sql({ query: 'select 1' }); return 'done';`, { call: capped.call, maxCalls: 3 });
  assert.equal(c.ok, false);
  assert.match(c.error, /calls/i);
  assert.equal(capped.calls.length, 3);
});
