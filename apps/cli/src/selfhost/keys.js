// The secrets and wiring for the bundled self-host stack (docker-compose.selfhost.yaml), in one
// place. `node scripts/selfhost-keys.mjs root.env` and `root selfhost` both call this, so the
// two never drift (GET-1483). What each value is: the header of scripts/selfhost-keys.mjs.
//
// Pure text in, text out, except writeSelfhostEnv() at the bottom, which reads and writes the file.
// No dependencies: Node 18+ only (the keys script runs on a bare checkout, before any install).

import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

export const DEFAULT_COMPOSE_FILE = "docker-compose.yaml:docker-compose.selfhost.yaml";
export const RELEASE_COMPOSE_FILE = `${DEFAULT_COMPOSE_FILE}:docker-compose.release.yaml`;

/** The value of `key` in env text, quotes stripped. Last assignment wins, as in docker compose. */
export function getEnv(text, key) {
  const m = [...text.matchAll(new RegExp(`^${key}=(.*)$`, "gm"))].pop();
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
}

/** `key=value` in env text: replaces every assignment, or appends one. */
export function setEnv(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "gm");
  if (re.test(text)) return text.replace(re, line);
  return text + (text.endsWith("\n") || text === "" ? "" : "\n") + line + "\n";
}

/** Placeholders from root.env.example count as unset. */
export function isUnset(v) {
  return !v || v === "eyJ..." || v.includes("yourproject") || v.includes("yourdomain");
}

/**
 * Why an env file must not be turned into a bundled-stack one: it looks like a Root Cloud or
 * external-Supabase file (root.env is that file's default name too). Empty when it's fine.
 */
export function cloudEnvReasons(existing) {
  const val = (key) => {
    const m = [...existing.matchAll(new RegExp(`^\\s*${key}\\s*=(.*)$`, "gm"))].pop();
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
  };
  const reasons = [];
  const url = val("SUPABASE_URL");
  if (/^https?:\/\/[^/]*\.supabase\.co(\/|$)/i.test(url) && !url.includes("yourproject")) {
    reasons.push(`SUPABASE_URL is ${url}, an external Supabase project`);
  }
  const clerk = [...existing.matchAll(/^\s*((?:VITE_)?CLERK_[A-Z0-9_]*)\s*=\s*(\S.*)$/gm)]
    .filter((m) => !/^["']?["']?$/.test(m[2].trim()))
    .map((m) => m[1]);
  if (clerk.length) reasons.push(`Clerk keys are set (${[...new Set(clerk)].join(", ")})`);
  return reasons;
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");

export function signJwt(payload, secret) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

/**
 * Fill in every secret and setting the bundled stack needs. Values already set are kept; `force`
 * regenerates them all. `commit` is the checkout's short commit (APP_COMMIT), or null outside git.
 * `composeFile` is what COMPOSE_FILE should name (release mode adds docker-compose.release.yaml).
 * -> { text, changed: [keys], setupToken, appDomain, smtpButAutoconfirm }
 */
export function applySelfhostKeys(input, { force = false, commit = null, composeFile = DEFAULT_COMPOSE_FILE, random = randomBytes, now = Date.now } = {}) {
  // LF only: a root.env saved by a Windows editor has CRLF, and Docker Compose would read every
  // value with a trailing \r (a password that never matches, a domain Caddy cannot serve).
  let text = input.replace(/\r\n?/g, "\n");
  const get = (key) => getEnv(text, key);
  const set = (key, value) => { text = setEnv(text, key, value); };
  const changed = [];
  const ensure = (key, make) => {
    if (!force && !isUnset(get(key))) return get(key);
    const v = make();
    set(key, v);
    changed.push(key);
    return v;
  };

  ensure("POSTGRES_PASSWORD", () => random(24).toString("hex"));
  const secretWasSet = !isUnset(get("SUPABASE_JWT_SECRET"));
  const secret = ensure("SUPABASE_JWT_SECRET", () => random(32).toString("hex"));
  // A new secret invalidates any existing keys, so re-sign them.
  const resign = force || !secretWasSet;

  const iat = Math.floor(now() / 1000);
  const exp = iat + 10 * 365 * 24 * 3600;
  const mint = (role) => signJwt({ role, iss: "supabase", iat, exp }, secret);

  let anon = get("SUPABASE_ANON_KEY");
  if (resign || isUnset(anon)) { anon = mint("anon"); set("SUPABASE_ANON_KEY", anon); changed.push("SUPABASE_ANON_KEY"); }
  if (resign || get("VITE_SUPABASE_ANON_KEY") !== anon) { set("VITE_SUPABASE_ANON_KEY", anon); changed.push("VITE_SUPABASE_ANON_KEY"); }
  if (resign || isUnset(get("SUPABASE_SERVICE_ROLE_KEY"))) {
    set("SUPABASE_SERVICE_ROLE_KEY", mint("service_role"));
    changed.push("SUPABASE_SERVICE_ROLE_KEY");
  }

  ensure("ENCRYPTION_KEY", () => random(32).toString("hex"));
  // Without it every api <-> worker internal route stays off (they are dormant when unset).
  ensure("WORKER_SECRET", () => random(32).toString("hex"));
  // Optional: only used when an operator explicitly configures SELFHOST_SETUP_TOKEN in root.env.
  const rawToken = get("SELFHOST_SETUP_TOKEN");
  const setupToken = isUnset(rawToken) ? "" : rawToken;

  // Wiring for the bundled stack. The compose file sets these too; writing them here keeps
  // root.env honest about what the app runs against. Each one that changes is named in the
  // summary, like the secrets (GET-1011).
  const wire = (key, value) => {
    if (get(key) === value) return;
    set(key, value);
    changed.push(key);
  };
  wire("COMPOSE_FILE", composeFile);
  // Compose splits COMPOSE_FILE on the OS path separator, ';' on Windows. Naming ':' makes the
  // same line work everywhere (GET-1013).
  wire("COMPOSE_PATH_SEPARATOR", ":");
  wire("SUPABASE_URL", "http://supabase:8000");
  wire("SELF_HOSTED", "true");
  wire("AUTH_PROVIDER", "supabase");
  wire("VITE_AUTH_PROVIDER", "supabase");
  // The build this checkout is, so the sidebar's version widget can say whether an update is out.
  if (commit && /^[0-9a-f]{7,40}$/.test(commit)) wire("APP_COMMIT", commit);
  const appDomain = get("APP_DOMAIN");
  if (!isUnset(appDomain)) wire("VITE_SUPABASE_URL", `https://${appDomain}`);

  // Closed by default. Kept when the operator has set either on purpose.
  if (!get("DISABLE_SIGNUPS")) { set("DISABLE_SIGNUPS", "true"); changed.push("DISABLE_SIGNUPS"); }
  const smtp = get("SMTP_HOST");
  if (!get("GOTRUE_MAILER_AUTOCONFIRM")) {
    set("GOTRUE_MAILER_AUTOCONFIRM", smtp ? "false" : "true");
    changed.push("GOTRUE_MAILER_AUTOCONFIRM");
  }

  return {
    text,
    changed,
    setupToken,
    appDomain: isUnset(appDomain) ? "" : appDomain,
    smtpButAutoconfirm: !!smtp && get("GOTRUE_MAILER_AUTOCONFIRM") === "true",
  };
}

/** The owner's sign-up URL (adds ?setup=<token> when SELFHOST_SETUP_TOKEN is set). */
export function setupLink(appDomain, token = "") {
  const base = `https://${appDomain || "<APP_DOMAIN>"}/signup`;
  return token ? `${base}?setup=${token}` : base;
}

/**
 * The file side: refuse a Cloud-looking file (unless `force`), create it from `example` when
 * missing, apply the keys, write it mode 600.
 * -> { refused: [reasons] } or { created, ...applySelfhostKeys() }
 */
export function writeSelfhostEnv(file, { force = false, example = null, commit = null, composeFile, edit } = {}) {
  if (existsSync(file) && !force) {
    const reasons = cloudEnvReasons(readFileSync(file, "utf8"));
    if (reasons.length) return { refused: reasons };
  }
  let created = false;
  if (!existsSync(file)) {
    if (example && existsSync(example)) copyFileSync(example, file);
    else writeFileSync(file, "");
    created = true;
  }
  let text = readFileSync(file, "utf8");
  // The caller's own values (domains, AI key) go in before the keys, so VITE_SUPABASE_URL follows APP_DOMAIN.
  if (edit) text = edit(text.replace(/\r\n?/g, "\n"));
  const out = applySelfhostKeys(text, { force, commit, composeFile });
  writeFileSync(file, out.text, { mode: 0o600 });
  // The mode above only applies when the file is created; an existing (or freshly copied) file
  // keeps its old mode, and this one holds the secrets.
  chmodSync(file, 0o600);
  return { created, ...out };
}
