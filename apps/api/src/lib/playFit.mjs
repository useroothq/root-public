// Why it fits (GET-1477): every account a Play finds carries one line on why it fits, checked against
// the ICP in the GTM Brain (brain/icp/). Checked once per account and ICP: the line is kept on the
// Play's row (ri_recommendations evidence.fit) with the ICP it was checked against, so a page load
// never waits on the model and a changed ICP checks again.
import { createHash } from 'node:crypto';
import { gtmBrain } from '@useroothq/core';
import { requireUsage } from './meters.mjs';
import { createMessage, messageText, pipelineModel } from './llm.mjs';

export const FIT_BATCH = 20;
export const FIT_MAX = 60;          // accounts checked per Play per pass; the rest wait for the next load
const ICP_CHARS = 6000;

const stripFront = (md) => String(md ?? '').replace(/^---\n[\s\S]*?\n---\n?/, '').trim();

/** The ICP as the Brain has it: icp/core.md first, then the other icp/ files. -> { text, hash } | null */
export async function brainIcp(supabase, ws) {
  const { data, error } = await supabase.from('workspace_context_files').select('path, body')
    .eq('workspace_id', ws).like('path', 'brain/icp/%').limit(20);
  if (error) return null;
  const files = (data ?? []).filter((f) => stripFront(f.body) && gtmBrain.parseFile(f.body ?? '').meta.status !== 'archived')
    .sort((a, b) => (a.path === 'brain/icp/core.md' ? -1 : b.path === 'brain/icp/core.md' ? 1 : a.path.localeCompare(b.path)));
  if (!files.length) return null;
  const text = files.map((f) => stripFront(f.body)).join('\n\n').slice(0, ICP_CHARS);
  return { text, hash: createHash('sha1').update(text).digest('hex').slice(0, 12) };
}

/** What the model is asked. Pure. */
export function fitPrompt(icp, accounts) {
  const list = accounts.map((a, i) => `${i + 1}. id=${a.id} | ${a.name ?? 'Unknown'}${a.domain ? ` (${a.domain})` : ''}`
    + `${a.industry ? ` | ${a.industry}` : ''}${a.employees ? ` | ${a.employees} people` : ''}${a.known ? ` | known: ${a.known}` : ''}`).join('\n');
  return `Our ideal customer profile:\n\n${icp}\n\nFor each account below, say if it fits the profile and why, in one short line (at most 14 words) that names the concrete reason: size, what they use, the pain, a disqualifier. No hedging, no "may". If you know too little, say what is missing.\n\n${list}\n\nAnswer with JSON only: [{"id":"<id>","fits":true|false,"line":"<one line>"}]`;
}

/** The model's answer as id -> { fits, line }. Lines are clipped; unknown ids are dropped. Pure. */
export function parseFits(text, ids) {
  const want = new Set(ids);
  const out = new Map();
  let list = [];
  try { list = JSON.parse(String(text ?? '').match(/\[[\s\S]*\]/)?.[0] ?? '[]'); } catch { return out; }
  for (const r of Array.isArray(list) ? list : []) {
    const id = String(r?.id ?? '');
    const line = String(r?.line ?? '').replace(/\s+/g, ' ').trim().replace(/\.$/, '');
    if (!want.has(id) || !line) continue;
    out.set(id, { fits: r.fits !== false, line: line.slice(0, 140) });
  }
  return out;
}

/** The line a row shows. Pure. */
export const fitLine = (f) => (!f ? null : f.fits ? f.line : `Not a fit: ${f.line}`);

async function askModel(prompt, ws) {
  const msg = await createMessage({
    meter: { workspaceId: ws }, feature: 'play-fit', model: pipelineModel(), max_tokens: 2000,
    accept: (t) => t.includes('['), messages: [{ role: 'user', content: prompt }],
  });
  return messageText(msg);
}

/** Check accounts against the ICP, in batches. -> Map id -> { fits, line } */
export async function checkFits(supabase, ws, accounts, icp, { ask = askModel } = {}) {
  const out = new Map();
  if (!accounts.length || !icp?.text) return out;
  const ids = accounts.map((a) => a.id);
  const { data } = await supabase.from('companies').select('id, industry, employee_count, icp_reasoning').eq('workspace_id', ws).in('id', ids.slice(0, 500));
  const extra = new Map((data ?? []).map((c) => [c.id, c]));
  const rows = accounts.map((a) => { const c = extra.get(a.id) ?? {}; return { ...a, industry: c.industry ?? null, employees: c.employee_count ?? null, known: c.icp_reasoning ? String(c.icp_reasoning).slice(0, 200) : null }; });
  for (let i = 0; i < rows.length; i += FIT_BATCH) {
    const batch = rows.slice(i, i + FIT_BATCH);
    try {
      const got = parseFits(await ask(fitPrompt(icp.text, batch), ws), batch.map((a) => a.id));
      for (const [id, f] of got) out.set(id, f);
    } catch (e) { console.warn(`[play-fit] ${ws}: ${e?.message ?? e}`); }
  }
  return out;
}

const inFlight = new Set();

/**
 * Kept rows whose account has no line for this ICP get one, written onto the row. Runs behind the
 * request; one pass per Play at a time. `kept`: [{ id, evidence }]. -> number of rows written
 */
export async function fillFits(supabase, ws, slug, kept, { ask = askModel, icp: given = undefined, usage = usageOk } = {}) {
  const key = `${ws}:${slug}`;
  if (inFlight.has(key)) return 0;
  inFlight.add(key);
  try {
    // The check is usage (metered to the workspace): none when its usage is paused or there is no plan.
    if (!(await usage(supabase, ws))) return 0;
    const icp = given === undefined ? await brainIcp(supabase, ws) : given;
    if (!icp) return 0;
    const need = kept.filter((r) => r.evidence?.account?.id && r.evidence?.fit?.icp !== icp.hash);
    if (!need.length) return 0;
    const accounts = [...new Map(need.map((r) => [r.evidence.account.id, { id: r.evidence.account.id, name: r.evidence.account.name, domain: r.evidence.account.domain ?? null }])).values()].slice(0, FIT_MAX);
    const fits = await checkFits(supabase, ws, accounts, icp, { ask });
    let n = 0;
    for (const r of need) {
      const f = fits.get(r.evidence.account.id);
      if (!f) continue;
      // Read the row again: a draft may have been written on it meanwhile (playDraft.mjs).
      const { data: cur } = await supabase.from('ri_recommendations').select('evidence').eq('workspace_id', ws).eq('id', r.id).maybeSingle();
      const { error } = await supabase.from('ri_recommendations').update({ evidence: { ...(cur?.evidence ?? r.evidence), fit: { ...f, icp: icp.hash } } }).eq('workspace_id', ws).eq('id', r.id);
      if (!error) n++;
    }
    return n;
  } finally { inFlight.delete(key); }
}

export async function usageOk(supabase, ws) {
  return (await requireUsage(supabase, ws).catch(() => ({ ok: true }))).ok;
}
