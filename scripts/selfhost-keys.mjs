#!/usr/bin/env node
// Generate the secrets for the bundled self-host stack (docker-compose.selfhost.yaml)
// and write them into an env file (default: root.env).
//
//   node scripts/selfhost-keys.mjs [env-file] [--force]
//
// Writes:
//   POSTGRES_PASSWORD          database password (postgres, GoTrue, PostgREST)
//   SUPABASE_JWT_SECRET        HS256 secret GoTrue signs sessions with; the API and
//                              PostgREST verify with it
//   SUPABASE_ANON_KEY          JWT {role: anon}, the browser's public key
//   VITE_SUPABASE_ANON_KEY     same value, for the frontend build
//   SUPABASE_SERVICE_ROLE_KEY  JWT {role: service_role}, server-side only
//   ENCRYPTION_KEY             32-byte hex, encrypts OAuth tokens at rest
//   WORKER_SECRET              shared secret for the api <-> worker internal calls (deal
//                              overview, account summary, backfill kicks)
// Optional: set SELFHOST_SETUP_TOKEN in root.env if you want to require a secret setup
// link (https://$APP_DOMAIN/signup?setup=<token>) for the first account. By default,
// the first account created at /signup becomes the owner and registration locks after.
// and sets APP_COMMIT (this checkout's commit, when it is a git checkout),
// SUPABASE_URL (internal gateway), VITE_SUPABASE_URL (https://$APP_DOMAIN),
// SELF_HOSTED=true, AUTH_PROVIDER=supabase, VITE_AUTH_PROVIDER=supabase, and
// COMPOSE_FILE=docker-compose.yaml:docker-compose.selfhost.yaml with COMPOSE_PATH_SEPARATOR=:
// (so Windows reads it too), so the plain
// `docker compose --env-file root.env ...` (and ./update.sh) runs the bundled stack.
//
// Safe defaults, written only when unset (an explicit value is kept):
//   DISABLE_SIGNUPS=true            the first account becomes the owner; after that
//                                   only invited people get in (the API enforces it)
//   GOTRUE_MAILER_AUTOCONFIRM       false when SMTP_HOST is set (addresses are confirmed
//                                   by email), true when not (no way to send one)
// GOTRUE_DISABLE_SIGNUP stays false on purpose: the owner and every invitee create
// their login at GoTrue. A GoTrue login alone gets nothing; the API gives it no
// account, workspace or model access unless it is the first user or holds an invite.
//
// The file is left mode 600. Values already set are kept, so re-running is safe.
// --force regenerates all secrets; do not do that on a running install (the database
// password is fixed at first boot, and every session and API key signed with the old
// secret stops working).
//
// Refuses to touch an env file that looks like a Root Cloud / external-Supabase one
// (SUPABASE_URL on *.supabase.co, or any CLERK_* key set): root.env is also the
// default name of that file. --force overrides this too.
// No dependencies: Node 18+ only. The logic lives in apps/cli/src/selfhost/keys.js, shared with
// `root selfhost` (GET-1483), so the script and the CLI write the same file.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setupLink, writeSelfhostEnv } from '../apps/cli/src/selfhost/keys.js';

const args = process.argv.slice(2);
const force = args.includes('--force');
const file = args.find((a) => !a.startsWith('--')) || 'root.env';

// No git (a tarball install): APP_COMMIT stays unset. ./update.sh keeps it current after that.
let commit = null;
try {
  commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch { /* not a git checkout */ }

const fromExample = !existsSync(file) && existsSync('root.env.example');
const out = writeSelfhostEnv(file, { force, example: 'root.env.example', commit });

// The footgun guard, on the file as it was before anything was written.
if (out.refused) {
  console.error(`refusing to write ${file}: it looks like a Root Cloud or external-Supabase env file.`);
  for (const r of out.refused) console.error(`  - ${r}`);
  console.error('The bundled stack would replace SUPABASE_URL, the auth provider and every secret in it.');
  console.error('Use a separate file for the bundled stack, or pass --force if this really is the one');
  console.error('(--force also regenerates every secret).');
  process.exit(2);
}
if (fromExample) console.log(`created ${file} from root.env.example`);

const { changed, appDomain, setupToken, smtpButAutoconfirm } = out;
console.log(changed.length ? `wrote ${changed.join(', ')} to ${file}` : `${file}: all secrets and settings already set`);
if (!appDomain) {
  console.log(`note: set APP_DOMAIN, API_DOMAIN and MCP_DOMAIN in ${file}, then run this again`);
}
if (smtpButAutoconfirm) {
  console.log(`note: SMTP_HOST is set but GOTRUE_MAILER_AUTOCONFIRM=true. Set it to false in ${file} so`);
  console.log('      addresses are confirmed by email; invitations then also work by email match.');
}
console.log(`next: docker compose --env-file ${file} up -d --build`);
console.log(`then create the owner account at ${setupLink(appDomain, setupToken)}`);
if (setupToken) {
  console.log('      (only a sign-up with this token becomes the owner; it is also in root.env and in `docker compose logs db-schema`)');
} else {
  console.log('      (the first account becomes the owner; after that only invited teammates can join)');
}
