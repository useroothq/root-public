// Measure Intelligence · Map by hand before anything builds on it (GET-1593).
//
// Maps one workspace's recent claims to its Brain exactly as the hourly pass would (same thresholds,
// same judge on the workspace's AI source) but WRITES NOTHING, and prints a random sample: what was
// said, the file it was tagged to and how, and the options it had. Mark each line right or wrong; the
// share right is the tagging's precision, and the untagged lines that had a right option are its misses.
//
//   node apps/worker/scripts/brainMapSample.mjs --workspace=<uuid> [--days=30] [--n=60] [--no-judge] [--out=sample.md]
//
// Read-only. The judge's calls are metered like any Brain judge call. Prints claim text: run it on a
// workspace you may read, and keep the output out of the repo.
import { writeFileSync } from 'node:fs';
import { getSupabaseClient, gtmBrain } from '@useroothq/core';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const ws = arg('workspace');
if (!ws) { console.error('--workspace=<uuid> is required'); process.exit(1); }
const days = Number(arg('days', 30)), n = Number(arg('n', 60)), out = arg('out');
const noJudge = process.argv.includes('--no-judge');

const db = getSupabaseClient();
const judge = noJudge ? null : gtmBrain.brainJudge(db, ws, { source: 'credits' });
const r = await gtmBrain.mapBrainTouches(db, ws, { days, judge, dryRun: true });
if (!r.rows) { console.log(JSON.stringify(r)); process.exit(0); }

const touches = r.rows.filter((x) => x.row_type === 'touch');
const shuffled = touches.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x).slice(0, n);
const count = (f) => touches.filter(f).length;
const lines = [
  `# Intelligence · Map sample, ${new Date().toISOString().slice(0, 10)}`, '',
  `Workspace ${ws}, last ${days} days. Brain ${r.brain_rev}. Thresholds ${JSON.stringify(gtmBrain.MAP)}.`, '',
  `${touches.length} claims: ${r.tagged} tagged (${count((x) => x.match_how === 'meaning')} by meaning, ${count((x) => x.match_how === 'judge')} by the judge), ${r.unsure} unsure, ${r.none} with no close file. ${r.asked} judge call(s). ${r.missed} missed objection(s).`,
  `Our side: ${count((x) => x.adherence === 'on')} on, ${count((x) => x.adherence === 'off')} off, ${count((x) => x.side === 'ours' && x.adherence == null)} not scored.`, '',
  'Mark each line: [x] right, [ ] wrong. An untagged line is right when no option fits.', '',
];
for (const t of shuffled) {
  lines.push(`- [ ] **${t.side} · ${t.category}** "${t.text}"`);
  lines.push(`  → ${t.brain_path ?? 'no file'} (${t.match_how}${t.match_score != null ? ` ${t.match_score}` : ''})${t.adherence ? ` · adherence ${t.adherence}` : ''}${t.persona || t.segment ? ` · cell ${t.persona ?? '?'} / ${t.segment ?? '?'}` : ''}`);
  if (t.shortlist?.length) lines.push(`  options: ${t.shortlist.map((o) => `${o.title} ${o.cos}`).join(' | ')}`);
}
const text = lines.join('\n');
if (out) { writeFileSync(out, text); console.log(`wrote ${out}`); } else console.log(text);
