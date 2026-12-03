// The GTM Brain's research setup, the server's part (GET-1400, PR 2). Started the moment a run is created
// (GET-1508, the API kicks /internal/brain-setup/kick), and every 15 seconds (GET-1418) after: each open
// server run (brain_setup_runs, mode 'server') works its next step (packages/core/src/brain/setupRun.mjs).
// It reads what the company already wrote down (its repo's markdown, the links pasted at step 1, GET-1518),
// the company's website and, for Voice, the starter's own sent business email; it asks our
// models (OpenRouter). Never the person's own Claude or Codex: that runner is for reading history. A web search runs only with
// EXA_API_KEY; without one, competitors, hiring and stack, and keywords are left for the user's agent.
// Everything it finds is a PROPOSAL in the GTM Brain.
import { gtmBrain, createMessage, ownCallStatus, dropWorkflowCall, ON_US_PREFIX } from '@useroothq/core';
import { mayReadWorkspace } from '../lib/creditGate.mjs';

const env = (k) => (process.env[k] || '').trim();
// A step that takes longer than this is marked failed, so one stuck call never holds up the research.
const STEP_TIMEOUT_MS = 4 * 60_000;

/**
 * A web search over Exa, or null when the server has no key. The request Exa recommends for a search
 * that feeds our own model as one step of a larger task (its build-with-exa skill, GET-1424): the
 * query, type auto, highlights for the page text, and the step's objective. Nothing else: no
 * numResults, category, domain or freshness controls.
 */
export function exaSearch(key = env('EXA_API_KEY'), { fetchImpl = fetch } = {}) {
  if (!key) return null;
  return async (query, objective = null) => {
    const r = await fetchImpl('https://api.exa.ai/search', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ query, type: 'auto', ...(objective ? { objective } : {}), contents: { highlights: true } }), signal: AbortSignal.timeout(30_000) });
    if (!r.ok) { console.warn(`[BRAIN_SETUP] Exa search ${r.status}`); return []; }
    const data = await r.json().catch(() => ({}));
    return (data.results ?? []).filter(x => x?.url).map(x => ({ url: x.url, title: x.title ?? null,
      text: Array.isArray(x.highlights) && x.highlights.length ? x.highlights.join('\n') : (x.text ?? '') }));
  };
}

/**
 * Read one page through Exa's contents (GET-1518): a pasted link that needs a browser to show its text
 * (Notion and the like). -> { title, text } or null. Null when the server has no key.
 */
export function exaContents(key = env('EXA_API_KEY'), { fetchImpl = fetch } = {}) {
  if (!key) return null;
  return async (url) => {
    const r = await fetchImpl('https://api.exa.ai/contents', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ urls: [url], text: true }), signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!r?.ok) return null;
    const x = (await r.json().catch(() => ({})))?.results?.[0];
    return x?.text ? { title: x.title ?? null, text: String(x.text) } : null;
  };
}

/**
 * A pasted link's page. Redirects are followed by hand, at most three, and a hop to a private or local
 * address is never requested (a pasted link must not reach inside our network). DNS that points a
 * public name at a private address is not checked here.
 */
export async function getLink(url, { fetchImpl = fetch } = {}) {
  let at = url;
  for (let hop = 0; hop < 4; hop++) {
    let u;
    try { u = new URL(at); } catch { return ''; }
    if (!['http:', 'https:'].includes(u.protocol) || gtmBrain.privateHost(u.hostname)) return '';
    const r = await fetchImpl(at, { redirect: 'manual', headers: { 'user-agent': 'Root' }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!r) return '';
    if (r.status >= 300 && r.status < 400) { const next = r.headers?.get?.('location'); if (!next) return ''; at = new URL(next, at).toString(); continue; }
    return r.ok ? await r.text().catch(() => '') : '';
  }
  return '';
}

/**
 * The workspace's first research is on us (GET-1454): its model calls are logged as ON_US_PREFIX +
 * feature, which the usage meter never charges, and it runs even with no usage left. Any later run (a
 * redo, a refresh) is paid from usage as before. First = the oldest server run the workspace has.
 */
export async function isFirstServerRun(sb, run) {
  // On us until a server run has actually researched something: a run where every step failed
  // (the runner bug of 2026-11-20) does not use up the free one.
  const { data, error } = await sb.from('brain_setup_runs').select('id, created_at, steps').eq('workspace_id', run.workspace_id).eq('mode', 'server')
    .order('created_at', { ascending: true });
  if (error) return false;
  const earlier = (data ?? []).filter((r) => r.id !== run.id && String(r.created_at) <= String(run.created_at));
  return !earlier.some((r) => (r.steps ?? []).some((st) => st.status === 'done'));
}

/** What a run reaches, for one workspace and starter. */
export function setupDeps(sb, run, { search = exaSearch(), get = getLink, contents = exaContents() } = {}) {
  let onUs = null;
  // What the company already wrote down (GET-1518), read once per pass and shared by every step.
  let own = null;
  const firstRun = () => (onUs ??= isFirstServerRun(sb, run).catch(() => false));
  // The site is read once per pass, not once per step (company, ICP and voice all read it).
  const sites = new Map();
  // "Is this new persona or competitor one the brain already has?" asks our models, never the person's
  // runner: on the runner it waited 45 seconds a file (GET-1463).
  let judge = null;
  const judgeOnUs = async (req) => {
    judge ??= gtmBrain.brainJudge(sb, run.workspace_id, { userId: run.started_by ?? null, source: 'credits', featurePrefix: (await firstRun()) ? ON_US_PREFIX : '' });
    return judge(req);
  };
  return {
    // The first step to ask hears each page as it is read (GET-1508); the rest share the same read.
    readSite: (domain, opts = {}) => { if (!sites.has(domain)) sites.set(domain, gtmBrain.readSite(domain, opts).catch(() => [])); return sites.get(domain); },
    judge: judgeOnUs,
    search,
    ownDocs: () => (own ??= gtmBrain.loadOwnDocs(sb, run.workspace_id, run.id, { get, contents }).catch(() => [])),
    emails: () => gtmBrain.ownBusinessEmails(sb, run.workspace_id, run.started_by),
    credits: async (req) => {
      const free = await firstRun();
      if (!free) {
        const gate = await mayReadWorkspace(run.workspace_id);
        if (gate && gate.allowed === false) throw new Error('Out of credits. Nothing was written.');
      }
      const msg = await createMessage({ meter: { workspaceId: run.workspace_id }, feature: free ? `${ON_US_PREFIX}${req.feature}` : req.feature, tier: req.tier === 'brain_strong' ? 'brain_strong' : 'brain', max_tokens: req.max_tokens ?? 4000,
        system: req.system, messages: req.messages, accept: (t) => t.includes('{') });
      return (msg.content?.find?.((b) => b.type === 'text')?.text ?? '').trim();
    },
    // No queueOwn: the research never goes to the person's own Claude or Codex, even on an older run
    // that says own_plan; it runs on our models. A step already waiting on the runner still finishes.
    ownStatus: (own) => ownCallStatus(sb, own),
    dropOwn: (id) => dropWorkflowCall(sb, id),
  };
}

/** A step with a time limit: past it the step is marked failed and the pass moves on. */
async function stepWithLimit(sb, run, ctx, deps, stepId, limitMs) {
  let timer;
  // Past the limit the step is told to stop writing (GET-1508): its late notes would set a failed step
  // back to running.
  const stop = new AbortController();
  const limit = new Promise((resolve) => { timer = setTimeout(() => { stop.abort(); resolve('timeout'); }, limitMs); });
  try {
    const r = await Promise.race([gtmBrain.advanceRun(sb, run, ctx, deps, { ...(stepId ? { stepId } : {}), signal: stop.signal }), limit]);
    if (r !== 'timeout') return r;
    const id = stepId ?? gtmBrain.nextStep(gtmBrain.runSteps(run.steps))?.id;
    if (id) await gtmBrain.markStep(sb, run.workspace_id, run.id, id, { status: 'failed', note: 'Took too long. Try again later.' }).catch(() => null);
    console.warn(`[BRAIN_SETUP] ${run.id} ${id}: over ${Math.round(limitMs / 1000)}s, marked failed`);
    return { step: id, status: 'failed' };
  } finally { clearTimeout(timer); }
}

/** One run: the company step first (the others read what it wrote), then every other step at once (GET-1463). */
async function advanceOne(sb, first, { deps, limitMs }) {
  const { data: ws } = await sb.from('workspaces').select('name, website').eq('id', first.workspace_id).maybeSingle();
  let website = String(ws?.website ?? '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].toLowerCase() || null;
  if (!website) website = (await sb.from('workspace_own_domains').select('domain').eq('workspace_id', first.workspace_id).limit(1)).data?.[0]?.domain ?? null;
  const ctx = { website, company: ws?.name ?? null };
  const d = deps(sb, first);
  let worked = 0;
  let run = first;
  const open = (r) => gtmBrain.runSteps(r.steps).filter((s) => ['pending', 'running', 'waiting'].includes(s.status));
  if (open(run).some((s) => s.id === 'company')) {
    const r = await stepWithLimit(sb, run, ctx, d, 'company', limitMs);
    if (!r) return worked;
    worked++;
    run = (await gtmBrain.latestRun(sb, run.workspace_id)) ?? run;
    if (run.id !== first.id || run.status === 'done' || run.status === 'canceled') return worked;
  }
  const rest = open(run);
  const results = await Promise.all(rest.map((s) => stepWithLimit(sb, run, ctx, d, s.id, limitMs)
    .catch((err) => { console.warn(`[BRAIN_SETUP] ${run.id} ${s.id}: ${err.message}`); return null; })));
  return worked + results.filter(Boolean).length;
}

const RUN_COLS = 'id, workspace_id, started_by, mode, status, steps, ai_source, created_at';
const OPEN = ['queued', 'running', 'waiting'];

// The runs this process is working right now (GET-1508). Each run is worked by one pass at a time, and
// only that run waits for it: the 15 second pass used to be one pass for everyone, so a run created
// while another run was being researched waited for that whole research, minutes, before it started.
const inFlight = new Set();

/** Work one run unless this process is already working it. -> steps worked. */
async function workRun(sb, run, { deps, limitMs, busy }) {
  if (busy.has(run.id)) return 0;
  busy.add(run.id);
  try {
    // The row as it is now, not as the pass selected it: a kick may have finished this run in between,
    // and its old steps would read pending and be researched twice.
    const { data: fresh } = await sb.from('brain_setup_runs').select(RUN_COLS).eq('id', run.id).maybeSingle();
    if (!fresh || fresh.mode !== 'server' || !OPEN.includes(fresh.status)) return 0;
    return await advanceOne(sb, fresh, { deps, limitMs });
  }
  catch (err) { console.warn(`[BRAIN_SETUP] ${run.workspace_id}: ${err.message}`); return 0; }
  finally { busy.delete(run.id); }
}

/** One pass over the open server runs, each run on its own; runs already being worked are skipped. -> steps worked. */
export async function advanceBrainSetups(sb, { deps = setupDeps, limit = 20, limitMs = STEP_TIMEOUT_MS, busy = inFlight } = {}) {
  const { data: runs, error } = await sb.from('brain_setup_runs').select(RUN_COLS)
    .eq('mode', 'server').in('status', OPEN).order('updated_at', { ascending: true }).limit(limit);
  if (error) { if (!/brain_setup_runs/.test(error.message ?? '')) console.warn('[BRAIN_SETUP]', error.message); return 0; }
  const worked = await Promise.all((runs ?? []).filter((run) => !busy.has(run.id)).map((run) => workRun(sb, run, { deps, limitMs, busy })));
  return worked.reduce((a, b) => a + b, 0);
}

/**
 * Start one run now (GET-1508): the API calls this as soon as the run is created, so the person sees
 * the research begin within a second instead of at the next 15 second pass. An agent run, a finished
 * run or one already being worked is left alone. -> steps worked.
 */
export async function kickBrainSetup(sb, runId, { deps = setupDeps, limitMs = STEP_TIMEOUT_MS, busy = inFlight } = {}) {
  if (!runId || busy.has(runId)) return 0;
  const { data: run, error } = await sb.from('brain_setup_runs').select(RUN_COLS).eq('id', runId).maybeSingle();
  if (error || !run || run.mode !== 'server' || !OPEN.includes(run.status)) return 0;
  return workRun(sb, run, { deps, limitMs, busy });
}
