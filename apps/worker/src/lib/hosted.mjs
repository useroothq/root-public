// The one door between the public worker and its private hosted layer (GET-754, GET-1722).
//
// Every feature is open source. What stays private lives under src/hosted/: pricing, billing and
// running Root Cloud (billing reconcile, usage-limit emails, the onboarding drip). The open-source
// export is this repo minus that folder, so nothing outside src/hosted/ imports from it
// (scripts/check-hosted-imports.mjs enforces that). This file is the only place that reaches in,
// and it checks the folder exists first: without it, loadHosted() resolves to null and the worker
// runs as a plain self-hosted install.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HOSTED_ENTRY = new URL('../hosted/index.mjs', import.meta.url);

/** True when this checkout carries the hosted layer (Root Cloud). Fixed for the process. */
export const HAS_HOSTED = existsSync(fileURLToPath(HOSTED_ENTRY));

// A Cloud deploy without the hosted folder would not crash: it would boot as a self-hosted
// install, with metering and billing off, so nobody is billed. Clerk is Cloud-only, so its key
// marks a Cloud deploy: refuse to start rather than run Cloud in the wrong mode.
if (!HAS_HOSTED && process.env.CLERK_SECRET_KEY) {
  throw new Error('hosted/ is missing but CLERK_SECRET_KEY is set: this looks like a Root Cloud deploy built without its hosted layer. Refusing to start.');
}

/**
 * Is this a self-hosted install? SELF_HOSTED=true says so, and an open-source build (no
 * src/hosted/) is one whatever the env says. On Cloud this is exactly SELF_HOSTED === 'true'.
 * Mirrors isSelfHosted() in apps/api/src/lib/plans.mjs.
 */
export function isSelfHosted() {
  return process.env.SELF_HOSTED === 'true' || !HAS_HOSTED;
}

let loading = null;
/** The hosted module (src/hosted/index.mjs), or null on an open-source or SELF_HOSTED=true build. Loaded once. */
export function loadHosted() {
  if (isSelfHosted()) return Promise.resolve(null);
  loading ??= HAS_HOSTED ? import(HOSTED_ENTRY.href) : Promise.resolve(null);
  return loading;
}
