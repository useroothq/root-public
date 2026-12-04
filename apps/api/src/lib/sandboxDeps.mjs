// Sandbox dependencies — let a skill use npm packages, offline.
//
// The sandbox runs with --network=none, so a skill can't `npm install` at run time.
// Instead, if the skill folder has a package.json, we install its deps ONCE here (in
// the API container, which has npm), pack node_modules into a gzipped tarball, cache
// it in Storage keyed by the package.json hash, and extract it into the run folder so
// the skill runs fully offline. The install uses --ignore-scripts, so no package's
// install hooks execute — only files are fetched and unpacked. Native (compiled) deps
// aren't built (no toolchain / no scripts); pure-JS packages are the supported case.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { getDepsCache, putDepsCache } from './sandboxArtifacts.mjs';

const execFileP = promisify(execFile);
const INSTALL_TIMEOUT_MS = Number(process.env.ROOT_SANDBOX_NPM_TIMEOUT_MS || 180_000);
const MAX_DEPS_BYTES = Number(process.env.ROOT_SANDBOX_MAX_DEPS_BYTES || 60 * 1024 * 1024);

/** Cache key for a skill's dependency set: the package.json (+ lockfile) contents. */
export function depsKey(pkgJson, lock) {
  return createHash('sha256').update(String(pkgJson || '') + '\n' + String(lock || '')).digest('hex').slice(0, 40);
}

/**
 * Ensure a skill's deps are available, returning a gzipped node_modules tarball to
 * extract into the run folder. Cached in Storage by package.json hash — built on the
 * first run with a given dependency set, reused after. Returns:
 *   Buffer      — the deps tarball (cached or freshly built)
 *   null        — the skill declares no package.json (nothing to do)
 *   {error,...} — install/pack failed (surfaced to the caller)
 */
export async function ensureDeps(supabase, skill, files) {
  const pkg = files.find((f) => f.path === 'package.json');
  if (!pkg) return null;
  const lock = files.find((f) => f.path === 'package-lock.json' || f.path === 'npm-shrinkwrap.json');
  const key = depsKey(pkg.content, lock?.content);

  const cached = await getDepsCache(supabase, skill.id, key).catch(() => null);
  if (cached && cached.length) return cached;

  const built = await buildDeps(pkg.content, lock?.content);
  if (built?.error) return built;
  await putDepsCache(supabase, skill.id, key, built).catch(() => {});
  return built;
}

// Install into a throwaway dir with npm (no scripts), then tar node_modules. Returns a
// Buffer (the .tgz) or {error}. Runs in the API container — networked, but no package
// code executes (--ignore-scripts), so this is a fetch-and-unpack, not code execution.
async function buildDeps(pkgJson, lock) {
  const work = await mkdtemp(join(tmpdir(), 'root-deps-'));
  try {
    await writeFile(join(work, 'package.json'), String(pkgJson));
    if (lock) await writeFile(join(work, 'package-lock.json'), String(lock));

    try {
      await execFileP('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], {
        cwd: work,
        timeout: INSTALL_TIMEOUT_MS,
        maxBuffer: 16_000_000,
        env: { ...process.env, HOME: work, npm_config_cache: join(work, '.npmcache'), npm_config_update_notifier: 'false' },
      });
    } catch (e) {
      return { error: 'deps_install_failed', message: String(e.stderr || e.message || '').slice(0, 1500) };
    }

    const tgz = join(work, 'deps.tgz');
    try {
      await execFileP('tar', ['-czf', tgz, '-C', work, 'node_modules'], { timeout: 60_000, maxBuffer: 16_000_000 });
    } catch (e) {
      return { error: 'deps_pack_failed', message: String(e.message || '').slice(0, 500) };
    }
    const buf = await readFile(tgz);
    if (buf.length > MAX_DEPS_BYTES) {
      return { error: 'deps_too_large', message: `installed dependencies are ${(buf.length / 1e6).toFixed(1)}MB (limit ${(MAX_DEPS_BYTES / 1e6).toFixed(0)}MB). Trim the dependency list.` };
    }
    return buf;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
