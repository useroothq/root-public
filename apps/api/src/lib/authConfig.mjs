// GET /api/auth/config: read by the login/signup UI before auth. Lets a self-host hide
// the "Create account" path (DISABLE_SIGNUPS) and the Google button when Google OAuth
// isn't configured.
//
// DISABLE_SIGNUPS=true without SELFHOST_SETUP_TOKEN (default self-host): registration
// stays OPEN until the first user (the owner) exists, then closes. `setupRequired` is true
// while no owner exists so /login sends the visitor straight to workspace setup, and
// `setupTokenRequired` is false so no token input is shown.
//
// DISABLE_SIGNUPS=true with SELFHOST_SETUP_TOKEN (opt-in locked setup): closed from the
// start, because the owner signs up with the setup token. signupsDisabled is always true,
// `setupRequired` says whether the owner still has to do that, and `setupTokenRequired`
// tells the UI to ask for the token when it isn't in the URL.
//
// Cloud never sets DISABLE_SIGNUPS and gets exactly { signupsDisabled, googleEnabled, authProvider }.
//
// Both mirror the server gate in ensureUserAndTeam (lib/instanceOwner.mjs).

import { getSupabaseClient } from '@useroothq/core';
import { resolveAuthProviderName } from './authProvider/index.mjs';
import { configuredSetupToken, ownerExists } from './instanceOwner.mjs';

export async function buildAuthConfig({ env = process.env, getClient = getSupabaseClient } = {}) {
  let signupsDisabled = false;
  let setupRequired;
  let setupTokenRequired;
  if (env.DISABLE_SIGNUPS === 'true') {
    let supabase = null;
    try { supabase = getClient(); } catch { /* ownerExists falls back */ }
    const hasToken = Boolean(configuredSetupToken(env));
    // On error, don't lock the owner out (report no owner yet; if a token is configured
    // the API still refuses anyone without it).
    const hasOwner = await ownerExists(supabase, { env, fallback: false });
    signupsDisabled = hasToken ? true : hasOwner;
    setupRequired = !hasOwner;
    setupTokenRequired = hasToken && !hasOwner;
  }
  return {
    signupsDisabled,
    googleEnabled: Boolean(env.GOOGLE_CLIENT_ID),
    // Which auth provider this API verifies tokens with (GET-577). The frontend
    // picks its own at build time; this lets it tell a mismatched build apart.
    authProvider: resolveAuthProviderName(env),
    ...(setupRequired !== undefined && { setupRequired }),
    ...(setupTokenRequired !== undefined && { setupTokenRequired }),
  };
}
