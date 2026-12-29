// Theme the facts already on file (GET-1840): every live fact of a themed category (pain, objection,
// competitor, ...) and every fact behind a Pulse point tagged friction, bug, feature ask, ... joins the
// nearest theme of its kind or starts one; then close themes merge. New calls are themed as they are
// filed (signals/engineV2Live.mjs) and when their points are tagged (signals/topicRefresh.mjs); this is
// for history and for a re-run after the threshold changes.
//
// SAFE BY DEFAULT: a dry run says what it would make and writes nothing. --write writes. Idempotent: a
// fact already in a theme of a kind is skipped, so running it again files nothing twice.
//
// Usage (worker container):
//   docker compose exec -T worker node apps/worker/src/backfillThemes.mjs --workspace <id> [options]
//
//   --write            write; without it, a dry run
//   --join <0..1>      the cosine a fact needs to join a theme (else ROOT_THEME_JOIN, else 0.6)
//   --merge <0..1>     the cosine two themes need to merge (else ROOT_THEME_MERGE, else 0.85)
//   --name             afterwards, name themes with 3+ facts through the model (with --write)
//   --model <id>       the model for --name and --reader (else MEMORY_TOPICS_MODEL, else the extraction tier)
//
// READER MODE (GET-1845): --reader themes the facts already on file the way the reader themes a new
// call, without reading any call again and without embeddings. A theme is a concept across categories:
// a pain and an objection about one problem share it, and each fact keeps its category on its link.
//   1. carry over: the themes on file (per-category themes from before concepts) merge where the name
//      means the same, then where the model says they are the same problem (consolidation);
//   2. the catalog: a sample of up to 300 facts, spread across accounts and categories, goes to the
//      model in chunks; it proposes the workspace's themes (2 to 5 word name, a one-line definition of
//      what belongs and what does not), seeded by the themes on file; the chunks merge into one catalog;
//   3. assignment: facts not yet themed, in a fixed order (account, then date), in batches of 40 of any
//      category, are classified against the catalog; a new theme only when clearly none fits;
//   4. names that mean the same merge, and one consolidation pass over every concept.
// The model answers at temperature 0 through the workspace's model door (its runner when it has one).
// Dry by default: prints the catalog with definitions, the counts per theme (facts, accounts, per
// category) and the merges. --apply (or --write) writes. Resumable: facts already themed are skipped.
//
//   docker compose exec -T worker node apps/worker/src/backfillThemes.mjs --workspace <id> --reader [--apply]
//   --batch <n>        facts per assignment call (default 40)
//   --sample <n>       facts the catalog is built from (default 300)
//   --limit <n>        only the first n facts, to try it on a few
//   --no-consolidate   skip the carry-over and the merge step
//   --rebuild          first clear every reader and embedding link of a concept and every concept no
//                      human named that has no link left (never a human's link, never a competitor
//                      theme), then build again. The dry run says what it would clear.
//   --stability        build the catalog, assign the same sample twice against it, and print the share
//                      of facts that got the same theme both times. Writes nothing.
//
// CONSOLIDATE MODE (GET-1845): --consolidate carries the themes on file over to concepts: names that
// mean the same merge, then the model merges the same problem said under other names. Old ids keep
// merged_into and their links move over with their category. Dry by default: prints the merges.
//
//   docker compose exec -T worker node apps/worker/src/backfillThemes.mjs --workspace <id> --consolidate [--apply]

import './bootEnv.mjs';
import { getSupabaseClient, factThemes, themeCatalog, withWorkspace } from '@useroothq/core';
import { topicsAsker } from './signals/topicRefresh.mjs';

export { themesAsker } from './lib/themesAsker.mjs';
import { themesAsker } from './lib/themesAsker.mjs';

export function args(argv) {
  const o = { write: false, name: false, reader: false, consolidate: false, noConsolidate: false, rebuild: false, stability: false, batch: 40, sample: 300, limit: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--workspace') o.workspace = argv[++i];
    else if (a === '--write' || a === '--apply') o.write = true;
    else if (a === '--reader') o.reader = true;
    else if (a === '--consolidate') o.consolidate = true;
    else if (a === '--no-consolidate') o.noConsolidate = true;
    else if (a === '--rebuild') { o.rebuild = true; o.reader = true; }
    else if (a === '--stability') o.stability = true;
    else if (a === '--sample') o.sample = Math.max(10, Math.min(2000, Number(argv[++i]) || 300));
    else if (a === '--batch') o.batch = Math.max(1, Math.min(100, Number(argv[++i]) || 40));
    else if (a === '--limit') o.limit = Math.max(1, Number(argv[++i]) || 0) || null;
    else if (a === '--name') o.name = true;
    else if (a === '--join') o.join = Number(argv[++i]);
    else if (a === '--merge') o.merge = Number(argv[++i]);
    else if (a === '--model') o.model = argv[++i];
  }
  return o;
}

async function main() {
  const o = args(process.argv.slice(2));
  if (!o.workspace) { console.log('--workspace <id> is required.'); process.exit(1); }
  if (o.model) process.env.MEMORY_TOPICS_MODEL = o.model;
  const db = getSupabaseClient();
  if (o.stability) return stabilityMode(db, o);
  if (o.reader) return readerMode(db, o);
  if (o.consolidate) return consolidateMode(db, o);
  const r = await factThemes.backfillThemes(db, o.workspace, {
    write: o.write,
    ...(o.join > 0 && o.join < 1 ? { threshold: o.join } : {}),
    ...(o.merge > 0 && o.merge < 1 ? { mergeAt: o.merge } : {}),
    log: (m) => console.log(`[THEMES] ${m}`),
  });
  const byKind = new Map();
  for (const t of r.themes) byKind.set(t.category, [...(byKind.get(t.category) ?? []), t]);
  console.log(`\n${o.write ? 'WROTE' : 'DRY RUN'}: ${JSON.stringify(r.counts)}; ${r.merges.length} merge(s)`);
  for (const [k, list] of byKind) {
    const sorted = list.sort((a, b) => b.facts - a.facts);
    const singles = sorted.filter(t => t.facts === 1).length;
    console.log(`\n## ${k}: ${list.length} themes (${singles} with one fact)`);
    for (const t of sorted.slice(0, 15)) console.log(`  ${String(t.facts).padStart(4)}  ${t.name}`);
  }
  if (o.name && o.write) {
    const named = await factThemes.nameThemes(db, o.workspace, topicsAsker(o.workspace));
    console.log(`\nNamed ${named.named} theme(s).`);
    for (const x of named.names ?? []) console.log(`  ${x.name}: ${x.description ?? ''}`);
  }
}

/** --reader: carry over, build the catalog, assign, then print the catalog, the counts and the merges. */
async function readerMode(db, o) {
  const r = await withWorkspace(o.workspace, () => themeCatalog.backfillReaderThemes(db, o.workspace, themesAsker(o.workspace), {
    write: o.write, batch: o.batch, sample: o.sample, limit: o.limit, consolidate: !o.noConsolidate, rebuild: o.rebuild, log: (m) => console.log(`[THEMES] ${m}`),
  }));
  console.log(`\n${o.write ? 'WROTE' : 'DRY RUN'} (reader${o.rebuild ? ', rebuild' : ''}): ${JSON.stringify(r.counts)}; ${r.unthemed} fact(s) left without a theme; ${r.failed_batches} call(s) with no answer; ${r.carried.length + r.merges.length} merge(s)`);
  if (r.rebuild) console.log(`rebuild: ${o.write ? 'cleared' : 'would clear'} ${r.rebuild.links} link(s) and ${r.rebuild.themes} theme(s)`);
  for (const line of catalogReport(r.catalog)) console.log(line);
  for (const line of readerReport(r.themes)) console.log(line);
  for (const line of mergeReport(r.carried, 'carried over')) console.log(line);
  for (const line of mergeReport(r.merges)) console.log(line);
  if (!o.write) console.log('\nNothing written. Run again with --apply to write.');
}

/** --consolidate: carry the themes on file over to concepts, then print the merges. */
async function consolidateMode(db, o) {
  const r = await withWorkspace(o.workspace, () => themeCatalog.consolidateThemes(db, o.workspace, themesAsker(o.workspace), {
    write: o.write, log: (m) => console.log(`[THEMES] ${m}`),
  }));
  console.log(`\n${o.write ? 'WROTE' : 'DRY RUN'} (consolidate): ${r.merges.length} merge(s)${r.failed ? '; the model gave no answer' : ''}`);
  for (const line of mergeReport(r.merges)) console.log(line);
  if (!o.write) console.log('\nNothing written. Run again with --apply to write.');
}

/** --stability: the same sample assigned twice against one catalog. Writes nothing. */
async function stabilityMode(db, o) {
  const r = await withWorkspace(o.workspace, () => themeCatalog.stabilityCheck(db, o.workspace, themesAsker(o.workspace), {
    sample: o.sample, batch: o.batch, log: (m) => console.log(`[THEMES] ${m}`),
  }));
  for (const line of catalogReport(r.catalog.map(c => ({ name: c.name, definition: c.definition, new: !c.seed })))) console.log(line);
  console.log(`\nSTABILITY: ${r.same}/${r.facts} fact(s) got the same theme both times (${r.share == null ? '-' : `${Math.round(r.share * 1000) / 10}%`})`);
  for (const d of r.differ.slice(0, 20)) console.log(`  ${d.first ?? '(none)'} / ${d.second ?? '(none)'}: ${d.text}`);
}

/** The catalog: each theme with its definition, new ones marked, most facts first. Pure. */
export function catalogReport(catalog) {
  if (!catalog?.length) return [];
  const out = ['', `## catalog: ${catalog.length} theme(s), ${catalog.filter(c => c.new).length} new`];
  for (const c of catalog) out.push(`  ${c.facts != null ? `${String(c.facts).padStart(4)}  ` : ''}${c.new ? '(new) ' : ''}${c.name}${c.definition ? `: ${c.definition}` : ''}`);
  return out;
}

/** The merges, per survivor: which themes fold into which. Pure. */
export function mergeReport(merges, title = 'merges') {
  if (!merges?.length) return [];
  const out = ['', `## ${title}`];
  const by = new Map();
  for (const m of merges) by.set(m.into, [...(by.get(m.into) ?? []), m]);
  for (const list of by.values()) {
    const m0 = list[0];
    out.push(`  ${m0.into_name ?? m0.into} <= ${list.map(m => `${m.from_name ?? m.from}${m.facts != null ? ` (${m.facts})` : ''}${m.by ? ` by ${m.by}` : ''}`).join(', ')}`);
  }
  return out;
}

/** The counts per theme: facts, distinct accounts and facts per category, new ones marked. Pure. */
export function readerReport(themes) {
  const out = [];
  const byKind = new Map();
  for (const t of themes) byKind.set(t.kind ?? t.category, [...(byKind.get(t.kind ?? t.category) ?? []), t]);
  for (const [k, list] of byKind) {
    out.push('', `## ${k}: ${list.length} theme(s), ${list.filter(t => t.new).length} new`);
    for (const t of list) {
      const by = t.by_category ? Object.entries(t.by_category).map(([c, n]) => `${c} ${n}`).join(', ') : '';
      out.push(`  ${String(t.facts).padStart(4)} facts ${String(t.accounts).padStart(4)} accounts  ${t.new ? '(new) ' : ''}${t.name}${by ? `  [${by}]` : ''}`);
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
