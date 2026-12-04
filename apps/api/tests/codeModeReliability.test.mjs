// Code Mode reliability (GET-1652): what broke when agents wrote real scripts against the sandbox,
// each pinned by a test that failed before the fix. The limits at the edge, the engine surviving a
// bad script, what a script can return and log, errors an agent can act on, the call fan-out cap,
// TypeScript an agent writes by habit, a read-only key, the request-log label, and api_search.
//
// Run: node --test apps/api/tests/codeModeReliability.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { runScript } from '../src/lib/codeMode/sandbox.mjs';
import { CATALOG, declarations } from '../src/lib/codeMode/catalog.mjs';
import { forwardHeaders, loopbackCaller } from '../src/routes/v2/code.mjs';
import { createVerifyApiKey } from '../src/middleware/apiKey.mjs';
import { buildRow } from '../src/lib/apiRequestLog.mjs';

const ok = async () => ({ ok: true });

// --- the engine survives a bad script -------------------------------------------------------

test('stack overflows do not break the engine for every later script', async () => {
  // Before: each overflow aborted QuickJS's runtime teardown inside the one shared WASM module, and
  // after about a dozen every script in the process failed with "QuickJSUnwrapError".
  for (let i = 0; i < 25; i++) {
    const r = await runScript('function f(n) { return f(n + 1) + 1 } return f(0)', { call: ok });
    assert.equal(r.ok, false);
    assert.match(r.error, /stack/i);
  }
  const after = await runScript('return (await api.whoami({})).ok', { call: ok });
  assert.equal(after.ok, true, after.error);
  assert.equal(after.result, true);
});

test('recursion after an await does not take the API process down', async () => {
  // Before: the overflow hit V8's own stack inside the engine's job loop, which runs in a host
  // promise callback, and the unhandled rejection killed the process. Run in a child so a crash
  // shows as a failed test, not a dead test runner.
  const { spawnSync } = await import('node:child_process');
  const sandbox = new URL('../src/lib/codeMode/sandbox.mjs', import.meta.url).href;
  const src = `const { runScript } = await import(${JSON.stringify(sandbox)});
    const call = async () => ({ ok: true });
    const shapes = ['await api.whoami({}); function f(n) { return f(n + 1) + 1 } return f(0)',
      'await api.whoami({}); const g = (n) => [n].map(() => g(n + 1)); return g(0)'];
    for (const s of shapes) { const r = await runScript(s, { call }); console.log(JSON.stringify([r.ok, r.error])); }
    const after = await runScript('return (await api.whoami({})).ok', { call });
    console.log(JSON.stringify(['after', after.result]));`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', src], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(out.status, 0, `the process died: ${out.stderr.split('\n').filter((l) => !l.startsWith('Aborted')).join('\n').slice(0, 500)}`);
  const lines = out.stdout.trim().split('\n').map((l) => JSON.parse(l));
  for (const [ok, error] of lines.slice(0, 2)) {
    assert.equal(ok, false);
    assert.match(error, /stack/i);
  }
  assert.deepEqual(lines[2], ['after', true]);
});

test('ordinary recursion still has room: a thousand nested calls run', async () => {
  const r = await runScript('const depth = (n) => n === 0 ? 0 : 1 + depth(n - 1); return depth(1000)', { call: ok });
  assert.equal(r.result, 1000, r.error);
});

test('a memory hog is stopped by the memory limit and the next script still runs', async () => {
  const r = await runScript('const a = []; while (true) a.push(new Array(100000).fill(1));', { call: ok, memoryBytes: 16 * 1024 * 1024 });
  assert.equal(r.ok, false);
  assert.match(r.error, /memory/i);
  const after = await runScript('return 1', { call: ok });
  assert.equal(after.result, 1);
});

test('one run cannot see what another left on globalThis', async () => {
  await runScript('globalThis.secret = "theirs"; return 1', { call: ok });
  const r = await runScript('return [typeof secret, typeof globalThis.secret, (new Function("return typeof process"))()]', { call: ok });
  assert.deepEqual(r.result, ['undefined', 'undefined', 'undefined']);
});

// --- limits at the edge -----------------------------------------------------------------------

test('exactly 100 calls run; the 101st is refused with a clear reason', async () => {
  const n100 = await runScript('for (let i = 0; i < 100; i++) await api.whoami({}); return "done"', { call: ok });
  assert.equal(n100.ok, true, n100.error);
  assert.equal(n100.calls, 100);
  const n101 = await runScript('for (let i = 0; i < 101; i++) await api.whoami({}); return "done"', { call: ok });
  assert.equal(n101.ok, false);
  assert.equal(n101.calls, 100);
  assert.match(n101.error, /100 per script/);
});

test('100 calls fired at once with Promise.all run at most 8 at a time, and all answer', async () => {
  let inFlight = 0, peak = 0;
  const call = async (name, args) => {
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return { i: args.i };
  };
  const r = await runScript('const out = await Promise.all(Array.from({ length: 100 }, (_, i) => api.account({ id: String(i), i }))); return out.reduce((s, o) => s + o.i, 0)', { call });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result, 4950);
  assert.ok(peak <= 8, `peak in flight was ${peak}`);
  assert.ok(peak > 1, 'still parallel');
});

test('the time limit counts time waiting on calls, says "time limit", keeps the console, and cancels the calls in flight', async () => {
  const signals = [];
  const call = (name, args, { signal } = {}) => { signals.push(signal); return new Promise(() => {}); };
  const r = await runScript('console.log("started"); await api.pulse({}); return 1', { call, timeoutMs: 150 });
  assert.equal(r.ok, false);
  assert.match(r.error, /^time limit: the script ran past 150 ms/);
  assert.deepEqual(r.logs, ['started']);
  assert.equal(signals.length, 1);
  assert.ok(signals[0]?.aborted, 'the host call was told to stop');
});

test('a busy loop near the limit gets the same clear time-limit message and its console output', async () => {
  const r = await runScript('console.log("step 1"); while (true) {}', { call: ok, timeoutMs: 150 });
  assert.equal(r.ok, false);
  assert.match(r.error, /^time limit: the script ran past 150 ms/);
  assert.deepEqual(r.logs, ['step 1']);
});

test('the 60 KB answer limit counts bytes, not characters, and says how big the answer was', async () => {
  // JSON of a 59,998-char ASCII string is exactly 60,000 bytes: fits. One more byte: cut.
  const fits = await runScript('return "x".repeat(59998)', { call: ok });
  assert.equal(fits.truncated, undefined);
  const over = await runScript('return "x".repeat(59999)', { call: ok });
  assert.equal(over.truncated, true);
  assert.equal(over.bytes, 60001);
  // 30,000 CJK characters are 90 KB of UTF-8: well over the limit although under 60,000 chars.
  const cjk = await runScript('return "中".repeat(30000)', { call: ok });
  assert.equal(cjk.truncated, true);
  assert.ok(Buffer.byteLength(cjk.result) <= 60_000);
  assert.ok(!cjk.result.endsWith('�'), 'no broken character at the cut');
});

// --- what a script can return and log -------------------------------------------------------------

test('Map, Set, BigInt, Date, NaN and undefined come back as plain data, not silently lost', async () => {
  const r = await runScript(`return {
    byStage: new Map([['won', 2], ['lost', 1]]),
    ids: new Set(['a', 'b']),
    big: 12n,
    at: new Date(0),
    nums: [NaN, Infinity],
    none: undefined,
  }`, { call: ok });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.result, { byStage: { won: 2, lost: 1 }, ids: ['a', 'b'], big: 12, at: '1970-01-01T00:00:00.000Z', nums: [null, null] });
  const top = await runScript('return undefined', { call: ok });
  assert.equal(top.ok, true);
  assert.equal(top.result, null);
});

test('returning a function or a circular object is an error that says what to return instead', async () => {
  const fn = await runScript('return () => 1', { call: ok });
  assert.equal(fn.ok, false);
  assert.match(fn.error, /returned a function/i);
  const circ = await runScript('const o = { a: 1 }; o.self = o; return o', { call: ok });
  assert.equal(circ.ok, false);
  assert.match(circ.error, /circular/i);
});

test('console.log prints what an agent expects, and says when lines were dropped', async () => {
  const r = await runScript(`const o = { a: 1 }; o.self = o;
    console.log(o); console.log(undefined, null, 3n, new Map([['k', 1]]), new Set([1]));
    for (let i = 0; i < 100; i++) console.log('line', i);
    return 1`, { call: ok });
  assert.equal(r.logs[0], '{"a":1,"self":"[Circular]"}');
  assert.equal(r.logs[1], 'undefined null 3 {"k":1} [1]');
  assert.equal(r.logs.length, 51);
  assert.match(r.logs.at(-1), /52 more console lines dropped/);
});

test('throwing a string, an Error, an object, or rejecting gives a readable error', async () => {
  assert.equal((await runScript('throw "nope"', { call: ok })).error, 'nope');
  assert.match((await runScript('throw new TypeError("bad")', { call: ok })).error, /^TypeError: bad/);
  assert.match((await runScript('throw { code: 42 }', { call: ok })).error, /"code":42/);
  assert.match((await runScript('return Promise.reject(new Error("rej"))', { call: ok })).error, /^Error: rej/);
});

test('unicode in the script and in the data round-trips', async () => {
  const call = async (name, args) => ({ echo: args.search });
  const r = await runScript('const s = "😀 中文 עברית"; console.log(s); return { s, back: (await api.people({ search: s })).echo }', { call });
  assert.deepEqual(r.result, { s: '😀 中文 עברית', back: '😀 中文 עברית' });
  assert.deepEqual(r.logs, ['😀 中文 עברית']);
});

// --- errors an agent can act on -----------------------------------------------------------------------

test('a syntax error names the line it is on, counted from the top of the script', async () => {
  const r = await runScript('const x = 1;\nconst y = ;\nreturn x', { call: ok });
  assert.equal(r.ok, false);
  assert.match(r.error, /SyntaxError/);
  assert.match(r.error, /line 2/);
  assert.match(r.error, /const y = ;/);
});

test('a runtime error names its line too', async () => {
  const r = await runScript('const a = 1;\n\nfoo.bar();\nreturn a', { call: ok });
  assert.match(r.error, /ReferenceError/);
  assert.match(r.error, /line 3/);
});

test('TypeScript an agent writes by habit runs: annotations and `as` are stripped', async () => {
  const r = await runScript(`interface Row { id: string }
const x: number = 2;
const r = (await api.deals({})) as any;
function twice(n: number): number { return n * 2 }
return twice(x) + (r.ok ? 1 : 0)`, { call: ok });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.result, 5);
});

test('an api error is catchable with its HTTP status and error code', async () => {
  const call = async () => { const e = new Error('account: not_found'); e.status = 404; e.code = 'not_found'; throw e; };
  const r = await runScript('try { await api.account({ id: "x" }) } catch (e) { return [e.status, e.code, e.message] }', { call });
  assert.deepEqual(r.result, [404, 'not_found', 'account: not_found']);
});

test('loopback turns a 4xx/5xx into an error carrying status and code, and passes the abort signal on', async () => {
  let seenSignal;
  const fetchImpl = async (url, init) => {
    seenSignal = init.signal;
    if (String(url).includes('/v2/sql')) return new Response(JSON.stringify({ error: 'sql_rejected', detail: 'no such view' }), { status: 400 });
    return new Response('upstream down', { status: 502 });
  };
  const call = loopbackCaller({ headers: { authorization: 'Bearer k' } }, { fetchImpl, baseUrl: 'http://api.example' });
  const signal = new AbortController().signal;
  const sqlErr = await call('sql', { query: 'select 1' }, { signal }).catch((e) => e);
  assert.equal(sqlErr.status, 400);
  assert.equal(sqlErr.code, 'sql_rejected');
  assert.match(sqlErr.message, /no such view/);
  assert.equal(seenSignal, signal);
  const down = await call('deals', {}).catch((e) => e);
  assert.equal(down.status, 502);
  assert.equal(down.code, 'http_502');
});

test('one failed branch of Promise.allSettled leaves the others\' results', async () => {
  const call = async (name) => { if (name === 'deals') { const e = new Error('deals: boom'); e.status = 500; throw e; } return { name }; };
  const r = await runScript(`const s = await Promise.allSettled([api.people({}), api.deals({}), api.accounts({})]);
    return s.map((x) => x.status === 'fulfilled' ? x.value.name : 'failed ' + x.reason.status)`, { call });
  assert.deepEqual(r.result, ['people', 'failed 500', 'accounts']);
});

// --- keys, labels, metering -----------------------------------------------------------------------------

const RAW = 'pk_' + 'ef'.repeat(24);
function keyTables(key) {
  const db = { api_keys: [key], workspace_members: [], oauth_tokens: [], workspaces: [{ id: key.workspace_id, open_account_visibility: true }] };
  return {
    from(table) {
      const rows = db[table] ?? [];
      const filters = [];
      const b = {
        select: () => b, update: () => b,
        eq(c, v) { filters.push([c, v]); return b; },
        is(c, v) { filters.push([c, v]); return b; },
        maybeSingle: () => Promise.resolve({ data: rows.find((r) => filters.every(([c, v]) => (r[c] ?? null) === v)) ?? null, error: null }),
        then: (res, rej) => Promise.resolve({ data: [], error: null }).then(res, rej),
      };
      return b;
    },
  };
}
function viaKey(mw, method, originalUrl) {
  return new Promise((resolve) => {
    const req = { headers: { 'x-api-key': RAW }, method, originalUrl };
    const res = { statusCode: 200, on() {}, set() { return this; }, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); return this; } };
    mw(req, res, () => resolve({ status: 'next', req }));
  });
}

test('a read-only key may run a script (execute only reads), and still may not write', async () => {
  const key = { id: 'k1', workspace_id: '11111111-1111-4111-8111-111111111111', owner_user_id: null, scope: 'admin', capability: 'read_only', expires_at: null, revoked_at: null, key_hash: crypto.createHash('sha256').update(RAW).digest('hex') };
  const mw = createVerifyApiKey(() => keyTables(key));
  const exec = await viaKey(mw, 'POST', '/v2/code/execute');
  assert.equal(exec.status, 'next', JSON.stringify(exec.body));
  const write = await viaKey(mw, 'POST', '/v2/observations');
  assert.equal(write.status, 403);
});

test('each loopback call is labelled with a tool name the request log accepts', () => {
  for (const { name } of CATALOG) {
    const h = forwardHeaders({ headers: { authorization: 'Bearer k', 'x-root-client': 'mcp', 'user-agent': 'agent/1' } }, name);
    const req = { headers: Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v])), baseUrl: '/v2/x', route: { path: '/' } };
    const row = buildRow(req, { statusCode: 200, locals: {} }, 5);
    assert.equal(row.surface, 'mcp');
    assert.equal(row.route, h['X-Root-Tool'], `${name}: label ${h['X-Root-Tool']} was dropped`);
    assert.match(row.route, /^execute_/);
    assert.equal(h['user-agent'], 'agent/1');
  }
});

// --- api_search --------------------------------------------------------------------------------------------

const picked = (q) => [...declarations(q).matchAll(/^ {2}(\w+)\(/gm)].map((m) => m[1]);

test('api_search: every catalog entry is found by a natural word an agent would use', () => {
  const words = {
    whoami: 'who am i', people: 'contact', accounts: 'company', deals: 'opportunity', account: 'one account',
    context: 'meeting prep', outlook: 'win probability', pipelineOutlook: 'forecast', conversations: 'calls',
    searchConversations: 'what customers said', conversationSource: 'transcript', pulse: 'objection', query: 'replied emails',
    sql: 'revenue by month', attention: 'gone quiet', inbox: 'replies owed', tasks: 'todo', brain: 'strategy',
    brainSearch: 'positioning', brainFile: 'playbook', report: 'leakage',
  };
  assert.deepEqual(Object.keys(words).sort(), CATALOG.map((e) => e.name).sort());
  for (const [name, q] of Object.entries(words)) {
    const got = picked(q);
    assert.ok(got.includes(name), `"${q}" should find ${name}, got ${got.join(',')}`);
    assert.ok(got.length < CATALOG.length, `"${q}" matched nothing and fell back to the whole catalog`);
  }
});

test('api_search: an empty query is the whole API; a nonsense one says nothing matched, then gives the whole API', () => {
  assert.equal(picked('').length, CATALOG.length);
  const nonsense = declarations('zxqv blorp');
  assert.match(nonsense, /nothing matched "zxqv blorp"/i);
  assert.equal(picked('zxqv blorp').length, CATALOG.length);
});
