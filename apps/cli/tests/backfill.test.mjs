// `root backfill` (GET-1085): no tools for the model, stopping and limits lose nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandFor, parseAnswer, isPlanLimit, progressLine, runBackfill, rerunCommand, reviewLine, proposalsLines, RERUN } from '../src/backfill.js';

const CALL = { id: 'c1', system: 'sys', messages: [{ role: 'user', content: 'hello' }] };
const MODELS = { claude: { model: 'm', effort: 'low' }, codex: { model: 'g', effort: 'low' } };
const OK = JSON.stringify({ result: 'answer', usage: { input_tokens: 5, output_tokens: 2 } });

test('Claude runs with no tools, no settings and no MCP', () => {
  const { args } = commandFor('claude', MODELS.claude, CALL);
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(args[args.indexOf('--setting-sources') + 1], '');
  assert.ok(args.includes('--strict-mcp-config'));
});

test('Codex runs with its shell off: the read-only sandbox can still read files', () => {
  const { args } = commandFor('codex', MODELS.codex, CALL);
  assert.ok(args.includes('features.shell_tool=false'));
  assert.ok(args.includes('mcp_servers={}'));
});

test('parses both answers, and an error is not an answer', () => {
  assert.equal(parseAnswer('claude', OK).text, 'answer');
  assert.equal(parseAnswer('codex', '{"item":{"type":"agent_message","text":"hi"}}\n{"usage":{"input_tokens":1,"output_tokens":1}}').text, 'hi');
  assert.throws(() => parseAnswer('claude', JSON.stringify({ is_error: true, result: 'nope' })));
  assert.throws(() => parseAnswer('codex', 'noise'));
});

test('tells a plan limit from a bad call', () => {
  assert.ok(isPlanLimit("You've hit your usage limit"));
  assert.ok(!isPlanLimit('unexpected end of JSON'));
});

function harness({ pages, run }) {
  const answers = [], slept = [], logs = [];
  let t = 0;
  return {
    answers, slept, logs,
    go: () => runBackfill({
      agent: 'claude', jobId: 'j', run, log: (l) => logs.push(l), now: () => t,
      sleep: async (ms) => { slept.push(ms); t += ms; },
      api: { calls: async () => pages.shift(), answer: async (id, body) => { answers.push({ id, ...body }); } },
    }),
  };
}

test('answers calls until the job is done', async () => {
  const h = harness({ run: async () => OK, pages: [
    { status: 'own_model_running', models: MODELS, calls: [CALL] },
    { status: 'own_model_running', models: MODELS, calls: [] },
    { status: 'done', models: MODELS, calls: [] },
  ] });
  const r = await h.go();
  assert.deepEqual(r, { status: 'done', answered: 1, read: 0, failed: 0 });
  assert.equal(h.answers[0].answer, 'answer');
  assert.equal(h.answers[0].model, 'm');
});

test('a plan limit waits and retries; it never fails the read', async () => {
  let n = 0;
  const h = harness({ run: async () => { if (n++ === 0) throw new Error('usage limit reached'); return OK; }, pages: [
    { status: 'own_model_running', models: MODELS, calls: [CALL] },
    { status: 'done', models: MODELS, calls: [] },
  ] });
  await h.go();
  assert.equal(h.answers.length, 1);
  assert.equal(h.answers[0].answer, 'answer');
  assert.equal(h.slept[0], 30 * 60_000);
});

test('a call that keeps failing is reported, and the rest carry on', async () => {
  const h = harness({ run: async () => { throw new Error('bad output'); }, pages: [
    { status: 'own_model_running', models: MODELS, calls: [CALL] },
    { status: 'done', models: MODELS, calls: [] },
  ] });
  const r = await h.go();
  assert.equal(h.answers[0].error, 'bad output');
  assert.equal(r.answered, 0);
});

test('progress says how far it is, and that stopping is safe', () => {
  assert.match(progressLine({ total: 130, done: 12 }, 40), /Read 12 of 130 .*Ctrl-C.*carry on/);
  assert.match(progressLine(null, 5), /5 reads done.*carry on/);
  assert.match(progressLine(null, 0), /Getting ready to read.*carry on/);
});

test('progress is printed, and says the same thing only so often', async () => {
  const h = harness({ run: async () => OK, pages: [
    { status: 'own_model_running', models: MODELS, calls: [] },
    { status: 'own_model_running', models: MODELS, calls: [] },
    { status: 'done', reading: { read: 7, failed: 1 }, models: MODELS, calls: [] },
  ] });
  const r = await h.go();
  assert.equal(h.logs.filter(l => /Getting ready/.test(l)).length, 1);
  assert.equal(r.read, 7);
  assert.equal(r.failed, 1);
});

test('a job the server paused while we were away is picked up again', async () => {
  let resumed = 0;
  const pages = [{ status: 'paused_own_model', models: MODELS, calls: [] }, { status: 'done', models: MODELS, calls: [] }];
  const r = await runBackfill({ agent: 'claude', jobId: 'j', run: async () => OK, log: () => {}, sleep: async () => {}, api: { calls: async () => pages.shift(), answer: async () => {}, resume: async () => { resumed++; } } });
  assert.equal(resumed, 1);
  assert.equal(r.status, 'done');
});

test('a job that failed on our side says so', async () => {
  const h = harness({ run: async () => OK, pages: [{ status: 'failed', error: 'boom', models: MODELS, calls: [] }] });
  await assert.rejects(h.go(), /boom/);
});

test('the package ships backfill, at a version that has it, and says how to carry on with npx', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.files.includes('src'), 'src/backfill.js goes in the tarball');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.match(progressLine({ total: 4, done: 1 }, 0), /npx @useroothq\/cli@latest backfill/);
  assert.match(progressLine({ total: 4, done: 1, kind: 'meetings' }, 0), /of 4 meetings/);
});

test('with neither agent signed in, detectAgents finds nothing and a missing binary is not a crash', async () => {
  const { detectAgents, NO_AGENT } = await import('../src/backfill.js');
  assert.deepEqual(detectAgents(() => ({ status: null, error: new Error('ENOENT') })), []);
  assert.deepEqual(detectAgents((cmd) => ({ status: cmd === 'codex' ? 0 : 1 })), ['codex']);
  assert.match(NO_AGENT, /Claude Code/);
  assert.match(NO_AGENT, /Codex/);
});

test('the CLI starts, and reports its own version', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [new URL('../src/index.js', import.meta.url).pathname, '--version'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(r.stdout.trim(), pkg.version);
});

test('an estimate with nothing in it reads as empty', async () => {
  const { emptyEstimate } = await import('../src/backfill.js');
  assert.equal(emptyEstimate({ email_thread: 0, meeting: 0, call: 0 }), true);
  assert.equal(emptyEstimate({ email_thread: 0, meeting: 3, call: 0 }), false);
  assert.equal(emptyEstimate(undefined), true);
});

test("the carry-on line stays in the workspace this run read", () => {
  assert.equal(rerunCommand(), RERUN);
  assert.equal(rerunCommand("ws-1"), `${RERUN} --workspace ws-1`);
  assert.match(progressLine({ total: 4, done: 1 }, 0, rerunCommand("ws-1")), /backfill --workspace ws-1` again/);
});

test("the estimate names Slack only when there is some, and progress says what it reads", async () => {
  const { estimateLine } = await import("../src/backfill.js");
  assert.equal(estimateLine(180, { email_thread: 40, meeting: 3, call: 0 }), "Last 180 days: about 40 email threads, 3 meetings, 0 calls.");
  assert.equal(estimateLine(365, { email_thread: 0, meeting: 0, call: 0, slack: 12 }), "Last 365 days: about 0 email threads, 0 meetings, 0 calls, 12 Slack conversations.");
  assert.match(progressLine({ total: 12, done: 4, kind: "slack" }, 0), /^Read 4 of 12 Slack conversations\./);
});

test('the end of a backfill says how many decisions are left to review, with the link (GET-1152)', async () => {
  assert.equal(reviewLine({ mentions: 12, url: 'https://app.example/review' }), '12 to review: https://app.example/review');
  assert.equal(reviewLine({ mentions: 5, to_review: 5, not_on_file: 12, url: 'https://app.example/review' }), '5 to review: https://app.example/review (12 not on file)');
  // Not on file is quiet: nothing to decide is no line, however many there are.
  assert.equal(reviewLine({ mentions: 0, to_review: 0, not_on_file: 30, url: 'https://app.example/review' }), null);
  assert.equal(reviewLine({ mentions: 0, url: 'https://app.example/review' }), null);
  assert.equal(reviewLine(null), null);
  const api = { calls: async () => ({ status: 'done', reading: { read: 3 }, memory_review: { mentions: 4, url: 'https://app.example/review' } }), answer: async () => {} };
  const r = await runBackfill({ api, agent: 'claude', jobId: 'j', run: async () => '', sleep: async () => {}, log: () => {} });
  assert.deepEqual(r.memoryReview, { mentions: 4, url: 'https://app.example/review' });
});

// ── Who's who before reading (GET-1159) ─────────────────────────────────────────────────────────
const REL = { judged: 12, to_confirm: 2, url: 'https://app.example/routing', mode: 'proceed', waiting: false,
  top: [{ name: 'Ivy Calder', group: 'prospect', confidence: 0.42, reason: 'Pricing talk ×3' }, { name: 'Nell Ortiz', group: 'partner', confidence: 0.6, reason: 'Sends referrals' }] };

test('the proposals table: who is worth a look, where to confirm, and what happens next', () => {
  const lines = proposalsLines(REL);
  assert.equal(lines[0], "Who's who: 12 people judged, 2 worth a look.");
  assert.match(lines[1], /^ {2}Ivy Calder +prospect +42% {2}Pricing talk ×3$/);
  assert.equal(lines.at(-2), 'Confirm or fix them: https://app.example/routing');
  assert.match(lines.at(-1), /Reading now/);
  assert.match(proposalsLines({ ...REL, waiting: true }).at(-1), /Waiting for you to confirm/);
  assert.equal(proposalsLines({ judged: 0 }), null);
  assert.match(progressLine({ kind: 'relationships' }, 0), /who each person is/);
});

test('the loop prints the proposals once, as soon as they are in', async () => {
  const pages = [
    { status: 'own_model_running', reading: { kind: 'relationships' }, relationships: REL, calls: [] },
    { status: 'own_model_running', reading: { kind: 'meetings', done: 1, total: 3 }, relationships: REL, calls: [] },
    { status: 'done', reading: { read: 3 } },
  ];
  const logged = [];
  await runBackfill({ agent: 'claude', jobId: 'j', run: async () => '', log: (l) => logged.push(l), sleep: async () => {}, api: { calls: async () => pages.shift(), answer: async () => {} } });
  assert.equal(logged.filter(l => l.startsWith("Who's who")).length, 1);
});

test('the report is written on your plan, from its data only, and stands without it', async () => {
  const { writeReport } = await import('../src/backfill.js');
  const posted = [];
  const writing = { system: 'write it', messages: [{ role: 'user', content: '<report_data>{}</report_data>' }] };
  const api = { report: async () => ({ url: 'https://app/report/r1', writing, models: MODELS }), writing: async (id, body) => { posted.push([id, body]); } };
  let ran;
  const url = await writeReport({ api, agent: 'claude', jobId: 'j1', run: async (cmd) => { ran = cmd; return JSON.stringify({ result: '{"summary":[]}', usage: {} }); } });
  assert.equal(url, 'https://app/report/r1');
  assert.equal(ran.args[ran.args.indexOf('--tools') + 1], '', 'no tools: the data quotes other people');
  assert.deepEqual(posted, [['j1', { answer: '{"summary":[]}', model: 'm' }]]);
  const failed = await writeReport({ api: { ...api, writing: async () => { throw new Error('no'); } }, agent: 'claude', jobId: 'j1', run: async () => { throw new Error('limit'); } });
  assert.equal(failed, 'https://app/report/r1', 'a model that fails leaves the report as code wrote it');
  const written = await writeReport({ api: { ...api, report: async () => ({ url: 'u', writing: null, models: MODELS }) }, agent: 'claude', jobId: 'j1', run: async () => { throw new Error('not asked'); } });
  assert.equal(written, 'u');
});
