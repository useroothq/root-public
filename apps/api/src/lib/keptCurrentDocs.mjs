// Kept-current documents (GET-1176): the workflow behind a pushed document with a `keep_current` brief.
//
// One document, one shared workflow: trigger = the brief's signals (the first is the primary kind, the
// rest ride in trigger_config.also, GET-873), steps = an AI step that writes up what happened and a
// Documents step in mode keep_current that rewrites the document with it. Pushing the brief again
// updates that workflow; `keep_current: false` switches it off. The link is the Documents step's
// document_id, so there is no table to keep in sync.
import { keptCurrentStep, writeUpPrompt } from '@useroothq/core';
import { signalCatalog, triggerForSignal, signalLabel } from '@useroothq/core';
import { loadSignalCatalog } from '@useroothq/core/features';

const COLS = 'id, name, enabled, steps, trigger_kind, trigger_config, user_id, visibility, updated_at, last_run_at';

/**
 * The workspace's signal catalog, custom signals included; the built-in one when those can't be
 * read (GET-1575).
 */
export async function catalogFor(sb, ws) {
  const builtin = () => signalCatalog({ custom: [] });
  try { return await loadSignalCatalog(sb, ws, { activeOnly: true }); }
  catch { return builtin(); }
}

/** Every kept-current workflow in the workspace, by the document it keeps. */
export async function keptCurrentByDocument(sb, ws) {
  const { data, error } = await sb.from('agent_routines').select(COLS).eq('workspace_id', ws);
  if (error) return new Map();
  const out = new Map();
  for (const r of data ?? []) {
    const step = keptCurrentStep(r);
    if (step) out.set(step.config.document_id, { routine: r, step });
  }
  return out;
}

/** What a reader sees of a document's brief: { on, on_labels, how, ranked, on_now, rev_play_id }. Pure. */
export function briefOut(link, catalog) {
  if (!link) return null;
  const keys = link.routine.trigger_config?.signal_keys ?? [];
  return {
    on: keys, on_labels: keys.map(k => signalLabel(k, catalog) ?? k),
    how: link.step.config.how ?? '', ranked: link.step.config.rank === true,
    on_now: link.routine.enabled === true, rev_play_id: link.routine.id,
  };
}

/** The workflow's trigger and steps for a document and its brief, or { error }. Pure. */
export function routineForBrief({ file, brief, catalog }) {
  const triggers = brief.on.map(k => triggerForSignal(k, catalog));
  const bad = brief.on.filter((_, i) => !triggers[i]);
  if (bad.length) return { error: `Unknown event: ${bad.join(', ')}.` };
  // Signals lead (GET-1178): every signal event is one Signals trigger, listed first, and the rest
  // (a deal won or lost, a call ending) ride along in `also`. Otherwise the first event leads.
  const signalKinds = triggers.filter(t => t.kind === 'account_signal').flatMap(t => t.config?.signals ?? []);
  const rest = triggers.filter(t => t.kind !== 'account_signal');
  const [primary, ...also] = signalKinds.length
    ? [{ kind: 'account_signal', config: { signals: [...new Set(signalKinds)] } }, ...rest]
    : triggers;
  const keys = [...brief.on.filter(k => triggerForSignal(k, catalog)?.kind === 'account_signal'), ...brief.on.filter(k => triggerForSignal(k, catalog)?.kind !== 'account_signal')];
  const labels = Object.fromEntries(brief.on.map(k => [k, signalLabel(k, catalog) ?? k]));
  const steps = [
    { id: 'step_1', type: 'agent', config: { mode: 'write', job: null, prompt: writeUpPrompt({ title: file.title, how: brief.how, on: keys, labels }), extra: '', model: 'root' } },
    { id: 'step_2', type: 'document', config: { document_id: file.id, title: file.title, mode: 'keep_current', how: brief.how, rank: brief.rank } },
  ];
  return {
    when: primary.kind,
    trigger_config: { ...primary.config, ...(also.length ? { also } : {}), signal_keys: keys },
    steps,
    name: `Keep ${file.title} current`,
  };
}

// ── Who writes to a Wiki page (GET-1184) ─────────────────────────────────────────────────────────
// The Wiki's Updates column: every workflow with a Wiki step on a page, as "live" (it keeps the page
// current) or "adds" (it appends under New from Workflows). A personal workflow shows only to its owner.

/** The events a workflow starts on, in words: "Objection raised", "Deal won". Pure. */
export function triggerLabels(routine, catalog) {
  const keys = routine.trigger_config?.signal_keys;
  if (Array.isArray(keys) && keys.length) return [...new Set(keys.map(k => signalLabel(k, catalog) ?? k))];
  const entries = [...(catalog?.builtin ?? []), ...(catalog?.custom ?? [])];
  const byKind = (kind) => entries.find(e => e.trigger?.kind === kind && !e.trigger?.config?.signals)?.label
    ?? String(kind).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
  const one = (t) => t?.kind === 'account_signal'
    ? (t.config?.signals ?? []).map(sig => signalLabel(`signal.${sig}`, catalog) ?? entries.find(e => e.key === sig)?.label ?? String(sig).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()))
    : t?.kind ? [byKind(t.kind)] : [];
  const also = Array.isArray(routine.trigger_config?.also) ? routine.trigger_config.also : [];
  return [...new Set([...one({ kind: routine.trigger_kind, config: routine.trigger_config }), ...also.flatMap(one)])];
}

/** Map pageId -> [{ id, name, mode: 'live'|'adds', enabled, on, last_run_at }], live first. Pure. */
export function writersByPage(routines, { viewerId = null, catalog } = {}) {
  const out = new Map();
  for (const r of routines ?? []) {
    if (r.visibility === 'personal' && r.user_id !== viewerId) continue;
    for (const step of Array.isArray(r.steps) ? r.steps : []) {
      const id = step?.type === 'document' ? step.config?.document_id : null;
      if (!id) continue;
      const w = { id: r.id, name: r.name ?? 'Workflow', mode: step.config?.mode === 'keep_current' ? 'live' : 'adds', enabled: r.enabled === true, on: triggerLabels(r, catalog), last_run_at: r.last_run_at ?? null };
      const list = out.get(id) ?? [];
      if (!list.some(x => x.id === w.id && x.mode === w.mode)) list.push(w);
      out.set(id, list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => (a.mode === 'live' ? 0 : 1) - (b.mode === 'live' ? 0 : 1) || Number(b.enabled) - Number(a.enabled));
  return out;
}

/** The workflows writing to each Wiki page this viewer can see. An unreadable table is no writers. */
export async function wikiWriters(sb, ws, viewerId) {
  const { data, error } = await sb.from('agent_routines').select(COLS).eq('workspace_id', ws);
  if (error) return new Map();
  return writersByPage(data ?? [], { viewerId, catalog: await catalogFor(sb, ws) });
}
