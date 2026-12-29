// `root runner` (GET-1293): reads your new calls and email on your own Claude or ChatGPT plan, all
// the time. It is `root backfill`'s loop that never ends: it polls the server, answers each model
// call with the `claude` or `codex` CLI you are signed in to (no tools, the same sandbox as backfill:
// a call's prompt holds other people's words), and posts the answer back. The server decides what to
// read; this only answers. `root runner install` starts it at login, so it keeps going on its own.

import { spawn as spawnChild, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname, platform } from "node:os";
import { dirname, join } from "node:path";
import { commandFor, parseAnswer, troubleOf, resetAt, mcpConfigJson } from "./backfill.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

/** Calls answered at once (GET-1353). ROOT_RUNNER_WORKERS overrides; the server hands out at most 8 a poll. */
export const WORKERS = workersFrom(process.env.ROOT_RUNNER_WORKERS);
/** How long without work before the Mac may sleep again. */
export const AWAKE_IDLE_MS = 5 * 60_000;
/** A call whose wall clock ran this much past the machine's own clock spanned a sleep. */
export const SLEPT_MS = 60_000;

/** ROOT_RUNNER_WORKERS as a count: 1 to 8, else 6. Pure. */
export function workersFrom(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 8) : 6;
}

/**
 * Keeps a Mac from idle-sleeping while there is reading to do (GET-1353): a sleeping Mac answers no
 * calls, and a three-month read took hours of naps. `caffeinate -i -w <pid>` holds off idle sleep
 * only (closing the lid still sleeps) and lets go by itself when this process ends. `touch()` on
 * work, `tick()` every loop: after AWAKE_IDLE_MS with no work it lets go. Not a Mac: does nothing.
 */
export function keepAwake({ os = platform(), spawn = spawnChild, pid = process.pid, log = () => {}, now = Date.now, idleMs = AWAKE_IDLE_MS } = {}) {
  let child = null, lastWork = 0;
  const release = () => {
    if (!child) return;
    try { child.kill(); } catch { /* already gone */ }
    child = null;
    log("Reading is idle. This Mac may sleep again.");
  };
  return {
    touch() {
      lastWork = now();
      if (child || os !== "darwin") return;
      try {
        child = spawn("/usr/bin/caffeinate", ["-i", "-w", String(pid)], { stdio: "ignore" });
        child.on?.("error", () => { child = null; });
        child.unref?.();
        log("Keeping this Mac awake while your history is read.");
      } catch { child = null; }
    },
    tick() { if (child && now() - lastWork >= idleMs) release(); },
    release,
    get holding() { return !!child; },
  };
}

/** Is there reading to do: calls in hand, or a history read under way. Pure. */
export function hasWork(page) {
  return (page?.calls?.length ?? 0) > 0 || !!(page?.reading && !page.reading.live && !page.reading.finished);
}
/**
 * How long the server may hold a poll open waiting for a call (GET-1307). Idle, the runner checks in
 * about once a minute and still picks up a new call within seconds.
 */
export const WAIT_MS = 45_000;
/** A server that answers at once (one without long polls): ask again after this. */
export const BUSY_MS = 2000;
export const IDLE_MS = 20_000;
/** A history read the runner started that the server could not start yet: try again after this. */
export const BACKFILL_RETRY_MS = 30 * 60_000;
/** At the plan's limit: take nothing, keep the heartbeat. */
export const LIMITED_POLL_MS = 60_000;
/** A limit whose message gives no reset time is tried again after this. */
export const LIMIT_WAIT_MS = 30 * 60_000;
/** Signed out, or the model down: look again after this (GET-1303). */
export const RECHECK_MS = 5 * 60_000;
const RETRIES = 2;
const ERROR_BACKOFF_MS = 30_000;

// The service keeps its first names (label, unit file, log) on purpose: installs from before the
// rename to root (GET-1483) are found, replaced in place by `runner install`, and removed by
// `runner uninstall`. An old unit still runs `npx @useroothq/cli@latest runner`, which keeps working.
export const LABEL = "cloud.root.runner";

/**
 * The server a command talks to (GET-1896). A workspace keeps its own server next to its key, so
 * one machine can run a runner for Root Cloud and one for a self-host. Order: --url, ROOT_API_URL,
 * the workspace's saved server, the machine's sign-in (installs from before this), Root Cloud. Pure.
 */
export function serverFor(cfg = {}, { url = null, workspace = null, env = null } = {}, fallback = "https://api.useroothq.com") {
  const trim = (u) => (u ? String(u).replace(/\/+$/, "") : u);
  return trim(url || env || (workspace ? cfg.workspaceUrls?.[workspace] : null) || cfg.apiUrl || fallback);
}

/** The config with this workspace's server saved, leaving the machine's own sign-in alone. Pure. */
export function withWorkspaceServer(cfg = {}, workspace, url) {
  if (!workspace || !url) return cfg;
  return { ...cfg, workspaceUrls: { ...cfg.workspaceUrls, [workspace]: String(url).replace(/\/+$/, "") } };
}

/** A runner's service name: the first one for a machine-wide runner, its own one per workspace. Pure. */
export const serviceLabel = (workspace = null) => (workspace ? `${LABEL}.${workspace}` : LABEL);
export const PACKAGE = "@useroothq/cli";
export const RUN_COMMAND = `npx -y ${PACKAGE}@latest runner`;

/**
 * This machine's name for Root (GET-1308), the same every run. `os.hostname()` on a Mac follows
 * the network ("Mac.lan" on one, "Bennets-MacBook-Air.local" on another), which made one machine
 * two runners. The Mac's own name (System Settings → General → About) is the same every run, so it
 * is asked each time; elsewhere the hostname is stable. Nothing is saved: 0.18.1 saved a fallback.
 */
export function machineName({ saved = null, os = platform(), run = spawnSync, host = hostname } = {}) {
  if (saved) return saved;
  if (os === "darwin") {
    // By its full path: a launchd service's PATH has no /usr/sbin (GET-1308, 0.18.2).
    const r = run("/usr/sbin/scutil", ["--get", "ComputerName"], { encoding: "utf8" });
    const name = r.status === 0 ? String(r.stdout).trim() : "";
    if (name) return name;
  }
  return String(host()).replace(/\.(local|lan|home|localdomain)$/i, "");
}

/** What the status line says about the read in progress, or null. Pure. */
export function readingLine(reading) {
  if (!reading) return null;
  const what = reading.live ? "Reading what's new" : "Reading your history";
  if (reading.status === "paused_own_model") return `${what}: picking it back up.`;
  if (reading.finished) return `${what}: wrapping up.`;
  if (reading.total) return `${what}: ${reading.done ?? 0} of ${reading.total}.`;
  return `${what}.`;
}

/** What the log says when reading stops for a while, by why. Pure. */
export function pauseLine(agent, reason, until, now = Date.now()) {
  const name = agent === "codex" ? "Codex" : "Claude";
  const at = new Date(until).toLocaleString([], until - now > 20 * 3_600_000
    ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });
  if (reason === "signed_out") return `You're signed out of ${name}. Run \`${agent === "codex" ? "codex login" : "claude"}\` and sign in; reading carries on by itself. Nothing is lost meanwhile.`;
  if (reason === "outage") return `${name} isn't answering right now. Trying again at ${at}. Nothing is lost meanwhile.`;
  return `Your ${name} plan hit its limit. Reading carries on at ${at}, when it resets. Nothing is lost meanwhile.`;
}

/**
 * The loop. Injected: `api` ({ poll, answer }), `run` (one command → stdout), `sleep`, `log`.
 * `stop()` → true ends it (tests; the real one runs until the process is stopped).
 */
export async function runRunner({ api, agent, host = hostname(), version = null, auth = "plan", run, sleep, log, now = Date.now,
  workers = WORKERS, limitWaitMs = LIMIT_WAIT_MS, stop = () => false, awake = null, clock = () => performance.now(), onRemoved = null,
  key = null, mcpFiles = writeMcpConfig }) {
  let limitedUntil = 0, limitReason = null, answered = 0, lastLine = null, lastError = null, backfillAt = -Infinity, sleptNoted = false, offNoted = false;
  const answerOne = async (call, models, mcpInfo) => {
    // The model the call asks for (GET-1375: a workflow's win/loss runs on Sonnet), else the runner's own.
    const use = callModel(agent, call, models);
    // A call that looks things up gets Root's read-only tools, signed in with this runner's key.
    const files = call.tools === "revgraph_read" && mcpInfo?.url && key ? mcpFiles({ url: mcpInfo.url, key }) : null;
    const mcp = files ? { url: mcpInfo.url, key, tools: mcpInfo.tools, configPath: files.path } : null;
    try {
    for (let attempt = 0; ; attempt++) {
      // performance.now() stops while a Mac sleeps; the wall clock doesn't. A call that failed across
      // a sleep (the CLI timed out, the network dropped) isn't the call's fault (GET-1353).
      const wall0 = now(), mono0 = clock();
      try {
        const { text, usage } = parseAnswer(agent, await run(commandFor(agent, use, call, { mcp })));
        await api.answer(call.id, { answer: text, model: use.model, usage });
        answered++;
        if (limitReason) { log(limitReason === "signed_out" ? "Signed in again. Reading." : "Reading again."); limitReason = null; }
        return;
      } catch (err) {
        // The plan's limit, a sign-out or an outage (GET-1303): none of them is the call's fault, so
        // it is dropped, not failed (its lease runs out and it comes back), and nothing more is taken
        // until it passes. The heartbeat keeps going, so the app shows why.
        if ((now() - wall0) - (clock() - mono0) > SLEPT_MS) {
          // Dropped, not failed: its lease runs out and it comes back, the meeting stays unread.
          if (!sleptNoted) log("This machine slept during a call. It's read again; nothing is lost.");
          sleptNoted = true;
          return;
        }
        const reason = troubleOf(err.message);
        if (reason) {
          const until = reason === "limit" ? (resetAt(err.message, now()) ?? now() + limitWaitMs) : now() + RECHECK_MS;
          if (now() >= limitedUntil || reason !== limitReason) log(pauseLine(agent, reason, until, now()));
          limitedUntil = Math.max(limitedUntil, until);
          limitReason = reason;
          return;
        }
        if (attempt >= RETRIES) { await api.answer(call.id, { error: err.message }).catch(() => {}); return; }
      }
    }
    } finally { files?.remove(); }
  };
  while (!stop()) {
    let page;
    const asked = now();
    try {
      page = await api.poll({ agent, host, version, auth, answered, limit: workers, wait_ms: WAIT_MS,
        limited_until: limitedUntil > now() ? new Date(limitedUntil).toISOString() : null,
        limit_reason: limitedUntil > now() ? limitReason : null });
      if (lastError) { log("Back online."); lastError = null; }
    } catch (err) {
      if (err.message !== lastError) log(`Waiting on Root: ${err.message}. Trying again every ${ERROR_BACKOFF_MS / 1000} seconds.`);
      lastError = err.message;
      await sleep(ERROR_BACKOFF_MS);
      continue;
    }
    // Removed in the app (GET-1356): this machine stops for good, and won't start at login.
    if (page.uninstall) {
      log("Removed in Root. This machine stops reading and won't start at login again.");
      awake?.release();
      if (onRemoved) await onRemoved();
      return { answered, removed: true };
    }
    // Reading turned off in the app (GET-1356): nothing is read on this plan until it's back on.
    if (page.reading_off) {
      if (!offNoted) log("Reading is off in Root. Nothing is read on your plan until you turn it back on.");
      offNoted = true;
      awake?.release();
      if (now() - asked < 5000) await sleep(IDLE_MS);
      continue;
    }
    if (offNoted) { log("Reading is on again."); offNoted = false; }
    // One command sets everything up (GET-1307): with no history read yet, the runner starts that
    // read itself, on this plan, and answers its calls like any other.
    if (page.needs_backfill && api.startBackfill && now() - backfillAt >= BACKFILL_RETRY_MS) {
      backfillAt = now();
      // How far back is the workspace's plan (GET-1796), sent as backfill_days. An older server that
      // sends none: no days, and the server uses the plan's window.
      const days = Number(page.backfill_days) > 0 ? Number(page.backfill_days) : null;
      try {
        await api.startBackfill({ ...(days ? { days } : {}), confirm: "yes" });
        log(`Reading ${days ? `your last ${days} days` : "your history"} of calls and email on your plan. This can take a while; everything new is read after.`);
      } catch (err) {
        log(`Your history read can't start yet (${err.message}). Trying again in ${BACKFILL_RETRY_MS / 60000} minutes.`);
      }
    }
    if (awake) { if (hasWork(page)) awake.touch(); else awake.tick(); }
    const line = readingLine(page.reading);
    if (line && line !== lastLine) { log(line); }
    lastLine = line;
    const calls = page.calls ?? [];
    if (!calls.length) {
      if (limitedUntil > now()) { await sleep(LIMITED_POLL_MS); continue; }
      // The server held the poll open: ask again at once. One that answered at once: wait a little.
      if (now() - asked < 5000) await sleep(page.reading ? BUSY_MS : IDLE_MS);
      continue;
    }
    await Promise.all(calls.map((c) => answerOne(c, page.models, page.mcp)));
    sleptNoted = false;
  }
  awake?.release();
  return { answered };
}

/** The model and effort for this call: what it asks for (GET-1375), else the runner's own. Pure. */
export function callModel(agent, call, models) {
  const asked = call?.models?.[agent];
  return asked?.model ? { model: asked.model, effort: asked.effort ?? models?.[agent]?.effort ?? "low" } : models[agent];
}

/**
 * The MCP config for one lookup call, in a folder only this user can read (it holds the key), and
 * how to remove it after. -> { path, remove }
 */
export function writeMcpConfig({ url, key }) {
  const dir = mkdtempSync(join(tmpdir(), "root-mcp-"));
  const path = join(dir, "mcp.json");
  writeFileSync(path, mcpConfigJson({ url, key }), { mode: 0o600 });
  return { path, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

// ── Start at login ───────────────────────────────────────────────────────────────────────────

/** The absolute path of a command, or null. */
export function which(cmd, run = spawnSync) {
  const r = run("/bin/sh", ["-c", `command -v ${cmd}`], { encoding: "utf8" });
  const p = r.status === 0 ? String(r.stdout).trim().split("\n")[0] : "";
  return p.startsWith("/") ? p : null;
}

/** PATH for the service: where node, npx and the agent CLIs live, then the usual places. Pure. */
export function servicePath(binaries) {
  const dirs = [...new Set(binaries.filter(Boolean).map((b) => dirname(b)))];
  for (const d of ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]) if (!dirs.includes(d)) dirs.push(d);
  return dirs.join(":");
}

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** What the service runs. The server is named, so the runner never depends on the machine's sign-in. Pure. */
function runnerArgs({ npx, agent, workspace = null, apiKey = false, url = null }) {
  return [npx, "-y", `${PACKAGE}@latest`, "runner", "--agent", agent,
    ...(workspace ? ["--workspace", workspace] : []), ...(apiKey ? ["--api-key"] : []), ...(url ? ["--url", url] : [])];
}

/** The launchd agent for macOS. Pure. */
export function launchdPlist({ npx, agent, workspace = null, apiKey = false, url = null, path, log }) {
  const args = runnerArgs({ npx, agent, workspace, apiKey, url });
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${serviceLabel(workspace)}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(path)}</string>
    <key>ROOT_RUNNER_SERVICE</key><string>1</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

/** The systemd user unit for Linux. Pure. */
export function systemdUnit({ npx, agent, workspace = null, apiKey = false, url = null, path }) {
  const args = runnerArgs({ npx, agent, workspace, apiKey, url });
  return `[Unit]
Description=Root runner: reads on your own ${agent === "codex" ? "ChatGPT" : "Claude"} plan
After=network-online.target

[Service]
ExecStart=${args.join(" ")}
Environment=PATH=${path}
Environment=ROOT_RUNNER_SERVICE=1
Restart=always
RestartSec=30

[Install]
WantedBy=default.target
`;
}

/** Where the service files live on this machine. Pure. */
export function servicePaths(os = platform(), home = homedir(), workspace = null) {
  const label = serviceLabel(workspace);
  const unit = workspace ? `root-runner-${workspace}.service` : "root-runner.service";
  if (os === "darwin") return { kind: "launchd", label, unit, file: join(home, "Library", "LaunchAgents", `${label}.plist`), log: join(home, "Library", "Logs", workspace ? `root-runner-${workspace}.log` : "root-runner.log") };
  if (os === "linux") return { kind: "systemd", label, unit, file: join(home, ".config", "systemd", "user", unit), log: null };
  return null;
}

/** Every runner service on this machine: the machine-wide one and one per workspace. */
export function installedServices({ os = platform(), home = homedir(), list = readdirSync } = {}) {
  const base = servicePaths(os, home);
  if (!base) return [];
  let names = [];
  try { names = list(dirname(base.file)); } catch { return []; }
  const out = [];
  for (const n of names) {
    const m = base.kind === "launchd" ? n.match(/^cloud\.root\.runner(?:\.(.+))?\.plist$/) : n.match(/^root-runner(?:-(.+))?\.service$/);
    if (m) out.push({ workspace: m[1] ?? null, ...servicePaths(os, home, m[1] ?? null) });
  }
  return out;
}

/** Install and start the runner as a service. Returns { kind, file, log } or throws with what to do. */
export function installService({ agent, workspace = null, apiKey = false, url = null, run = spawnSync, os = platform(), home = homedir() } = {}) {
  const where = servicePaths(os, home, workspace);
  if (!where) throw new Error(`Starting at login isn't supported on ${os} yet. Run \`${RUN_COMMAND}\` in a terminal you keep open instead.`);
  const npx = which("npx", run);
  if (!npx) throw new Error("Couldn't find npx. Install Node.js 20 or later, then run this again.");
  const path = servicePath([npx, which("node", run), which(agent, run)]);
  mkdirSync(dirname(where.file), { recursive: true });
  // A machine-wide runner from before GET-1896 that reads this same workspace is replaced, so it
  // isn't read twice. One for another workspace (or another server) keeps running.
  if (workspace) {
    const old = servicePaths(os, home);
    if (existsSync(old.file) && readsWorkspace(readFileSync(old.file, "utf8"), workspace)) stopService(old, run);
  }
  if (where.kind === "launchd") {
    mkdirSync(dirname(where.log), { recursive: true });
    writeFileSync(where.file, launchdPlist({ npx, agent, workspace, apiKey, url, path, log: where.log }));
    run("launchctl", ["unload", where.file], { stdio: "ignore" });
    const r = run("launchctl", ["load", "-w", where.file], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`launchctl couldn't start it: ${(r.stderr || "").trim()}`);
  } else {
    writeFileSync(where.file, systemdUnit({ npx, agent, workspace, apiKey, url, path }));
    run("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
    const r = run("systemctl", ["--user", "enable", "--now", where.unit], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`systemd couldn't start it: ${(r.stderr || "").trim()}`);
    // Keeps it running after logout, where the machine allows it. Best effort.
    run("loginctl", ["enable-linger"], { stdio: "ignore" });
  }
  return where;
}

/** Does this service file run a runner for that workspace? Pure. */
export function readsWorkspace(text, workspace) {
  return new RegExp(`--workspace(</string>\\s*<string>|\\s+)${workspace.replace(/[^\w-]/g, "")}\\b`).test(text);
}

function stopService(where, run) {
  if (where.kind === "launchd") run("launchctl", ["unload", "-w", where.file], { stdio: "ignore" });
  else run("systemctl", ["--user", "disable", "--now", where.unit], { stdio: "ignore" });
  rmSync(where.file, { force: true });
}

/**
 * Stop and remove runner services. With a workspace, that workspace's (and a machine-wide one that
 * reads it); without, every runner on this machine. True when there was one.
 */
export function uninstallService({ workspace = null, run = spawnSync, os = platform(), home = homedir(), list = readdirSync } = {}) {
  const all = installedServices({ os, home, list });
  const mine = workspace
    ? all.filter((w) => w.workspace === workspace || (!w.workspace && readsWorkspace(readFileSync(w.file, "utf8"), workspace)))
    : all;
  for (const w of mine) stopService(w, run);
  return mine.length > 0;
}

/**
 * Removed in the app (GET-1356), from inside the running service: the start-at-login file goes first,
 * then the service manager stops this process (so last). Returns whether a service was there.
 */
export function removeSelf({ workspace = null, run = spawnSync, os = platform(), home = homedir() } = {}) {
  const where = servicePaths(os, home, workspace);
  if (!where || !existsSync(where.file)) return false;
  if (where.kind === "launchd") {
    rmSync(where.file, { force: true });
    run("launchctl", ["remove", where.label], { stdio: "ignore" });
  } else {
    run("systemctl", ["--user", "disable", where.unit], { stdio: "ignore" });
    rmSync(where.file, { force: true });
    run("systemctl", ["--user", "stop", where.unit], { stdio: "ignore" });
  }
  return true;
}

/** Whether the service is installed, and running as far as the OS says. */
export function serviceStatus({ workspace = null, run = spawnSync, os = platform(), home = homedir() } = {}) {
  const where = servicePaths(os, home, workspace);
  if (!where || !existsSync(where.file)) return { installed: false, running: false, ...(where ?? {}) };
  const r = where.kind === "launchd"
    ? run("launchctl", ["list", where.label], { encoding: "utf8" })
    : run("systemctl", ["--user", "is-active", where.unit], { encoding: "utf8" });
  return { installed: true, running: r.status === 0, ...where };
}

/**
 * A subcommand's options plus its parent's. `runner` and `runner install` both take --agent,
 * --workspace, --api-key and --url, and commander gives a flag to the parent when both define it,
 * so `runner install --agent codex --workspace X` reached install with neither (GET-1345).
 */
export function withParentOpts(cmd, opts = cmd.opts()) {
  const parent = cmd.parent?.opts?.() ?? {};
  const own = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined));
  return { ...parent, ...own };
}
