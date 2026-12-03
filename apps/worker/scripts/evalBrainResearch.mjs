#!/usr/bin/env node
// Before and after for the Brain research (GET-1734), without a model or a web search: runs the
// company and competitors steps of a server run on real websites, once with an older build of
// @useroothq/core and once with this one, and counts what each reads and what each would send.
// The model call is replaced by one that records the request and answers nothing; the web search by
// one that records its queries. Both builds read the same cached pages.
//
// Build both cores first (the older one in a worktree of the commit to compare against):
//   git worktree add --detach /tmp/root-before origin/main && (cd /tmp/root-before/packages/core && npx tsc)
//   (cd packages/core && npx tsc)
// Run:
//   node apps/worker/scripts/evalBrainResearch.mjs --before /tmp/root-before/packages/core --after packages/core \
//     "Name=domain" "Name=domain" ...
// Prints a markdown table per site and a JSON line with every number.

import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const beforeDir = flag('--before');
const afterDir = flag('--after') ?? 'packages/core';
if (!beforeDir || !args.length) {
  console.error('usage: evalBrainResearch.mjs --before <core dir> [--after <core dir>] "Name=domain" ...');
  process.exit(1);
}
const sites = args.map(a => { const [name, domain] = a.includes('=') ? a.split('=') : [a.split('.')[0], a]; return { name, domain }; });
const load = async (dir) => import(pathToFileURL(path.resolve(dir, 'dist/brain/index.mjs')).href);
const { memDb } = await import(pathToFileURL(path.resolve(afterDir, 'test/helpers/memDb.mjs')).href);

// One cache for both builds: the same page answers the same way.
const cache = new Map();
async function get(url) {
  if (cache.has(url)) return cache.get(url);
  const p = (async () => {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 12000);
      const res = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (compatible; RootBrainEval/1.0)', accept: 'text/html,text/plain,application/xml;q=0.9,*/*;q=0.8' } });
      clearTimeout(t);
      return res.ok ? await res.text() : '';
    } catch { return ''; }
  })();
  cache.set(url, p);
  return p;
}

const ownBlock = (content) => {
  const m = /THEIR OWN DOCS[^\n]*\n([\s\S]*?)\nEND OF THEIR OWN DOCS/.exec(content);
  return m ? m[1].length : 0;
};

async function measure(core, { name, domain }) {
  const db = memDb({ workspaces: [{ id: 'ws', name, website: domain }] });
  const reads = [], queries = [], calls = [];
  const deps = {
    readSite: async (d, opts = {}) => {
      const pages = await core.readSite(d, { ...opts, get });
      reads.push({ domain: d, light: !!opts.light, pages });
      return pages;
    },
    search: async (q) => { queries.push(q); return []; },
    emails: async () => [],
    judge: async () => null,
    credits: async (req) => { calls.push(req); return '{"items":[]}'; },
  };
  const run = await core.startRun(db, 'ws', { userId: 'u', mode: 'server', aiSource: 'credits' });
  const ctx = { website: domain, company: name };
  await core.advanceRun(db, run, ctx, deps, { stepId: 'company' });
  const companyCalls = calls.splice(0);
  const companyRead = reads.splice(0);
  await core.advanceRun(db, await core.latestRun(db, 'ws'), ctx, deps, { stepId: 'competitors' });
  const own = companyRead.find(r => !r.light)?.pages ?? [];
  const content = (c) => c.messages.map(m => m.content).join('\n');
  const vocab = core.companyVocabulary ? core.companyVocabulary(own.map(p => p.text), { company: name }) : null;
  const named = core.namedCompetitors ? core.namedCompetitors(own, { company: name, website: domain }) : [];
  return {
    llms_files: own.filter(p => p.kind === 'llms').length,
    llms_chars: own.filter(p => p.kind === 'llms').reduce((n, p) => n + p.text.length, 0),
    site_pages: own.filter(p => p.kind !== 'llms' && p.kind !== 'compare').length,
    compare_pages: own.filter(p => p.kind === 'compare').length,
    company_calls: companyCalls.length,
    company_own_chars: companyCalls.reduce((n, c) => n + ownBlock(content(c)), 0),
    company_prompt_chars: companyCalls.reduce((n, c) => n + content(c).length + (c.system?.length ?? 0), 0),
    company_has_their_words: companyCalls.some(c => content(c).includes('THEIR WORDS')),
    vocab_terms: vocab ? vocab.category.length + vocab.buyers.length + vocab.names.length + vocab.terms.length : 0,
    category: vocab?.category[0] ?? null,
    named_competitors: named.map(n => n.name),
    rival_sites_read: reads.filter(r => r.light).length,
    competitor_searches: queries.length,
    competitor_queries: queries,
    competitors_prompt_chars: calls.reduce((n, c) => n + content(c).length + (c.system?.length ?? 0), 0),
    model_tier: [...companyCalls, ...calls].map(c => c.tier ?? 'brain').filter((t, i, a) => a.indexOf(t) === i).join(', '),
  };
}

const ROWS = [
  ['llms.txt / llms-full.txt read', r => `${r.llms_files}${r.llms_files ? ` (${Math.round(r.llms_chars / 1000)}k chars)` : ''}`],
  ['Site pages read', r => r.site_pages],
  ['Compare / vs pages read', r => r.compare_pages],
  ['Their own text in the company prompt', r => `${Math.round(r.company_own_chars / 1000)}k chars`],
  ['Company step model calls', r => r.company_calls],
  ['Company prompt size', r => `${Math.round(r.company_prompt_chars / 1000)}k chars`],
  ['Their words block in the prompt', r => (r.company_has_their_words ? 'yes' : 'no')],
  ['Vocabulary terms found', r => r.vocab_terms],
  ['Category in their words', r => r.category ?? '-'],
  ['Competitors they name themselves', r => (r.named_competitors.length ? r.named_competitors.join(', ') : '0')],
  ['Competitor sites read', r => r.rival_sites_read],
  ['Competitor web searches', r => r.competitor_searches],
  ['Competitors prompt size', r => `${Math.round(r.competitors_prompt_chars / 1000)}k chars`],
  ['Model tier', r => r.model_tier],
];

const before = await load(beforeDir);
const after = await load(afterDir);
const all = [];
for (const s of sites) {
  const b = await measure(before, s);
  const a = await measure(after, s);
  all.push({ site: s.domain, before: b, after: a });
  console.log(`\n### ${s.domain}\n\n| | Before | After |\n|---|---|---|`);
  for (const [label, f] of ROWS) console.log(`| ${label} | ${f(b)} | ${f(a)} |`);
  console.log(`\nCompetitor queries before: ${b.competitor_queries.map(q => `"${q}"`).join('; ') || 'none'}`);
  console.log(`Competitor queries after: ${a.competitor_queries.map(q => `"${q}"`).join('; ') || 'none'}`);
}
console.log(`\n${JSON.stringify(all)}`);
process.exit(0);
