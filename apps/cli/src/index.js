#!/usr/bin/env node

// Root CLI — the setup + auth utility. NOT a data surface.
//
// It signs you in (browser device flow → key in ~/.root/config.json) and installs the
// Root plugin into your agent (`init`). All data work happens in the agent through
// the 7 MCP primitives — the CLI never duplicates them. `root selfhost` sets up your own
// server (GET-1483). Published as `@useroothq/cli`, with the `root` command.

import { program, Command } from "commander";
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync, readdirSync, chmodSync } from "fs";
import { homedir, hostname } from "os";
import { join, resolve, dirname, relative, sep } from "path";
import { createInterface } from "readline";
import { spawn, spawnSync } from "child_process";
import { certHint } from "./certHint.js";

// An untrusted certificate (a local self-host behind Caddy's own CA) surfaces as a rejected
// fetch somewhere in an async action. Print the one-line fix instead of a stack trace; anything
// else still fails the way it always did.
process.on("unhandledRejection", (err) => {
  const hint = certHint(err);
  if (hint) { console.error(hint); process.exit(1); }
  throw err;
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Recede, don't decorate. Secondary text in a terminal should be readable and
// quiet — and it must degrade to plain text when the output is piped, because a
// CI log full of escape codes is worse than no colour at all.
const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const dim = (t) => (COLOR ? `\x1b[2m${t}\x1b[0m` : t);
const bold = (t) => (COLOR ? `\x1b[1m${t}\x1b[0m` : t);
const green = (t) => (COLOR ? `\x1b[32m${t}\x1b[0m` : t);

// Fetch the acting identity for a key — the same whoami the agent gets — so sign-in can
// confirm WHO you are, not just that a key was written. Best-effort; never throws.
async function fetchWhoami(apiUrl, key) {
  try {
    const r = await fetch(`${apiUrl}/v2/workspace/whoami`, { headers: { Authorization: `Bearer ${key}` } });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}
// "Theo Bramwell · Fernpoint · admin · AE"
function identityLine(who) {
  const y = who?.you || {};
  return [
    y.name || (y.user_id ? "member" : "shared workspace key"),
    who?.workspace?.name,
    y.scope,
    (Array.isArray(y.roles) && y.roles.length) ? y.roles.join(", ") : null,
  ].filter(Boolean).join(dim(" · "));
}
// The one thing left after signing in: install the plugin in the agent.
function printNextSteps() {
  console.log(`  ${dim("Next — install the plugin in Claude Code:")}`);
  console.log(`    /plugin marketplace add useroothq/root-plugin`);
  console.log(`    /plugin install root@root\n`);
}

// Best-effort open the user's browser; if it fails they have the printed URL.
//
// Windows is the sharp edge here: `start` is a cmd.exe builtin, NOT an executable,
// so `spawn("start", ...)` fails with ENOENT — and that failure arrives as an async
// 'error' EVENT, not a throw, so a try/catch never sees it. An unhandled 'error' on
// a child process is an uncaught exception that kills the whole CLI before the
// device-auth wait. So: go through cmd.exe, and always attach an 'error' handler.
function openBrowser(url) {
  let cmd, args, opts = { stdio: "ignore", detached: true };
  if (process.platform === "darwin") {
    cmd = "open"; args = [url];
  } else if (process.platform === "win32") {
    // cmd.exe /c start "" "<url>". `start` reads a lone quoted arg as the window
    // TITLE, so it needs an explicit empty title before the URL — otherwise it just
    // opens a shell titled with the URL and never launches the browser.
    // CRITICAL: the title must be a LITERAL `""` string, not JS's zero-length "".
    // With windowsVerbatimArguments the args are joined by spaces as-is, so a
    // zero-length string collapses to nothing and the title is lost (the URL then
    // becomes the title). Verbatim also keeps our quotes, so an & in the auth URL's
    // query string stays inside them and isn't parsed by cmd as a command separator.
    cmd = process.env.ComSpec || "cmd.exe";
    args = ["/c", "start", '""', `"${url}"`];
    opts.windowsVerbatimArguments = true;
  } else {
    cmd = "xdg-open"; args = [url];
  }
  try {
    const child = spawn(cmd, args, opts);
    child.on("error", () => { /* printed URL is the fallback — never crash on this */ });
    child.unref();
  } catch { /* printed URL is the fallback */ }
}

const CONFIG_PATH = join(homedir(), ".root", "config.json");

// Root Cloud's API. Self-host: --url or ROOT_API_URL.
const DEFAULT_API_URL = "https://api.useroothq.com";
// Canonical Root environment settings.
const envApiKey = () => process.env.ROOT_API_KEY;
const envApiUrl = () => process.env.ROOT_API_URL;

function readConfig() {
  if (!existsSync(CONFIG_PATH)) return {};
  return JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
}

function writeConfig(cfg) {
  const dir = join(homedir(), ".root");
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  // Only you can read it: it holds your Root key, and a runner's model API key (GET-1310).
  writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try { chmodSync(CONFIG_PATH, 0o600); } catch { /* best effort on filesystems without modes */ }
}

/** A key is there to use: from the environment, or saved by a sign-in. */
const hasKey = () => !!(envApiKey() || readConfig().apiKey);

function apiClient(key) {
  const cfg = readConfig();
  const apiKey = key || envApiKey() || cfg.apiKey;
  const apiUrl = envApiUrl() || cfg.apiUrl || DEFAULT_API_URL;

  if (!apiKey) {
    console.error("No API key found. Run: npx @useroothq/cli login");
    process.exit(1);
  }

  // soft: a failure throws instead of ending the process, for a step that may fail on its own.
  async function request(method, path, { body, query, soft = false } = {}) {
    const url = new URL(path, apiUrl);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
    }
    let res;
    try {
      res = await fetch(url.toString(), {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (soft) throw e;
      console.error(certHint(e) || `Couldn't reach ${apiUrl}: ${e.message}`);
      process.exit(1);
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      if (soft) throw new Error(err.message || err.error || `HTTP ${res.status}`);
      console.error(`Error: ${err.message || err.error}`);
      process.exit(1);
    }
    if (res.status === 204) return {};
    return res.json();
  }

  return {
    get: (path, query) => request("GET", path, { query }),
    post: (path, body) => request("POST", path, { body }),
    softPost: (path, body) => request("POST", path, { body, soft: true }),
    softDelete: (path, body) => request("DELETE", path, { body, soft: true }),
  };
}


// ---------------------------------------------------------------------------
// root auth
// ---------------------------------------------------------------------------
program
  .command("auth")
  .description("Manage authentication")
  .addCommand(
    new Command("login")
      .description("Save your API key")
      .requiredOption("--key <key>", "Your Root API key")
      .option("--url <url>", "API base URL (default: https://api.useroothq.com)")
      .action(({ key, url }) => {
        const cfg = readConfig();
        cfg.apiKey = key;
        if (url) cfg.apiUrl = url;
        writeConfig(cfg);
        console.log("✓ Saved. Check it with `npx @useroothq/cli auth status`.");
      })
  )
  .addCommand(
    new Command("status")
      .description("Show current auth status")
      .action(() => {
        const cfg = readConfig();
        const key = envApiKey() || cfg.apiKey;
        const url = envApiUrl() || cfg.apiUrl || DEFAULT_API_URL;
        if (key) {
          console.log(`Logged in\nAPI URL: ${url}\nKey: ${key.slice(0, 8)}...`);
        } else {
          console.log("Not logged in. Run: npx @useroothq/cli login");
        }
      })
  )
  .addCommand(
    new Command("logout")
      .description("Sign out: remove the saved API key")
      .action(() => {
        const cfg = readConfig();
        if (!cfg.apiKey && !cfg.workspaceKeys) { console.log("Not signed in."); return; }
        delete cfg.apiKey;
        delete cfg.workspaceKeys;
        writeConfig(cfg);
        console.log("✓ Signed out — removed the saved API key from ~/.root/config.json");
      })
  );

// ---------------------------------------------------------------------------
// root connect <provider> — connect Gmail / Google Calendar via Composio
// ---------------------------------------------------------------------------
// You're already signed in (the saved key identifies you), so there's no device-code
// dance — we start a Composio consent, open it in your browser, and poll until the
// account goes ACTIVE. Composio holds the OAuth token; Root never sees it.
const CONNECT_ALIASES = {
  gmail: "gmail_oauth",
  gmail_oauth: "gmail_oauth",
  calendar: "google_calendar",
  gcal: "google_calendar",
  "google-calendar": "google_calendar",
  google_calendar: "google_calendar",
};
program
  .command("connect <provider>")
  .description("Connect a source: gmail | calendar (via Composio)")
  .action(async (provider) => {
    const name = CONNECT_ALIASES[String(provider).toLowerCase()];
    if (!name) {
      console.error(`Unknown source "${provider}". Try: root connect gmail  |  root connect calendar`);
      process.exit(1);
    }
    const api = apiClient();
    const start = await api.post("/api/connect/composio/start", { provider: name });
    if (!start?.redirect_url) {
      console.error("Couldn't start the connection. Ask an admin to set up the Integration Engine (Composio) in Settings first.");
      process.exit(1);
    }
    console.log(`\nOpening your browser to authorize ${name === "gmail_oauth" ? "Gmail" : "Google Calendar"}…`);
    console.log(dim(start.redirect_url) + "\n");
    openBrowser(start.redirect_url);

    process.stdout.write("Waiting for you to finish in the browser");
    for (let i = 0; i < 150; i++) {   // ~5 min at 2s
      await sleep(2000);
      process.stdout.write(".");
      const s = await api.get("/api/connect/composio/status", { provider: name, connection_request_id: start.connection_request_id });
      if (s?.status === "connected") { console.log("\n✓ Connected. Your history is backfilling now and new events will flow in automatically."); return; }
      if (s?.status === "failed") { console.log("\n✗ Google didn't approve the connection. Run the command again to retry."); process.exit(1); }
    }
    console.log("\nStill pending. If you finished in the browser, run the command again — it will pick up the active connection.");
  });

// freshly minted API key is saved to ~/.root/config.json. No copy-paste. Shared
// by `root login` and `root init`.
// ---------------------------------------------------------------------------
async function browserLogin(url, opts = {}) {
  const apiUrl = url || envApiUrl() || readConfig().apiUrl || DEFAULT_API_URL;
  // Default = plain browser sign-in. With { startPath, startBody } it redeems a team
  // join token instead (root join): same device flow, different start endpoint.
  const startPath = opts.startPath || "/api/cli/auth/start";
  const startBody = opts.startBody ? JSON.stringify(opts.startBody) : "{}";

  let start;
  try {
    const r = await fetch(`${apiUrl}${startPath}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: startBody,
    });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error ? j.error.replace(/_/g, " ") : `server returned ${r.status}`);
    }
    start = await r.json();
  } catch (e) {
    console.error(certHint(e) || `Couldn't start: ${e.message}`);
    process.exit(1);
  }

  console.log(`\nOpening your browser to sign in. If it doesn't open, visit:\n  ${start.verification_uri_complete}\n`);
  openBrowser(start.verification_uri_complete);

  const interval = (start.interval || 4) * 1000;
  const deadline = Date.now() + (start.expires_in || 600) * 1000;
  process.stdout.write("Waiting for you to approve in the browser");

  while (Date.now() < deadline) {
    await sleep(interval);
    process.stdout.write(".");
    let j = {};
    try {
      const r = await fetch(`${apiUrl}/api/cli/auth/poll`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_code: start.device_code }),
      });
      j = await r.json().catch(() => ({}));
    } catch { continue; }

    if (j.status === "approved" && j.api_key) {
      // `save: false` is one command's key: the sign-in on this machine stays what it was.
      if (opts.save !== false) {
        const cfg = readConfig();
        cfg.apiKey = j.api_key;
        cfg.apiUrl = apiUrl;
        writeConfig(cfg);
      }
      const who = await fetchWhoami(apiUrl, j.api_key);
      console.log(`\n\n  ${green("✓")} ${bold("Signed in")}${who ? ` as ${identityLine(who)}` : ""}`);
      if (opts.save !== false) console.log(`  ${dim("Key saved to ~/.root/config.json")}`);
      console.log("");
      return j.api_key;
    }
    if (j.status === "denied")  { console.log("\nAuthorization was denied."); process.exit(1); }
    if (j.status === "expired") { console.log("\nThis sign-in expired. Run it again."); process.exit(1); }
  }
  console.log("\nTimed out waiting for approval. Run it again.");
  process.exit(1);
}

program
  .command("login")
  .description("Sign in with your browser and save an API key (no copy-paste)")
  .option("--url <url>", "API base URL (default: https://api.useroothq.com)")
  .action(async ({ url }) => {
    await browserLogin(url);
    printNextSteps();
  });

program
  .command("join <token>")
  .description("Join a team with an invite/join token and set up your own scoped workspace")
  .option("--url <url>", "API base URL (default: https://api.useroothq.com)")
  .action(async (token, { url }) => {
    await browserLogin(url, { startPath: "/api/cli/auth/join/start", startBody: { token } });
    console.log(`  ${dim("You're in — your agent now has its own member-scoped workspace.")}\n`);
    printNextSteps();
  });

// ---------------------------------------------------------------------------
// Connect Root to whatever agent is on this machine — host-aware.
//
// The MCP server (7 primitives) is the universal capability: any MCP host runs `npx @useroothq/mcp`.
// But the SKILLS + routing are the product surface, and those are delivered per host:
//   • Claude Code  → the Root PLUGIN (skills + routing hooks + the trimmed MCP, one install).
//   • Any other host (Cursor, Codex, Claude Desktop, …) → the trimmed MCP via a `.mcp.json`;
//     each host's skills pack ships as we light it up.
// So `init` installs the plugin on Claude Code, and writes the MCP config everywhere else — one
// signup, the right shell per host, the same 7-primitive surface (ROOT_SURFACE=plugin) throughout.
//
// The MCP resolves its key from ~/.root/config.json on every call, so we never bake the
// key into any of these configs — sign-in already wrote it there.
// ---------------------------------------------------------------------------

const MCP_CMD = "npx";
const MCP_ARGS = ["-y", "@useroothq/mcp"];

/** Is the `claude` CLI on PATH? Then registration is one command and needs no file. */
function hasClaudeCli() {
  try {
    const r = spawnSync("claude", ["--version"], { stdio: "ignore" });
    return r.status === 0;
  } catch { return false; }
}

/** Merge a `root` server into a JSON MCP config file (Claude Code / Cursor shape). */
function writeJsonMcp(path, apiUrl) {
  let cfg = {};
  if (existsSync(path)) {
    try { cfg = JSON.parse(readFileSync(path, "utf8")); } catch { cfg = {}; }
  }
  cfg.mcpServers = cfg.mcpServers || {};
  // Named "root" since the rename (GET-1483); an "root" entry from before would be a duplicate.
  delete cfg.mcpServers.root;
  cfg.mcpServers.root = {
    command: MCP_CMD,
    args: MCP_ARGS,
    // ROOT_SURFACE=plugin trims to the 7 revenue primitives (never the full internal toolset).
    // The API URL is always pinned: the MCP package's own default is an older address.
    // The key is read from ~/.root/config.json, never written here.
    env: {
      ROOT_SURFACE: "plugin",
      ROOT_API_URL: apiUrl || DEFAULT_API_URL,
    },
  };
  const dir = dirname(path);
  if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(path, JSON.stringify(cfg, null, 2) + "\n");
}

/**
 * Register the MCP server with the agent on this machine. Returns a short line describing
 * what happened, for the caller to print.
 *
 * Order of preference:
 *   1. `claude mcp add` if the Claude CLI is here — one command, no file to manage.
 *   2. Write ./.mcp.json in the current project (Claude Code and most clients read it).
 * We never fail the flow on this — a printed fallback is better than an abort.
 */
const PLUGIN_MARKETPLACE = "useroothq/root-plugin";
const PLUGIN_ID = "root@root";

// Claude Code → install the Root PLUGIN (skills + routing hooks + the trimmed MCP, in one).
// We try the plugin CLI; if this Claude build has no `plugin` subcommand it returns null and the
// caller prints the two slash-commands instead. We deliberately do NOT fall back to a bare
// `claude mcp add` — a standalone MCP server would duplicate the plugin's and drop the skills.
function installClaudePlugin() {
  const add = spawnSync("claude", ["plugin", "marketplace", "add", PLUGIN_MARKETPLACE], { stdio: "ignore" });
  if (add.status !== 0 && add.status !== null) { /* non-zero: try install anyway, marketplace may already be added */ }
  const inst = spawnSync("claude", ["plugin", "install", PLUGIN_ID], { stdio: "ignore" });
  return inst.status === 0;
}

// Any other MCP host (Cursor, Codex, Claude Desktop, …) → the trimmed MCP server via a .mcp.json
// any MCP host reads. Skills for those hosts arrive as their own packs (roadmap).
function registerMcpServer(apiUrl) {
  const path = join(process.cwd(), ".mcp.json");
  writeJsonMcp(path, apiUrl);
  return `Wrote ${path} — your agent will pick up Root (7 primitives) from it.`;
}

// Install the ICP auto-sync hook into the project's Claude Code config. Once in place,
// editing a Root context file (context/**/icp.md, etc.) reminds the agent to call
// sync_icp that turn — because an edited ICP file is INERT until synced into the graph.
// Copies our packaged hook script into .claude/hooks/ and merges the PostToolUse entry
// into .claude/settings.json WITHOUT clobbering any existing hooks or settings.
// Returns true if it was already installed. Uses the exec (args) form so there's no
// shell/quoting difference between Windows PowerShell and macOS/Linux bash.
function installIcpSyncHook() {
  const claudeDir = join(process.cwd(), ".claude");
  const hooksDir = join(claudeDir, "hooks");
  const scriptPath = join(hooksDir, "icp-sync-reminder.mjs");
  const settingsPath = join(claudeDir, "settings.json");

  const src = readFileSync(new URL("./hooks/icp-sync-reminder.mjs", import.meta.url), "utf8");
  mkdirSync(hooksDir, { recursive: true });
  writeFileSync(scriptPath, src);

  let settings = {};
  if (existsSync(settingsPath)) {
    try { settings = JSON.parse(readFileSync(settingsPath, "utf8")) || {}; } catch { settings = {}; }
  }
  settings.hooks = settings.hooks || {};
  const post = settings.hooks.PostToolUse = settings.hooks.PostToolUse || [];
  const already = post.some((e) => (e.hooks || []).some((h) =>
    (Array.isArray(h.args) && h.args.some((a) => String(a).includes("icp-sync-reminder"))) ||
    String(h.command || "").includes("icp-sync-reminder")));
  if (!already) {
    post.push({
      matcher: "Write|Edit|MultiEdit",
      hooks: [{ type: "command", command: "node", args: [scriptPath], timeout: 10 }],
    });
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");
  }
  return already;
}

// root init — the one-line "get started": sign in, register the MCP, hand off to the agent.
// This is the command the install script and the marketing site point to.
program
  .command("init")
  .description("Get started: sign in and connect Root to your agent")
  .option("--url <url>", "API base URL (default: https://api.useroothq.com)")
  .option("--no-register", "Skip registering the MCP server (just sign in)")
  .action(async ({ url, register }) => {
    await browserLogin(url);

    const apiUrl = url || readConfig().apiUrl || DEFAULT_API_URL;
    if (register !== false) {
      // Claude Code → the plugin (skills + hooks + trimmed MCP). Any other host → the MCP config.
      if (hasClaudeCli()) {
        let installed = false;
        try { installed = installClaudePlugin(); } catch { /* fall through to instructions */ }
        if (installed) {
          console.log("\n✓ Installed the Root plugin into Claude Code — skills, routing, and the 8 primitives.");
          console.log("  Open Claude Code and Root starts onboarding automatically.");
          console.log(dim("  (Already have it open? Start a new session so the skills load.)"));
        } else {
          console.log("\nDetected Claude Code. Install the Root plugin (skills + hooks + tools):");
          console.log("  /plugin marketplace add useroothq/root-plugin");
          console.log("  /plugin install root@root");
          console.log(dim("  Then open Claude Code — Root starts onboarding on its own."));
        }
      } else {
        try {
          console.log(`\n${registerMcpServer(apiUrl)}`);
        } catch {
          console.log("\nCouldn't write .mcp.json automatically. Add Root to your host's MCP config:");
          console.log(`  command: ${MCP_CMD}  args: ${MCP_ARGS.join(" ")}  env: ROOT_SURFACE=plugin`);
        }
      }

      // Auto-sync the ICP: a Claude Code hook so editing your ICP file reminds the
      // agent to sync it into Root (the file is inert until synced). Best-effort —
      // a convenience, never a reason to fail setup.
      try {
        const already = installIcpSyncHook();
        if (!already) console.log("Installed the ICP auto-sync hook — edits to your ICP file now sync to Root automatically.");
      } catch { /* non-fatal */ }
    }

    console.log("\n✅ Signed in. Open Claude Code — Root will walk you through onboarding on its own.");
  });

// root pull — write the Vault into ./context/*.md and hand authorship to the repo.
//
// The bridge for the Google road. A user who set up in the browser has a Vault whose author
// is Root (source 'root', no file). The day they open a repo and connect an agent, that
// arrangement is backwards: they now live in files, and the Vault should mirror the files,
// not the other way round. `pull` flips it — it writes each context doc to disk and re-syncs
// it WITH its path, which sets source='claude_code'. From then on their repo is the author,
// exactly as if they'd started on the agent road.
//
// It only touches slots that exist, and by default won't clobber a file that's already there
// (the repo, once it's the author, wins) unless you pass --force.
const PULL_KINDS = { icp: "icp.md" };

program
  .command("pull")
  .description("Write your Root context docs into ./context and let your repo own them")
  .option("--dir <path>", "Where to write the context/ folder (default: cwd)", process.cwd())
  .option("--force", "Overwrite files that already exist", false)
  .action(async ({ dir, force }) => {
    const api = apiClient();
    const { foundations } = await api.get("/v2/foundations");
    const docs = (foundations || []).filter((p) => PULL_KINDS[p.kind] && (p.body_md || "").trim());
    if (!docs.length) {
      console.log("Nothing to pull — your Vault has no context docs yet. Set one up in the app first.");
      return;
    }

    const ctxDir = join(resolve(dir), "context");
    if (!existsSync(ctxDir)) mkdirSync(ctxDir, { recursive: true });

    let written = 0, skipped = 0, synced = 0;
    for (const p of docs) {
      const rel = join("context", PULL_KINDS[p.kind]);
      const abs = join(resolve(dir), rel);
      if (existsSync(abs) && !force) {
        console.log(dim(`  skip  ${rel} (exists — pass --force to overwrite)`));
        skipped++;
        continue;
      }
      writeFileSync(abs, p.body_md.trim() + "\n");
      written++;
      console.log(`  write ${rel}`);
      // Re-sync WITH the path so the graph now knows the repo is the author.
      try {
        await api.post(`/v2/foundations/${p.kind}`, { body_md: p.body_md, file_path: rel });
        synced++;
      } catch { /* the file is written; a failed authorship flip is non-fatal, re-run pull */ }
    }

    console.log(`\n✓ ${written} written${skipped ? `, ${skipped} skipped` : ""}. Your repo now owns your context.`);
    if (synced < written) console.log(dim("  (some didn't sync back — re-run `root pull` to finish)"));
    console.log(dim("Edit these files and your agent syncs them with sync_foundation. Root mirrors them."));
  });

// root logout — top-level alias of `auth logout`. Removes the saved API key.
program
  .command("backfill")
  .description("Read your email and meeting history on your own Claude or ChatGPT plan")
  .option("--agent <agent>", "claude or codex (default: whichever you're signed in to)")
  .option("--days <days>", "how many days back to read, 1 to 730", "180")
  .option("--workspace <id>", "the workspace to read; the app's command fills this in")
  .option("--yes", "start without asking, and accept who each person is as proposed")
  .option("--confirm", "wait until you confirm who each person is in Routing before reading")
  .option("--url <url>", "API base URL (default: https://api.useroothq.com)")
  .action(async (opts) => {
    const { detectAgents, runBackfill, liveRun, emptyEstimate, estimateLine, rerunCommand, reviewLine, writeReport, NO_AGENT } = await import("./backfill.js");
    const days = Number(opts.days);
    if (!Number.isInteger(days) || days < 1 || days > 730) {
      console.error("--days must be a whole number from 1 to 730.");
      process.exit(1);
    }
    const agents = detectAgents();
    const agent = opts.agent ?? agents[0];
    if (!agent || !agents.includes(agent)) {
      console.error(opts.agent ? `You're not signed in to ${opts.agent}.` : NO_AGENT);
      process.exit(1);
    }
    // Asked after the check above, so nobody signs in to be told they can't run this.
    if (!hasKey()) await browserLogin(opts.url);
    // A key saved here may be for another workspace, so say which one this is, and never read the
    // wrong one: the app's command names its workspace, and a key for any other is not used.
    const cfg = readConfig();
    const whoamiUrl = opts.url || envApiUrl() || cfg.apiUrl || DEFAULT_API_URL;
    let key = envApiKey() || cfg.apiKey;
    let who = await fetchWhoami(whoamiUrl, key);
    // A workspace signed in to here before keeps its key, so carrying on doesn't mean signing in again.
    const kept = opts.workspace && who?.workspace?.id !== opts.workspace ? cfg.workspaceKeys?.[opts.workspace] : null;
    if (kept) {
      const keptWho = await fetchWhoami(whoamiUrl, kept);
      if (keptWho?.workspace?.id === opts.workspace) { key = kept; who = keptWho; }
    }
    if (opts.workspace && who?.workspace?.id !== opts.workspace) {
      console.log(`This machine is signed in to ${who?.workspace?.name ?? "another workspace"}. Sign in to the workspace this backfill is for.`);
      key = await browserLogin(opts.url, { save: false });
      who = await fetchWhoami(whoamiUrl, key);
      if (who?.workspace?.id !== opts.workspace) {
        console.error(`That sign-in is for ${who?.workspace?.name ?? "another workspace"}. Open the right workspace in the app, then run this again.`);
        process.exit(1);
      }
      const saved = readConfig();
      writeConfig({ ...saved, workspaceKeys: { ...saved.workspaceKeys, [opts.workspace]: key } });
    }
    const workspace = who?.workspace?.name ?? "your workspace";
    const rerun = rerunCommand(opts.workspace);
    const api = apiClient(key);
    const est = await api.post("/v2/backfill/own/estimate", { days });
    if (emptyEstimate(est.counts)) {
      console.log(`\nNothing to read in ${workspace} for the last ${days} days. If your sync is still running, try again when it's done.`);
      return;
    }
    console.log(`\nWorkspace: ${workspace}`);
    console.log(estimateLine(days, est.counts));
    console.log(`They're filtered first, then read on your ${agent} plan. None of it uses your Root credits.`);
    console.log("You can stop at any time and run this again: it carries on where it stopped.\n");
    if (!opts.yes) {
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const ok = /^y/i.test(await rl.question("Start? (y/N) "));
      rl.close();
      if (!ok) return;
    }
    // Who each person is (GET-1159): read with the proposals by default; --confirm waits for you, --yes accepts them.
    const confirm = opts.confirm ? "wait" : opts.yes ? "yes" : "proceed";
    const job = await api.post("/v2/backfill/own", { days, confirm });
    console.log(job.resumed ? "Picking up where you left off. Stop any time with Ctrl-C." : `Started. Stop any time with Ctrl-C; run \`${rerun}\` again to carry on.`);
    process.once("SIGINT", () => {
      console.log(`\nStopped. Everything read so far is saved. Run \`${rerun}\` to carry on.`);
      process.exit(130);
    });
    const run = liveRun();
    const result = await runBackfill({
      agent, jobId: job.job_id, run, log: console.log, rerun,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      api: {
        calls: (id, limit) => api.get(`/v2/backfill/own/${id}/calls`, { limit }),
        answer: (id, body) => api.post(`/v2/backfill/own/calls/${id}`, body),
        resume: () => api.post("/v2/backfill/own", { days, confirm }),
      },
    });
    console.log(`Done. This run: ${result.read} conversations read, ${result.answered} model calls on your ${agent} plan.`);
    if (result.failed) console.log(`${result.failed} conversations couldn't be read. Run \`${rerun}\` again to retry them.`);
    const review = reviewLine(result.memoryReview);
    if (review) console.log(review);
    // The Intelligence report (GET-1199): private to you, its summary written on your plan.
    console.log("Writing your Intelligence report…");
    const reportUrl = await writeReport({
      agent, jobId: job.job_id, run,
      api: {
        report: (id) => api.softPost(`/v2/backfill/own/${id}/report`, {}),
        writing: (id, body) => api.softPost(`/v2/backfill/own/${id}/report/writing`, body),
      },
    }).catch(() => null);
    if (reportUrl) console.log(`Your Intelligence report is ready: ${reportUrl}`);
  });

// `root runner` (GET-1293): keeps reading your new calls and email on your own plan. `install`
// starts it at login; the app's "Your plan" page shows it as connected once it has polled.
const runnerCmd = program
  .command("runner")
  .description("Keep reading your new calls and email on your own Claude or ChatGPT plan, or your own API key")
  .option("--agent <agent>", "claude or codex (default: whichever you're signed in to)")
  .option("--api-key", "read on your own Anthropic or OpenAI API key instead of your plan")
  .option("--workspace <id>", "the workspace to read; the app's command fills this in")
  .option("--url <url>", "API base URL (default: https://api.useroothq.com)")
  .action(async (opts) => {
    const { detectAgents, installedAgents, liveRun, NO_AGENT } = await import("./backfill.js");
    const { runRunner, keepAwake, removeSelf } = await import("./runner.js");
    const agent = await pickAgent(opts.agent, opts.apiKey ? installedAgents : detectAgents, NO_AGENT);
    const apiKey = opts.apiKey ? savedModelKey(agent) : null;
    if (opts.apiKey && !apiKey) {
      console.error(`No ${agent === "codex" ? "OpenAI" : "Anthropic"} API key saved. Run \`npx @useroothq/cli@latest runner install --api-key\` first.`);
      process.exit(1);
    }
    const host = await runnerHost();
    const key = await runnerKey(opts);
    const api = apiClient(key);
    const service = process.env.ROOT_RUNNER_SERVICE === "1";
    const stamp = (line) => (service ? `${new Date().toISOString()} ${line}` : line);
    console.log(stamp(`Reading on your ${apiKey ? `${agent === "codex" ? "OpenAI" : "Anthropic"} API key` : `${agent} plan`}. ${service ? "" : "Stop with Ctrl-C; `npx @useroothq/cli runner install` keeps it going on its own."}`.trim()));
    await runRunner({
      agent, host, version, auth: apiKey ? "api_key" : "plan", run: liveRun({ agent, apiKey }), log: (l) => console.log(stamp(l)),
      // A workflow call that looks things up signs in to Root's read-only tools with this key (GET-1375).
      key,
      awake: keepAwake({ log: (l) => console.log(stamp(l)) }),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      // Removed in the app (GET-1356): the server forgets this machine, then it uninstalls itself.
      onRemoved: async () => {
        await api.softDelete("/v2/runner", { host }).catch(() => {});
        removeSelf();
        process.exit(0);
      },
      api: {
        poll: (body) => api.softPost("/v2/runner/poll", body),
        answer: (id, body) => api.softPost(`/v2/runner/calls/${id}`, body),
        startBackfill: (body) => api.softPost("/v2/backfill/own", body),
      },
    });
  });

runnerCmd
  .command("install")
  .description("Start the runner now and every time you log in")
  .option("--agent <agent>", "claude or codex (default: whichever you're signed in to)")
  .option("--api-key", "read on your own Anthropic or OpenAI API key instead of your plan (asked for once, kept only on this machine)")
  .option("--workspace <id>", "the workspace to read; the app's command fills this in")
  .option("--url <url>", "API base URL (default: https://api.useroothq.com)")
  .action(async (own, cmd) => {
    const { detectAgents, installedAgents, NO_AGENT } = await import("./backfill.js");
    const { installService, withParentOpts } = await import("./runner.js");
    const opts = withParentOpts(cmd, own);
    const agent = await pickAgent(opts.agent, opts.apiKey ? installedAgents : detectAgents, NO_AGENT);
    // Your own API key (GET-1310): from the environment, or asked for now, and kept in ~/.root (yours only).
    if (opts.apiKey) await saveModelKey(agent);
    const key = await runnerKey(opts);
    // One poll before installing, so a bad key or plan fails here and not silently in the background.
    try {
      await apiClient(key).softPost("/v2/runner/poll", { agent, host: await runnerHost(), version, limit: 0 });
    } catch (e) {
      console.error(`Couldn't connect: ${e.message}`);
      process.exit(1);
    }
    try {
      const where = installService({ agent, workspace: opts.workspace ?? null, apiKey: !!opts.apiKey });
      const on = opts.apiKey ? `your ${agent === "codex" ? "OpenAI" : "Anthropic"} API key` : `your ${agent} plan`;
      console.log(`Connected. Your calls and email are read on ${on}: your history first, then everything new. It starts every time you log in.`);
      if (where.log) console.log(`Log: ${where.log}`);
      console.log("Check on it with `npx @useroothq/cli@latest runner status`. Stop it with `npx @useroothq/cli@latest runner uninstall`.");
    } catch (e) {
      console.error(e.message);
      process.exit(1);
    }
  });

runnerCmd
  .command("uninstall")
  .description("Stop the runner and stop it starting at login")
  .action(async () => {
    const { uninstallService } = await import("./runner.js");
    const removed = uninstallService();
    // The server stops waiting on this machine (GET-1307): with no runner left, your reading goes back to credits.
    if (hasKey()) await apiClient().softDelete("/v2/runner", { host: await runnerHost() }).catch(() => {});
    console.log(removed ? "Stopped. It won't start at login any more, and your reading is back on credits unless another machine runs it." : "No runner is installed on this machine.");
  });

runnerCmd
  .command("status")
  .description("Whether the runner is installed and running on this machine")
  .action(async () => {
    const { serviceStatus } = await import("./runner.js");
    const s = serviceStatus();
    if (!s.installed) { console.log("Not installed. Run `npx @useroothq/cli@latest runner install`."); return; }
    console.log(s.running ? "Running." : "Installed, but not running right now.");
    if (s.log) console.log(`Log: ${s.log}`);
  });

const KEY_ENV = { claude: "ANTHROPIC_API_KEY", codex: "OPENAI_API_KEY" };

/** The model API key this machine's runner reads with, or null (GET-1310). */
function savedModelKey(agent) {
  return readConfig().runnerKeys?.[agent] ?? null;
}

/** Take the key from the environment, or ask for it without echoing it, and keep it in ~/.root. */
async function saveModelKey(agent) {
  let value = process.env[KEY_ENV[agent]] || "";
  if (!value) {
    const label = agent === "codex" ? "OpenAI" : "Anthropic";
    process.stdout.write(`${label} API key (kept only on this machine): `);
    value = await new Promise((resolve) => {
      const stdin = process.stdin;
      let typed = "";
      stdin.setRawMode?.(true); stdin.resume(); stdin.setEncoding("utf8");
      const onData = (ch) => {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") { stdin.setRawMode?.(false); stdin.pause(); stdin.off("data", onData); process.stdout.write("\n"); resolve(typed.trim()); }
        else if (ch === "\u0003") { process.stdout.write("\n"); process.exit(130); }
        else if (ch === "\u007f") typed = typed.slice(0, -1);
        else typed += ch;
      };
      stdin.on("data", onData);
    });
  }
  if (!value) { console.error("No key given."); process.exit(1); }
  const cfg = readConfig();
  writeConfig({ ...cfg, runnerKeys: { ...cfg.runnerKeys, [agent]: value } });
}

/** This machine's name for its runner, the same every run (GET-1308). */
async function runnerHost() {
  const { machineName } = await import("./runner.js");
  return machineName();
}

/** The agent to read with: the one asked for, or whichever is signed in. Exits with what to do. */
async function pickAgent(asked, detectAgents, noAgent) {
  const agents = detectAgents();
  const agent = asked ?? agents[0];
  if (!agent || !agents.includes(agent)) {
    console.error(asked ? `You're not signed in to ${asked}. Run \`${asked === "codex" ? "codex login" : "claude"}\` first.` : noAgent);
    process.exit(1);
  }
  return agent;
}

/** The key the runner reads with: for --workspace when given (signing in to it if needed), else the saved one. */
async function runnerKey(opts) {
  if (opts.url) writeConfig({ ...readConfig(), apiUrl: opts.url });
  if (!hasKey()) await browserLogin(opts.url);
  const cfg = readConfig();
  const apiUrl = opts.url || envApiUrl() || cfg.apiUrl || DEFAULT_API_URL;
  let key = envApiKey() || cfg.apiKey;
  if (!opts.workspace) return key;
  const kept = cfg.workspaceKeys?.[opts.workspace];
  for (const k of [key, kept].filter(Boolean)) {
    if ((await fetchWhoami(apiUrl, k))?.workspace?.id === opts.workspace) {
      if (k !== kept) writeConfig({ ...cfg, workspaceKeys: { ...cfg.workspaceKeys, [opts.workspace]: k } });
      return k;
    }
  }
  console.log("Sign in to the workspace this runner is for.");
  key = await browserLogin(opts.url, { save: false });
  if ((await fetchWhoami(apiUrl, key))?.workspace?.id !== opts.workspace) {
    console.error("That sign-in is for another workspace. Open the right workspace in the app, then run this again.");
    process.exit(1);
  }
  const saved = readConfig();
  writeConfig({ ...saved, workspaceKeys: { ...saved.workspaceKeys, [opts.workspace]: key } });
  return key;
}

program
  .command("logout")
  .description("Sign out: remove the saved API key")
  .action(() => {
    const cfg = readConfig();
    if (!cfg.apiKey && !cfg.workspaceKeys) { console.log("Not signed in."); return; }
    delete cfg.apiKey;
    delete cfg.workspaceKeys;
    writeConfig(cfg);
    console.log("✓ Signed out — removed the saved API key from ~/.root/config.json");
  });

// ---------------------------------------------------------------------------
// root selfhost — Root on your own server, in one command (GET-1483)
// ---------------------------------------------------------------------------

/** What `root selfhost` needs from the machine: run a command, ask, resolve DNS. */
async function selfhostDeps() {
  const { lookup } = await import("node:dns/promises");
  const { networkInterfaces } = await import("node:os");
  const localAddresses = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal).map((a) => a.address);
  const exec = (cmd, args, { cwd, env, inherit = false } = {}) => {
    const r = spawnSync(cmd, args, {
      cwd, env: { ...process.env, ...env }, encoding: "utf8",
      stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
    });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
  };
  // ONE readline for the whole run, with the lines it reads kept in a queue (GET-1563).
  // Piped stdin arrives in a single chunk, so readline emits every line at once. A fresh
  // interface per question, or a bare rl.question, sees only the line that lands while it is
  // listening and silently drops the rest: `printf '2\nacme.com\nkey\n' | root selfhost`
  // answered the first question and then hung on the second. Queue them and nothing is lost.
  let rl = null, ended = false, waiting = null;
  const queue = [];
  const deliver = (line) => {
    if (!waiting) return queue.push(line);
    const w = waiting; waiting = null; w(line);
  };
  const openInput = () => {
    if (rl) return;
    ended = false;
    rl = createInterface({ input: process.stdin, output: process.stdout });
    rl.on("line", deliver);
    // End of input answers whatever is still waiting, rather than hanging forever.
    rl.on("close", () => { ended = true; if (waiting) { const w = waiting; waiting = null; w(""); } });
  };
  const closeInput = () => { rl?.close(); rl = null; waiting = null; };
  const ask = async (q) => {
    openInput();
    process.stdout.write(q);
    if (queue.length) return queue.shift();
    if (ended) return "";
    return new Promise((res) => { waiting = res; });
  };
  // Typed without echo: the AI key ends up in root.env, not in your scrollback.
  const askSecret = async (q) => {
    if (!process.stdin.isTTY) return ask(q);
    // Raw mode and readline cannot both hold a TTY; drop it and let the next ask remake it.
    closeInput();
    process.stdout.write(q);
    return new Promise((res) => {
      const stdin = process.stdin;
      let typed = "";
      stdin.setRawMode(true); stdin.resume(); stdin.setEncoding("utf8");
      const onData = (chunk) => {
        for (const ch of chunk) {
          if (ch === "\r" || ch === "\n" || ch === "\u0004") { stdin.setRawMode(false); stdin.pause(); stdin.off("data", onData); process.stdout.write("\n"); res(typed); return; }
          if (ch === "\u0003") { process.stdout.write("\n"); process.exit(130); }
          if (ch === "\u007f") typed = typed.slice(0, -1); else typed += ch;
        }
      };
      stdin.on("data", onData);
    });
  };
  return {
    exec, ask, askSecret, closeInput, localAddresses, cliVersion: version, cwd: process.cwd(), env: process.env, platform: process.platform,
    lookup: (host) => lookup(host, { all: true }),
    log: (l) => console.log(l),
    sleep, now: Date.now,
  };
}

/** Run a selfhost step; a Stop prints its message and exits without a stack trace. */
async function selfhostAction(fn, opts) {
  const mod = await import("./selfhost/selfhost.js");
  const deps = await selfhostDeps();
  try {
    await mod[fn](opts, deps);
  } catch (e) {
    if (e instanceof mod.Stop) { console.error(`\n${e.message}`); process.exit(e.code); }
    throw e;
  } finally {
    // An open readline keeps the process alive after the last answer.
    deps.closeInput?.();
  }
}

const selfhostOptions = (cmd) => cmd
  .option("--local", "run it on this machine at https://localhost (the same as --domain localhost)")
  .option("--domain <domain>", "your domain: Root uses app., api. and mcp. under it")
  .option("--app-domain <host>", "the app's hostname (default app.<domain>)")
  .option("--api-domain <host>", "the API's hostname (default api.<domain>)")
  .option("--mcp-domain <host>", "the MCP server's hostname (default mcp.<domain>)")
  .option("--openrouter-key <key>", "OpenRouter API key (or set OPENROUTER_API_KEY)")
  .option("--anthropic-key <key>", "Anthropic API key, instead of OpenRouter (or set ANTHROPIC_API_KEY)")
  .option("--codex", "no model key: run all AI on your ChatGPT plan through a Codex runner")
  .option("--dir <path>", "where the stack goes (default ./root)")
  .option("--source", "clone the repo and build on this machine instead of pulling images")
  .option("--repo <url>", "the repo --source clones (default https://github.com/useroothq/root-public.git, the open-source edition)")
  .option("--version <version>", "image release to run, e.g. 1.2.3 (default latest)")
  .option("--exa-key <key>", "Exa key: the Brain's web research and finding companies")
  .option("--blitz-key <key>", "Blitz key: finding people and their emails")
  .option("--apify-token <token>", "Apify token: LinkedIn posts and the people on them")
  .option("--google-client-id <id>", "your Google OAuth client ID: connecting Gmail and Calendar")
  .option("--google-client-secret <secret>", "its client secret (both or neither)")
  .option("--telemetry", "send anonymous install telemetry (off unless you pass this or say yes)")
  .option("--skip-dns", "don't check that the domains point at this machine")
  .option("--timeout <seconds>", "how long to wait for a healthy stack (default 900)")
  .option("--dry-run", "print every step and write the files, start nothing")
  .option("-y, --yes", "ask nothing: take everything from flags and the environment");

const selfhostCmd = selfhostOptions(program
  .command("selfhost")
  .description("Run Root on your own server: one command, with Docker"))
  .action(async (opts) => selfhostAction("runSelfhost", opts));

selfhostOptions(selfhostCmd
  .command("init")
  .description("Set up Root on this machine (the same as `root selfhost`)"))
  .action(async (own, cmd) => {
    const { withParentOpts } = await import("./runner.js");
    await selfhostAction("runSelfhost", withParentOpts(cmd, own));
  });

selfhostCmd
  .command("keys")
  .description("Add or change a provider key (Exa, Blitz, Apify) or the Google OAuth client, and restart")
  .argument("[provider]", "just this one: exa, blitz, apify or google")
  .option("--dir <path>", "the stack folder (default: this folder, or ./root)")
  .option("--exa-key <key>", "set the Exa key without being asked")
  .option("--blitz-key <key>", "set the Blitz key without being asked")
  .option("--apify-token <token>", "set the Apify token without being asked")
  .option("--google-client-id <id>", "set the Google OAuth client ID without being asked")
  .option("--google-client-secret <secret>", "and its client secret")
  .option("--dry-run", "print what it would do, change nothing")
  .option("-y, --yes", "ask nothing: take the keys from the flags above")
  .action(async (provider, own, cmd) => {
    const { withParentOpts } = await import("./runner.js");
    await selfhostAction("runKeys", { ...withParentOpts(cmd, own), provider });
  });

selfhostCmd
  .command("status")
  .description("Containers, versions, and the owner setup link while there's no owner")
  .option("--dir <path>", "the stack folder (default: this folder, or ./root)")
  .action(async (own, cmd) => {
    const { withParentOpts } = await import("./runner.js");
    await selfhostAction("runStatus", withParentOpts(cmd, own));
  });

const updateOptions = (cmd) => cmd
  .option("--dir <path>", "the stack folder (default: this folder, or ./root)")
  .option("--version <version>", "image release to move to, e.g. 1.2.3 (default latest)")
  .option("--timeout <seconds>", "how long to wait for a healthy stack (default 900)")
  .option("--dry-run", "print what it would do, start nothing");

updateOptions(selfhostCmd
  .command("update")
  .description("Update your self-hosted Root (the same as `root update`)"))
  .action(async (own, cmd) => {
    const { withParentOpts } = await import("./runner.js");
    await selfhostAction("runUpdate", withParentOpts(cmd, own));
  });

updateOptions(program
  .command("update")
  .description("Update your self-hosted Root: newer images, or ./update.sh on a source install"))
  .action(async (opts) => selfhostAction("runUpdate", opts));

// ---------------------------------------------------------------------------
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
// Options after a subcommand belong to it: `root update --version 1.2.3` is a release, not the CLI's version.
program.enablePositionalOptions().name("root").version(version).parse();
