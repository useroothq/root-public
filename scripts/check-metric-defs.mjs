#!/usr/bin/env node
// The semantic layer's guard (GET-1660): a reported number is counted in packages/core/src/metrics,
// once, and nowhere else. This fails when code outside the registry counts a win rate itself:
//
//   - a `win_rate` / `winRate` / `win_rate_*` given a value by division or rounding,
//   - won (or wins) divided by something,
//   - a percentage helper handed the won count: pct(won, …), pct1(wins, …).
//
// Model statistics are not reported numbers: a lift ratio, a base rate inside a learner, a prior in
// the forecast. Mark such a line (or the line above it) `metric-ok: <why>` and it is left alone. A
// number a person or an agent reads is never metric-ok: call the registry.
//
// Run: node scripts/check-metric-defs.mjs  (exit 1 on a finding)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const DIRS = ['apps/api/src', 'apps/worker/src', 'apps/mcp/src', 'apps/frontend/src', 'packages/core/src'];
const EXT = /\.(mjs|js|ts|tsx)$/;
const SKIP = /(\/node_modules\/|\/dist\/|\/tests?\/|\.test\.|\.d\.ts$|packages\/core\/src\/metrics\/)/;

// The registry's own calls: a line that uses one is reading the definition, not making its own.
const REGISTRY_CALL = /\b(winRate|winRateOf|winRateDecided|outcomeCounts|avgDealSize|pipelineValue|daysToClose|pct1)\s*\(|\.value_pct\b|\.share\b/;
const RULES = [
  { re: /\bwin_?rate\w*\s*[:=]\s*[^,;]*(\/|Math\.round\()/i, why: 'a win rate computed outside the registry' },
  { re: /\b(won|wins)\w*(\.length)?\s*\)?\s*\/\s*[\w(]/, why: 'won divided by something' },
  { re: /\bpct1?\(\s*(won|wins)\w*/, why: 'a percentage of the won count' },
  { re: /\.filter\([^)]*[Ww]on\w*\)\.length\s*\/\s*[\w(]/, why: 'won deals counted and divided' },
];

/**
 * The file's code only: comments, string and template text and regex literals blanked to spaces,
 * newlines kept so line numbers hold. A heuristic tokenizer, good enough for a guard. Pure.
 */
export function codeOnly(text) {
  const t = String(text);
  let out = '', i = 0, prev = '';
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const regexCanStart = () => /^$|[(,=:[!&|?{};+\-*%<>~^]$|\breturn$|\btypeof$/.test(prev.trimEnd().slice(-6).trimEnd()) || prev.trimEnd() === '';
  const templateStack = [];
  while (i < t.length) {
    const c = t[i], d = t[i + 1];
    if (c === '/' && d === '/') { const e = t.indexOf('\n', i); const end = e < 0 ? t.length : e; out += blank(t.slice(i, end)); i = end; continue; }
    if (c === '/' && d === '*') { const e = t.indexOf('*/', i + 2); const end = e < 0 ? t.length : e + 2; out += blank(t.slice(i, end)); i = end; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1; while (j < t.length && t[j] !== c && t[j] !== '\n') { if (t[j] === '\\') j++; j++; }
      out += c + blank(t.slice(i + 1, j)) + (t[j] === c ? c : ''); i = t[j] === c ? j + 1 : j; prev = 'x'; continue;
    }
    if (c === '`' || (c === '}' && templateStack.length && templateStack[templateStack.length - 1] === 0)) {
      if (c === '}') templateStack.pop();
      let j = i + 1;
      while (j < t.length && t[j] !== '`') { if (t[j] === '\\') { j += 2; continue; } if (t[j] === '$' && t[j + 1] === '{') break; j++; }
      out += c + blank(t.slice(i + 1, j));
      if (t[j] === '`') { out += '`'; i = j + 1; }
      else if (t[j] === '$') { out += '${'; templateStack.push(0); i = j + 2; }
      else i = j;
      prev = 'x'; continue;
    }
    if (templateStack.length) { if (c === '{') templateStack[templateStack.length - 1]++; else if (c === '}') templateStack[templateStack.length - 1]--; }
    if (c === '/' && regexCanStart()) {
      let j = i + 1, cls = false;
      while (j < t.length && t[j] !== '\n') { if (t[j] === '\\') { j += 2; continue; } if (t[j] === '[') cls = true; else if (t[j] === ']') cls = false; else if (t[j] === '/' && !cls) break; j++; }
      if (t[j] === '/') { out += '/' + blank(t.slice(i + 1, j)) + '/'; i = j + 1; prev = 'x'; continue; }
    }
    out += c; if (!/\s/.test(c)) prev = (prev + c).slice(-12); else prev += c; i++;
  }
  return out;
}

/** The findings in one file's text. Pure. */
export function findingsIn(text, file = '') {
  const raw = String(text).split('\n');
  const code = codeOnly(text).split('\n');
  const out = [];
  code.forEach((line, i) => {
    if (/metric-ok/.test(raw[i]) || /metric-ok/.test(raw[i - 1] ?? '')) return;
    if (REGISTRY_CALL.test(line)) return;
    for (const r of RULES) if (r.re.test(line)) { out.push({ file, line: i + 1, why: r.why, text: raw[i].trim().slice(0, 160) }); break; }
  });
  return out;
}

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { if (name !== 'node_modules' && name !== 'dist') walk(p, files); }
    else if (EXT.test(name)) files.push(p);
  }
  return files;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const found = [];
  let scanned = 0;
  for (const d of DIRS) {
    let files = [];
    try { files = walk(join(ROOT, d)); } catch { continue; }
    for (const f of files) {
      const rel = relative(ROOT, f);
      if (SKIP.test(`/${rel}`)) continue;
      scanned++;
      found.push(...findingsIn(readFileSync(f, 'utf8'), rel));
    }
  }
  if (found.length) {
    console.error(`semantic layer: ${found.length} number(s) counted outside packages/core/src/metrics (GET-1660):`);
    for (const f of found) console.error(`  ${f.file}:${f.line}  ${f.why}\n      ${f.text}`);
    console.error('Count it through the registry (winRate, winRateDecided, …). A model statistic, not a reported number, may say `metric-ok: <why>`.');
    process.exit(1);
  }
  console.log(`semantic layer ok — ${scanned} source files, no metric counted outside the registry`);
}
