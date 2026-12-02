#!/usr/bin/env node
// Keep active source and filenames on the Root brand. Historical SQL and the explicit
// upgrade path retain previous names because existing installations still contain them.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = resolve(process.argv[2] || '.');
const historical = [
  /^supabase\/(?:cloud\/)?migrations\//,
  /^supabase\/(?:cloud\/)?schema\.sql$/,
  /^scripts\/(?:check-root-brand|migrate-root-config)\.mjs$/,
  /^scripts\/tests\/rootConfigMigration\.test\.mjs$/,
  /^apps\/mcp\/src\/upgradePath\.js$/,
];
const legacyWord = /opennous|northstar|usenrthstr|nrthstr|brain(?:[-_ ]?2|²|\\u00b2)/i;
const legacyToken = /(?<![A-Za-z])(?:nous(?=[A-Z]|[^A-Za-z]|$)|Nous(?=[^a-z]|$)|NOUS(?=[^A-Z]|$))/;
const legacy = { test: text => legacyWord.test(text) || legacyToken.test(text) };
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: repo, encoding: 'utf8' }).split('\0').filter(Boolean);
const hits = [];
for (const file of new Set(files)) {
  if (historical.some(pattern => pattern.test(file))) continue;
  const path = resolve(repo, file);
  if (!existsSync(path) || !statSync(path).isFile()) continue;
  if (legacy.test(file)) hits.push(`${file}: retired name in path`);
  const bytes = readFileSync(path);
  if (bytes.includes(0)) continue;
  const lines = bytes.toString('utf8').split('\n');
  lines.forEach((line, index) => { if (legacy.test(line)) hits.push(`${file}:${index + 1}: retired product name`); });
}
for (const hit of hits.slice(0, 40)) console.error(hit);
console.log(`Root naming check: ${hits.length} hits across ${new Set(files).size} files. Historical migrations and explicit upgrade tooling are excluded.`);
process.exitCode = hits.length ? 1 : 0;
