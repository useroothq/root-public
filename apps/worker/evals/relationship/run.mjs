#!/usr/bin/env node
// The relationship read's eval (GET-1147): each test call in cases.mjs through the real read
// (classifyCall, dry run: nothing kept, no database), checked against the group each person must
// get. Measure before changing the read's prompt or the groups' descriptions.
//
// Usage (from apps/worker; needs model keys, writes nothing):
//   npm run eval:relationship                       every case (one small model read each)
//   npm run eval:relationship -- --case mixed-room  one case
//
// Exit code: 0 when every selected case passed, 1 when any failed, 2 on a setup problem.
// runRelationshipEval() takes the read injected; tests/relationshipEval.test.mjs runs it with a fake.
import { pathToFileURL } from 'node:url';
import { mergeGroups } from '@useroothq/core';
import { RELATIONSHIP_CASES } from './cases.mjs';

/** Per case: the groups each person got, and whether every one is acceptable. */
export async function runRelationshipEval({ cases = RELATIONSHIP_CASES, classify }) {
  const results = [];
  for (const c of cases) {
    const groups = mergeGroups(Object.entries(c.items ?? {}).map(([key, items]) => ({ key, items })));
    try {
      const { verdict } = await classify(c, groups);
      const got = verdict.people;
      const ok = c.people.every((p, i) => p.accept.includes(got[i]));
      results.push({ id: c.id, ok, got, want: c.people.map(p => p.accept[0]), unsure: verdict.unsure, why: verdict.why });
    } catch (err) {
      results.push({ id: c.id, ok: false, error: err.message });
    }
  }
  return { passed: results.filter(r => r.ok).length, total: results.length, results };
}

export function parseArgs(argv) {
  const out = { case: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--case') out.case = argv[++i];
    else throw new Error(`unknown flag ${argv[i]}`);
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exit(2); }
  const { scrubProductionEnv } = await import('../extraction/safeEnv.mjs');
  scrubProductionEnv();
  const { classifyCall } = await import('../../src/signals/relationship.mjs');
  const { createMessage, pipelineModel, messageText } = await import('../../src/lib/llm.mjs');
  const cases = args.case ? RELATIONSHIP_CASES.filter(c => c.id === args.case) : RELATIONSHIP_CASES;
  if (!cases.length) { console.error(`no case ${args.case}`); process.exit(2); }
  const out = await runRelationshipEval({
    cases,
    classify: (c, groups) => classifyCall({
      supabase: null, workspaceId: 'eval', dryRun: true, title: c.title, ourNames: c.ourTeam, transcript: c.text,
      participants: c.people.map(p => ({ name: p.name, company: p.company ?? null, email: p.email ?? null })),
    }, {
      loadGroups: async () => groups,
      // No metering: the eval has no database.
      ask: async (prompt) => messageText(await createMessage({ meter: false, feature: 'call-relationship', model: pipelineModel(), max_tokens: 400, messages: [{ role: 'user', content: prompt }] })),
    }),
  });
  for (const r of out.results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id}: ${r.error ?? `got ${r.got.join(', ')}, want ${r.want.join(', ')}${r.unsure ? ' (unsure)' : ''}`}`);
  console.log(`${out.passed}/${out.total} passed`);
  process.exit(out.passed === out.total ? 0 : 1);
}
