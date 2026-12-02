/**
 * Root API Client
 * Thin HTTP wrapper that handles auth, workspace context, and error handling.
 *
 * The API key is resolved per request: in the hosted HTTP server each request
 * carries its own Bearer key (scoped via AsyncLocalStorage); in the stdio bin
 * there is one key from the env. currentApiKey() checks the ALS store first,
 * then falls back to ROOT_API_KEY, so tool handlers stay key-agnostic.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Resolve an env var defensively — Claude Code plugins use ${user_config.X}
// substitution; when an optional userConfig field is left blank, the literal
// "${user_config.field}" string can leak through. Treat any value that looks
// like an unresolved substitution as missing.
function resolvedEnv(name) {
  const v = process.env[name];
  if (!v) return undefined;
  if (v.includes("${")) return undefined;   // unresolved substitution marker
  return v;
}

const API_URL = resolvedEnv("ROOT_API_URL") || "https://api.useroothq.com";

// Per-request key context for the hosted HTTP server. Empty in stdio mode.
export const apiKeyStore = new AsyncLocalStorage();

// Run `fn` with `apiKey` bound for the duration of its async execution, so any
// request() call inside it uses that key. `agent` is the end client calling the hosted
// server (its User-Agent), forwarded so the API's per-key log can name it.
export function runWithApiKey(apiKey, fn, { agent } = {}) {
  return apiKeyStore.run({ apiKey, agent }, fn);
}

// Per-tool-call context: which tool is running, and (stdio) the MCP client's own name.
// Sent to the API as X-Root-Tool / X-Root-Agent so the per-key request log (GET-623)
// records the TOOL, not just the /v2 route behind it, and the real client, not this
// process's fetch. Labels only: the API authorises on the key, never on these.
export const toolCallStore = new AsyncLocalStorage();

export function runWithToolCall({ tool, agent }, fn) {
  return toolCallStore.run({ tool, agent }, fn);
}

// Header-safe: printable ASCII, bounded. A client name is untrusted input.
function headerValue(v, max = 200) {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[^\x20-\x7e]/g, "").trim().slice(0, max);
  return s || undefined;
}

export function callContextHeaders() {
  const call = toolCallStore.getStore();
  const tool = headerValue(call?.tool, 64);
  const agent = headerValue(call?.agent) ?? headerValue(apiKeyStore.getStore()?.agent);
  return {
    ...(tool ? { "X-Root-Tool": tool } : {}),
    ...(agent ? { "X-Root-Agent": agent } : {}),
  };
}

// Credential written by `root login` (the browser device-auth flow). The CLI and
// the MCP server share ~/.root/config.json, so a user who runs the login command
// gets a key — and, for self-host, the API URL — the MCP picks up on the next
// call, with no paste and no env var.
function readFileConfig() {
  try {
    const dir = resolvedEnv("ROOT_CONFIG_DIR") || path.join(os.homedir(), ".root");
    return JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
  } catch {
    return null;
  }
}
function clean(v) {
  return v && !String(v).includes("${") ? v : undefined;   // drop unresolved ${...} markers
}
function fileApiKey() { return clean(readFileConfig()?.apiKey); }
function fileApiUrl() { return clean(readFileConfig()?.apiUrl); }

function currentApiKey() {
  return apiKeyStore.getStore()?.apiKey ?? resolvedEnv("ROOT_API_KEY") ?? fileApiKey();
}

// Resolve the API base per call: env → ~/.root/config.json (set by `root login
// --url` on self-host) → cloud default. So a self-hoster who logs in via the CLI
// gets the MCP pointed at their own instance automatically.
function currentApiUrl() {
  return resolvedEnv("ROOT_API_URL") ?? fileApiUrl() ?? "https://api.useroothq.com";
}

// stdio-only preflight. A key may come from the env OR from `root login`'s
// credential file. This is advisory — the server still starts without one so
// the user can run the login command after installing the plugin, and the key
// is resolved per-call.
export function validateConfig() {
  if (!resolvedEnv("ROOT_API_KEY") && !fileApiKey()) {
    throw new Error(
      "No Root API key found. Run `npx @useroothq/cli login` to sign in (or `npx @useroothq/cli init` " +
      "to set up from scratch), or set ROOT_API_KEY."
    );
  }
}

async function request(method, path, { body, query } = {}) {
  const apiKey = currentApiKey();
  if (!apiKey) {
    throw new Error("Missing Root API key. Pass it as an Authorization: Bearer header.");
  }

  const url = new URL(path, currentApiUrl());

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "X-Root-Client": "mcp",
    // Tells the API this client speaks the v2 list contract. Clients before 0.76 don't send it,
    // and GET /v2/deals answers them with the account-ranked outlook they were built for.
    "X-Root-Contract": "2",
    ...callContextHeaders(),
  };

  const res = await fetch(url.toString(), {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    let err = {};
    try { err = await res.json(); } catch { /* non-JSON body */ }
    // Cloud-only feature on a self-hosted workspace: turn the raw 403 into a clear,
    // non-alarming message so the agent stops reaching for it and explains why.
    if (res.status === 403 && err.error === "cloud_only_feature") {
      const feat = err.feature === "crmSync" ? "CRM sync"
        : err.feature === "leadLists" ? "lead lists"
        : err.feature || "this";
      throw new Error(
        `This is a Root Cloud feature (${feat}) and isn't available on a self-hosted ` +
        `workspace. CRM sync and lead lists are the cloud-only team layer — everything ` +
        `else (context, accounts, ICP scoring, notes, integrations) works on self-host. ` +
        `Don't retry; tell the user this needs Root Cloud.`
      );
    }
    const errorMessage = err.error || err.message || res.statusText;
    // Append `detail` (or `message`) when present — it carries the actionable explanation (e.g. "reconnect
    // the repo with Pull requests: write") that a bare error code doesn't.
    const explained = err.detail || err.message;
    const suffix = explained && explained !== errorMessage ? ` — ${explained}` : "";
    // status and body ride along, so a tool can answer a known refusal (e.g. a 409 with conflicts) in words.
    throw Object.assign(new Error(`Root API error (${res.status}): ${errorMessage}${suffix}`), { status: res.status, body: err });
  }

  // Some endpoints return empty 204
  if (res.status === 204) return { success: true };

  return res.json();
}

export function get(path, query) {
  return request("GET", path, { query });
}

export function post(path, body) {
  return request("POST", path, { body });
}

export function put(path, body) {
  return request("PUT", path, { body });
}

export function patch(path, body) {
  return request("PATCH", path, { body });
}

export function del(path) {
  return request("DELETE", path);
}

export { API_URL };
