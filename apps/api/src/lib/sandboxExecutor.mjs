// The sandbox executor — where a runtime:sandbox skill actually runs.
//
// The tool runtime executes a skill by reading its prose and calling fixed tools.
// A sandbox skill is code: it needs a shell, its files on disk, and to run scripts.
// So we materialize the skill's whole folder into an ephemeral, network-isolated,
// resource-capped container, run its entrypoint, capture what it wrote to output/,
// and destroy the container. One image serves every skill; the command is the
// skill's entrypoint, so nothing skill-specific is baked in.
//
// Isolation (defence in depth, single-tenant v1):
//   --network=none   no egress at all
//   --memory/--cpus/--pids-limit   a runaway skill can't starve the box
//   non-root user (from the image)  a skill never needs root
//   --rm + ephemeral folder         nothing persists between runs
// HARDENING TODO before multi-tenant/public: move off the app box (the socket is
// root-equivalent), rootless/sysbox runtime, seccomp profile, output size streaming.

import { execFile, spawn } from 'node:child_process';
import { mkdtemp, writeFile, mkdir, rm, readFile, readdir, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { promisify } from 'node:util';
import Anthropic from 'useleak';
import { claudeClientOptions, routeClaudeClient } from '@useroothq/core';
import { Sandbox } from 'e2b';
import { listSkillFiles } from './skills.mjs';
import { uploadArtifact } from './sandboxArtifacts.mjs';
import { ensureDeps } from './sandboxDeps.mjs';
import { resolveSkillSecrets } from './sandboxSecrets.mjs';
import { brokeredHttpRequest } from './sandboxEgress.mjs';

const execFileP = promisify(execFile);

const IMAGE          = process.env.ROOT_SANDBOX_IMAGE || 'root-sandbox:local';
const RUN_TIMEOUT_MS = Number(process.env.ROOT_SANDBOX_TIMEOUT_MS || 60_000);
const AGENT_TIMEOUT_MS = Number(process.env.ROOT_SANDBOX_AGENT_TIMEOUT_MS || 180_000);
const AGENT_MODEL    = process.env.ROOT_SANDBOX_AGENT_MODEL || 'claude-haiku-4-5';
const AGENT_MAX_STEPS = Number(process.env.ROOT_SANDBOX_AGENT_MAX_STEPS || 24);
const MEMORY         = process.env.ROOT_SANDBOX_MEMORY || '512m';
const CPUS           = process.env.ROOT_SANDBOX_CPUS || '1';
const MAX_LOG_BYTES  = 200_000;     // truncate captured logs
const MAX_FILE_BYTES = 2_000_000;   // per output file returned inline
const MAX_CONCURRENT = Number(process.env.ROOT_SANDBOX_MAX_CONCURRENT || 2);   // containers at once

// Concurrency gate: each sandbox run holds a memory/CPU-capped container, and the box
// is small — so cap how many run at once and queue the rest, rather than let a burst
// of runs starve the app. In-process (one API container), which is the whole fleet here.
let activeRuns = 0;
const runQueue = [];
function acquireSlot() {
  return new Promise((resolve) => {
    const grab = () => { if (activeRuns < MAX_CONCURRENT) { activeRuns++; resolve(); } else runQueue.push(grab); };
    grab();
  });
}
function releaseSlot() {
  activeRuns = Math.max(0, activeRuns - 1);
  const next = runQueue.shift();
  if (next) next();
}

// Run `docker` with args. Resolves { code, timedOut, stdout, stderr } even on a
// non-zero exit; rejects only on spawn failure. `timeout` kills the child (used for
// `start -a`). A process killed by a signal reports code=null, so map that to a
// non-zero code (else a timed-out run looks like a clean exit) and flag timedOut.
function docker(args, { timeout, maxBuffer = 8_000_000 } = {}) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const child = execFile('docker', args, { timeout, maxBuffer, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err && err.code === 'ENOENT') return reject(new Error('docker CLI not available in this container'));
      const timedOut = !!err && (err.killed === true || err.signal != null || (!!timeout && Date.now() - start >= timeout - 100));
      const code = typeof err?.code === 'number' ? err.code : (err ? 137 : 0);
      resolve({ code, timedOut, signal: err?.signal ?? null, stdout: stdout ?? '', stderr: stderr ?? '' });
    });
    child.on('error', reject);
  });
}

const clip = (s, n) => (s.length > n ? s.slice(0, n) + `\n…[truncated ${s.length - n} bytes]` : s);

// Build the skill folder on the local disk: the stored files, the extracted deps
// node_modules, and the injected input.json + context/*.json. Shared by both backends
// (Docker copies this dir in; E2B tars it up and uploads it).
async function materializeToDir(src, work, { files = [], depsTarball = null, input = {}, context = {} }) {
  for (const f of files) {
    const dest = join(src, f.path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, f.is_binary ? Buffer.from(f.content, 'base64') : String(f.content));
    if (f.executable) await chmod(dest, 0o755).catch(() => {});
  }
  if (depsTarball) {
    const tgz = join(work, 'deps.tgz');
    await writeFile(tgz, depsTarball);
    await execFileP('tar', ['-xzf', tgz, '-C', src], { timeout: 60_000 }).catch(() => {});
  }
  await writeFile(join(src, 'input.json'), JSON.stringify(input ?? {}, null, 2)).catch(() => {});
  const ctxEntries = Object.entries(context || {}).filter(([, v]) => v != null);
  if (ctxEntries.length) {
    await mkdir(join(src, 'context'), { recursive: true });
    for (const [name, value] of ctxEntries) {
      const safe = String(name).replace(/[^a-zA-Z0-9._-]/g, '_');
      await writeFile(join(src, 'context', safe), typeof value === 'string' ? value : JSON.stringify(value, null, 2)).catch(() => {});
    }
  }
}

// ── Agent mode: run a prose SKILL.md by driving a Claude agent whose tools execute
//    inside the (network-less) container over `docker exec`. The API holds the key and
//    talks to Anthropic; the sandbox never gets network. Not "run any script" but "run
//    any skill" — the agent writes files, runs shell, and produces /skill/output.

// Docker CLI flags to inject an env map (secrets) into an exec/create.
const envFlags = (env) => Object.entries(env || {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]);

// Run one command in the container over exec (bash tool). cid stays alive (sleep).
// Secrets are passed per-exec so agent-mode tool calls see them too.
async function execInContainer(cid, command, { timeout = 60_000, env = {} } = {}) {
  const r = await docker(['exec', ...envFlags(env), cid, 'sh', '-c', `cd /skill && ${command}`], { timeout });
  const body = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
  return (r.timedOut ? '[command timed out]\n' : '') + (body || '(no output)');
}

// Write a file in the container by piping content over stdin — avoids shell-escaping
// the content. Path is sanitized to stay inside /skill (the sandbox is ephemeral, but
// keep it tidy). Returns 'written' or an error string.
function writeInContainer(cid, path, content) {
  // The agent may give a path relative to /skill ("output/x") OR absolute ("/skill/output/x");
  // normalize both to a path under /skill so it doesn't write to /skill/skill/…
  const safe = String(path)
    .replace(/^\/+/, '')          // drop leading slashes
    .replace(/^skill\//, '')      // drop a leading skill/ (the agent wrote an absolute /skill/… path)
    .replace(/\.\.(?:\/|$)/g, '') // no traversal
    .replace(/[^a-zA-Z0-9._/-]/g, '_');
  return new Promise((resolve) => {
    const child = spawn('docker', ['exec', '-i', cid, 'sh', '-c', `mkdir -p "$(dirname "/skill/${safe}")" && cat > "/skill/${safe}"`]);
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => resolve('error: ' + e.message));
    child.on('close', (code) => resolve(code === 0 ? `written ${safe}` : 'error: ' + stderr.slice(0, 300)));
    child.stdin.on('error', () => {});
    child.stdin.end(String(content ?? ''));
  });
}

const AGENT_TOOLS = [
  { name: 'bash', description: 'Run a shell command in the sandbox (working dir /skill). Returns combined stdout+stderr.', input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
  { name: 'write_file', description: 'Write a file in the sandbox. Path is relative to /skill. Creates parent dirs.', input_schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'read_file', description: 'Read a file from the sandbox. Path is relative to /skill.', input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
];

// Only offered when the skill declares an egress allowlist. The request is made by the
// API (the container has no network) to an allowed host only, with {{secret:NAME}}
// placeholders filled in server-side — so a credential never reaches the model.
const HTTP_TOOL = {
  name: 'http_request',
  description: 'Make an HTTP(S) request to one of your ALLOWED external hosts. The sandbox has no network; this call is brokered. To authenticate, put {{secret:NAME}} in a header or the body — it is substituted with the workspace secret server-side (you never see the value).',
  input_schema: { type: 'object', properties: {
    url: { type: 'string' }, method: { type: 'string' },
    headers: { type: 'object' }, body: { type: 'string' },
  }, required: ['url'] },
};

const AGENT_SYSTEM = [
  'You are executing a SKILL inside an isolated sandbox container. There is NO network.',
  'Your working directory is /skill. The skill\'s own files (scripts, assets, and node_modules if it declared dependencies) are already there.',
  'Read /skill/input.json for the run input, and /skill/context/*.json for the context you were given (e.g. foundation.json = our ICP/positioning/pricing; account.json when provided).',
  'Produce the deliverable by WRITING FILES TO /skill/output/ — that directory is the ONLY thing returned to the user.',
  'Use the bash / write_file / read_file tools. Work autonomously and efficiently: make reasonable choices instead of asking, and keep going until the output files exist.',
  'When the deliverable is written to /skill/output, stop and reply with a one-line summary of what you produced.',
].join('\n');

// The agent loop: send the SKILL.md as the task, run tools over docker exec until the
// model stops calling tools (done), the step budget is hit, or the wall clock expires.
// `run` is the backend's tool interface: { bash(cmd)->str, writeFile(path,content)->str,
// readFile(path)->str }. Docker and E2B provide their own, so this loop is backend-agnostic.
async function runAgentLoop(run, { body, model = AGENT_MODEL, maxSteps = AGENT_MAX_STEPS, timeoutMs = AGENT_TIMEOUT_MS, env = {}, egress = [] }) {
  // Claude through OpenRouter when its key is set, Anthropic direct otherwise (GET-885).
  const route = claudeClientOptions();
  if (!route) return { ok: false, timedOut: false, logs: '[agent unavailable: no OPENROUTER_API_KEY or ANTHROPIC_API_KEY]' };
  const anthropic = routeClaudeClient(new Anthropic(route.options), route.provider);
  // Egress is offered only when the skill declared an allowlist; the system prompt names
  // the allowed hosts and the available secret placeholders.
  const tools = egress.length ? [...AGENT_TOOLS, HTTP_TOOL] : AGENT_TOOLS;
  const system = egress.length
    ? AGENT_SYSTEM + `\nYou MAY call these external hosts via http_request (nothing else): ${egress.join(', ')}.`
      + (Object.keys(env).length ? ` For auth use these secret placeholders: ${Object.keys(env).map((n) => `{{secret:${n}}}`).join(', ')}.` : '')
    : AGENT_SYSTEM;
  const messages = [{ role: 'user', content: `Execute this skill and produce its output:\n\n${body}` }];
  const transcript = [];
  const started = Date.now();

  for (let step = 0; step < maxSteps; step++) {
    if (Date.now() - started > timeoutMs) return { ok: false, timedOut: true, logs: transcript.join('\n') };
    let resp;
    try {
      resp = await anthropic.messages.create({ feature: 'sandbox-agent', model, max_tokens: 4096, system, tools, messages });
    } catch (e) {
      return { ok: false, timedOut: false, logs: transcript.join('\n') + `\n[agent error: ${String(e.message).slice(0, 200)}]` };
    }
    messages.push({ role: 'assistant', content: resp.content });
    for (const b of resp.content) if (b.type === 'text' && b.text.trim()) transcript.push('· ' + b.text.trim());
    const toolUses = resp.content.filter((b) => b.type === 'tool_use');
    if (!toolUses.length) return { ok: true, timedOut: false, logs: transcript.join('\n') };   // model is done

    const results = [];
    for (const tu of toolUses) {
      let out;
      if (tu.name === 'bash') { transcript.push('$ ' + String(tu.input.command).slice(0, 160)); out = await run.bash(String(tu.input.command)); }
      else if (tu.name === 'write_file') { out = await run.writeFile(tu.input.path, tu.input.content); transcript.push('✎ ' + out); }
      else if (tu.name === 'read_file') { out = await run.readFile(String(tu.input.path)); transcript.push('◇ read ' + String(tu.input.path)); }
      else if (tu.name === 'http_request') { const r = await brokeredHttpRequest({ allow: egress, secrets: env, input: tu.input }); transcript.push('⇅ ' + String(tu.input.method || 'GET') + ' ' + String(tu.input.url).slice(0, 120) + ' → ' + (r.error ? r.error : r.status)); out = JSON.stringify(r); }
      else out = 'unknown tool';
      results.push({ type: 'tool_result', tool_use_id: tu.id, content: clip(String(out), 8_000) });
    }
    messages.push({ role: 'user', content: results });
  }
  return { ok: true, timedOut: false, logs: transcript.join('\n') + '\n[reached max steps]' };
}

// Pick the command to run: the skill's declared entrypoint, else a filename
// convention (scripts/run.sh, then scripts/run.mjs / .js). Returns null if none.
export function resolveEntrypoint(entrypoint, files) {
  if (entrypoint && entrypoint.trim()) return entrypoint.trim();
  const paths = new Set(files.map((f) => f.path));
  if (paths.has('scripts/run.sh'))  return 'sh scripts/run.sh';
  if (paths.has('scripts/run.mjs')) return 'node scripts/run.mjs';
  if (paths.has('scripts/run.js'))  return 'node scripts/run.js';
  return null;
}

/**
 * Run a materialized skill folder in the sandbox. Pure w.r.t. the DB — takes the
 * files directly — so it's testable in isolation. `files` = [{path, content,
 * is_binary, executable}]. Returns { ok, exitCode, timedOut, logs, output }.
 */
export async function runSkillFolder({ files = [], entrypoint = null, input = {}, context = {}, uploader = null, depsTarball = null, agent = null, env = {}, egress = [], timeoutMs = RUN_TIMEOUT_MS } = {}) {
  const cmd = resolveEntrypoint(entrypoint, files);
  // Entrypoint mode needs a command; agent mode interprets the SKILL.md instead, so it
  // needs no entrypoint. One of the two must be present.
  if (!cmd && !agent) return { ok: false, error: 'no_entrypoint', message: 'No entrypoint and no agent instructions: set `entrypoint:` in the SKILL.md front matter, add scripts/run.sh, or run in agent mode.' };

  const work = await mkdtemp(join(tmpdir(), 'root-sbx-'));
  const src = join(work, 'skill');
  const out = join(work, 'out');
  await mkdir(src, { recursive: true });
  await mkdir(out, { recursive: true });
  let cid = null;
  let slotHeld = false;
  try {
    // Wait for a run slot before spinning a container (bounded concurrency).
    await acquireSlot();
    slotHeld = true;
    // 1. Build the skill folder (files + deps + injected context/input) on disk.
    await materializeToDir(src, work, { files, depsTarball, input, context });

    // 2. Create the locked-down container. Entrypoint mode runs the skill's command to
    //    completion; agent mode keeps the container alive (sleep) so a Claude agent —
    //    driven from the API, since the container has NO network — can run the SKILL.md
    //    step by step over `docker exec`. Input is passed as env JSON either way.
    const containerCmd = agent
      ? ['sh', '-c', `sleep ${Math.ceil((timeoutMs + 30_000) / 1000)}`]
      : ['sh', '-c', `mkdir -p /skill/output && ${cmd}`];
    const created = await docker([
      // Isolation: no network, capped memory (no swap) / cpu / pids, ALL Linux
      // capabilities dropped, and no-new-privileges so a skill can't regain them
      // (setuid/escalation is blocked) — defence in depth on top of the non-root user.
      'create', '--network=none', `--memory=${MEMORY}`, `--memory-swap=${MEMORY}`, `--cpus=${CPUS}`, '--pids-limit=256',
      '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '-e', `ROOT_INPUT=${JSON.stringify(input ?? {})}`, ...envFlags(env), '--workdir', '/skill',
      IMAGE, ...containerCmd,
    ]);
    if (created.code !== 0) return { ok: false, error: 'create_failed', message: clip(created.stderr, 2000) };
    cid = created.stdout.trim();

    // 3. Copy the folder in.
    const copied = await docker(['cp', `${src}/.`, `${cid}:/skill`]);
    if (copied.code !== 0) return { ok: false, error: 'copy_failed', message: clip(copied.stderr, 2000) };

    // 4. Execute — the entrypoint to completion, or the agent loop over `docker exec`.
    let timedOut = false, runCode = 0, logs = '';
    if (agent) {
      await docker(['start', cid]);   // detached keep-alive
      await docker(['exec', cid, 'sh', '-c', 'mkdir -p /skill/output']).catch(() => {});
      const dockerRun = {
        bash: (c) => execInContainer(cid, c, { env }),
        writeFile: (p, c) => writeInContainer(cid, p, c),
        readFile: (p) => execInContainer(cid, `cat ${JSON.stringify(String(p))}`, { env }),
      };
      const a = await runAgentLoop(dockerRun, { ...agent, timeoutMs, env, egress });
      timedOut = a.timedOut === true;
      runCode = a.ok ? 0 : 1;
      logs = clip((a.logs || '') + (timedOut ? `\n…[agent stopped after ${timeoutMs}ms]` : ''), MAX_LOG_BYTES);
    } else {
      // Enforce the timeout at the daemon (the CLI detaches on SIGTERM and exits 0): a
      // timer docker-kills the container, ending the attached `start -a`.
      const killer = setTimeout(() => { timedOut = true; docker(['kill', cid]).catch(() => {}); }, timeoutMs);
      let run;
      try { run = await docker(['start', '-a', cid], { timeout: timeoutMs + 15_000 }); }
      finally { clearTimeout(killer); }
      if (run.timedOut) timedOut = true;   // backstop fired
      runCode = run.code;
      logs = clip([run.stdout, run.stderr].filter(Boolean).join('\n').trim()
        + (timedOut ? `\n…[killed after ${timeoutMs}ms timeout]` : ''), MAX_LOG_BYTES);
    }

    // 5. Collect whatever the skill wrote to output/, uploading each file (if an
    //    uploader is wired) so the caller gets a real download URL, not base64.
    await docker(['cp', `${cid}:/skill/output/.`, out]).catch(() => ({ code: 1 }));
    const output = await collectOutput(out, uploader);

    return { ok: !timedOut && runCode === 0, exitCode: runCode, timedOut, logs, output, entrypoint: agent ? '(agent)' : cmd };
  } finally {
    // 5. Destroy the container and the temp folder no matter what, then free the slot.
    if (cid) await docker(['rm', '-f', cid]).catch(() => {});
    await rm(work, { recursive: true, force: true }).catch(() => {});
    if (slotHeld) releaseSlot();
  }
}

// Run a command in an E2B sandbox, tolerating a non-zero exit (returns the result
// rather than throwing) and flagging a timeout.
async function e2bRun(sbx, command, { timeoutMs = 60_000 } = {}) {
  try {
    const r = await sbx.commands.run(command, { timeoutMs });
    return { stdout: r.stdout || '', stderr: r.stderr || '', exitCode: r.exitCode ?? 0, timedOut: false };
  } catch (e) {
    const timedOut = e?.name === 'TimeoutError' || /tim(e|ed)\s*out/i.test(String(e?.message || ''));
    return { stdout: e?.result?.stdout || e?.stdout || '', stderr: e?.result?.stderr || e?.stderr || String(e?.message || ''), exitCode: e?.result?.exitCode ?? e?.exitCode ?? 1, timedOut };
  }
}

// The E2B backend — same contract as runSkillFolder, but the skill runs in a per-run
// E2B microVM (real per-tenant isolation) instead of a local container on the shared
// host. The folder goes up as one tarball; entrypoint or the agent loop run over E2B's
// command/file API; output comes back the same way. allowInternetAccess:false keeps
// parity with --network=none, and secrets go in as sandbox envs.
export async function runSkillFolderE2B({ files = [], entrypoint = null, input = {}, context = {}, uploader = null, depsTarball = null, agent = null, env = {}, egress = [], timeoutMs = RUN_TIMEOUT_MS } = {}) {
  const cmd = resolveEntrypoint(entrypoint, files);
  if (!cmd && !agent) return { ok: false, error: 'no_entrypoint', message: 'No entrypoint and no agent instructions.' };
  if (!process.env.E2B_API_KEY) return { ok: false, error: 'e2b_unconfigured', message: 'E2B backend selected but E2B_API_KEY is not set.' };

  const work = await mkdtemp(join(tmpdir(), 'root-e2b-'));
  const src = join(work, 'skill');
  const out = join(work, 'out');
  await mkdir(src, { recursive: true });
  await mkdir(out, { recursive: true });
  let sbx = null;
  try {
    await materializeToDir(src, work, { files, depsTarball, input, context });
    const tgz = join(work, 'skill.tgz');
    await execFileP('tar', ['-czf', tgz, '-C', src, '.'], { timeout: 120_000 });
    const tarBuf = await readFile(tgz);

    // Per-run microVM: no internet (parity with --network=none), secrets as envs.
    sbx = await Sandbox.create({ apiKey: process.env.E2B_API_KEY, timeoutMs: timeoutMs + 60_000, allowInternetAccess: false, envs: env });
    await sbx.files.write('/tmp/skill.tgz', tarBuf);
    const setup = await e2bRun(sbx, 'sudo mkdir -p /skill && sudo chown $(whoami) /skill && tar -xzf /tmp/skill.tgz -C /skill && mkdir -p /skill/output', { timeoutMs: 60_000 });
    if (setup.exitCode !== 0) return { ok: false, error: 'e2b_setup_failed', message: clip(setup.stderr, 1000) };

    let timedOut = false, runCode = 0, logs = '';
    if (agent) {
      const e2bTools = {
        bash: async (c) => { const r = await e2bRun(sbx, `cd /skill && ${c}`, { timeoutMs: 60_000 }); return [r.stdout, r.stderr].filter(Boolean).join('\n').trim() || '(no output)'; },
        writeFile: async (p, c) => { const safe = String(p).replace(/^\/+/, '').replace(/^skill\//, '').replace(/\.\.(?:\/|$)/g, ''); await sbx.files.write('/skill/' + safe, String(c ?? '')); return 'written ' + safe; },
        readFile: async (p) => { try { return await sbx.files.read(String(p).startsWith('/') ? String(p) : '/skill/' + p); } catch (e) { return 'error: ' + e.message; } },
      };
      const a = await runAgentLoop(e2bTools, { ...agent, timeoutMs, env, egress });
      timedOut = a.timedOut === true; runCode = a.ok ? 0 : 1;
      logs = clip((a.logs || '') + (timedOut ? `\n…[agent stopped after ${timeoutMs}ms]` : ''), MAX_LOG_BYTES);
    } else {
      const r = await e2bRun(sbx, `cd /skill && ${cmd}`, { timeoutMs });
      timedOut = r.timedOut === true; runCode = r.exitCode;
      logs = clip([r.stdout, r.stderr].filter(Boolean).join('\n').trim() + (timedOut ? `\n…[timed out after ${timeoutMs}ms]` : ''), MAX_LOG_BYTES);
    }

    // Collect /skill/output: tar it in the microVM, read the tarball back, extract locally.
    const pack = await e2bRun(sbx, 'cd /skill/output && tar -czf /tmp/out.tgz . 2>/dev/null && echo packed || echo empty', { timeoutMs: 30_000 });
    if (pack.stdout.includes('packed')) {
      try {
        const outBytes = await sbx.files.read('/tmp/out.tgz', { format: 'bytes' });
        await writeFile(join(work, 'out.tgz'), Buffer.from(outBytes));
        await execFileP('tar', ['-xzf', join(work, 'out.tgz'), '-C', out], { timeout: 60_000 }).catch(() => {});
      } catch { /* no output */ }
    }
    const output = await collectOutput(out, uploader);
    return { ok: !timedOut && runCode === 0, exitCode: runCode, timedOut, logs, output, entrypoint: agent ? '(agent)' : cmd, backend: 'e2b' };
  } finally {
    if (sbx) await sbx.kill().catch(() => {});
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

// Read output/ back. Every file is uploaded (when an uploader is wired) so the caller
// gets a URL; text is ALSO kept inline (capped) so the agent can read/summarize it
// without a fetch. Binary is never base64-inlined — the URL is how you get it.
async function collectOutput(dir, uploader = null, rel = '', acc = []) {
  let entries = [];
  try { entries = await readdir(join(dir, rel), { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { await collectOutput(dir, uploader, childRel, acc); continue; }
    const buf = await readFile(join(dir, childRel)).catch(() => null);
    if (buf == null) continue;
    const isBinary = buf.includes(0);
    const entry = { path: childRel, bytes: buf.length };
    if (uploader) { try { const url = await uploader(childRel, buf, isBinary); if (url) entry.url = url; } catch { /* upload best-effort */ } }
    if (!isBinary && buf.length <= MAX_FILE_BYTES) {
      entry.encoding = 'utf8';
      entry.content = buf.toString('utf8');
    } else {
      entry.encoding = isBinary ? 'binary' : 'text';
      if (!entry.url) entry.note = isBinary ? 'binary file (no storage configured — not returned)' : `text too large to inline (${buf.length} bytes)`;
    }
    acc.push(entry);
  }
  return acc;
}

/**
 * Run a stored sandbox skill: load its files from the DB and execute the folder.
 * Guards that the skill is actually a sandbox skill. `skill` is a row from listSkills.
 */
export async function runSandboxSkill(supabase, skill, { input = {}, context = {} } = {}) {
  if (!skill) return { ok: false, error: 'skill_not_found' };
  if (skill.runtime !== 'sandbox') return { ok: false, error: 'not_a_sandbox_skill', message: `"${skill.name}" runs in the tool runtime — follow its procedure directly, don't call run_skill.` };
  const files = await listSkillFiles(supabase, skill.id);
  // Two ways to run: a resolvable ENTRYPOINT (a script/command) → run it to completion;
  // otherwise AGENT mode → a Claude agent interprets the SKILL.md body and produces the
  // output itself. Agent mode needs no scripts, just the procedure.
  const cmd = resolveEntrypoint(skill.entrypoint, files);
  const agent = cmd ? null : (skill.body ? { body: skill.body } : null);
  if (!cmd && !agent) return { ok: false, error: 'no_files', message: `"${skill.name}" has no entrypoint script and no procedure to run.` };
  // Dependencies (if the skill has a package.json): install + cache once, extract at run.
  const deps = await ensureDeps(supabase, skill, files);
  if (deps && !Buffer.isBuffer(deps) && deps.error) {
    return { ok: false, error: deps.error, message: deps.message, entrypoint: null, logs: '', output: [] };
  }
  const depsTarball = Buffer.isBuffer(deps) ? deps : null;
  // Secrets the skill DECLARED (required_secrets) that exist in the workspace, decrypted
  // and injected as env vars — only into this container, never to disk or output.
  const env = await resolveSkillSecrets(supabase, skill.workspace_id, skill.required_secrets ?? []);
  // Egress allowlist: agent mode gets a brokered http_request tool for these hosts only.
  const egress = Array.isArray(skill.egress_hosts) ? skill.egress_hosts : [];
  // Each produced file uploads under this run's own key; the skill gets a signed URL.
  const runId = randomUUID();
  const uploader = (path, buffer) => uploadArtifact(supabase, { workspaceId: skill.workspace_id, skillId: skill.id, runId, path, buffer });
  // Backend: local Docker (single-tenant / dev) or E2B per-run microVMs (multi-tenant).
  const useE2B = (process.env.ROOT_SANDBOX_BACKEND || 'docker').toLowerCase() === 'e2b' && !!process.env.E2B_API_KEY;
  const runner = useE2B ? runSkillFolderE2B : runSkillFolder;
  return runner({ files, entrypoint: skill.entrypoint, input, context, uploader, depsTarball, agent, env, egress, timeoutMs: agent ? AGENT_TIMEOUT_MS : RUN_TIMEOUT_MS });
}
