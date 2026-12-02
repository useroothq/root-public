// Build or rebuild topics (GET-1275/1276) from facts already on file: a person, several, or every
// record with facts. New calls keep topics current on their own (signals/topicRefresh.mjs); this is
// for history, for a first build, and for a rebuild with a better model.
//
// SAFE BY DEFAULT: dry-run lists what would be read. Pass --apply to build.
//
// Usage (worker container):
//   docker compose exec -T worker node apps/worker/src/backfillMemoryTopics.mjs --workspace <id> [options]
//
//   --record <id>      one record (repeat for several); default: every record with unread facts
//   --since <date>     only records with facts said since then (YYYY-MM-DD); default: all history
//   --limit <n>        at most n records (default 50)
//   --rebuild          start the named records over (their beliefs and history are removed, facts kept)
//   --pages            rewrite every topic page afterwards
//   --model <id>       the model (else MEMORY_TOPICS_MODEL, else the extraction tier)
//   --apply            build; without it, a dry run

import './bootEnv.mjs';
import { getSupabaseClient, memoryTopics } from '@useroothq/core';
import { topicsAsker } from './signals/topicRefresh.mjs';

const { consolidateRecord, pendingRecords, resetRecord, refreshTopicSummary, topicWorkspaces } = memoryTopics;

function args(argv) {
  const o = { records: [], limit: 50, apply: false, rebuild: false, pages: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--workspace') o.workspace = argv[++i];
    else if (a === '--record') o.records.push(argv[++i]);
    else if (a === '--since') o.since = argv[++i];
    else if (a === '--limit') o.limit = Number(argv[++i]) || 50;
    else if (a === '--model') o.model = argv[++i];
    else if (a === '--rebuild') o.rebuild = true;
    else if (a === '--pages') o.pages = true;
    else if (a === '--apply') o.apply = true;
  }
  return o;
}

async function names(db, ws) {
  const [p, c] = await Promise.all([
    db.from('contacts').select('id, first_name, last_name, email').eq('workspace_id', ws).limit(10000),
    db.from('companies').select('id, name, domain').eq('workspace_id', ws).limit(10000),
  ]);
  return new Map([
    ...(p.data ?? []).map(x => [x.id, [x.first_name, x.last_name].filter(Boolean).join(' ') || x.email]),
    ...(c.data ?? []).map(x => [x.id, x.name || x.domain]),
  ]);
}

async function main() {
  const o = args(process.argv.slice(2));
  const db = getSupabaseClient();
  if (!o.workspace) {
    console.log('--workspace <id> is required. Workspaces using topics:', (await topicWorkspaces(db)).join(', ') || 'none yet');
    process.exit(1);
  }
  if (o.model) process.env.MEMORY_TOPICS_MODEL = o.model;
  const nameOf = await names(db, o.workspace);
  const since = o.since ? new Date(o.since).toISOString() : '1970-01-01T00:00:00Z';
  const targets = o.records.length
    ? o.records.map(id => ({ entity_id: id, pending: o.rebuild ? 'all' : '?' }))
    : await pendingRecords(db, o.workspace, { since, limit: o.limit });

  console.log(`${o.apply ? 'Building' : 'Dry run:'} ${targets.length} record(s) in ${o.workspace}${o.rebuild ? ', from scratch' : ''}`);
  for (const t of targets) console.log(`  ${nameOf.get(t.entity_id) ?? t.entity_id}  ${t.pending} new fact(s)`);
  if (!o.apply) { console.log('Nothing written. Add --apply to build.'); process.exit(0); }

  const ask = topicsAsker(o.workspace);
  const total = { records: 0, facts: 0, topics_created: 0, beliefs_created: 0, beliefs_updated: 0, beliefs_merged: 0, failed_batches: 0 };
  for (const t of targets) {
    const name = nameOf.get(t.entity_id) ?? t.entity_id;
    if (o.rebuild) await resetRecord(db, o.workspace, t.entity_id);
    const started = Date.now();
    const c = await consolidateRecord(db, o.workspace, t.entity_id, { ask, maxFacts: 2000, log: m => console.log(`  ${name}: ${m}`) });
    console.log(`${name}: ${JSON.stringify(c)} in ${Math.round((Date.now() - started) / 1000)}s`);
    total.records++;
    for (const k of Object.keys(c)) total[k] += c[k];
  }
  if (o.pages) {
    const { data } = await db.from('memory_topics').select('id, name').eq('workspace_id', o.workspace);
    for (const t of data ?? []) {
      const ok = await refreshTopicSummary(db, o.workspace, t.id, { ask, names: nameOf });
      console.log(`page ${t.name}: ${ok ? 'written' : 'skipped'}`);
    }
  }
  console.log('Done.', JSON.stringify(total));
  process.exit(0);
}

main().catch(err => { console.error(err); process.exit(1); });
