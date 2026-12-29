// The one door between the public API and the private hosted layer (GET-754, GET-1722).
//
// Every feature is open source. What stays private is running Root Cloud: Stripe billing and
// plans, Clerk sign-in, the operator's admin and support routes, the marketing site's reads, and
// anything that names a customer. That lives in src/hosted/ (see its README), which the
// open-source export leaves out, so nothing outside it imports from it
// (scripts/check-hosted-imports.mjs enforces that). This file is the only place that reaches in,
// and it checks the folder exists first: without it, loadHosted() resolves to null and the API
// runs as a self-hosted install (no billing, Supabase Auth).
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HOSTED_ENTRY = new URL('../hosted/index.mjs', import.meta.url);

/** True when this checkout carries the hosted layer (Root Cloud). Fixed for the process. */
export const HAS_HOSTED = existsSync(fileURLToPath(HOSTED_ENTRY));

// A Cloud deploy without the hosted folder would not crash: it would boot as a self-hosted
// install, with billing off and auth on Supabase, so every Clerk session fails and nobody is
// billed. Clerk is Cloud's alone, so its key marks a Cloud deploy: refuse to start rather than
// run Cloud in the wrong mode.
if (!HAS_HOSTED && process.env.CLERK_SECRET_KEY) {
  throw new Error('hosted/ is missing but CLERK_SECRET_KEY is set: this looks like a Root Cloud deploy built without the hosted layer. Refusing to start.');
}

let loading = null;
/** The hosted module (src/hosted/index.mjs), or null on an open-source or SELF_HOSTED=true build. Loaded once. */
export function loadHosted() {
  if (process.env.SELF_HOSTED === 'true') return Promise.resolve(null);
  loading ??= HAS_HOSTED ? import(HOSTED_ENTRY.href) : Promise.resolve(null);
  return loading;
}
