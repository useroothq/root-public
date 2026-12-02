// SQL access, the core call (GET-1616): validate, hand the parsed statement to run_readonly_sql, and
// turn what comes back into columns and rows or one plain error. A fake Supabase stands in for the
// database; the database's own guarantees are proved against Postgres separately.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runReadonlySql, SQL_MAX_LIMIT } from '../dist/db/sqlAccess.js';

const WS = '0000000a-0000-0000-0000-000000000000';

function fakeSupabase(answer) {
  const calls = [];
  return {
    calls,
    rpc(name, args) {
      calls.push({ name, args });
      const result = typeof answer === 'function' ? answer(name, args) : answer;
      return { abortSignal() { return this; }, then: (ok, ko) => Promise.resolve(result).then(ok, ko) };
    },
  };
}

test('a passing query runs as the parsed statement, with the limit clamped', async () => {
  const sb = fakeSupabase({ data: { columns: ['name', 'n'], rows: [['Harborline', 3]], truncated: false }, error: null });
  const r = await runReadonlySql(sb, { workspaceId: WS, query: 'select name, count(*) as n from accounts group by 1;  ', limit: 999999 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.columns, ['name', 'n']);
  assert.deepEqual(r.rows, [['Harborline', 3]]);
  assert.equal(r.truncated, false);
  assert.equal(sb.calls.length, 1);
  assert.equal(sb.calls[0].name, 'run_readonly_sql');
  assert.deepEqual(sb.calls[0].args, { ws: WS, query: 'select name, count(*) as n from accounts group by 1', row_limit: SQL_MAX_LIMIT, member: null, book: null, hidden: [] });
  assert.equal(typeof r.ms, 'number');
});

test('the default limit is 1,000 and a bad one falls back to it', async () => {
  const sb = fakeSupabase({ data: { columns: [], rows: [], truncated: false }, error: null });
  await runReadonlySql(sb, { workspaceId: WS, query: 'select 1' });
  await runReadonlySql(sb, { workspaceId: WS, query: 'select 1', limit: 'lots' });
  await runReadonlySql(sb, { workspaceId: WS, query: 'select 1', limit: 0 });
  assert.deepEqual(sb.calls.map((c) => c.args.row_limit), [1000, 1000, 1000]);
});

test('a refused query never reaches the database, and says why', async () => {
  const sb = fakeSupabase({ data: null, error: null });
  const r = await runReadonlySql(sb, { workspaceId: WS, query: 'select * from public.users' });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'sql_rejected');
  assert.match(r.message, /public\.users/);
  assert.equal(sb.calls.length, 0);
  const n = await runReadonlySql(sb, { workspaceId: WS, query: undefined });
  assert.equal(n.error, 'sql_rejected');
  const w = await runReadonlySql(sb, { workspaceId: '', query: 'select 1' });
  assert.equal(w.error, 'sql_rejected');
  assert.equal(sb.calls.length, 0);
});

test('the audit fields: a hash and a length of the text, never the text', async () => {
  const q = 'select name from accounts';
  const sb = fakeSupabase({ data: { columns: ['name'], rows: [], truncated: false }, error: null });
  const r = await runReadonlySql(sb, { workspaceId: WS, query: q });
  assert.equal(r.queryHash, createHash('sha256').update(q).digest('hex'));
  assert.equal(r.queryLength, q.length);
  assert.ok(!JSON.stringify(r).includes(q));
});

test('the database not having the function yet is sql_unavailable', async () => {
  for (const code of ['PGRST202', '42883']) {
    const r = await runReadonlySql(fakeSupabase({ data: null, error: { code, message: 'Could not find the function public.run_readonly_sql' } }), { workspaceId: WS, query: 'select 1' });
    assert.equal(r.error, 'sql_unavailable');
    assert.doesNotMatch(r.message, /public\.run_readonly_sql/);
  }
});

test('a transport error is reported without its internals', async () => {
  const r = await runReadonlySql(fakeSupabase({ data: null, error: { code: 'PGRST000', message: 'connection to 10.0.0.4 refused' } }), { workspaceId: WS, query: 'select 1' });
  assert.equal(r.error, 'sql_error');
  assert.doesNotMatch(r.message, /10\.0\.0\.4/);
  const t = await runReadonlySql({ rpc() { throw new Error('socket hang up'); } }, { workspaceId: WS, query: 'select 1' });
  assert.equal(t.error, 'sql_error');
});

test("the database's own refusals map to one code each", async () => {
  const cases = [
    ['57014', 'sql_timeout'], ['NSQ09', 'sql_unavailable'], ['NSQ03', 'sql_too_large'], ['54000', 'sql_too_large'],
    ['NSQ02', 'sql_rejected'], ['42501', 'sql_rejected'], ['22012', 'sql_error'], ['42703', 'sql_error'],
  ];
  for (const [sqlstate, code] of cases) {
    const sb = fakeSupabase({ data: { error: { sqlstate, message: `m-${sqlstate}` } }, error: null });
    const r = await runReadonlySql(sb, { workspaceId: WS, query: 'select 1' });
    assert.equal(r.error, code, sqlstate);
    assert.equal(r.sqlstate, sqlstate);
    assert.equal(r.message, `m-${sqlstate}`);
  }
});

test('an answer that arrives as text is read the same', async () => {
  const sb = fakeSupabase({ data: JSON.stringify({ columns: ['x'], rows: [[1], [2]], truncated: true }), error: null });
  const r = await runReadonlySql(sb, { workspaceId: WS, query: 'select 1 as x', limit: 2 });
  assert.deepEqual(r.rows, [[1], [2]]);
  assert.equal(r.truncated, true);
});

test('the scope travels as given: a book (even an empty one) holds the query, none reads the whole workspace (GET-1645)', async () => {
  const sb = fakeSupabase({ data: { columns: [], rows: [], truncated: false }, error: null });
  await runReadonlySql(sb, { workspaceId: WS, query: 'select 1', scope: { member: 'u1', book: new Set(['e1', 'e2']) } });
  await runReadonlySql(sb, { workspaceId: WS, query: 'select 1', scope: { member: 'u2', book: [] } });
  await runReadonlySql(sb, { workspaceId: WS, query: 'select 1', scope: { hidden: new Set(['p1']) } });
  assert.deepEqual(sb.calls.map((c) => [c.args.member, c.args.book, c.args.hidden]), [
    ['u1', ['e1', 'e2'], []], ['u2', [], []], [null, null, ['p1']],
  ]);
});
