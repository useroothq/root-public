// Each GTM audit lands in the GTM Brain (GET-1884).
//
// The reading and the roadmap are kept in Root's tables (readings.mjs); this writes the readout of a kept
// run into the Brain as brain/audits/<day>.md, so every agent that reads the Brain knows the team's last
// audit and what to fix first. Root writes it (actor `system`), one file per audit day: a second run on
// the same day replaces that day's text as a new version, and each version shows in the Brain's changelog.
// Nothing here is new knowledge to accept: it is Root's own reading, said in words, so it is written, not
// proposed.

import { gtmBrain, metricsBrainTemplate, METRICS_BRAIN_PATH } from '@useroothq/core';

export const AUDITS_DIR = 'brain/audits';
const RAG_WORD = { red: 'Red', yellow: 'Yellow', green: 'Green' };
const dots = (e) => '●'.repeat(Math.max(1, Math.min(3, Number(e?.level) || 1)));

/** The Brain path of one audit day. Pure. */
export const auditPath = (day) => `${AUDITS_DIR}/${String(day).slice(0, 10)}.md`;

/** The readout as a Brain file's text: front matter, then the scorecard, roadmap, fixes and questions. Pure. */
export function readoutMarkdown(readout, { day, rubricVersion = null } = {}) {
  const r = readout ?? {};
  const meta = { title: `GTM audit ${day}`, updated: day, ...(r.as_of ? { as_of: String(r.as_of).slice(0, 10) } : {}), ...(rubricVersion ?? r.rubric_version ? { rubric_version: rubricVersion ?? r.rubric_version } : {}) };
  const out = [`# GTM audit, ${day}`, '', r.headline ?? '', ''];
  out.push('## Scorecard', '');
  for (const a of r.areas ?? []) out.push(`- **${a.label}**: ${a.rag ? RAG_WORD[a.rag] ?? a.rag : 'Not checked'}. ${a.line ?? ''}`.trimEnd());
  out.push('');
  const lane = (name, list) => {
    out.push(`### ${name}`, '');
    if (!list?.length) out.push('Nothing here.');
    for (const f of list ?? []) out.push(`- ${f.title} (${f.area}). Owner: ${f.owner}. Effort ${dots(f.effort)}${f.why ? `. ${f.why}` : ''}`);
    out.push('');
  };
  out.push('## Roadmap', '');
  lane('Now', r.roadmap?.now); lane('Next', r.roadmap?.next); lane('Later', r.roadmap?.later);
  if (r.fixes_in_full?.length) {
    out.push('## Each area\'s first fix', '');
    for (const f of r.fixes_in_full) {
      out.push(`### ${f.title}`, '', `${f.area}, ${f.status ?? 'now'}. Owner: ${f.owner}. Effort ${dots(f.effort)}.`, '');
      if (f.what_changes?.length) { out.push('What changes:', ''); for (const w of f.what_changes) out.push(`- ${w}`); out.push(''); }
      if (f.done_when?.length) { out.push('Done when:', ''); for (const d of f.done_when) out.push(`- ${d}`); out.push(''); }
    }
  }
  if (r.working?.length) { out.push('## What is working', ''); for (const w of r.working) out.push(`- ${w}`); out.push(''); }
  if (r.open_questions?.length) { out.push('## Open questions', ''); for (const q of r.open_questions) out.push(`- ${q.ask}${q.who ? ` (ask ${q.who})` : ''}`); out.push(''); }
  out.push('## Since last time', '', r.since_last_time ?? 'This is the first readout.', '');
  return gtmBrain.renderFile(meta, out.join('\n'));
}

/**
 * Write one kept audit's readout into the Brain. -> { saved: true, path } or { saved: false, reason }.
 * Never throws: the audit's answer never waits on the Brain.
 */
/** Whether the workspace has its METRICS.md. A failed read counts as yes, so nothing is ever overwritten. */
async function metricsFileExists(db, ws) {
  try {
    const r = await db.from('workspace_context_files').select('id').eq('workspace_id', ws).eq('path', METRICS_BRAIN_PATH).limit(1).maybeSingle();
    return r?.error ? true : !!r?.data;
  } catch { return true; }
}

export async function writeAuditToBrain(db, ws, readout, { day, rubricVersion = null, write = gtmBrain.writeFile, hasMetrics = metricsFileExists } = {}) {
  const path = auditPath(day);
  const actor = { kind: 'system', name: 'Root', via: 'gtm_audit' };
  try {
    await write(db, ws, { path, text: readoutMarkdown(readout, { day, rubricVersion }), title: `GTM audit ${day}` }, actor, { note: 'From the GTM audit' });
    // GET-1891: the audit counted with the default metric settings; when the team has no METRICS.md yet,
    // write those defaults out, so the file the Brain map shows exists and says how the numbers were
    // counted. Today's behaviour, written down: no setting changes. Never fails the audit's write.
    let metrics = null;
    if (!(await hasMetrics(db, ws))) {
      try { await write(db, ws, { path: METRICS_BRAIN_PATH, text: metricsBrainTemplate(), title: 'Metrics' }, actor, { note: 'The defaults the GTM audit counted with' }); metrics = METRICS_BRAIN_PATH; } catch { /* the audit file stands */ }
    }
    return { saved: true, path, ...(metrics ? { metrics } : {}) };
  } catch (e) {
    return { saved: false, path, reason: e?.code === 'brain_not_ready' ? 'The GTM Brain is not set up yet, so this audit was not written into it.' : 'This audit could not be written into the GTM Brain.' };
  }
}
