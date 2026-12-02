// Read the team's CRM profile from HubSpot now (GET-1381), on demand: the agent's crm_profile with
// refresh, or right after HubSpot connects. The sync does the same on every run from the reads it
// already makes. Two HubSpot calls: the deal pipelines and the deal property list, the same scopes the
// sync uses (crm.objects.deals.read, crm.schemas.deals.read). Kept apart from crmProfile.mjs so the
// sync can import that one without importing itself.
import { fetchPipelineStages, fetchHubspotProperties } from '../integrations/crm/index.js';
import { hubspotToken } from './hubspotVars.mjs';
import { detectCrmProfile, saveDetectedProfile, getCrmProfile } from './crmProfile.mjs';

/** -> { row } (the stored profile after the read) or { error } in words. */
export async function refreshCrmProfile(supabase, workspaceId, { token = null, fetchPipelines = fetchPipelineStages, fetchProperties = fetchHubspotProperties } = {}) {
  const t = token ?? await hubspotToken(supabase, workspaceId).catch(() => null);
  if (!t) return { error: 'HubSpot is not connected.' };
  let pipelines, dealProperties;
  try {
    [pipelines, dealProperties] = await Promise.all([fetchPipelines('hubspot', t), fetchProperties(t, 'deals')]);
  } catch (e) {
    return { error: `HubSpot did not answer: ${String(e?.message ?? e).slice(0, 200)}` };
  }
  await saveDetectedProfile(supabase, workspaceId, detectCrmProfile({ provider: 'hubspot', pipelines, dealProperties }));
  return { row: await getCrmProfile(supabase, workspaceId, 'hubspot') };
}
