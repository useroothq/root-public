#!/usr/bin/env node
// Explicit, reversible migration of local credentials and deployment environment files.
// Historical names live only in migration tooling; running services use Root settings.
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function rootUrl(value) {
  return String(value).replace(/\b(?:opennous\.cloud|usenrthstr\.com)\b/g, 'useroothq.com');
}

export function migrateEnv(text) {
  const values = new Map();
  const result = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^(\s*(?:export\s+)?)([A-Z][A-Z0-9_]*)(\s*=\s*)(.*)$/);
    if (!match) { result.push(line); continue; }
    const [, lead, original, eq, raw] = match;
    const key = original.replace(/^(?:NOUS|NORTHSTAR|NRTHSTR)_/, 'ROOT_');
    const value = /(?:URL|DOMAIN)$/.test(key) ? rootUrl(raw) : raw;
    if (values.has(key)) {
      const old = values.get(key);
      if (old.value !== value) throw new Error(`Conflicting values for ${key}; reconcile the file before migrating.`);
      continue;
    }
    values.set(key, { value });
    result.push(`${lead}${key}${eq}${value}`);
  }
  return result.join('\n');
}

export function migrationPlan({ home = homedir(), envFiles = [] } = {}) {
  const plan = [];
  const destination = join(home, '.root', 'config.json');
  if (!existsSync(destination)) {
    const sources = ['.nous', '.northstar'].map(dir => join(home, dir, 'config.json')).filter(existsSync);
    if (sources.length > 1) {
      const configs = sources.map(source => JSON.parse(readFileSync(source, 'utf8')));
      if (JSON.stringify(configs[0]) !== JSON.stringify(configs[1])) {
        throw new Error('Multiple credential stores disagree; choose the correct credentials before migrating.');
      }
    }
    if (sources[0]) {
      const config = JSON.parse(readFileSync(sources[0], 'utf8'));
      if (config.apiUrl) config.apiUrl = rootUrl(config.apiUrl);
      plan.push({ path: destination, text: JSON.stringify(config, null, 2) + '\n', source: sources[0] });
    }
  }
  for (const name of envFiles) {
    const path = resolve(name);
    const before = readFileSync(path, 'utf8');
    const text = migrateEnv(before);
    if (text !== before) plan.push({ path, text, backup: `${path}.before-root` });
  }
  return plan;
}

export function applyPlan(plan) {
  // Validate all backups before the first write. Never replace a previous recovery copy.
  for (const entry of plan) {
    if (entry.backup && existsSync(entry.backup)) throw new Error(`Backup already exists: ${entry.backup}`);
  }
  for (const entry of plan) {
    mkdirSync(dirname(entry.path), { recursive: true });
    if (entry.backup) copyFileSync(entry.path, entry.backup, constants.COPYFILE_EXCL);
    writeFileSync(entry.path, entry.text, { mode: 0o600, flag: entry.source ? 'wx' : 'w' });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const envFiles = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--env' && args[i + 1]) envFiles.push(args[++i]);
      else if (!['--write', '--dry-run'].includes(args[i])) throw new Error(`Unknown argument: ${args[i]}`);
    }
    const plan = migrationPlan({ envFiles });
    if (args.includes('--write')) applyPlan(plan);
    for (const entry of plan) console.log(`${args.includes('--write') ? 'Migrated' : 'Would migrate'} ${entry.path}`);
    console.log(plan.length ? 'Credential and secret values were not printed. Original stores and environment backups are retained.' : 'No configuration needs migration.');
    if (!args.includes('--write') && plan.length) console.log('Run with --write to apply. Add --env <file> for each deployment environment file.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
