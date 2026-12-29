// `root selfhost`, `root selfhost status` and `root update` (GET-1483): Root on your
// own server in one command. It checks Docker, asks how you'll reach it and for an AI key, writes the stack
// into a folder, fills in every secret (the same code as scripts/selfhost-keys.mjs), starts it, waits
// until it's healthy and prints the link that makes you the owner.
//
// Two ways to get the stack:
//   release (default)  the compose files, Caddy config and database scripts this package carries,
//                      plus the prebuilt images ghcr.io/useroothq/root-*:$ROOT_VERSION
//   --source           a clone of the repo, built on this machine (needs access to the repo)
//
// Everything that touches the machine goes through `deps` (exec, ask, dns, clock), so the tests drive
// it without Docker. --dry-run prints each step and writes the files, and starts nothing.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getEnv, isUnset, setEnv, setupLink, writeSelfhostEnv, DEFAULT_COMPOSE_FILE, RELEASE_COMPOSE_FILE } from "./keys.js";
import { stackSource, writeStack } from "./bundle.js";
import { DISCLOSURE, capture, newDeploymentId, telemetryOn } from "./telemetry.js";

// The open-source edition. --source builds what a self-hoster gets, never the private tree
// with the Cloud code (GET-1718); --repo overrides it.
export const REPO_URL = "https://github.com/useroothq/root-public.git";
export const IMAGE_PREFIX = "ghcr.io/useroothq/root-";
export const APP_SERVICES = ["api", "worker", "mcp", "frontend"];
export const GITHUB_URL = "https://github.com/useroothq/root-public";
export const OPENROUTER_SIGNUP = "https://openrouter.ai/keys";
export const CLOUD_URL = "https://useroothq.com";
export const LAPTOP_DOCS = `${GITHUB_URL}/blob/main/docs/self-host-bundled.md#trying-it-on-a-laptop`;
export const MIN_COMPOSE = [2, 24, 0];
export const MARKER = ".root.json";
export const DEFAULT_DIR = "root";
export const DEFAULT_TIMEOUT_S = 900;

// ── Pure helpers ────────────────────────────────────────────────────────────────────────────

/** "v2.29.1-desktop.1" / "2.24.0" / "5.3.1" -> [2, 29, 1], or null. */
export function parseComposeVersion(text) {
  const m = String(text || "").match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/** Is this Compose version at least `min`? */
export function composeVersionOk(v, min = MIN_COMPOSE) {
  if (!v) return false;
  for (let i = 0; i < 3; i++) {
    if (v[i] > min[i]) return true;
    if (v[i] < min[i]) return false;
  }
  return true;
}

/** A hostname Caddy can serve: letters, digits, dots and dashes, no scheme or path. */
export function validDomain(d) {
  return typeof d === "string" && /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(d);
}

/** "https://App.Example.com/" -> "app.example.com". */
export function cleanDomain(d) {
  return String(d || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
}

/** The three domains from flags: each one given, or app./api./mcp. under --domain. */
export function domainsFrom({ domain, appDomain, apiDomain, mcpDomain, local } = {}) {
  // --local is --domain localhost, so one code path serves both and `local` needs no other handling.
  const root = cleanDomain(local && !domain ? "localhost" : domain);
  const pick = (own, sub) => cleanDomain(own) || (root ? (root === "localhost" ? (sub === "app" ? "localhost" : `${sub}.localhost`) : `${sub}.${root}`) : "");
  return { app: pick(appDomain, "app"), api: pick(apiDomain, "api"), mcp: pick(mcpDomain, "mcp") };
}

/** localhost and *.localhost never need DNS. */
export const isLocalDomain = (d) => d === "localhost" || d.endsWith(".localhost");

/** `docker compose ps --format json`: a JSON array (older Compose) or one object per line (newer). */
export function parsePs(out) {
  const text = String(out || "").trim();
  if (!text) return [];
  let rows;
  if (text.startsWith("[")) rows = JSON.parse(text);
  else rows = text.split("\n").filter((l) => l.trim().startsWith("{")).map((l) => JSON.parse(l));
  return rows.map((r) => ({
    service: r.Service,
    state: String(r.State || "").toLowerCase(),
    health: String(r.Health || "").toLowerCase(),
    exitCode: Number(r.ExitCode ?? 0),
    image: r.Image || "",
  }));
}

/**
 * Where the stack is: ready when every app service is healthy; failed when one of them, or the
 * one-shot db-schema, has stopped with an error. Pure.
 */
export function stackHealth(rows, services = APP_SERVICES) {
  const by = Object.fromEntries(rows.map((r) => [r.service, r]));
  const failed = [];
  const schema = by["db-schema"];
  if (schema && schema.state === "exited" && schema.exitCode !== 0) failed.push("db-schema");
  for (const s of services) {
    const r = by[s];
    if (r && (r.state === "exited" || r.state === "dead")) failed.push(s);
  }
  const waiting = services.filter((s) => by[s]?.health !== "healthy");
  return { ready: waiting.length === 0, waiting, failed };
}

/** Did a pull fail because the image is private or missing (not a network blip)? */
export function pullDenied(text) {
  return /denied|unauthorized|forbidden|manifest unknown|not found|requested access to the resource/i.test(String(text || ""));
}

/** Release, or source, for an existing folder: its marker, else a .git folder means source. */
export function stackMode(dir) {
  try {
    const m = JSON.parse(readFileSync(join(dir, MARKER), "utf8"));
    if (m.mode === "source" || m.mode === "release") return m.mode;
  } catch { /* no marker */ }
  if (existsSync(join(dir, ".git"))) return "source";
  if (existsSync(join(dir, "root.env"))) return "release";
  return null;
}

/** The folder to work in: --dir, else this folder when it is a stack, else ./root. */
export function resolveDir(dir, cwd = process.cwd()) {
  if (dir) return resolve(cwd, dir);
  if (existsSync(join(cwd, "root.env")) && existsSync(join(cwd, "docker-compose.selfhost.yaml"))) return cwd;
  return resolve(cwd, DEFAULT_DIR);
}

/** The values this command puts into root.env, as an edit for writeSelfhostEnv. Pure. */
export function envEdit({ domains, openrouterKey, anthropicKey, codex = false, version, mode, telemetry, deploymentId, providerKeys = {}, google = {} }) {
  return (text) => {
    let t = text;
    // Written either way, so the answer is a fact in the file rather than a default nobody chose.
    if (telemetry !== undefined) t = setEnv(t, "DISABLE_TELEMETRY", telemetry ? "false" : "true");
    if (telemetry && deploymentId && !getEnv(t, "DEPLOYMENT_ID")) t = setEnv(t, "DEPLOYMENT_ID", deploymentId);
    if (domains?.app) t = setEnv(t, "APP_DOMAIN", domains.app);
    if (domains?.api) t = setEnv(t, "API_DOMAIN", domains.api);
    if (domains?.mcp) t = setEnv(t, "MCP_DOMAIN", domains.mcp);
    if (openrouterKey) t = setEnv(t, "OPENROUTER_API_KEY", openrouterKey);
    if (anthropicKey) t = setEnv(t, "ANTHROPIC_API_KEY", anthropicKey);
    // No model key: every AI call waits for a Codex runner on someone's ChatGPT plan (GET-1740).
    if (codex) t = setEnv(t, "ROOT_AI_RUNS_ON", "codex");
    for (const d of DATA_PROVIDERS) if (providerKeys[d.opt]) t = setEnv(t, d.env, providerKeys[d.opt]);
    if (google.clientId && google.clientSecret) {
      t = setEnv(t, GOOGLE_OAUTH.idEnv, google.clientId);
      t = setEnv(t, GOOGLE_OAUTH.secretEnv, google.clientSecret);
    }
    if (mode === "release") t = setEnv(t, "ROOT_VERSION", version || getEnv(t, "ROOT_VERSION") || "latest");
    return t;
  };
}

/** The setup link, framed so it's the one thing you see. */
export function box(lines) {
  const w = Math.max(...lines.map((l) => l.length));
  const bar = "─".repeat(w + 2);
  return [`┌${bar}┐`, ...lines.map((l) => `│ ${l.padEnd(w)} │`), `└${bar}┘`].join("\n");
}

export function ownerBox(link) {
  const note = link.includes("?setup=")
    ? "Only a sign-up with this link becomes the owner. Keep it private."
    : "The first account becomes the owner. After that, only invited teammates can join.";
  return box(["Root is running. Open this link to create the owner account:", "", link, "", note]);
}

/** Said before anything is asked: self-hosting is real work, and Cloud exists. */
export const cloudPitch = () => box([
  "Prefer not to self-host?",
  "",
  "Self-hosting Root is free and always will be. It does mean running",
  "Postgres, a worker and a reverse proxy, keeping them updated, and bringing",
  "your own AI key.",
  "",
  "Root Cloud is the same open-source product, hosted and updated by us,",
  "with the model access included.",
  "",
  `  ${CLOUD_URL}`,
]);

/**
 * How to connect an agent once the owner exists (GET-1716). Root is used from an agent: the MCP
 * server signs the agent in through the browser (OAuth), then whoami walks the onboarding. A
 * localhost install is reachable only from this machine, so web agents need a domain.
 */
export function agentHandoff(mcpDomain, local) {
  const url = `https://${mcpDomain}/mcp`;
  const lines = [
    "", "Connect your agent (after you have created the owner account):",
    `  Claude Code:   ${local ? 'NODE_EXTRA_CA_CERTS="$PWD/caddy-root.crt" ' : ""}claude mcp add --transport http root ${url}`,
    `  Cursor, Codex and other MCP clients: add ${url} as an HTTP MCP server.`,
  ];
  if (local) {
    lines.push("  claude.ai and ChatGPT cannot reach localhost. To use them, install on a server with a domain.");
  } else {
    lines.push(`  claude.ai or ChatGPT: add a custom connector with the URL ${url}`);
  }
  lines.push("  Your agent opens a sign-in page in the browser the first time. Then tell it:",
    '  "Set up Root for me." It reads whoami and walks you through the GTM Brain and your sources.');
  return lines.join("\n");
}

/** What to run next, plus the certificate step a localhost install needs. */
export function closingNotes(dir, local, mcpDomain = null, { appDomain = null, apiDomain = null } = {}) {
  const inDir = `cd ${dir}`;
  const lines = [
    "", "Next:",
    `  ${inDir} && docker compose --env-file root.env logs -f`,
    `  ${inDir} && docker compose --env-file root.env ps`,
    `  ${inDir} && docker compose --env-file root.env down`,
  ];
  if (local) {
    lines.push("",
      "Caddy serves localhost with its own certificate authority, which this machine",
      "does not trust yet, so the browser warns once and Node tools refuse to connect.",
      "To trust it:",
      `  ${inDir} && docker compose --env-file root.env cp caddy:/data/caddy/pki/authorities/local/root.crt caddy-root.crt`,
      `  export NODE_EXTRA_CA_CERTS="$PWD/caddy-root.crt"`,
      `  ${LAPTOP_DOCS}`);
  }
  if (!local && appDomain) {
    lines.push("",
      "A certificate or \"secure connection\" error in your browser right after install is",
      "usually your computer still holding the old DNS answer. Check what it sees:",
      `  dig +short ${appDomain}`,
      "If that is not this server's IP, wait for it to expire, or point it here for now",
      `in /etc/hosts:  <server IP>  ${appDomain} ${apiDomain} ${mcpDomain}`);
  }
  if (mcpDomain) lines.push(agentHandoff(mcpDomain, local));
  lines.push("", `If Root is useful to you, star it: ${GITHUB_URL}`);
  return lines.join("\n");
}

/** The env Compose needs to read COMPOSE_FILE the same way on every OS. */
export function composeEnv(envText) {
  const file = getEnv(envText, "COMPOSE_FILE");
  return file ? { COMPOSE_FILE: file, COMPOSE_PATH_SEPARATOR: ":" } : {};
}

// ── Steps ───────────────────────────────────────────────────────────────────────────────────

class Stop extends Error {
  constructor(message, code = 1) { super(message); this.code = code; }
}
export { Stop };

/** Docker running, and Compose v2.24 or later. -> { ok, problems[], compose } */
export function checkDocker(exec) {
  const problems = [];
  const info = exec("docker", ["info", "--format", "{{.ServerVersion}}"]);
  if (info.error?.code === "ENOENT") problems.push("Docker isn't installed. Get it at https://docs.docker.com/engine/install/");
  else if (info.status !== 0) problems.push("Docker isn't running. Start it (or Colima, or Docker Desktop), then run this again.");
  const cv = exec("docker", ["compose", "version", "--short"]);
  const compose = cv.status === 0 ? parseComposeVersion(cv.stdout) : null;
  if (info.error?.code !== "ENOENT") {
    if (!compose) problems.push("Docker Compose v2 isn't installed. Get it at https://docs.docker.com/compose/install/");
    else if (!composeVersionOk(compose)) problems.push(`Docker Compose ${compose.join(".")} is too old. You need ${MIN_COMPOSE.slice(0, 2).join(".")} or later.`);
  }
  return { ok: problems.length === 0, problems, compose: compose ? compose.join(".") : null };
}

/** Warnings for domains that don't resolve to this machine. Never fails the run. */
export async function checkDns(domains, { lookup, localAddresses }) {
  const warnings = [];
  const mine = new Set(localAddresses);
  for (const d of [domains.app, domains.api, domains.mcp]) {
    if (!d || isLocalDomain(d)) continue;
    let addrs = [];
    try { addrs = (await lookup(d)).map((a) => a.address ?? a); } catch { /* unresolved */ }
    if (!addrs.length) warnings.push(`${d} doesn't resolve yet. Add a DNS record pointing at this server; HTTPS starts working once it does.`);
    else if (mine.size && !addrs.some((a) => mine.has(a))) warnings.push(`${d} points at ${addrs.join(", ")}, not this machine. Fine if a proxy or NAT sits in front.`);
  }
  return warnings;
}

/** A public IPv4 among this machine's addresses: what the A records should point at. */
export function publicIpv4(addresses = []) {
  return addresses.find((a) => {
    const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(a);
    if (!m) return false;
    const [x, y] = [Number(m[1]), Number(m[2])];
    return !(x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || (x === 169 && y === 254));
  }) ?? null;
}

/** The three A records to create, before anything is installed (GET-1729). */
export function dnsRecords(domains, ip) {
  const target = ip || "<this server's public IP>";
  const names = [domains.app, domains.api, domains.mcp].filter((d) => d && !isLocalDomain(d));
  const w = Math.max(...names.map((d) => d.length));
  return [
    `Create these DNS records at your domain's provider${ip ? "" : " (use this server's public IP)"}:`,
    ...names.map((d) => `     A   ${d.padEnd(w)}   ${target}`),
  ];
}

/** Ports 80 and 443 that an active ufw does not allow. [] when ufw is off, missing or unreadable. */
export function ufwMissingPorts(statusText) {
  const text = String(statusText || "");
  if (!/^Status:\s*active/m.test(text)) return [];
  // "80/tcp   ALLOW   Anywhere", "80,443/tcp (v6)   ALLOW ...", "Nginx Full   ALLOW ..."
  const rules = text.split("\n").filter((l) => /\sALLOW(\s|$)/.test(l)).map((l) => l.trim().split(/\s+/)[0]);
  const ports = new Set(rules.flatMap((r) => (/^\d[\d,:]*(\/tcp)?$/.test(r) ? r.replace(/\/tcp$/, "").split(",") : [])));
  const web = text.split("\n").some((l) => /^(Nginx|Apache|WWW|Caddy) Full\s.*\sALLOW/i.test(l.trim()));
  const open = (port) => web || ports.has(String(port)) || [...ports].some((p) => /:/.test(p) && Number(p.split(":")[0]) <= port && port <= Number(p.split(":")[1]));
  return [80, 443].filter((p) => !open(p));
}

/** Linux with ufw: offer to open 80/443 so Caddy can get its certificates (GET-1729). */
async function checkFirewall({ exec, log, ask, interactive, dry }) {
  const r = exec("ufw", ["status"]);
  if (r.error || r.status !== 0) return; // no ufw, or not root: nothing we can tell
  const missing = ufwMissingPorts(r.stdout);
  if (!missing.length) return;
  const cmds = missing.map((p) => ["allow", `${p}/tcp`]);
  log(`   ! The firewall (ufw) blocks port${missing.length > 1 ? "s" : ""} ${missing.join(" and ")}. HTTPS needs both open.`);
  if (dry) { for (const c of cmds) log(`   would run: ufw ${c.join(" ")}`); return; }
  const yes = interactive && !["n", "no"].includes((await ask(`   Open ${missing.join(" and ")} now? [Y/n] `)).trim().toLowerCase());
  if (yes) {
    for (const c of cmds) {
      const o = exec("ufw", c);
      if (o.status !== 0) { log(`   Couldn't run ufw ${c.join(" ")}. Run it yourself as root.`); return; }
    }
    log(`   Opened ${missing.join(" and ")}.`);
  } else {
    log(`   Open them yourself: ${cmds.map((c) => `sudo ufw ${c.join(" ")}`).join(" && ")}`);
  }
}

export const ACCESS_PROMPT = [
  "",
  "How will you reach Root?",
  "  1) On this machine, at https://localhost. No DNS, nothing to own: good for trying it.",
  "  2) From a domain you own, for a server other people use.",
  "",
  "Choose 1 or 2, or type the domain straight out [1]: ",
].join("\n");

// The providers Root calls out to beyond the model. Each one is optional and each one is
// the whole reason some feature works, so the installer names what you lose by skipping it.
// They are environment-only (dataSteps.mjs reads env[KEY_ENV[provider]], with no database
// fallback), and Settings deliberately only reads root.env, so the installer is the one place
// that can actually set them (GET-1574).
export const DATA_PROVIDERS = Object.freeze([
  { opt: "exaKey", env: "EXA_API_KEY", name: "Exa",
    unlocks: "the Brain's web research (competitors, hiring, stack) and finding companies",
    site: "https://exa.ai" },
  { opt: "blitzKey", env: "BLITZ_API_KEY", name: "Blitz",
    unlocks: "finding people at a company, and their email addresses",
    site: "https://blitz-api.ai" },
  { opt: "apifyToken", env: "APIFY_TOKEN", name: "Apify",
    unlocks: "reading LinkedIn posts and the people who engaged with them",
    site: "https://apify.com" },
]);

// Gmail and Google Calendar connect through a Google OAuth client the operator registers in
// their own name: Root can't ship one for every install. The API derives the redirect from
// API_DOMAIN (googleRedirectUri in apps/api/src/providers/googleNative.mjs), so the client ID
// and secret are all root.env needs (GET-1720).
export const GOOGLE_OAUTH = Object.freeze({
  idEnv: "GOOGLE_CLIENT_ID",
  secretEnv: "GOOGLE_CLIENT_SECRET",
  unlocks: "connecting Gmail and Google Calendar (each person's email and meetings)",
  guide: `${GITHUB_URL}/blob/main/docs/self-host-bundled.md#gmail-and-google-calendar`,
  console: "https://console.cloud.google.com/apis/credentials",
});

/** The redirect URI to register on the Google OAuth client, for this install. */
export function googleRedirectFor(apiDomain) {
  return `https://${apiDomain}/api/oauth/google/callback`;
}

/** What the operator reads before deciding to set up Google now. */
export function googleOAuthNote(apiDomain) {
  const lines = [
    "",
    `A Google OAuth client unlocks ${GOOGLE_OAUTH.unlocks}.`,
    "It's an app you register in Google Cloud, in your own name. It takes about ten minutes:",
    `  Guide:         ${GOOGLE_OAUTH.guide}`,
    `  Google Cloud:  ${GOOGLE_OAUTH.console}`,
    `  Redirect URI:  ${googleRedirectFor(apiDomain)}`,
  ];
  if (isLocalDomain(apiDomain)) {
    lines.push("On localhost, Google may refuse that redirect URI. If it does, skip this and set it up on a domain install.");
  }
  lines.push("Skip it and Gmail and Calendar stay off. HubSpot, Granola and Fireflies work without it.",
    "Add it later with: npx @useroothq/cli selfhost keys google", "");
  return lines.join("\n");
}

export const DOMAIN_PROMPT = "Your domain (Root uses app., api. and mcp. under it, e.g. root.acme.com): ";

// No invented figure here: what it costs follows how much history you import and how much
// lands each day, and the model is yours to pick. Say what drives it and leave it there.
export const AI_NOTE = [
  "",
  "Root reads your calls and email with a model you pay for directly, on your own",
  "OpenRouter or Anthropic account. What that costs follows how much history you import",
  "and how much arrives each day. No key yet? " + OPENROUTER_SIGNUP,
  "",
  "Or press Enter to run all AI on your ChatGPT plan through Codex instead: no key, no",
  "per-call cost. After you sign in, Settings → AI → Connect Codex gives you one command",
  "to run on a computer with Codex. Keep it running: the AI waits for it.",
].join("\n");

/** What the operator hears after choosing Codex (GET-1740). */
export const CODEX_NOTE = [
  "",
  "All AI runs on Codex. Once you've signed in, open Settings → AI → Connect Codex and run",
  "the command it shows on a computer that's always on (this server works:",
  "`npm i -g @openai/codex && codex login --device-auth`, then the command).",
  "The in-app chat still needs a model key; your own agent over MCP works without one.",
].join("\n");

/** Ask for what flags didn't give. --yes asks nothing and stops on what's missing. */
export async function collectSettings(opts, { ask, askSecret, env = process.env, existing = "", log = () => {} }) {
  let domains = domainsFrom(opts);
  // undefined means "nobody has said". --yes never turns it on by itself: no answer is a no.
  let telemetry = opts.telemetry === true ? true : opts.telemetry === false ? false : undefined;
  const providerKeys = {};
  for (const d of DATA_PROVIDERS) if (opts[d.opt]) providerKeys[d.opt] = String(opts[d.opt]).trim();
  const google = googleFromOpts(opts);
  const have = (k) => { const v = getEnv(existing, k); return isUnset(v) ? "" : v; };
  domains = { app: domains.app || have("APP_DOMAIN"), api: domains.api || have("API_DOMAIN"), mcp: domains.mcp || have("MCP_DOMAIN") };
  let openrouterKey = opts.openrouterKey || "";
  let anthropicKey = opts.anthropicKey || "";
  let codex = opts.codex === true || getEnv(existing, "ROOT_AI_RUNS_ON") === "codex";
  const keyOnFile = have("OPENROUTER_API_KEY") || have("ANTHROPIC_API_KEY");
  if (!openrouterKey && !anthropicKey && !keyOnFile && !codex) {
    openrouterKey = env.OPENROUTER_API_KEY || "";
    anthropicKey = openrouterKey ? "" : (env.ANTHROPIC_API_KEY || "");
  }

  if (!opts.yes) {
    if (!domains.app || !domains.api || !domains.mcp) {
      // Answering with a domain instead of a number is taken at face value, so nobody has to
      // pick "2" and then type the thing they already typed.
      const picked = cleanDomain(await ask(ACCESS_PROMPT));
      const root = picked === "" || picked === "1" ? "localhost"
        : picked === "2" ? cleanDomain(await ask(DOMAIN_PROMPT))
        : picked;
      const d = domainsFrom({ domain: root });
      domains = { app: domains.app || d.app, api: domains.api || d.api, mcp: domains.mcp || d.mcp };
    }
    if (!openrouterKey && !anthropicKey && !keyOnFile && !codex) {
      log(AI_NOTE);
      const k = (await askSecret("OpenRouter API key (or an Anthropic key, sk-ant-...), or Enter for Codex: ")).trim();
      if (!k) codex = true;
      else if (k.startsWith("sk-ant-")) anthropicKey = k; else openrouterKey = k;
    }
    // Optional, and skippable as a block: nobody should have to open three accounts before they
    // can look at the product. What each one costs you to skip is said plainly instead.
    const wanted = DATA_PROVIDERS.filter((d) => !providerKeys[d.opt] && !have(d.env));
    if (wanted.length) {
      log(["", "Root can also do these, each with its own key. Enter skips any of them,",
        `and you can add them later with: npx @useroothq/cli selfhost keys`, ""].join("\n"));
      for (const d of wanted) {
        log(`  ${d.name} unlocks ${d.unlocks}.`);
        log(`  Get a key at ${d.site}`);
        const k = (await askSecret(`  ${d.env} (Enter to skip): `)).trim();
        if (k) providerKeys[d.opt] = k;
        log("");
      }
    }

    // A yes/no first: this one means a trip to Google Cloud, so Enter must not drop the
    // operator into a prompt for a value they don't have yet.
    if (!google.clientId && !have(GOOGLE_OAUTH.idEnv)) {
      log(googleOAuthNote(domains.api));
      const a = (await ask("Set up the Google OAuth client now? [y/N] ")).trim().toLowerCase();
      if (["y", "yes"].includes(a)) Object.assign(google, await askGoogle({ ask, askSecret }));
      log("");
    }

    // Asked once, here, while the operator is already answering questions. Default no: Enter
    // on a question about being measured should never mean yes.
    if (telemetry === undefined) {
      log(DISCLOSURE);
      const a = (await ask("Share telemetry? [y/N] ")).trim().toLowerCase();
      telemetry = ["y", "yes"].includes(a);
    }
  }

  const missing = [];
  if (!domains.app) missing.push("--app-domain (or --domain)");
  if (!domains.api) missing.push("--api-domain (or --domain)");
  if (!domains.mcp) missing.push("--mcp-domain (or --domain)");
  if (missing.length) throw new Stop(`Missing ${missing.join(", ")}.`);
  for (const d of Object.values(domains)) if (!validDomain(d)) throw new Stop(`"${d}" isn't a domain name. Give a hostname like app.acme.com, no https:// or path.`);
  if (!openrouterKey && !anthropicKey && !keyOnFile && !codex) {
    throw new Stop("Root needs an AI key, or --codex to run all AI on your ChatGPT plan. Pass --openrouter-key or --anthropic-key (or set OPENROUTER_API_KEY).");
  }
  if (Boolean(google.clientId) !== Boolean(google.clientSecret)) {
    throw new Stop("A Google OAuth client needs both --google-client-id and --google-client-secret.");
  }
  // A key given now wins: Codex only when there is no other model.
  if (openrouterKey || anthropicKey) codex = false;
  return { domains, openrouterKey, anthropicKey, codex, telemetry: telemetry === true, providerKeys, google };
}

function googleFromOpts(opts) {
  return {
    clientId: opts.googleClientId ? String(opts.googleClientId).trim() : "",
    clientSecret: opts.googleClientSecret ? String(opts.googleClientSecret).trim() : "",
  };
}

/** Both halves, or neither: a client ID with no secret reads as configured and then fails. */
async function askGoogle({ ask, askSecret }) {
  const clientId = (await ask(`  ${GOOGLE_OAUTH.idEnv} (Enter to skip): `)).trim();
  if (!clientId) return { clientId: "", clientSecret: "" };
  const clientSecret = (await askSecret(`  ${GOOGLE_OAUTH.secretEnv}: `)).trim();
  return clientSecret ? { clientId, clientSecret } : { clientId: "", clientSecret: "" };
}

/** Run docker compose in the stack folder with its root.env. */
function compose(exec, dir, args, { inherit = false } = {}) {
  const envText = readFileSync(join(dir, "root.env"), "utf8");
  return exec("docker", ["compose", "--env-file", "root.env", ...args], { cwd: dir, env: composeEnv(envText), inherit });
}

/** Pull the app images; stop with what to do when they're private or missing. */
function pullImages(exec, dir, log, version) {
  const r = compose(exec, dir, ["pull", ...APP_SERVICES]);
  const output = `${r.stdout || ""}\n${r.stderr || ""}`.trim();
  // Newer Compose does not fail a pull it can't do for a service with a build: section; it warns
  // "must be built from source" and exits 0. So check the images themselves.
  const refused = pullDenied(output) || /built from source/i.test(output);
  // A pull that failed for another reason (network, disk) stops here, even when an older image of
  // the same tag is on the machine: carrying on would quietly run that one.
  if (r.status !== 0 && !refused) throw new Stop(`docker compose pull failed:\n${output.split("\n").slice(-15).join("\n")}`);
  const missing = APP_SERVICES.filter((s) => exec("docker", ["image", "inspect", `${IMAGE_PREFIX}${s}:${version}`]).status !== 0);
  if (!missing.length) return;
  throw new Stop([
    `Couldn't pull ${missing.map((s) => `${IMAGE_PREFIX}${s}:${version}`).join(", ")}: access denied or not found.`,
    "The prebuilt images aren't public yet. If you can read the repo, build from source instead:",
    `  npx @useroothq/cli@latest selfhost --source --dir ${dir}`,
    "Or sign in to the registry first: docker login ghcr.io",
  ].join("\n"));
}

/** Poll until the app is healthy. Stops early on a failed container, with the logs to read. */
export async function waitHealthy({ exec, dir, log, sleep, now, timeoutS = DEFAULT_TIMEOUT_S, intervalMs = 5000 }) {
  const deadline = now() + timeoutS * 1000;
  let last = "";
  for (;;) {
    const r = compose(exec, dir, ["ps", "-a", "--format", "json"]);
    let rows = [];
    try { rows = parsePs(r.stdout); } catch { rows = []; }
    const h = stackHealth(rows);
    if (h.ready) return rows;
    if (h.failed.length) {
      throw new Stop([
        `${h.failed.join(", ")} stopped with an error.`,
        `See why: cd ${dir} && docker compose --env-file root.env logs --tail=100 ${h.failed.join(" ")}`,
      ].join("\n"));
    }
    const line = `Waiting for ${h.waiting.join(", ")} to be healthy…`;
    if (line !== last) { log(line); last = line; }
    if (now() >= deadline) {
      throw new Stop([
        `Still not healthy after ${Math.round(timeoutS / 60)} minutes: ${h.waiting.join(", ")}.`,
        `See why: cd ${dir} && docker compose --env-file root.env logs --tail=100 ${h.waiting.join(" ")}`,
        "It may just be slow. Check again with: npx @useroothq/cli@latest selfhost status",
      ].join("\n"));
    }
    await sleep(intervalMs);
  }
}

/** A short line for a command, as the user would type it. */
const shown = (cmd, args) => [cmd, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");

/**
 * `root selfhost` / `root selfhost init`.
 * opts: { dir, source, repo, domain, appDomain, apiDomain, mcpDomain, openrouterKey, anthropicKey,
 *         version, yes, dryRun, skipDns, timeout }
 */
export async function runSelfhost(opts, deps) {
  const { exec, log, cliVersion } = deps;
  const dry = !!opts.dryRun;
  const step = (n, text) => log(`\n${n}. ${text}`);
  const would = (cmd, args) => log(`   would run: ${shown(cmd, args)}`);

  const dir = resolveDir(opts.dir, deps.cwd);
  const existingMode = stackMode(dir);
  if (opts.source && existingMode === "release") {
    throw new Stop(`${dir} already runs the prebuilt images. Use another --dir to build from source.`);
  }
  const mode = opts.source ? "source" : (existingMode ?? "release");
  // Interactive only when there is someone to ask: --yes and the tests pass no `ask`.
  const interactive = !opts.yes && typeof deps.ask === "function";
  if (interactive) log(cloudPitch());
  if (dry) log("Dry run: nothing is started. Files are written so you can look at them.");
  log(`Setting up Root in ${dir} (${mode === "source" ? "built from source" : "prebuilt images"}).`);

  step(1, "Checking Docker");
  const docker = checkDocker(exec);
  if (docker.ok) log(`   Docker is running, Compose ${docker.compose}.`);
  else {
    for (const p of docker.problems) log(`   ${p}`);
    if (!dry) throw new Stop("Fix Docker first, then run this again.");
    log("   (dry run: carrying on)");
  }

  step(2, "How you'll reach it, and your AI key");
  const envPath = join(dir, "root.env");
  const existing = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
  const settings = await collectSettings(opts, { ask: deps.ask, askSecret: deps.askSecret, env: deps.env, existing, log });
  // Reuse the id already in root.env on a repeat run, so one install stays one install.
  const deploymentId = getEnv(existing, "DEPLOYMENT_ID") || newDeploymentId();
  const local = Object.values(settings.domains).every(isLocalDomain);
  // Never awaited, so a slow or dead endpoint cannot hold up an install. `say` is a no-op
  // unless the operator said yes, and sends nothing but the shape of the install.
  const say = (event, properties = {}) => {
    if (dry || !settings.telemetry || !telemetryOn({ envText: existing, env: deps.env })) return;
    void capture({ deploymentId, event, properties: { mode, local, cli: cliVersion, ...properties } });
  };
  say("selfhost_started");
  const { domains } = settings;
  log(`   App https://${domains.app}  API https://${domains.api}  MCP https://${domains.mcp}`);
  log(`   AI: ${settings.openrouterKey ? "OpenRouter key" : settings.anthropicKey ? "Anthropic key" : settings.codex ? "Codex, on your ChatGPT plan" : "the key already in root.env"}`);

  if (!opts.skipDns) {
    step(3, "Checking DNS");
    if (local) log("   localhost: nothing to check.");
    else {
      // DNS first: Caddy can only get certificates once all three names point here (GET-1729).
      const ip = publicIpv4(deps.localAddresses);
      if (ip) log(`   This server's public IP: ${ip}`);
      for (;;) {
        const warnings = await checkDns(domains, deps);
        if (!warnings.length) { log("   All three point at this machine."); break; }
        for (const w of warnings) log(`   ! ${w}`);
        log("");
        for (const l of dnsRecords(domains, ip)) log(`   ${l}`);
        if (!interactive || dry) break;
        log("   New records usually show up within a few minutes.");
        const a = (await deps.ask("   Enter to check again, c to carry on anyway, q to stop: ")).trim().toLowerCase();
        if (a === "q") throw new Stop("Stopped. Run this again once the DNS records are in.", 0);
        if (a === "c") { log("   Carrying on. HTTPS starts working once the records point here."); break; }
      }
    }
  }
  if (!local && deps.platform === "linux") await checkFirewall({ exec, log, ask: deps.ask, interactive, dry });

  step(4, mode === "source" ? "Getting the source" : "Writing the stack files");
  if (existsSync(dir) && !existingMode && readdirSync(dir).length) {
    throw new Stop(`${dir} isn't empty and isn't a Root folder. Pick another with --dir.`);
  }
  let commit = null;
  if (mode === "source") {
    if (existsSync(join(dir, ".git"))) log("   Using the clone that's already there.");
    else {
      const args = ["clone", "--depth", "1", opts.repo || REPO_URL, dir];
      if (dry) would("git", args);
      else {
        const r = exec("git", args, { inherit: true });
        if (r.status !== 0) {
          throw new Stop(`git clone failed for ${opts.repo || REPO_URL}. Check the address and your network (a private --repo needs access).\nOr use the prebuilt images: npx @useroothq/cli selfhost (no --source).`);
        }
      }
    }
    if (existsSync(join(dir, ".git"))) {
      const c = exec("git", ["rev-parse", "--short", "HEAD"], { cwd: dir });
      commit = c.status === 0 ? String(c.stdout).trim() : null;
    }
    if (dry && !existsSync(dir)) mkdirSync(dir, { recursive: true });
  } else {
    const src = deps.stackSource ? deps.stackSource() : stackSource();
    if (!src) throw new Stop("This copy of root carries no stack files. Use --source, or reinstall: npx @useroothq/cli@latest selfhost");
    mkdirSync(dir, { recursive: true });
    const files = writeStack(src.root, dir);
    log(`   Wrote ${files.length} files (compose, Caddy, database scripts, schema and migrations)${src.commit ? ` from ${src.commit}` : ""}.`);
  }

  step(5, "Writing root.env and generating secrets");
  const out = writeSelfhostEnv(envPath, {
    example: join(dir, "root.env.example"),
    commit,
    composeFile: mode === "release" ? RELEASE_COMPOSE_FILE : DEFAULT_COMPOSE_FILE,
    edit: envEdit({ ...settings, version: opts.version, mode, deploymentId }),
  });
  if (out.refused) {
    throw new Stop(`${envPath} looks like a Root Cloud or external-Supabase env file:\n${out.refused.map((r) => `  - ${r}`).join("\n")}\nUse another --dir.`);
  }
  log(out.changed.length ? `   Set ${out.changed.length} values in ${envPath} (only you can read it).` : `   ${envPath} already had everything.`);
  const envText = readFileSync(envPath, "utf8");
  const version = getEnv(envText, "ROOT_VERSION");
  if (mode === "release") log(`   Images: ${IMAGE_PREFIX}{${APP_SERVICES.join(",")}}:${version}`);
  writeFileSync(join(dir, MARKER), JSON.stringify({ mode, createdBy: `root ${cliVersion}`, ...(commit ? { commit } : {}) }, null, 2) + "\n");

  if (interactive && !dry) {
    const go = (await deps.ask("\nStart it now? [Y/n] ")).trim().toLowerCase();
    if (go && !["y", "yes"].includes(go)) {
      log(`\nStopped before starting. Everything is written in ${dir}.`);
      log(`Start it yourself: cd ${dir} && docker compose --env-file root.env up -d`);
      say("selfhost_stopped", { at: "before_start" });
      return { dir, mode, link: null, envPath, started: false };
    }
  }

  step(6, "Starting Root");
  if (dry) log(`   In ${dir}:`);
  const env = composeEnv(envText);
  const base = ["compose", "--env-file", "root.env"];
  if (mode === "release") {
    if (dry) {
      would("docker", [...base, "pull", ...APP_SERVICES]);
      would("docker", [...base, "up", "-d", "--no-build"]);
    } else {
      log("   Pulling images…");
      pullImages(exec, dir, log, version);
      const up = exec("docker", [...base, "up", "-d", "--no-build"], { cwd: dir, env, inherit: true });
      if (up.status !== 0) throw new Stop(`docker compose up failed. See: cd ${dir} && docker compose --env-file root.env logs --tail=100`);
    }
  } else {
    if (dry) would("docker", [...base, "up", "-d", "--build"]);
    else {
      log("   Building and starting (the first build takes a few minutes)…");
      const up = exec("docker", [...base, "up", "-d", "--build"], { cwd: dir, env, inherit: true });
      if (up.status !== 0) throw new Stop(`docker compose up failed. See: cd ${dir} && docker compose --env-file root.env logs --tail=100`);
    }
  }

  step(7, `Waiting for ${APP_SERVICES.join(", ")} to be healthy`);
  if (dry) would("docker", [...base, "ps", "-a", "--format", "json"]);
  else {
    await waitHealthy({ exec, dir, log, sleep: deps.sleep, now: deps.now, timeoutS: Number(opts.timeout) || DEFAULT_TIMEOUT_S });
    log("   All healthy.");
  }

  const link = setupLink(out.appDomain || domains.app, out.setupToken);
  log("");
  if (dry) log(`Dry run done. Once started, the owner sign-up link would be:\n  ${link}`);
  else log(ownerBox(link));
  log(`\nLater: npx @useroothq/cli@latest selfhost status --dir ${dir}   ·   npx @useroothq/cli@latest update --dir ${dir}`);
  if (!dry) log(closingNotes(dir, isLocalDomain(domains.app), domains.mcp, { appDomain: domains.app, apiDomain: domains.api }));
  if (!dry && settings.codex) log(CODEX_NOTE);
  say("selfhost_finished");
  return { dir, mode, link, envPath, started: !dry };
}

/** `root selfhost status`: containers, versions, and the setup link while there's no owner. */
/**
 * `root selfhost keys`: add or change a provider key after the install, and restart so the
 * containers read it. Without this, skipping a key at install time means SSH and an editor,
 * which makes "you can add it later" a lie (GET-1574).
 */
export async function runKeys(opts, deps) {
  const { exec, log } = deps;
  const dry = !!opts.dryRun;
  const dir = resolveDir(opts.dir, deps.cwd);
  const mode = stackMode(dir);
  if (!mode) throw new Stop(`No Root install in ${dir}. Set one up with: npx @useroothq/cli selfhost`);
  const envPath = join(dir, "root.env");
  const before = readFileSync(envPath, "utf8");

  const only = opts.provider ? String(opts.provider).toLowerCase() : null;
  const askGoogleToo = !only || only === "google";
  const wanted = only === "google" ? []
    : only ? DATA_PROVIDERS.filter((d) => d.name.toLowerCase() === only || d.env.toLowerCase() === only)
    : DATA_PROVIDERS;
  if (only && only !== "google" && !wanted.length) {
    throw new Stop(`Unknown provider "${opts.provider}". One of: ${[...DATA_PROVIDERS.map((d) => d.name.toLowerCase()), "google"].join(", ")}.`);
  }
  const google = googleFromOpts(opts);
  if (Boolean(google.clientId) !== Boolean(google.clientSecret)) {
    throw new Stop("A Google OAuth client needs both --google-client-id and --google-client-secret.");
  }

  const providerKeys = {};
  for (const d of DATA_PROVIDERS) if (opts[d.opt]) providerKeys[d.opt] = String(opts[d.opt]).trim();

  if (!opts.yes && typeof deps.askSecret === "function") {
    log(`Provider keys in ${envPath}. Enter keeps what's there.\n`);
    for (const d of wanted) {
      if (providerKeys[d.opt]) continue;
      const current = getEnv(before, d.env);
      log(`  ${d.name} unlocks ${d.unlocks}.`);
      // Never printed back, only whether it is there: root.env is the only copy.
      log(`  ${d.env} is ${isUnset(current) ? `not set. Get a key at ${d.site}` : "set."}`);
      const k = (await deps.askSecret(`  New value (Enter to keep): `)).trim();
      if (k) providerKeys[d.opt] = k;
      log("");
    }
    if (askGoogleToo && !google.clientId) {
      const current = getEnv(before, GOOGLE_OAUTH.idEnv);
      log(googleOAuthNote(getEnv(before, "API_DOMAIN") || "api.yourdomain.com").replace(/\nAdd it later with:.*$/m, ""));
      log(`  ${GOOGLE_OAUTH.idEnv} is ${isUnset(current) ? "not set." : "set."}`);
      Object.assign(google, await askGoogle({ ask: deps.ask || (async () => ""), askSecret: deps.askSecret }));
      log("");
    }
  }

  const changed = DATA_PROVIDERS.filter((d) => providerKeys[d.opt]).map((d) => d.env);
  if (google.clientId) changed.push(GOOGLE_OAUTH.idEnv, GOOGLE_OAUTH.secretEnv);
  if (!changed.length) { log("Nothing changed."); return { dir, changed: [], restarted: false }; }

  if (dry) {
    log(`Dry run. Would set ${changed.join(", ")} in ${envPath} and restart.`);
    return { dir, changed, restarted: false };
  }

  const existingCompose = getEnv(before, "COMPOSE_FILE");
  const composeFile = !isUnset(existingCompose)
    ? existingCompose
    : (mode === "release" ? RELEASE_COMPOSE_FILE : DEFAULT_COMPOSE_FILE);
  writeSelfhostEnv(envPath, { composeFile, edit: envEdit({ providerKeys, google }) });
  log(`Set ${changed.join(", ")} in ${envPath}.`);

  // Compose only hands new environment to a container when it is recreated, so `up -d` is the
  // step that makes the key real. Without it the file is right and the running app is not.
  log("Restarting so the new keys are picked up…");
  const up = compose(exec, dir, ["up", "-d"], { inherit: true });
  if (up.status !== 0) {
    throw new Stop(`The keys are saved, but the restart failed. Run it yourself:\n  cd ${dir} && docker compose --env-file root.env up -d`);
  }
  log("Done.");
  return { dir, changed, restarted: true };
}

export async function runStatus(opts, deps) {
  const { exec, log } = deps;
  const dir = resolveDir(opts.dir, deps.cwd);
  const mode = stackMode(dir);
  if (!mode) throw new Stop(`No Root install in ${dir}. Set one up with: npx @useroothq/cli selfhost`);
  const envText = readFileSync(join(dir, "root.env"), "utf8");
  log(`Root in ${dir} (${mode === "source" ? "built from source" : "prebuilt images"})`);
  const version = getEnv(envText, "ROOT_VERSION");
  const commit = getEnv(envText, "APP_COMMIT");
  log(`Version: ${[version && `images ${version}`, commit && `commit ${commit}`].filter(Boolean).join(", ") || "unknown"}`);
  log(`App: https://${getEnv(envText, "APP_DOMAIN")}`);

  const r = compose(exec, dir, ["ps", "-a", "--format", "json"]);
  if (r.status !== 0) throw new Stop(`docker compose ps failed: ${(r.stderr || "").trim() || "is Docker running?"}`);
  const rows = parsePs(r.stdout);
  if (!rows.length) { log("\nNot running. Start it with: npx @useroothq/cli@latest update"); return { rows, running: false }; }
  log("");
  const w = Math.max(...rows.map((x) => x.service.length));
  for (const x of rows) log(`  ${x.service.padEnd(w)}  ${(x.health || x.state).padEnd(9)}  ${x.image}`);
  const h = stackHealth(rows);
  log(h.ready ? "\nHealthy." : h.failed.length ? `\nStopped with an error: ${h.failed.join(", ")}` : `\nNot healthy yet: ${h.waiting.join(", ")}`);

  const owners = compose(exec, dir, ["exec", "-T", "db", "psql", "-U", "postgres", "-d", "postgres", "-tAc", "select count(*) from public.selfhost_instance_owner"]);
  const noOwner = owners.status === 0 && String(owners.stdout).trim() === "0";
  if (noOwner) log(`\nNo owner yet. Create the owner account at:\n  ${setupLink(getEnv(envText, "APP_DOMAIN"), getEnv(envText, "SELFHOST_SETUP_TOKEN"))}`);
  return { rows, running: true, healthy: h.ready, noOwner };
}

/** `root update`: release mode moves ROOT_VERSION and pulls; source mode runs ./update.sh. */
export async function runUpdate(opts, deps) {
  const { exec, log } = deps;
  const dry = !!opts.dryRun;
  const dir = resolveDir(opts.dir, deps.cwd);
  const mode = stackMode(dir);
  if (!mode) throw new Stop(`No Root install in ${dir}. Set one up with: npx @useroothq/cli selfhost`);
  const envPath = join(dir, "root.env");

  if (mode === "source") {
    const env = opts.version ? { ROOT_VERSION: opts.version } : {};
    if (dry) log(`would run: (in ${dir}) ${opts.version ? `ROOT_VERSION=${opts.version} ` : ""}bash ./update.sh`);
    else {
      const r = exec("bash", ["./update.sh"], { cwd: dir, env, inherit: true });
      if (r.status !== 0) throw new Stop("./update.sh failed. Its output above says why.");
    }
  } else {
    const src = deps.stackSource ? deps.stackSource() : stackSource();
    if (!src) throw new Stop("This copy of root carries no stack files. Run: npx @useroothq/cli@latest update");
    const files = writeStack(src.root, dir);
    log(`Refreshed ${files.length} stack files${src.commit ? ` from ${src.commit}` : ""}.`);
    // New secrets a later release needs get filled in here, the way update.sh does for source installs.
    const out = writeSelfhostEnv(envPath, {
      composeFile: RELEASE_COMPOSE_FILE,
      // A pinned release stays pinned; --version moves it.
      edit: (t) => setEnv(t, "ROOT_VERSION", opts.version || getEnv(t, "ROOT_VERSION") || "latest"),
    });
    if (out.refused) throw new Stop(`${envPath} looks like a Root Cloud env file. Not touching it.`);
    const version = getEnv(readFileSync(envPath, "utf8"), "ROOT_VERSION");
    log(`Images: ${IMAGE_PREFIX}*:${version}`);
    const base = ["compose", "--env-file", "root.env"];
    if (dry) {
      log(`would run: (in ${dir}) docker ${base.join(" ")} pull ${APP_SERVICES.join(" ")}`);
      log(`would run: (in ${dir}) docker ${base.join(" ")} up -d --no-build`);
    } else {
      pullImages(exec, dir, log, version);
      const envText = readFileSync(envPath, "utf8");
      const up = exec("docker", [...base, "up", "-d", "--no-build"], { cwd: dir, env: composeEnv(envText), inherit: true });
      if (up.status !== 0) throw new Stop(`docker compose up failed. See: cd ${dir} && docker compose --env-file root.env logs --tail=100`);
    }
  }
  if (!dry) {
    await waitHealthy({ exec, dir, log, sleep: deps.sleep, now: deps.now, timeoutS: Number(opts.timeout) || DEFAULT_TIMEOUT_S });
    log("Updated. Database migrations ran in the db-schema step: docker compose --env-file root.env logs db-schema");
  }
  return { dir, mode };
}
