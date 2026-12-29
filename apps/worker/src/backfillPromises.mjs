// Check the promises already filed in one workspace (GET-1856): whether each is logged in the CRM, whether
// the people who must deliver it know, whether it is on the roadmap, whether it was delivered. Reads only
// what is on file; the asks go through the workspace's model door (withWorkspace), its runner included.
//
// SAFE BY DEFAULT: a dry run prints each promise and its answers and writes nothing. --apply keeps them.
// A promise checked by this version over the same inputs is skipped (--force checks it again).
//
// Usage (worker container, cd /app/apps/worker):
//   node src/backfillPromises.mjs --workspace <id>            dry run
//   node src/backfillPromises.mjs --workspace <id> --apply    keep the answers
//   --votes <n>   asks per promise, majority per question (default 3)
//   --model <id>  the model for the check
//   --limit <n>   at most n promises (newest first)

import './bootEnv.mjs';
import './lib/llm.mjs';
import { getSupabaseClient, withWorkspace, listPromiseClaims, PROMISE_QUESTIONS } from '@useroothq/core';
import { makeEngineV2Ask, engineV2Models, engineV2WhoWeAre } from './signals/engineV2Live.mjs';
import { checkOnePromise } from './workers/promiseCheck.mjs';

export function args(argv) {
  const o = { apply: false, force: false, votes: undefined, model: null, limit: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--workspace') o.workspace = argv[++i];
    else if (a === '--apply') o.apply = true;
    else if (a === '--force') o.force = true;
    else if (a === '--votes') o.votes = Number(argv[++i]);
    else if (a === '--model') o.model = argv[++i];
    else if (a === '--limit') o.limit = Number(argv[++i]);
  }
  return o;
}

/** One line per promise and its answers. Pure. */
export function promiseLine(r) {
  const p = r.promise ?? {};
  const v = r.value ?? {};
  const answers = PROMISE_QUESTIONS.map(q => `${q} ${v[q] ?? 'unknown'}`).join(' · ');
  return `  ${r.account ?? '(no account)'} ${String(p.said_at ?? '').slice(0, 10)} · ${p.promised_by ?? '?'}: ${p.deliverable ?? p.fact ?? ''}${p.due_phrase ? ` (${p.due_phrase})` : ''}\n    → ${answers}${v.why ? `\n    ${v.why}` : ''}`;
}

async function main() {
  const o = args(process.argv.slice(2));
  if (!o.workspace) { console.error('--workspace <id> is required'); process.exit(2); }
  const sb = getSupabaseClient();
  const us = await engineV2WhoWeAre(sb, o.workspace);
  const model = o.model ?? process.env.ENGINE_V2_MODEL ?? engineV2Models().interpret;
  const claims = (await listPromiseClaims(sb, o.workspace)).slice(0, o.limit ?? undefined);
  console.log(`${claims.length} promise(s) in ${o.workspace} · ${o.apply ? 'APPLY' : 'dry run'} · model ${model}`);
  const counts = { checked: 0, current: 0, failed: 0 };
  await withWorkspace(o.workspace, async () => {
    for (const c of claims) {
      try {
        const r = await checkOnePromise(sb, o.workspace, c, { ask: makeEngineV2Ask(), model, ourCompany: us.company, whatWeSell: us.sells, apply: o.apply, force: o.force, votes: o.votes });
        counts[r.status]++;
        if (r.status === 'checked') console.log(promiseLine(r));
      } catch (err) {
        counts.failed++;
        console.warn(`  ${c.id}: ${err?.message ?? err}`);
      }
    }
  });
  console.log(`\n${counts.checked} checked · ${counts.current} already current · ${counts.failed} failed${o.apply ? '' : ' (dry run, nothing written)'}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
