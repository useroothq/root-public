// One-time: file the headcount the facts already on file state about a company (GET-1838).
//
// New calls and emails file a company's stated size as a `headcount` observation as they are read.
// Facts filed before that ("About 120 people in Lyon and Turin") hold the size only in words; this
// reads them and files the headcount, keyed on the conversation, so a second run files nothing.
//
// SAFETY
//   Dry run by default: prints what it would file per workspace and touches nothing.
//   Pass --write to apply. Pass --workspace=<uuid> to scope to one workspace.
//
//   node apps/worker/scripts/backfillHeadcount.mjs [--workspace=<uuid>] [--write]

import { getSupabaseClient, backfillHeadcountFromFacts } from '@useroothq/core';

const WRITE = process.argv.includes('--write');
const WS_ARG = process.argv.find(a => a.startsWith('--workspace='));
const workspaceId = WS_ARG ? WS_ARG.split('=')[1] : null;

const supabase = getSupabaseClient();
const ids = workspaceId ? [workspaceId]
  : ((await supabase.from('workspaces').select('id').order('id')).data ?? []).map((w) => w.id);
const totals = { facts: 0, found: 0, filed: 0 };
for (const ws of ids) {
  const r = await backfillHeadcountFromFacts(supabase, ws, { dry: !WRITE });
  if (!r.found) continue;
  console.log(`${ws}: ${r.found} of ${r.facts} company facts state a headcount${WRITE ? `, ${r.filed} filed` : ''}`);
  for (const s of r.samples.slice(0, 3)) console.log(`  ${JSON.stringify(s.headcount)} ← "${s.fact}"`);
  for (const k of Object.keys(totals)) totals[k] += r[k];
}
console.log(WRITE ? `Filed: ${JSON.stringify(totals)}` : `Dry run: ${JSON.stringify(totals)}. Pass --write to file them.`);
