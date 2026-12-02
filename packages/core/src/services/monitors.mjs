// Monitor workflows (GET-1261): Workflows that watch the outside world.
//
// A monitor is a trigger with four settings: the SOURCE (Reddit first), WHAT TO WATCH (subreddits and
// keywords), WHICH ACCOUNTS (all, open pipeline, customers, or an ICP score and up) and WHEN (every
// hour, day or week, or at set times of day, like 07:00, 15:00 and 20:00). On its slot it reads what
// is new since its cursor and keeps the posts that name a keyword (every post, with no keywords set).
//
// Then two things happen, in this order:
//
//   1. Each post that names one of our accounts is filed there (an observation and its claim, with the
//      post as evidence) and as a `market_mention` account signal, so the account shows it and every
//      Workflow that starts on signals hears it. Matching is deterministic and cheap: the account's
//      domain anywhere in the text, or its name as a whole phrase (a one-word name only as written,
//      never a generic word). A name two accounts share matches neither.
//   2. The workflow runs ONCE for the pass, with every post it kept: the posts that named an account,
//      plus, when the monitor watches the whole market (`market: true`), the ones that named none. Its
//      steps read them together, the way a person scans a feed: "Pick and save posts" (monitorPick.mjs)
//      scores them and files the good ones in a table, and one Slack step sends the digest.
//
// One run per pass (the run's dedupe key is the pass's window), one signal per post and account. A
// quiet pass runs nothing. A monitor is a solo trigger like the clock: it never combines with others.

import { getSupabaseClient } from '../db/client.js';
import { recordObservation } from '../db/observations.js';
import { recomputeClaim } from '../db/claims.js';
import { runFlowSteps, runOutcomeRow, stepHandler } from './automationRun.mjs';
import { dropStoppedRoutines } from './routineGate.mjs';
import { fetchRedditFindings } from './monitorSources/reddit.mjs';
import { nextRunAt } from './routineSchedule.mjs';
import { SOURCE_LABEL, findingsText } from './monitorVars.mjs';
import { chargeAccountSignals } from '../db/dataCredits.mjs';

export { findingsVars } from './monitorVars.mjs';

export const MONITOR_SOURCES = ['reddit'];
export const MONITOR_CADENCES = { hourly: 3_600_000, daily: 86_400_000, weekly: 7 * 86_400_000 };
/** `times`: at set times of day in the monitor's zone (up to 6), e.g. 07:00, 15:00 and 20:00. */
export const MONITOR_EVERY = [...Object.keys(MONITOR_CADENCES), 'times'];
const MAX_TIMES = 6;
export const MONITOR_SCOPES = ['all', 'pipeline', 'customers', 'icp'];
/** How many posts one pass hands its workflow. The rest wait for the next pass. */
export const MONITOR_FINDINGS_PER_RUN = 60;
const MAX_KEYWORDS = 20;
const MAX_SUBREDDITS = 10;
const MAX_ACCOUNTS = 5000;

const FETCHERS = { reddit: fetchRedditFindings };

const clean = (v, n = 80) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const uniqCi = (xs) => { const seen = new Set(); return xs.filter(x => { const k = x.toLowerCase(); return x && !seen.has(k) && seen.add(k); }); };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── Config ───────────────────────────────────────────────────────────────────

/** A monitor's settings, cleaned and with defaults. Pure. */
export function monitorConfig(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const keywords = uniqCi((Array.isArray(c.keywords) ? c.keywords : []).map(k => clean(k))).filter(Boolean).slice(0, MAX_KEYWORDS);
  const subreddits = uniqCi((Array.isArray(c.subreddits) ? c.subreddits : [])
    .map(s => clean(s, 40).replace(/^\/?r\//i, ''))
    .filter(s => /^[A-Za-z0-9_]{2,21}$/.test(s))).slice(0, MAX_SUBREDDITS);
  const score = Number(c.min_score);
  return {
    source: MONITOR_SOURCES.includes(c.source) ? c.source : (c.source ? String(c.source) : 'reddit'),
    keywords, subreddits,
    accounts: MONITOR_SCOPES.includes(c.accounts) ? c.accounts : 'all',
    ...(Number.isFinite(score) ? { min_score: Math.max(0, Math.min(100, Math.round(score))) } : {}),
    market: c.market === true,
    every: MONITOR_EVERY.includes(c.every) ? c.every : 'daily',
    ...(c.every === 'times' ? { times: cleanTimes(c.times) } : {}),
    ...(typeof c.timezone === 'string' && validZone(c.timezone) ? { timezone: c.timezone } : {}),
  };
}

function validZone(tz) { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } }

/** "7:00", "15:00 " -> ["07:00", "15:00"], sorted, unique, at most MAX_TIMES. Pure. */
function cleanTimes(raw) {
  const out = new Set();
  for (const t of Array.isArray(raw) ? raw : []) {
    const m = String(t ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m || +m[1] > 23 || +m[2] > 59) continue;
    out.add(`${m[1].padStart(2, '0')}:${m[2]}`);
  }
  return [...out].sort().slice(0, MAX_TIMES);
}

/** Why a monitor cannot run as set, or null. Pure. */
export function monitorConfigProblem(raw) {
  const c = monitorConfig(raw);
  if (!MONITOR_SOURCES.includes(raw?.source ?? 'reddit')) return 'Pick a source to watch.';
  if (!c.keywords.length && !c.subreddits.length) return 'Add a keyword or a subreddit to watch.';
  if (c.accounts === 'icp' && c.min_score === undefined) return 'Set the lowest ICP score to watch.';
  if (c.every === 'times' && !c.times.length) return 'Set the times of day to look.';
  return null;
}

/** The monitor's next slot, strictly after `from`. Set times read the wall clock in its zone. Pure. */
export function nextMonitorRunAt(cfg, from = new Date(), zone = 'UTC') {
  if (cfg?.every === 'times' && cfg.times?.length) {
    const tz = cfg.timezone || zone || 'UTC';
    const slots = cfg.times.map(at => nextRunAt({ trigger_kind: 'clock', frequency: 'daily', at_time: at, timezone: tz }, from)).filter(Boolean);
    if (slots.length) return new Date(Math.min(...slots.map(Number)));
  }
  return new Date(+from + (MONITOR_CADENCES[cfg?.every] ?? MONITOR_CADENCES.daily));
}

/** "Reddit · every day · 2 keywords", for a card. Pure. */
export function describeMonitor(raw) {
  const c = monitorConfig(raw);
  const every = c.every === 'times' ? `at ${c.times.join(', ')}` : { hourly: 'every hour', daily: 'every day', weekly: 'every week' }[c.every];
  const what = [c.keywords.length && `${c.keywords.length} keyword${c.keywords.length === 1 ? '' : 's'}`, c.subreddits.length && c.subreddits.map(s => `r/${s}`).join(', ')].filter(Boolean).join(' in ');
  return [SOURCE_LABEL[c.source] ?? c.source, every, what].filter(Boolean).join(' · ');
}

// ── Matching ────────────────────────────────────────────────────────────────

const haystack = (f) => `${f?.title ?? ''}\n${f?.text ?? ''}`;

/** The first keyword the finding names (whole words, any case), '' when none are set, null on a miss. Pure. */
export function keywordHit(finding, keywords = []) {
  if (!keywords.length) return '';
  const text = haystack(finding);
  for (const k of keywords) {
    if (new RegExp(`(^|[^\\p{L}\\p{N}])${esc(k)}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(text)) return k;
  }
  return null;
}

/** Words too generic to be a company's name in someone's post. */
const GENERIC = new Set(['data', 'sales', 'cloud', 'labs', 'group', 'tech', 'app', 'apps', 'team', 'home', 'work', 'help', 'start', 'next', 'open', 'close', 'front', 'notion', 'level', 'scale', 'base', 'loop', 'flow', 'pilot', 'core', 'one', 'first', 'best', 'smart', 'global', 'digital', 'systems', 'solutions', 'partners', 'capital', 'ventures', 'health', 'energy', 'media', 'studio', 'agency', 'company', 'inc', 'llc', 'ltd', 'gmbh']);

function namePattern(name) {
  const n = clean(name, 120).replace(/,?\s+(inc|llc|ltd|gmbh|corp|co)\.?$/i, '');
  if (n.length < 4) return null;
  const words = n.split(' ');
  if (words.length === 1 && GENERIC.has(n.toLowerCase())) return null;
  // One word: only as written (a proper noun), so "Fernpoint" but not "data". Several: any case.
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc(n)}(?=$|[^\\p{L}\\p{N}])`, words.length === 1 ? 'u' : 'iu');
}

const domainOf = (d) => String(d ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');

/**
 * The account a finding is about -> { account, by: 'domain' | 'name' } | null. A domain beats a name;
 * among names, the one said first. A name two accounts share matches neither. Pure.
 */
export function matchAccount(finding, accounts = []) {
  const text = haystack(finding);
  const lower = text.toLowerCase();
  for (const a of accounts) {
    const d = domainOf(a.domain);
    if (d.length >= 4 && d.includes('.') && new RegExp(`(^|[^a-z0-9-])${esc(d)}(?=$|[^a-z0-9-])`).test(lower)) return { account: a, by: 'domain' };
  }
  const byName = new Map();
  for (const a of accounts) {
    const key = clean(a.name, 120).toLowerCase();
    if (key) (byName.get(key) ?? byName.set(key, []).get(key)).push(a);
  }
  let best = null;
  for (const [, group] of byName) {
    const re = namePattern(group[0].name);
    const m = re ? re.exec(text) : null;
    if (!m) continue;
    if (group.length > 1) continue;   // ambiguous: never resolve on a bare name
    if (!best || m.index < best.at) best = { at: m.index, account: group[0] };
  }
  return best ? { account: best.account, by: 'name' } : null;
}

/** Is the account inside the monitor's scope? Pure. */
export function inMonitorScope(row, cfg) {
  switch (cfg?.accounts) {
    case 'pipeline': return Number(row?.open_deals) > 0;
    case 'customers': return Number(row?.won_deals) > 0;
    case 'icp': return Number(row?.icp_score) >= Number(cfg.min_score ?? 101);
    default: return true;
  }
}

// ── What a finding becomes ──────────────────────────────────────────────────

const snippet = (f, keyword) => {
  const text = clean(`${f.title}. ${f.text}`, 10_000);
  if (!keyword) return text.slice(0, 280);
  const i = text.toLowerCase().indexOf(keyword.toLowerCase());
  const from = Math.max(0, i - 120);
  return `${from ? '…' : ''}${text.slice(from, from + 280)}${from + 280 < text.length ? '…' : ''}`;
};

/** The account_signals row for a finding on an account. Pure. */
export function findingSignal(f, { accountId, keyword = '', by = 'name', routineId = null }) {
  return {
    entity_id: accountId, account_id: accountId, kind: 'market_mention',
    claim_property: `mention.${f.source}.${f.id}`,
    title: `Mentioned on ${f.where}`, content: f.title || snippet(f, keyword), quote: snippet(f, keyword),
    speaker: f.author ? (f.source === 'reddit' ? `u/${f.author}` : f.author) : null,
    source_ref: f.url,
    detail: { source: f.source, where: f.where, keyword: keyword || null, matched_by: by, monitor_id: routineId },
    occurred_at: f.created_at,
    dedupe_key: `monitor:${f.source}:${f.id}:${accountId}`,
  };
}

/** What the workflow's AI step reads about a finding. Pure. */
export function findingText(f, { keyword = '', accountName = null } = {}) {
  return [
    `A post on ${f.where}${f.author ? ` by ${f.source === 'reddit' ? `u/${f.author}` : f.author}` : ''}, ${String(f.created_at).slice(0, 10)}${keyword ? `, matched on "${keyword}"` : ''}.`,
    accountName ? `It is about the account ${accountName}.` : 'It names no account we hold.',
    `Link: ${f.url}`,
    '',
    `Title: ${f.title}`,
    f.text ? `\n${f.text}` : '',
  ].join('\n').trim();
}

/** File a finding on an account: an observation of the post, and the claim the signal gate reads. */
export async function recordMonitorFinding(supabase, workspaceId, f, account) {
  const property = `mention.${f.source}.${f.id}`;
  await recordObservation(supabase, {
    workspaceId, entityId: account.entity_id, kind: 'state', property,
    value: { title: f.title, url: f.url, where: f.where, author: f.author, keyword: f.keyword ?? null, source: f.source },
    source: f.source, method: 'monitor', observedAt: f.created_at, externalId: `${f.id}:${account.entity_id}`, sourceRef: f.url,
  });
  await recomputeClaim(supabase, workspaceId, account.entity_id, property).catch(() => {});
}

// ── Running ─────────────────────────────────────────────────────────────────

async function monitorAccounts(supabase, routine, cfg) {
  const { data, error } = await supabase.from('entity_list_rows')
    .select('entity_id, name, domain, icp_score, open_deals, won_deals')
    .eq('workspace_id', routine.workspace_id).eq('kind', 'company').limit(MAX_ACCOUNTS);
  if (error) throw new Error(`accounts read failed: ${error.message}`);
  let rows = (data ?? []).filter(r => inMonitorScope(r, cfg));
  // A personal monitor runs as its owner: only the accounts they may see.
  if (routine.visibility === 'personal') {
    const see = stepHandler('visible_accounts');
    const visible = see ? await Promise.resolve(see({ supabase, workspaceId: routine.workspace_id, userId: routine.user_id ?? null })).catch(() => false) : false;
    if (visible === false) rows = [];
    else if (visible instanceof Set) rows = rows.filter(r => visible.has(r.entity_id));
  }
  return rows;
}

async function creditGate(supabase, workspaceId) {
  const gate = stepHandler('record_credit_gate') ?? stepHandler('credit_gate');
  if (!gate) return null;
  return Promise.resolve(gate({ supabase, workspaceId })).catch(() => null);
}

/** The run's trigger, as the run log shows it. Pure. */
export function monitorTriggerLabel(posts, source = 'reddit') {
  const n = posts.length;
  const named = posts.filter(p => p.account).length;
  return `${n} new ${SOURCE_LABEL[source] ?? source} post${n === 1 ? '' : 's'}${named ? `, ${named} naming an account` : ''}`;
}

/** One pass, one run of the workflow, on every post it kept. Returns true when it ran. */
async function runOnPass(supabase, routine, posts, { window, test = false, holdSends = false, runId: given = null, onLog = null } = {}) {
  const ws = routine.workspace_id;
  const cfg = monitorConfig(routine.trigger_config);
  const dedupe = `${routine.id}:monitor:${cfg.source}:${window.from}..${window.to}`;
  const trigger = { kind: 'monitor', label: monitorTriggerLabel(posts, cfg.source).slice(0, 200), at: window.to, source: cfg.source, count: posts.length };
  const mark = test ? { test: true, ...(holdSends ? { held: true } : {}) } : {};
  let runId = given;
  if (!runId) {
    const { data: run, error } = await supabase.from('agent_routine_runs').insert({
      workspace_id: ws, routine_id: routine.id, dedupe_key: dedupe, status: 'running', state: { ...mark, trigger },
    }).select('id').single();
    if (error || !run?.id) return false;   // this pass already ran (or another worker has it)
    runId = run.id;
  }
  try {
    const out = await runFlowSteps(routine, null, {
      stage: 'monitor', at: window.to,
      ctx: {
        supabase, workspaceId: ws, entityId: null, dealId: null, runId, onLog, writeAllInLoop: true, findings: posts,
        seedData: [{ step: 0, label: `New ${SOURCE_LABEL[cfg.source] ?? cfg.source} posts`, text: findingsText(posts) }],
        ...(holdSends ? { holdSends: true } : {}), ...(test ? { test: true } : {}),
      },
    });
    const row = runOutcomeRow(out);
    await supabase.from('agent_routine_runs').update({ ...row, state: { ...(row.state ?? {}), ...mark, trigger } }).eq('id', runId);
    return true;
  } catch (err) {
    await supabase.from('agent_routine_runs').update({ status: 'error', error: String(err?.message ?? err).slice(0, 500) }).eq('id', runId);
    console.error(`[monitor] ${routine.id} pass failed:`, err?.message ?? err);
    return false;
  }
}

/** Read, keep, match and file one window of posts. -> { ok, posts, matched, newest } | { ok: false, reason }. */
async function readPass(supabase, routine, cfg, { since, fetchFindings, recordFinding, file = true, limit }) {
  const fetch = fetchFindings ?? FETCHERS[cfg.source];
  const read = fetch ? await fetch(cfg, { since }) : { ok: false, reason: 'unknown_source' };
  if (!read?.ok) return { ok: false, reason: read?.reason ?? 'source_failed' };
  const all = [...(read.findings ?? [])].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const hits = [];
  for (const f of all) {
    if (since && String(f.created_at) <= String(since)) continue;
    const keyword = keywordHit(f, cfg.keywords);
    if (keyword !== null) hits.push({ ...f, keyword });
  }
  const accounts = hits.length ? await monitorAccounts(supabase, routine, cfg) : [];
  // Signals on accounts spend data credits (GET-1446): with none left, nothing is filed on an account
  // this pass (the workflow still runs on what it read). The gate is the process's; none = open.
  if (file && hits.length) {
    const gate = stepHandler('data_credit_gate');
    const g = gate ? await Promise.resolve(gate({ supabase, workspaceId: routine.workspace_id })).catch(() => null) : null;
    if (g && g.allowed === false) file = false;
  }
  const kept = [];
  const signals = [];
  for (const f of hits) {
    const m = matchAccount(f, accounts);
    if (m) {
      if (file) {
        try { await recordFinding(supabase, routine.workspace_id, f, m.account); } catch (e) { console.warn(`[monitor] filing ${f.id}:`, e?.message ?? e); }
        signals.push({ workspace_id: routine.workspace_id, ...findingSignal(f, { accountId: m.account.entity_id, keyword: f.keyword, by: m.by, routineId: routine.id }) });
      }
      kept.push({ ...f, account: m.account.name ?? null, account_id: m.account.entity_id });
    } else if (cfg.market) kept.push(f);
  }
  if (signals.length) {
    const { error } = await supabase.from('account_signals').upsert(signals, { onConflict: 'workspace_id,dedupe_key', ignoreDuplicates: true });
    if (error) console.warn(`[monitor] ${routine.id} signals:`, error.message);
    // Each account with a signal is a tracked account this month: 10 credits, once a month.
    else await chargeAccountSignals(supabase, routine.workspace_id, signals.map(x => x.entity_id));
  }
  // The newest posts first when there are more than one pass hands on; the cursor still moves past all.
  const posts = kept.length > limit ? kept.slice(-limit) : kept;
  const newest = all.reduce((m, f) => (String(f.created_at) > m ? String(f.created_at) : m), String(since ?? ''));
  return { ok: true, posts, found: hits.length, matched: signals.length || kept.filter(p => p.account).length, newest };
}

/**
 * One pass of one monitor: read the source since the cursor, keep, match, file, then run the workflow
 * once on what it kept. Returns { found, matched, ran, error? }. Sources and filing are injectable.
 */
export async function runMonitor(supabase, routine, {
  now = new Date(), fetchFindings = null, recordFinding = recordMonitorFinding, limit = MONITOR_FINDINGS_PER_RUN,
} = {}) {
  const cfg = monitorConfig(routine.trigger_config);
  const state = routine.monitor_state && typeof routine.monitor_state === 'object' ? routine.monitor_state : {};
  const since = state.cursor_at ?? new Date(+now - (MONITOR_CADENCES[cfg.every] ?? MONITOR_CADENCES.daily)).toISOString();
  const saveState = (patch) => supabase.from('agent_routines')
    .update({ monitor_state: { ...state, last_run_at: now.toISOString(), ...patch } }).eq('id', routine.id);

  const problem = monitorConfigProblem(routine.trigger_config);
  if (problem) {
    await saveState({ last_error: problem });
    return { found: 0, matched: 0, ran: 0, error: problem };
  }
  const pass = await readPass(supabase, routine, cfg, { since, fetchFindings, recordFinding, limit });
  if (!pass.ok) {
    await saveState({ last_error: pass.reason });
    return { found: 0, matched: 0, ran: 0, error: pass.reason };
  }
  let ran = 0;
  let error = null;
  if (pass.posts.length) {
    const gate = await creditGate(supabase, routine.workspace_id);
    if (gate && gate.allowed === false) error = 'out_of_credits';   // filed, but the steps wait for credits
    else if (await runOnPass(supabase, routine, pass.posts, { window: { from: since, to: pass.newest || now.toISOString() } })) ran = 1;
  }
  await saveState({ cursor_at: pass.newest || undefined, last_error: error, last_found: pass.found, last_matched: pass.matched, last_kept: pass.posts.length });
  if (pass.found) console.log(`[monitor] ${routine.name}: ${pass.found} found, ${pass.matched} on accounts, ${pass.posts.length} to the workflow`);
  return { found: pass.found, matched: pass.matched, kept: pass.posts.length, ran, ...(error ? { error } : {}) };
}

/**
 * The monitors' clock, on the worker's cron: every enabled monitor whose slot has passed runs once,
 * after its slot moves on (a pass that throws never retries in a hot loop). A monitor with no slot yet
 * (just turned on, or just saved) runs on the next tick: watching starts then, not a cadence later.
 */
export async function tickMonitors({ supabase = getSupabaseClient(), now = new Date(), runOne = runMonitor, gate = dropStoppedRoutines } = {}) {
  const { data, error } = await supabase.from('agent_routines').select('*').eq('enabled', true).eq('trigger_kind', 'monitor');
  if (error) {
    if (error.code === '42703' || error.code === 'PGRST204') return { monitors: 0 };   // not migrated yet
    throw new Error(`monitors read failed: ${error.message}`);
  }
  const routines = await gate(supabase, (data ?? []).filter(r => r.trigger_kind === 'monitor' && r.enabled !== false));
  let monitors = 0;
  for (const r of routines) {
    const cfg = monitorConfig(r.trigger_config);
    try {
      if (r.next_run_at && new Date(r.next_run_at) > now) continue;
      await supabase.from('agent_routines').update({ next_run_at: nextMonitorRunAt(cfg, now, r.timezone).toISOString(), last_run_at: now.toISOString() }).eq('id', r.id);
      await runOne(supabase, r, { now });
      monitors++;
    } catch (err) {
      console.error(`[monitor] ${r.name} (${r.id}):`, err?.message ?? err);
    }
  }
  return { monitors };
}

/**
 * A Test of a monitor: read the last day now and run the steps on what it keeps, as a pass would.
 * Nothing is filed on accounts. -> { ok, run_id, trigger } | { ok: false, error, message }
 */
export async function startMonitorTestRun(supabase, workspaceId, routine, { holdSends = false, startedByKey = null, fetchFindings = null } = {}) {
  const cfg = monitorConfig(routine.trigger_config);
  const problem = monitorConfigProblem(routine.trigger_config);
  if (problem) return { ok: false, error: 'bad_monitor', message: problem };
  const r = { ...routine, workspace_id: workspaceId };
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const pass = await readPass(supabase, r, cfg, { since, fetchFindings, recordFinding: null, file: false, limit: MONITOR_FINDINGS_PER_RUN });
  if (!pass.ok) return { ok: false, error: 'source_failed', message: SOURCE_PROBLEM[pass.reason] ?? `Couldn't read ${SOURCE_LABEL[cfg.source] ?? cfg.source}: ${pass.reason}` };
  if (!pass.posts.length) return { ok: false, error: 'no_trigger', message: cfg.market ? 'Nothing in the last day matches what this watches.' : 'Nothing in the last day names one of your accounts. Turn on "Also posts that name no account" to test on every post.' };
  const trigger = { kind: 'monitor', label: monitorTriggerLabel(pass.posts, cfg.source).slice(0, 200), at: new Date().toISOString(), source: cfg.source };
  const mark = holdSends ? { test: true, held: true } : { test: true };
  const { data: run, error } = await supabase.from('agent_routine_runs').insert({
    workspace_id: workspaceId, routine_id: routine.id, dedupe_key: `test:${routine.id}:${Date.now()}`, status: 'running',
    ...(startedByKey ? { started_by_key: startedByKey } : {}), state: { ...mark, trigger },
  }).select('id').single();
  if (error || !run?.id) return { ok: false, error: 'run_not_created', message: error?.message ?? 'The run was not created.' };
  let queue = Promise.resolve();
  const save = (patch) => (queue = queue.then(() => supabase.from('agent_routine_runs').update(patch).eq('id', run.id)).then(() => null, () => null));
  Promise.resolve(runOnPass(supabase, r, pass.posts, { window: { from: since, to: trigger.at }, test: true, holdSends, runId: run.id, onLog: (log) => save({ step_log: log }) }))
    .catch(err => console.error('[monitor test run]', err?.message ?? err));
  return { ok: true, run_id: run.id, trigger };
}

/** A source's failure, in words for the person setting it up. */
export const SOURCE_PROBLEM = {
  reddit_not_connected: 'Reddit is not connected on this server yet: it needs REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET from a Reddit app.',
  reddit_auth_failed: 'Reddit refused the app keys. Check REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET.',
  reddit_rate_limited: 'Reddit is rate limiting us. The monitor tries again on its next slot.',
  out_of_credits: 'The workspace is out of credits: findings are filed, the steps wait.',
};
