// How long the GTM Brain research takes to show something (GET-1508): from the run being created to
// the first `running` note on a step, and to the first file. Real worker and core code, fake network:
// each page of the site answers in 0.5x to 1.5x PAGE_MS (the home page in PAGE_MS), the model in MODEL_MS. Nothing leaves the machine.
//
//   node apps/worker/scripts/measureBrainSetupStart.mjs            # the kick (what the API does now)
//   node apps/worker/scripts/measureBrainSetupStart.mjs cron       # only the 15 s pass, TICK_MS after creation
//
// TICK_MS defaults to 7500, the average wait for a pass that runs every 15 seconds (worst case 15000).
import { gtmBrain } from '@useroothq/core';
import * as worker from '../src/workers/brainSetup.mjs';
import { memDb } from '../../../packages/core/test/helpers/memDb.mjs';

const mode = process.argv[2] === 'cron' ? 'cron' : 'kick';
const PAGE_MS = Number(process.env.PAGE_MS ?? 1000);
const MODEL_MS = Number(process.env.MODEL_MS ?? 10000);
const TICK_MS = Number(process.env.TICK_MS ?? 7500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGES = ['about', 'product', 'platform', 'features', 'solutions', 'pricing', 'customers'];
const html = { 'https://harborline.example': PAGES.map((p) => `<a href="/${p}">${p}</a>`).join('') + `<p>${'Fleet routing for logistics teams. '.repeat(12)}</p>` };
for (const p of PAGES) html[`https://harborline.example/${p}`] = `<p>${`The ${p} page of Harborline. `.repeat(12)}</p>`;
const urls = Object.keys(html);
const get = async (url) => { const i = urls.indexOf(url); await sleep(i <= 0 ? PAGE_MS : PAGE_MS * (0.5 + (i - 1) / (urls.length - 2))); return html[url] ?? ''; };

const db = memDb({ workspaces: [{ id: 'ws1', name: 'Harborline', website: 'harborline.example' }] });
const deps = (sb, run) => {
  const sites = new Map();
  return {
    readSite: (d, opts = {}) => { if (!sites.has(d)) sites.set(d, gtmBrain.readSite(d, { get, ...opts })); return sites.get(d); },
    search: null, emails: async () => [], judge: async () => null,
    credits: async (req) => { await sleep(MODEL_MS); return JSON.stringify({ items: req.feature.startsWith('brain-setup:company')
      ? [{ section: 'pillars', title: 'Fewer empty miles', sources: ['https://harborline.example'] }, { section: 'value-prop', title: 'Routes in minutes', sources: ['https://harborline.example/product'] }] : [] }); },
  };
};

const t0 = Date.now();
const run = await gtmBrain.startRun(db, 'ws1', { userId: 'u1', mode: 'server', aiSource: 'credits' });
const seen = { note: null, file: null, notes: [] };
const watch = setInterval(() => {
  const row = db.tables.brain_setup_runs.find((r) => r.id === run.id);
  for (const s of row?.steps ?? []) {
    const at = Date.now() - t0;
    if (s.status === 'running' && s.note && seen.notes.at(-1)?.note !== `${s.id}: ${s.note}`) { seen.notes.push({ at, note: `${s.id}: ${s.note}` }); seen.note ??= at; }
    if ((s.files ?? []).length && seen.file == null) seen.file = at;
  }
}, 20);

if (mode === 'kick') {
  if (typeof worker.kickBrainSetup !== 'function') { console.error('This build has no kickBrainSetup; run with `cron`.'); process.exit(1); }
  await worker.kickBrainSetup(db, run.id, { deps });
} else {
  await sleep(TICK_MS);
  await worker.advanceBrainSetups(db, { deps });
}
clearInterval(watch);
const s = (ms) => (ms == null ? 'never' : `${(ms / 1000).toFixed(1)}s`);
console.log(`mode=${mode} page=${PAGE_MS}ms model=${MODEL_MS}ms${mode === 'cron' ? ` tick=${TICK_MS}ms` : ''}`);
console.log(`first running note: ${s(seen.note)}   first file: ${s(seen.file)}   done: ${s(Date.now() - t0)}`);
for (const n of seen.notes.filter((n) => n.note.startsWith('company:'))) console.log(`  ${s(n.at).padStart(6)}  ${n.note}`);
