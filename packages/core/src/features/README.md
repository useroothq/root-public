# core `src/features/`

Was `src/cloud/` until GET-1722 (2026-12-02): every feature is open source now, so this folder ships
in the open-source edition like the rest of core. Only pricing, billing and running Root Cloud stay
private, in `src/hosted/` (dropped by the export).

What is here: turning the learned ICP scorer on (`learnedIcpScorer` in `index.ts`, the model itself
is in `src/icp/`), contrastive signal discovery (`discovery.ts`), the revenue forecast roll-up
(`forecast.ts`), workspace signals (`customSignals.mjs`), the built-in drafters' email voice
(`emailVoice.mjs`), Slack and WhatsApp ingestion and identity, and the meeting bot. RevBoxes and the
Job Builder are gone (GET-1763); `retiredBoxJobs.mjs` keeps their leftover jobs from running. The API and worker import it as `@useroothq/core/features`.

`src/hosted/accountHealthMap.ts` holds one hosted HubSpot portal's account-health property names, so
it stays private; `integrations/crm/accountHealth.ts` loads it when it exists and uses its generic
default map otherwise.

Their tables are in `supabase/migrations` (they were in `supabase/cloud/` until GET-1722).
