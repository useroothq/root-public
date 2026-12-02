// Monitor workflows (GET-1261): a trigger that watches a source (Reddit first) on a cadence, files each
// post that names an account as a signal there, and runs the workflow once per pass on what it kept;
// "Pick and save posts" scores them and files the good ones in the monitor's table.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/monitors.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerStepHandler, runStepsForTest as runSteps } from '../dist/services/automationRun.mjs';
import { pickPrompt, parsePicks, pickValues, pickedList, runPickStep, MONITOR_TABLE, ensureMonitorTable } from '../dist/services/monitorPick.mjs';
import {
  monitorConfig, monitorConfigProblem, nextMonitorRunAt, keywordHit, matchAccount, inMonitorScope,
  findingSignal, findingText, runMonitor, tickMonitors, MONITOR_FINDINGS_PER_RUN,
} from '../dist/services/monitors.mjs';
import { redditQuery, redditFindings, fetchRedditFindings, resetRedditToken } from '../dist/services/monitorSources/reddit.mjs';

// ── Config ───────────────────────────────────────────────────────────────────

test('config: cleaned, deduped, defaults filled', () => {
  const c = monitorConfig({ source: 'reddit', keywords: [' CRM cleanup ', 'crm cleanup', '', 'Harborline'], subreddits: ['r/sales', '/r/RevOps', 'bad name!'], every: 'nope' });
  assert.deepEqual(c.keywords, ['CRM cleanup', 'Harborline']);
  assert.deepEqual(c.subreddits, ['sales', 'RevOps']);
  assert.equal(c.every, 'daily');
  assert.equal(c.accounts, 'all');
  assert.equal(c.market, false);
});

test('config problem: needs a source and something to watch', () => {
  assert.match(monitorConfigProblem({ source: 'reddit' }), /keyword or a subreddit/);
  assert.match(monitorConfigProblem({ source: 'linkedin', keywords: ['x'] }), /source/);
  assert.match(monitorConfigProblem({ source: 'reddit', keywords: ['x'], accounts: 'icp' }), /ICP score/);
  assert.equal(monitorConfigProblem({ source: 'reddit', keywords: ['x'] }), null);
  assert.equal(monitorConfigProblem({ source: 'reddit', subreddits: ['sales'] }), null);
});

test('cadence: set times of day, in the monitor\'s zone, the next one strictly after now', () => {
  const c = monitorConfig({ source: 'reddit', subreddits: ['sales'], every: 'times', times: ['20:00', '7:00', '15:00', '25:00'], timezone: 'America/New_York' });
  assert.deepEqual(c.times, ['07:00', '15:00', '20:00']);
  // 2026-11-11 10:00 UTC is 05:00 in New York: next is 07:00 ET = 12:00 UTC.
  assert.equal(nextMonitorRunAt(c, new Date('2026-11-11T10:00:00Z')).toISOString(), '2026-11-11T12:00:00.000Z');
  // 21:00 ET: tomorrow 07:00 ET.
  assert.equal(nextMonitorRunAt(c, new Date('2026-11-12T02:00:00Z')).toISOString(), '2026-11-12T12:00:00.000Z');
  assert.match(monitorConfigProblem({ source: 'reddit', subreddits: ['sales'], every: 'times', times: [] }), /times of day/);
});

test('cadence: hourly, daily, weekly forward from now', () => {
  const from = new Date('2026-11-11T10:00:00Z');
  assert.equal(nextMonitorRunAt({ every: 'hourly' }, from).toISOString(), '2026-11-11T11:00:00.000Z');
  assert.equal(nextMonitorRunAt({ every: 'daily' }, from).toISOString(), '2026-11-12T10:00:00.000Z');
  assert.equal(nextMonitorRunAt({ every: 'weekly' }, from).toISOString(), '2026-11-18T10:00:00.000Z');
});

// ── Matching ────────────────────────────────────────────────────────────────

const post = (over = {}) => ({ source: 'reddit', id: 't3_abc', url: 'https://www.reddit.com/r/sales/comments/abc/x/', title: 'Anyone moved off Lumen CRM?', text: 'We are at Fernpoint and our CRM data is a mess.', author: 'deskrat', where: 'r/sales', created_at: '2026-11-11T09:00:00.000Z', ...over });

test('keyword: whole words, any case, phrases', () => {
  assert.equal(keywordHit(post(), ['crm data']), 'crm data');
  assert.equal(keywordHit(post(), ['lumen crm']), 'lumen crm');
  assert.equal(keywordHit(post(), ['RM']), null);   // not inside a word
  assert.equal(keywordHit(post(), ['salesforce']), null);
  assert.equal(keywordHit(post(), []), '');   // a subreddit-only monitor takes every post
});

const accounts = [
  { entity_id: 'a1', name: 'Fernpoint', domain: 'fernpoint.example', icp_score: 82, open_deals: 1, won_deals: 0 },
  { entity_id: 'a2', name: 'Harborline Logistics', domain: 'harborline.example', icp_score: 40, open_deals: 0, won_deals: 2 },
  { entity_id: 'a3', name: 'Data', domain: 'data.example', icp_score: 10, open_deals: 0, won_deals: 0 },
];

test('account match: by name as a whole word, by domain, never on a short common name', () => {
  assert.deepEqual(matchAccount(post(), accounts), { account: accounts[0], by: 'name' });
  assert.deepEqual(matchAccount(post({ text: 'see harborline.example/pricing' }), accounts)?.account.entity_id, 'a2');
  assert.equal(matchAccount(post({ text: 'Harborline Logistics just raised.' }), accounts)?.by, 'name');
  assert.equal(matchAccount(post({ text: 'our data is bad' }), accounts), null);
  assert.equal(matchAccount(post({ title: 'x', text: 'Fernpointer is not Fernpoint-ish' }), accounts)?.account.entity_id, 'a1');
  assert.equal(matchAccount(post({ title: 'x', text: 'nothing here' }), accounts), null);
});

test('account match: a name two accounts share matches neither', () => {
  const twins = [...accounts, { entity_id: 'a4', name: 'Fernpoint', domain: 'fernpoint-two.example' }];
  assert.equal(matchAccount(post(), twins), null);
  assert.equal(matchAccount(post({ text: 'fernpoint-two.example is hiring' }), twins)?.account.entity_id, 'a4');
});

test('scope: all, pipeline, customers, ICP score', () => {
  assert.equal(inMonitorScope(accounts[1], { accounts: 'all' }), true);
  assert.equal(inMonitorScope(accounts[1], { accounts: 'pipeline' }), false);
  assert.equal(inMonitorScope(accounts[0], { accounts: 'pipeline' }), true);
  assert.equal(inMonitorScope(accounts[1], { accounts: 'customers' }), true);
  assert.equal(inMonitorScope(accounts[0], { accounts: 'icp', min_score: 80 }), true);
  assert.equal(inMonitorScope(accounts[1], { accounts: 'icp', min_score: 80 }), false);
});

test('signal row: keyed per post and account, the post link as evidence', () => {
  const s = findingSignal(post(), { accountId: 'a1', keyword: 'crm data', by: 'name', routineId: 'wf1' });
  assert.equal(s.kind, 'market_mention');
  assert.equal(s.account_id, 'a1');
  assert.equal(s.entity_id, 'a1');
  assert.equal(s.source_ref, post().url);
  assert.equal(s.dedupe_key, 'monitor:reddit:t3_abc:a1');
  assert.equal(s.claim_property, 'mention.reddit.t3_abc');
  assert.equal(s.speaker, 'u/deskrat');
  assert.equal(s.detail.keyword, 'crm data');
  assert.match(findingText(post(), { keyword: 'crm data', accountName: 'Fernpoint' }), /r\/sales[\s\S]*Fernpoint[\s\S]*Anyone moved off/);
});

// ── Reddit source ───────────────────────────────────────────────────────────

test('reddit query: keywords quoted and ORed, subreddits restrict the search', () => {
  assert.deepEqual(redditQuery({ keywords: ['crm cleanup', 'Lumen'], subreddits: [] }), { path: '/search', params: { q: '"crm cleanup" OR "Lumen"', sort: 'new', t: 'week', limit: '100', type: 'link' } });
  assert.deepEqual(redditQuery({ keywords: ['crm'], subreddits: ['sales', 'RevOps'] }).path, '/r/sales+RevOps/search');
  assert.equal(redditQuery({ keywords: ['crm'], subreddits: ['sales'] }).params.restrict_sr, '1');
  assert.deepEqual(redditQuery({ keywords: [], subreddits: ['sales'] }), { path: '/r/sales/new', params: { limit: '100' } });
});

test('reddit listing → findings, newer than the cursor only', () => {
  const listing = { data: { children: [
    { kind: 't3', data: { name: 't3_new', permalink: '/r/sales/comments/new/x/', title: 'New', selftext: 'body', author: 'a', subreddit: 'sales', created_utc: 1794387600 } },
    { kind: 't3', data: { name: 't3_old', permalink: '/r/sales/comments/old/x/', title: 'Old', selftext: '', author: 'b', subreddit: 'sales', created_utc: 1793491200 } },
  ] } };
  const f = redditFindings(listing, { since: '2026-11-10T00:00:00.000Z' });
  assert.equal(f.length, 1);
  assert.equal(f[0].id, 't3_new');
  assert.equal(f[0].url, 'https://www.reddit.com/r/sales/comments/new/x/');
  assert.equal(f[0].where, 'r/sales');
});

test('reddit: no app keys says so, and never calls out', async () => {
  resetRedditToken();
  let called = 0;
  const r = await fetchRedditFindings({ keywords: ['x'], subreddits: [] }, { env: {}, fetch: async () => { called++; } });
  assert.deepEqual(r, { ok: false, reason: 'reddit_not_connected' });
  assert.equal(called, 0);
});

test('reddit: app-only token, then the search with it', async () => {
  resetRedditToken();
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('access_token')) return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
    return { ok: true, status: 200, json: async () => ({ data: { children: [] } }) };
  };
  const r = await fetchRedditFindings({ keywords: ['crm'], subreddits: [] }, { env: { REDDIT_CLIENT_ID: 'id', REDDIT_CLIENT_SECRET: 'sec' }, fetch });
  assert.deepEqual(r, { ok: true, findings: [] });
  assert.equal(calls[0].init.method, 'POST');
  assert.match(calls[0].init.headers.Authorization, /^Basic /);
  assert.match(calls[1].url, /^https:\/\/oauth\.reddit\.com\/search\?/);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer tok');
  assert.match(calls[1].init.headers['User-Agent'], /ownable/i);
});

// ── The runner ──────────────────────────────────────────────────────────────

function fakeDb(tables = {}) {
  const inserted = [];
  const updated = [];
  const upserted = [];
  const db = {
    inserted, updated, upserted, tables,
    from(table) {
      let row = null;
      let patch = null;
      const filters = [];
      const rows = () => (tables[table] ?? []).filter(r => filters.every(f => f(r)));
      const q = {
        select: () => q, order: () => q, limit: () => q, or: () => q, like: () => q, not: () => q, range: () => q,
        eq: (k, v) => { filters.push(r => !(k in r) || r[k] === v); return q; },
        in: (k, vs) => { filters.push(r => !(k in r) || vs.includes(r[k])); return q; },
        is: () => q, lte: () => q, gte: () => q, neq: () => q, gt: () => q,
        update: (p) => { patch = p; updated.push({ table, patch: p }); return q; },
        upsert: (r) => { upserted.push({ table, row: r }); row = r; return q; },
        insert: (r) => {
          const key = r?.dedupe_key;
          if (table === 'agent_routine_runs' && key && inserted.some(i => i.table === table && i.row.dedupe_key === key)) { row = null; q._dup = true; return q; }
          row = Array.isArray(r) ? r : { id: `${table}-${inserted.length + 1}`, ...r }; inserted.push({ table, row }); return q;
        },
        single: async () => (q._dup ? { data: null, error: { code: '23505' } } : { data: row ?? rows()[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: patch ? null : (row ?? rows()[0] ?? null), error: null }),
        then: (ok) => Promise.resolve({ data: row ? [row] : rows(), error: null }).then(ok),
      };
      return q;
    },
  };
  return db;
}

const monitor = (cfg = {}, extra = {}) => ({
  id: 'wf1', workspace_id: 'ws1', name: 'Reddit monitor', user_id: null, enabled: true, trigger_kind: 'monitor',
  trigger_config: { source: 'reddit', keywords: ['crm data'], subreddits: [], accounts: 'all', market: false, every: 'daily', ...cfg },
  steps: [{ id: 's', type: 'slack', config: { channel: '#market', text: '{{findings.count}} new\n{{findings.list}}' } }],
  monitor_state: {}, ...extra,
});

const deps = (findings, recorded = []) => ({
  now: new Date('2026-11-11T10:00:00Z'),
  fetchFindings: async () => ({ ok: true, findings }),
  recordFinding: async (_sb, _ws, f, acct) => { recorded.push([f.id, acct?.entity_id ?? null]); },
});
const accountRows = () => accounts.map(a => ({ workspace_id: 'ws1', kind: 'company', ...a }));

test('pass: a post naming an account is filed there as a signal, and the workflow runs once with the posts', async () => {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const recorded = [];
  const db = fakeDb({ entity_list_rows: accountRows() });
  const r = await runMonitor(db, monitor(), deps([post(), post({ id: 't3_b', title: 'crm data at Harborline Logistics', created_at: '2026-11-11T09:10:00.000Z' })], recorded));
  assert.deepEqual([r.found, r.matched, r.kept, r.ran], [2, 2, 2, 1]);
  assert.deepEqual(recorded.map(x => x[1]).sort(), ['a1', 'a2']);
  assert.equal(db.upserted.find(u => u.table === 'account_signals').row.length, 2);
  assert.equal(posted.length, 1);   // one digest, not one ping per post
  assert.match(posted[0], /^2 new\n1\. r\/sales/);
  const runs = db.inserted.filter(i => i.table === 'agent_routine_runs');
  assert.equal(runs.length, 1);
  assert.match(runs[0].row.dedupe_key, /^wf1:monitor:reddit:.+\.\.2026-11-11T09:10:00.000Z$/);
  assert.equal(runs[0].row.state.trigger.kind, 'monitor');
});

test('pass: each account with a signal is charged 10 data credits for the month (GET-1446)', async () => {
  registerStepHandler('slack', async () => ({ ok: true }));
  const db = fakeDb({ entity_list_rows: accountRows() });
  await runMonitor(db, monitor(), deps([post(), post({ id: 't3_b', title: 'crm data at Harborline Logistics', created_at: '2026-11-11T09:10:00.000Z' })]));
  const charges = db.inserted.filter(i => i.table === 'data_credit_usage').map(i => i.row);
  assert.equal(charges.length, 2);
  assert.ok(charges.every(c => c.category === 'signals' && c.credits === 10 && /^signals:a[12]:\d{4}-\d{2}$/.test(c.ref)));
});

test('pass: with no data credits left, nothing is filed on an account; the workflow still runs (GET-1446)', async () => {
  registerStepHandler('slack', async () => ({ ok: true }));
  registerStepHandler('data_credit_gate', async () => ({ allowed: false, reason: 'credits_paused' }));
  try {
    const recorded = [];
    const db = fakeDb({ entity_list_rows: accountRows() });
    const r = await runMonitor(db, monitor(), deps([post()], recorded));
    assert.equal(recorded.length, 0);
    assert.equal(db.upserted.filter(u => u.table === 'account_signals').length, 0);
    assert.equal(db.inserted.filter(i => i.table === 'data_credit_usage').length, 0);
    assert.equal(r.ran, 1);
  } finally {
    registerStepHandler('data_credit_gate', null);
  }
});

test('pass: posts that name no account go to the workflow only when it watches the whole market', async () => {
  registerStepHandler('slack', async () => ({ ok: true }));
  const lonely = post({ title: 'CRM data hygiene tips?', text: 'no company named here' });
  const r1 = await runMonitor(fakeDb({ entity_list_rows: [] }), monitor(), deps([lonely]));
  assert.deepEqual([r1.found, r1.matched, r1.kept, r1.ran], [1, 0, 0, 0]);   // a quiet pass runs nothing
  const db2 = fakeDb({ entity_list_rows: [] });
  const r2 = await runMonitor(db2, monitor({ market: true }), deps([lonely]));
  assert.deepEqual([r2.found, r2.matched, r2.kept, r2.ran], [1, 0, 1, 1]);
  assert.equal(db2.upserted.filter(u => u.table === 'account_signals').length, 0);   // no account, no signal
});

test('pass: a post without a keyword hit is ignored; an account outside scope is not matched', async () => {
  registerStepHandler('slack', async () => ({ ok: true }));
  const db = fakeDb({ entity_list_rows: accountRows() });
  const r = await runMonitor(db, monitor({ accounts: 'customers' }), deps([post(), post({ id: 't3_x', title: 'unrelated', text: 'Fernpoint party' })]));
  assert.deepEqual([r.found, r.matched, r.ran], [1, 0, 0]);
});

test('pass: the same window twice runs once (idempotent)', async () => {
  registerStepHandler('slack', async () => ({ ok: true }));
  const db = fakeDb({ entity_list_rows: accountRows() });
  await runMonitor(db, monitor(), deps([post()]));
  const again = await runMonitor(db, monitor(), deps([post()]));
  assert.equal(again.ran, 0);
});

test('pass: hands at most MONITOR_FINDINGS_PER_RUN posts to the workflow, the newest', async () => {
  registerStepHandler('slack', async () => ({ ok: true }));
  const many = Array.from({ length: MONITOR_FINDINGS_PER_RUN + 5 }, (_, i) => post({ id: `t3_${i}`, created_at: `2026-11-11T09:${String(i % 60).padStart(2, '0')}:${String(Math.floor(i / 60)).padStart(2, '0')}.000Z` }));
  const db = fakeDb({ entity_list_rows: accountRows() });
  const r = await runMonitor(db, monitor(), deps(many));
  assert.equal(r.kept, MONITOR_FINDINGS_PER_RUN);
  assert.equal(r.ran, 1);
});

test('pass: a source that cannot be read says why and moves the cursor nowhere', async () => {
  const db = fakeDb();
  const r = await runMonitor(db, monitor(), { fetchFindings: async () => ({ ok: false, reason: 'reddit_not_connected' }) });
  assert.equal(r.error, 'reddit_not_connected');
  const st = db.updated.find(u => u.table === 'agent_routines')?.patch?.monitor_state;
  assert.equal(st.last_error, 'reddit_not_connected');
  assert.equal(st.cursor_at, undefined);
});

test('pass: the cursor moves to the newest post seen', async () => {
  registerStepHandler('slack', async () => ({ ok: true }));
  const db = fakeDb({ entity_list_rows: [] });
  await runMonitor(db, monitor(), deps([post({ created_at: '2026-11-11T08:00:00.000Z' }), post({ id: 't3_b', created_at: '2026-11-11T09:30:00.000Z' })]));
  const st = db.updated.filter(u => u.table === 'agent_routines').at(-1).patch.monitor_state;
  assert.equal(st.cursor_at, '2026-11-11T09:30:00.000Z');
});

test('tick: a new monitor runs at once; a due one runs; both move to their next slot', async () => {
  const fresh = monitor({}, { id: 'm1', next_run_at: null });
  const due = monitor({}, { id: 'm2', next_run_at: '2026-11-11T09:00:00.000Z' });
  const later = monitor({}, { id: 'm3', next_run_at: '2026-11-12T09:00:00.000Z' });
  const db = fakeDb({ agent_routines: [fresh, due, later] });
  const ran = [];
  const r = await tickMonitors({ supabase: db, now: new Date('2026-11-11T10:00:00Z'), runOne: async (_sb, m) => { ran.push(m.id); return { found: 0, matched: 0, ran: 0 }; }, gate: async (_sb, rows) => rows });
  assert.deepEqual(ran, ['m1', 'm2']);
  assert.equal(r.monitors, 2);
  const slots = db.updated.filter(u => u.table === 'agent_routines').map(u => u.patch.next_run_at);
  assert.ok(slots.includes('2026-11-12T10:00:00.000Z'));
});

// ── Pick and save posts ─────────────────────────────────────────────────────

const posts = [
  post(),
  post({ id: 't3_v', url: 'https://www.reddit.com/r/sales/comments/v/x/', title: 'Help me test my CRM cleanup tool', text: 'DM me', author: 'vendorbob', comments: 0 }),
  post({ id: 't3_c', url: 'https://www.reddit.com/r/sales/comments/c/x/', title: 'How do you keep HubSpot contacts clean?', text: 'Duplicates everywhere.', author: 'opsgal', comments: 2 }),
];

test('pick prompt: about us, the user\'s words, solution fit, the verdicts, every post, a message by default', () => {
  const p = pickPrompt({ context: '## ABOUT US\nWe sell Lumen CRM cleanup.', criteria: 'people drowning in duplicates', posts, verdicts: [{ title: 'Old thread', community: 'r/sales', stage: 'Not relevant', feedback: 'career talk', score: 6 }], minScore: 7 });
  assert.match(p, /We sell Lumen CRM cleanup/);
  assert.match(p, /people drowning in duplicates/);
  assert.match(p, /SOLUTION FIT out of 10: how well what we sell solves THAT problem/);
  assert.match(p, /fit 7 or more/);
  assert.match(p, /Old thread.*Not relevant\. Feedback: career talk/);
  assert.match(p, /id=t3_v/);
  assert.match(p, /"problem"/);
  assert.match(p, /"how_we_help"/);
  assert.match(p, /"message": "<a direct message to the poster/);
  assert.doesNotMatch(p, /"reply"/);
  assert.doesNotMatch(pickPrompt({ posts, message: false }), /"message"/);
  assert.match(pickPrompt({ posts, reply: true }), /"reply"/);
});

test('picks: only known posts at or above the fit line, best first, once each', () => {
  const text = 'Here: {"picks":[{"id":"t3_abc","fit":6,"problem":"messy data","how_we_help":"matching"},{"id":"t3_c","fit":9,"problem":"duplicates","how_we_help":"dedupe"},{"id":"t3_v","fit":3},{"id":"t3_nope","fit":10},{"id":"t3_c","fit":8}]}';
  const picks = parsePicks(text, posts, { minScore: 5 });
  assert.deepEqual(picks.map(p => [p.post.id, p.score]), [['t3_c', 9], ['t3_abc', 6]]);
  assert.equal(picks[0].problem, 'duplicates');
  assert.equal(picks[0].help, 'dedupe');
  assert.equal(parsePicks('not json', posts), null);
});

test('a pick as a row, and the digest list with the problem, the message and the row link', () => {
  const [p] = parsePicks('{"picks":[{"id":"t3_c","fit":9,"problem":"Duplicate contacts in HubSpot","how_we_help":"One record per person","message":"Saw your post on duplicates. We match on email and domain. Is it imports or forms?","reply":"Try this."}]}', posts);
  const v = Object.fromEntries(pickValues(p).map(x => [x.field, x.value]));
  assert.equal(v.link, posts[2].url);
  assert.equal(v.stage, 'Suggested');
  assert.equal(v.posted_by, 'u/opsgal');
  assert.equal(v.fit, 9);
  assert.equal(v.problem, 'Duplicate contacts in HubSpot');
  assert.equal(v.how_we_help, 'One record per person');
  assert.match(v.message, /^Saw your post/);
  assert.equal(v.draft_reply, 'Try this.');
  const list = pickedList([{ ...p, recordId: 'rec9' }], { appUrl: 'https://app.example' });
  assert.match(list, /^1\. r\/sales · "How do you keep HubSpot contacts clean\?" · fit 9\/10/);
  assert.match(list, /Problem: Duplicate contacts in HubSpot/);
  assert.match(list, /How we help: One record per person/);
  assert.match(list, /Message to u\/opsgal: "Saw your post/);
  assert.match(list, /Row: https:\/\/app\.example\/objects\/reddit_thread\/rec9/);
});

test('the table is made once, with its fields, and never doubled', async () => {
  const db = fakeDb({});
  await ensureMonitorTable(db, 'ws1');
  const obj = db.inserted.find(i => i.table === 'object_definitions');
  assert.equal(obj.row.key, MONITOR_TABLE.key);
  const fields = db.inserted.find(i => i.table === 'field_definitions');
  assert.deepEqual(fields.row.map(f => f.key), MONITOR_TABLE.fields.map(f => f.key));
  const db2 = fakeDb({ object_definitions: [{ key: 'reddit_thread', archived_at: null }], field_definitions: MONITOR_TABLE.fields.map(f => ({ key: f.key, object: 'reddit_thread' })) });
  await ensureMonitorTable(db2, 'ws1');
  assert.equal(db2.inserted.length, 0);
});

test('pick step: skips links already in the table, files the picks, leaves the digest vars', async () => {
  const db = fakeDb({
    object_definitions: [{ key: 'reddit_thread', archived_at: null }], field_definitions: MONITOR_TABLE.fields.map(f => ({ key: f.key, object: 'reddit_thread' })),
    entities: [{ id: 'old1', workspace_id: 'ws1', type: 'record', object: 'reddit_thread' }],
    claims: [{ entity_id: 'old1', property: 'field.link', value: posts[0].url }, { entity_id: 'old1', property: 'name', value: 'Anyone moved off Lumen CRM?' }],
  });
  let asked = '';
  const written = [];
  const r = await runPickStep({ id: 'p', type: 'pick_posts', config: { criteria: 'duplicates', min_score: 6 } }, {
    supabase: db, workspaceId: 'ws1', automation: { id: 'wf1', name: 'Reddit' }, ctx: { findings: posts, runId: 'run1' }, hold: false,
    generate: async ({ messages }) => { asked = messages[0].content; return '{"picks":[{"id":"t3_c","fit":8,"problem":"duplicates","how_we_help":"matching","message":"Hi"}]}'; },
    write: async (args) => { written.push(args); return { ok: true, id: 'rec1' }; },
    loadContext: async () => 'We sell Lumen CRM cleanup.',
  });
  assert.doesNotMatch(asked, /id=t3_abc/);   // already in the table
  assert.match(asked, /id=t3_c/);
  assert.match(asked, /"message"/);   // a message to the poster by default
  assert.equal(written.length, 1);
  assert.equal(written[0].action, 'create');
  assert.equal(written[0].object, 'reddit_thread');
  assert.equal(r.vars['picked.count'], '1');
  assert.match(r.vars['picked.list'], /objects\/reddit_thread\/rec1|How do you keep/);
  assert.match(r.detail, /Picked 1 of 2, added 1/);
});

test('pick step in a test: picks, writes nothing', async () => {
  const written = [];
  const r = await runPickStep({ id: 'p', type: 'pick_posts', config: {} }, {
    supabase: fakeDb({}), workspaceId: 'ws1', automation: { id: 'wf1' }, ctx: { findings: posts, test: true }, hold: true,
    generate: async () => '{"picks":[{"id":"t3_c","fit":8,"problem":"x","how_we_help":"y"}]}', write: async (a) => { written.push(a); return { ok: true, id: 'r' }; }, loadContext: async () => null,
  });
  assert.equal(written.length, 0);
  assert.match(r.detail, /would add it/);
});

test('the template: monitor three times a day, pick, only if something was picked, one Slack digest', async () => {
  const { revPlayTemplateById } = await import('../dist/services/revPlayTemplates.mjs');
  const flow = revPlayTemplateById('reddit_monitor').flow;
  assert.equal(flow.trigger.kind, 'monitor');
  assert.deepEqual(flow.trigger.config.times, ['07:00', '15:00', '20:00']);
  assert.deepEqual(flow.steps.map(s => s.type), ['pick_posts', 'only_if', 'slack']);
  assert.deepEqual(flow.steps[0].config, { criteria: '', min_score: 6, message: true, reply: false });
  assert.deepEqual(flow.steps[1].config.rules, [{ field: 'picked.count', op: 'gt', value: '0' }]);
  assert.match(flow.steps[2].config.text, /\{\{picked\.count\}\}.*\{\{picked\.list\}\}/s);
});

test('only if: a pass with nothing picked posts no digest', async () => {
  const posted = [];
  registerStepHandler('slack', async (a) => { posted.push(a.text); return { ok: true }; });
  const steps = [
    { id: 'o', type: 'only_if', config: { match: 'all', rules: [{ field: 'findings.count', op: 'gt', value: '0' }] } },
    { id: 's', type: 'slack', config: { channel: '#reddit', text: '{{findings.count}} posts' } },
  ];
  await runSteps({ id: 'wf1', steps }, null, { stage: 'monitor', ctx: { supabase: fakeDb({}), workspaceId: 'ws1', findings: [], runId: 'r1', writeAllInLoop: true } });
  assert.equal(posted.length, 0);
  await runSteps({ id: 'wf1', steps }, null, { stage: 'monitor', ctx: { supabase: fakeDb({}), workspaceId: 'ws1', findings: posts, runId: 'r2', writeAllInLoop: true } });
  assert.deepEqual(posted, ['3 posts']);
});
