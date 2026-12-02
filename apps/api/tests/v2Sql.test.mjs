// POST /v2/sql (GET-1616): who may run read-only SQL, what a refusal looks like, and what the op log
// keeps about a query (its hash and length, never the text). The database is a fake; the database's
// own guarantees are proved against Postgres separately.
//
// Run: cd apps/api && node --test tests/v2Sql.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);

const { default: express } = await import('express');
const { sqlV2Router, sqlScopeFor } = await import('../src/routes/v2/sql.mjs');
const { ExceptSet } = await import('@useroothq/core');
const { wholeWorkspacePath } = await import('../src/lib/routeAccess.mjs');

const WS = '11111111-1111-4111-8111-111111111111';
const calls = [];
let answer = { data: { columns: ['name'], rows: [['Harborline']], truncated: false }, error: null };
const fake = {
  rpc(name, args) {
    calls.push({ name, args });
    return { abortSignal() { return this; }, then: (ok, ko) => Promise.resolve(answer).then(ok, ko) };
  },
};

let who = { viewerScope: 'admin', apiKeyId: 'key-1' };
// What requestBook answers for the request: null, a Set (a member's book) or an ExceptSet.
let bookFor = () => null;
const booksAsked = [];
let logged = null;
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.workspaceId = WS;
  Object.assign(req, who);
  res.on('finish', () => { logged = req.opLogMeta ?? null; });
  next();
});
app.use('/v2/sql', sqlV2Router({ client: () => fake, requestBook: async (_sb, ws, req) => { booksAsked.push({ ws, scope: req.viewerScope }); return bookFor(req); } }));
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());
const post = async (body) => {
  const r = await fetch(`${base}/v2/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

test('an admin runs a query and gets columns and rows', async () => {
  calls.length = 0;
  const r = await post({ query: 'select name from accounts', limit: 10 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { columns: ['name'], rows: [['Harborline']], row_count: 1, truncated: false, ms: r.body.ms });
  assert.deepEqual(calls[0].args, { ws: WS, query: 'select name from accounts', row_limit: 10, member: null, book: null, hidden: [] });
});

test('the op log gets the hash and length, never the text or the rows', async () => {
  const q = "select name from accounts where name = 'Harborline'";
  await post({ query: q });
  assert.equal(logged.sql.query_sha256, createHash('sha256').update(q).digest('hex'));
  assert.equal(logged.sql.query_length, q.length);
  assert.equal(logged.sql.ok, true);
  assert.equal(logged.sql.rows, 1);
  assert.equal(logged.sql.api_key_id, 'key-1');
  assert.ok(!JSON.stringify(logged).includes('Harborline'));
});

test("a member's query is held to their book, the one requestBook gives every other read (GET-1645)", async () => {
  calls.length = 0; booksAsked.length = 0;
  who = { viewerScope: 'member', apiKeyId: 'key-2', memberUserId: 'user-m' };
  bookFor = () => new Set(['acc-1', 'deal-1']);
  const r = await post({ query: 'select name from accounts' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(booksAsked, [{ ws: WS, scope: 'member' }]);
  assert.deepEqual(calls[0].args, { ws: WS, query: 'select name from accounts', row_limit: 1000, member: 'user-m', book: ['acc-1', 'deal-1'], hidden: [] });
  assert.equal(logged.sql.scope, 'book');
  assert.equal(logged.sql.book_size, 2);
  // An empty book is an empty book, not the whole workspace.
  bookFor = () => new Set();
  await post({ query: 'select 1' });
  assert.deepEqual(calls[1].args.book, []);
  who = { viewerScope: 'admin', apiKeyId: 'key-1' };
  bookFor = () => null;
});

test("an admin reads the whole workspace, still without someone else's personal records", async () => {
  calls.length = 0;
  bookFor = () => new ExceptSet(['private-1']);
  await post({ query: 'select 1' });
  assert.deepEqual(calls[0].args, { ws: WS, query: 'select 1', row_limit: 1000, member: null, book: null, hidden: ['private-1'] });
  bookFor = () => null;
});

test('a book that cannot be read is a 503, never the whole workspace', async () => {
  calls.length = 0;
  bookFor = () => { throw Object.assign(new Error('book: read failed'), { status: 503, code: 'access_unavailable' }); };
  const r = await post({ query: 'select 1' });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'access_unavailable');
  assert.equal(calls.length, 0);
  bookFor = () => null;
});

test('the scope a request gets: member only for a non-admin, a workspace key reads as the team', () => {
  assert.deepEqual(sqlScopeFor({ viewerScope: 'admin', memberUserId: 'u' }, null), { member: null, book: null, hidden: [] });
  assert.deepEqual(sqlScopeFor({ viewerScope: 'member', memberUserId: 'u' }, new Set(['a'])), { member: 'u', book: ['a'], hidden: [] });
  assert.deepEqual(sqlScopeFor({ viewerScope: 'member', memberUserId: 'u' }, new ExceptSet(['p'])), { member: 'u', book: null, hidden: ['p'] });
  assert.deepEqual(sqlScopeFor({ viewerScope: 'admin', noContent: true }, new ExceptSet(['p'])), { member: null, book: null, hidden: ['p'] });
});

test('a refused query is a 400 with the reason, and never reaches the database', async () => {
  calls.length = 0;
  const r = await post({ query: 'select * from public.users' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'sql_rejected');
  assert.match(r.body.detail, /public\.users/);
  assert.equal(calls.length, 0);
  assert.equal(logged.sql.ok, false);
  assert.equal(logged.sql.error, 'sql_rejected');
  const two = await post({ query: 'select 1; delete from deals' });
  assert.equal(two.status, 400);
  assert.match(two.body.detail, /one statement/);
});

test('bad bodies', async () => {
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ query: '   ' })).status, 400);
  for (const limit of [0, 5001, 2.5, '10']) {
    const r = await post({ query: 'select 1', limit });
    assert.equal(r.status, 400, String(limit));
    assert.equal(r.body.error, 'invalid_limit');
  }
});

test("the database's answers map to a status each", async () => {
  const cases = [
    [{ data: { error: { sqlstate: '22012', message: 'division by zero' } }, error: null }, 400, 'sql_error'],
    [{ data: { error: { sqlstate: 'NSQ02', message: 'SQL access reads only the warehouse views' } }, error: null }, 400, 'sql_rejected'],
    [{ data: { error: { sqlstate: '57014', message: 'stopped' } }, error: null }, 408, 'sql_timeout'],
    [{ data: { error: { sqlstate: 'NSQ03', message: 'too large' } }, error: null }, 413, 'sql_too_large'],
    [{ data: { error: { sqlstate: 'NSQ09', message: 'switched off' } }, error: null }, 503, 'sql_unavailable'],
    [{ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }, 503, 'sql_unavailable'],
  ];
  for (const [a, status, error] of cases) {
    answer = a;
    const r = await post({ query: 'select 1' });
    assert.equal(r.status, status, JSON.stringify(r.body));
    assert.equal(r.body.error, error);
  }
  answer = { data: { columns: [], rows: [], truncated: false }, error: null };
});

test('/v2/sql is not a whole-workspace read: a member of a closed workspace reaches it and gets their book', () => {
  assert.equal(wholeWorkspacePath({ originalUrl: '/v2/sql' }), false);
});
