// What automations cost, in credits (GET-714). Every model call an automation run makes is recorded
// in llm_usage with request_id `automation-run:<run id>:step:<n>` (automationRun.mjs makeArtifact),
// or, for the calls that shape an AI step's words for a later step, `automation-run:<run id>:dataset:<step id>`
// (an Add to table row) and `automation-run:<run id>:slack:<step id>` (a Slack layout) (GET-881), so a
// run's cost is the sum of its rows, and a step's is the sum of that step's. What it spent is USAGE
// at list price (usageUsdFromCost, the usage meter's rate, GET-1446), so History, Usage and billing
// say what the meter counted. The fields keep their old name `credits` for the app until its pages
// move (GET-1447); each carries `usage_usd` too, the same number.
import { usageUsdFromCost, workflowEstimate } from '@useroothq/core';

const toUsage = (usd) => (usd > 0 ? Math.round(usageUsdFromCost(usd) * 10_000) / 10_000 : 0);

const PAGE = 1000;

async function usageRows(supabase, workspaceId, since) {
  const out = [];
  for (let from = 0; from < 20_000; from += PAGE) {
    let q = supabase.from('llm_usage').select('request_id, cost_usd, occurred_at')
      .eq('workspace_id', workspaceId).like('request_id', 'automation-run:%');
    if (since) q = q.gte('occurred_at', since);
    const { data, error } = await q.order('occurred_at', { ascending: false }).range(from, from + PAGE - 1);
    if (error) return out;
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

/**
 * "automation-run:<run>:step:<n>" → { runId, step }; "automation-run:<run>:dataset|slack:<step id>" →
 * { runId, step: null, stepId } (stepId null when the call had none, written as "x"). Pure.
 */
export function parseRunRequestId(id) {
  const s = String(id ?? '');
  const m = /^automation-run:([0-9a-f-]{36})(?::step:(\d+))?$/i.exec(s);
  if (m) return { runId: m[1], step: m[2] ? Number(m[2]) : null };
  const shaped = /^automation-run:([0-9a-f-]{36}):(?:dataset|slack):(.+)$/i.exec(s);
  return shaped ? { runId: shaped[1], step: null, stepId: shaped[2] === 'x' ? null : shaped[2] } : null;
}

/** A run's step ids → the step numbers History shows, from its step log (or its steps). */
function stepNumbers(run) {
  const log = Array.isArray(run?.step_log) ? run.step_log : Array.isArray(run?.steps) ? run.steps : [];
  return new Map(log.filter(e => e?.id && Number.isFinite(e?.step)).map(e => [e.id, e.step]));
}

/** Usage per run (dollars at list price), with each step's share. Map runId → { credits, steps: [{ step, credits }] }. */
/**
 * The data credits each run spent (GET-1544): the searches, people and emails its data steps
 * charged, recorded with ref "play:<run>:<step>". A test run charges none. -> Map(runId -> credits)
 */
export async function dataCreditsForRuns(supabase, workspaceId, runs) {
  const out = new Map();
  if (!runs.length) return out;
  const wanted = new Set(runs.map(r => r.id));
  const oldest = runs.map(r => r.started_at).filter(Boolean).sort()[0] ?? null;
  let q = supabase.from('data_credit_usage').select('credits, ref').eq('workspace_id', workspaceId).like('ref', 'play:%');
  if (oldest) q = q.gte('created_at', oldest);
  const { data, error } = await q.limit(5000);
  if (error) return out;
  for (const row of data ?? []) {
    const runId = /^play:([0-9a-f-]{36}):/i.exec(String(row.ref ?? ''))?.[1];
    if (runId && wanted.has(runId)) out.set(runId, (out.get(runId) ?? 0) + (Number(row.credits) || 0));
  }
  return out;
}

export async function creditsForRuns(supabase, workspaceId, runs) {
  const out = new Map();
  if (!runs.length) return out;
  const oldest = runs.map(r => r.started_at).filter(Boolean).sort()[0] ?? null;
  const wanted = new Set(runs.map(r => r.id));
  const numbers = new Map(runs.map(r => [r.id, stepNumbers(r)]));
  const cost = new Map();   // runId → Map(step → usd)
  for (const row of await usageRows(supabase, workspaceId, oldest)) {
    const p = parseRunRequestId(row.request_id);
    if (!p || !wanted.has(p.runId)) continue;
    const steps = cost.get(p.runId) ?? new Map();
    // A shaping call lands on the step that named it when the run's log says which; else on 0 (the run).
    const step = p.step ?? (p.stepId ? numbers.get(p.runId)?.get(p.stepId) : null) ?? 0;
    steps.set(step, (steps.get(step) ?? 0) + (Number(row.cost_usd) || 0));
    cost.set(p.runId, steps);
  }
  for (const [runId, steps] of cost) {
    const total = [...steps.values()].reduce((a, b) => a + b, 0);
    out.set(runId, {
      credits: toUsage(total),
      usage_usd: toUsage(total),
      steps: [...steps.entries()].sort(([a], [b]) => a - b).map(([step, usd]) => ({ step, credits: toUsage(usd), usage_usd: toUsage(usd) })),
    });
  }
  return out;
}

/** Usage by automation over a window, most expensive first: [{ routine_id, name, runs, credits, usage_usd }]. */
export async function creditsByAutomation(supabase, workspaceId, { days = 30 } = {}) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const byRun = new Map();
  for (const row of await usageRows(supabase, workspaceId, since)) {
    const p = parseRunRequestId(row.request_id);
    if (p) byRun.set(p.runId, (byRun.get(p.runId) ?? 0) + (Number(row.cost_usd) || 0));
  }
  if (!byRun.size) return [];
  const ids = [...byRun.keys()];
  const runs = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from('agent_routine_runs').select('id, routine_id').eq('workspace_id', workspaceId).in('id', ids.slice(i, i + 200));
    runs.push(...(data ?? []));
  }
  const per = new Map();   // routine → { usd, runs }
  for (const r of runs) {
    const e = per.get(r.routine_id) ?? { usd: 0, runs: 0 };
    e.usd += byRun.get(r.id) ?? 0; e.runs += 1;
    per.set(r.routine_id, e);
  }
  const { data: autos } = per.size
    ? await supabase.from('agent_routines').select('id, name').in('id', [...per.keys()])
    : { data: [] };
  const names = new Map((autos ?? []).map(a => [a.id, a.name]));
  return [...per.entries()]
    .map(([routine_id, e]) => ({ routine_id, name: names.get(routine_id) ?? 'Deleted workflow', runs: e.runs, credits: toUsage(e.usd), usage_usd: toUsage(e.usd) }))
    .sort((a, b) => b.credits - a.credits);
}

/** A workflow's estimate per run and its cap, as the API answers them: { estimate_usd, cap_usd, basis, runs }. */
export async function workflowCostOut(supabase, workspaceId, routine) {
  const e = await workflowEstimate(supabase, workspaceId, routine);
  return { estimate_usd: e.estimateUsd, cap_usd: e.capUsd, cap_set: routine?.run_cap_usd != null, basis: e.basis, runs: e.runs };
}

/** A run cap from a body: a positive number of dollars (at most $1,000), null to use the default, or undefined when invalid. */
export function parseRunCap(v) {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 1000 ? Math.round(n * 100) / 100 : undefined;
}
