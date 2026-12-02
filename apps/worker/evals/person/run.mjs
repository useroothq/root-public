#!/usr/bin/env node
// The per-person relationship eval (GET-1159): each invented person in cases.mjs through the real
// judgment (buildPersonEvidence -> judgePerson), scored against their known answer. No database.
//
// Usage (from apps/worker):
//   node evals/person/run.mjs            the stubbed model: code evidence and a deterministic stand-in
//                                        for the model, for CI. Free.
//   node evals/person/run.mjs --live     the real model (one small call per person not decided by
//                                        evidence alone). Needs model keys; costs a little.
//   ... --case <id>                      one person
//
// Exit code: 0 when accuracy is at least --min (default 0.85), 1 below, 2 on a setup problem.
import { pathToFileURL } from 'node:url';
import { buildPersonEvidence, judgePerson, condenseEvidence, mergeGroups } from '@useroothq/core';
import { PERSON_CASES, OWNER_FIXTURE } from './cases.mjs';

/**
 * A stand-in for the model (pure): reads the condensed evidence the real model gets and answers in
 * its JSON. It takes the strongest phrase group, a family hint or a paperwork line; else a guess
 * with low confidence. Good enough to pin the evidence and the pipeline, not the model.
 */
export function stubModel(prompt) {
  const ev = prompt.split('EVIDENCE:\n')[1]?.split('\n\n')[0] ?? '';
  const ph = /Phrases: ([^\n]+)/.exec(ev)?.[1] ?? '';
  const counts = Object.fromEntries(ph.split(', ').map(x => x.split(' ×')).filter(x => x.length === 2).map(([g, n]) => [g, Number(n)]));
  const pick = (g, c, r) => JSON.stringify({ group: g, secondary: null, confidence: c, reason: r });
  if (/Same last name as you/.test(ev) || counts.family) return pick('friend', 0.75, 'Family');
  if (/they send invoices/.test(ev)) return pick('vendor', 0.85, 'They send us invoices');
  const ranked = Object.entries(counts).filter(([g]) => g !== 'family').sort((a, b) => b[1] - a[1]);
  if (ranked.length) {
    const [g, n] = ranked[0];
    const second = ranked[1]?.[0] ?? null;
    return JSON.stringify({ group: g, secondary: second && second !== g ? second : null, confidence: Math.min(0.9, 0.5 + 0.1 * n), reason: `${g} talk ×${n}` });
  }
  return pick('network', 0.35, 'Little to go on');
}

export async function runPersonEval({ cases = PERSON_CASES, ask = stubModel } = {}) {
  const groups = mergeGroups([]);
  const results = [];
  for (const c of cases) {
    const evidence = buildPersonEvidence({
      person: { contactId: c.id, ...c.person }, owner: { ...OWNER_FIXTURE, rules: c.rules ?? [] },
      conversations: c.conversations, colleagues: c.colleagues ?? [], crmStage: c.crmStage ?? null, ownSide: !!c.ownSide,
    });
    const j = await judgePerson(evidence, { ask: async (p) => ask(p), groups });
    const got = j.ignore ? 'ignore' : j.group;
    results.push({ id: c.id, ok: c.accept.includes(got) || (!!j.secondary && c.accept.includes(j.secondary) && c.accept.includes(got)), got, want: c.accept[0], confidence: j.confidence, asked: j.asked, reason: j.reason, evidence: condenseEvidence(evidence) });
  }
  const passed = results.filter(r => r.ok).length;
  return { passed, total: results.length, accuracy: results.length ? passed / results.length : 0, asked: results.filter(r => r.asked).length, results };
}

export function parseArgs(argv) {
  const out = { live: false, case: null, min: 0.85 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--live') out.live = true;
    else if (argv[i] === '--case') out.case = argv[++i];
    else if (argv[i] === '--min') out.min = Number(argv[++i]);
    else throw new Error(`unknown flag ${argv[i]}`);
  }
  return out;
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exit(2); }
  const cases = args.case ? PERSON_CASES.filter(c => c.id === args.case) : PERSON_CASES;
  if (!cases.length) { console.error(`no case ${args.case}`); process.exit(2); }
  let ask = stubModel;
  if (args.live) {
    await import('../../src/bootEnv.mjs');
    const { createMessage, pipelineModel, messageText } = await import('../../src/lib/llm.mjs');
    ask = async (prompt) => messageText(await createMessage({ meter: false, feature: 'person-relationship-eval', model: pipelineModel(), max_tokens: 300, messages: [{ role: 'user', content: prompt }] }));
  }
  const out = await runPersonEval({ cases, ask });
  for (const r of out.results) console.log(`${r.ok ? 'ok  ' : 'MISS'} ${r.id.padEnd(28)} got ${String(r.got).padEnd(10)} want ${r.want.padEnd(10)} ${Math.round((r.confidence ?? 0) * 100)}%${r.asked ? '' : ' (evidence alone)'}  ${r.reason ?? ''}`);
  console.log(`\n${args.live ? 'live model' : 'stubbed model'}: ${out.passed}/${out.total} right (${Math.round(out.accuracy * 100)}%), model asked for ${out.asked}`);
  process.exit(out.accuracy >= args.min ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
