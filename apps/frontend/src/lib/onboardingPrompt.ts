/** What a person pastes into their agent once it is connected (GET-1428). The server's own
 *  instructions (my_desk, the GTM Brain) do the rest, so the prompt stays a sentence a person would write. */
// GET-1465: the agent follows our onboarding file (apps/frontend/public/onboarding.md), Pancake-style.
// The app hands over to the agent for the first GTM audit: wherever a person starts, the audit comes
// next (whoami's next_steps). The file is served by this app, so a self-hosted Root points at its own.
// Its own module (GET-1735) so the welcome on Home can use it without loading the /welcome page.
const APP_ORIGIN = typeof window !== "undefined" ? window.location.origin : "https://app.useroothq.com";
export const ONBOARDING_PROMPT = `Set up Root with me and run our first GTM audit, following ${APP_ORIGIN}/onboarding.md`;
