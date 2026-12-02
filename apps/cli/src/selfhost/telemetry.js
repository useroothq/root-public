// Self-host telemetry (GET-1566): how many installs there are, on what, and where `selfhost`
// gives up. Opt-in, asked in plain words during the install, off unless the operator says yes.
//
// This is NOT the server-side capture in apps/api/src/lib/productEvents.mjs. That one refuses to
// send when SELF_HOSTED is true ("never from a self-hosted or open-source instance") and still
// does. A self-hosted server reports nothing on its own. The only thing that ever sends from here
// is the CLI, on this machine, after someone answered yes.
//
// Three ways to be off, any one of which is enough:
//   - the operator answered no, so DISABLE_TELEMETRY=true sits in root.env
//   - DISABLE_TELEMETRY is set in the environment
//   - DO_NOT_TRACK is set to anything truthy, the cross-tool convention
//
// Fire and forget: a short timeout, errors swallowed, nothing awaited on the install path. An
// install must never be slower, or fail, because an analytics endpoint is having a bad day.

import { randomUUID } from "node:crypto";
import { arch, platform, release } from "node:os";

// PostHog ingest keys are public by design: they are write-only and ship in every web app's
// bundle. The published package carries one so this works on a machine that has no env var.
// It must be the PUBLIC project token, never a personal or server key. Empty means send nothing,
// so consent is still recorded correctly on a build that has no token yet.
export const TELEMETRY_KEY = process.env.ROOT_TELEMETRY_KEY || "";
export const TELEMETRY_HOST = (process.env.ROOT_TELEMETRY_HOST || "https://us.i.posthog.com").replace(/\/+$/, "");

/** The events this sends. Nothing outside this list is ever sent (docs/product-events.md). */
export const CLI_EVENTS = Object.freeze(["selfhost_started", "selfhost_finished", "selfhost_stopped"]);

export const DISCLOSURE = [
  "",
  "Telemetry",
  "",
  "  Root is open source and built by a small team. Knowing which versions are",
  "  running, and where this installer loses people, is the only way we find out what",
  "  to fix. It is off unless you say yes.",
  "",
  "  What we send:",
  "    - a random id for this install, kept as DEPLOYMENT_ID in root.env",
  "    - CLI version, OS, architecture, Node version",
  "    - whether you chose localhost or a domain, and images or source",
  "    - which step the install reached, so we can see where it stops",
  "",
  "  What we never send:",
  "    your domain, your email, your API keys, anything in root.env, and nothing at all",
  "    about your customers or their data. Root never sends us what it reads.",
  "",
  "  Turn it off later by setting DISABLE_TELEMETRY=true in root.env.",
  "",
].join("\n");

const truthy = (v) => !!v && !["0", "false", "no", ""].includes(String(v).trim().toLowerCase());

/** Off unless consent was given and nothing else objects. Pure, so the tests can walk every case. */
export function telemetryOn({ envText = "", env = process.env } = {}) {
  if (truthy(env.DO_NOT_TRACK)) return false;
  if (truthy(env.DISABLE_TELEMETRY)) return false;
  // root.env is the record of what the operator answered.
  const m = /^\s*DISABLE_TELEMETRY\s*=(.*)$/m.exec(envText);
  if (m && truthy(m[1].replace(/^["']|["']$/g, ""))) return false;
  return true;
}

export const newDeploymentId = () => randomUUID();

/** The capture body for one event, or null when it is not one we send. Pure, and the test's eyes. */
export function eventBody({ deploymentId, event, properties = {}, at = new Date() }, apiKey = TELEMETRY_KEY) {
  if (!deploymentId || !CLI_EVENTS.includes(event) || !apiKey) return null;
  return {
    api_key: apiKey,
    event,
    distinct_id: String(deploymentId),
    properties: {
      ...properties,
      $lib: "root-cli",
      os: platform(),
      os_release: release(),
      arch: arch(),
      node: process.versions.node,
    },
    timestamp: at.toISOString(),
  };
}

/** Send one event. Never awaited on the install path, never throws, never logs on failure. */
export function capture(input, { fetchImpl = globalThis.fetch, apiKey = TELEMETRY_KEY } = {}) {
  const body = eventBody(input, apiKey);
  if (!body) return Promise.resolve(false);
  return fetchImpl(`${TELEMETRY_HOST}/i/v0/e/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  }).then((r) => !!r?.ok).catch(() => false);
}
