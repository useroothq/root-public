// Live, READ-ONLY lookup into the connected CRM.
//
// Everything else the agent reads comes from the graph — Root's resolved copy, refreshed
// by crmSync every 15 minutes. That is the right default: it carries identity resolution
// and provenance, and it is the same answer twice in a row. But it cannot answer
// "what does HubSpot say RIGHT NOW", and it has nothing at all for a record that has
// not synced yet. This is the door for those two questions.
//
// ⚠️ READ-ONLY BY CONSTRUCTION. Every call here is a GET, or a POST to HubSpot's
// /search endpoint (which is a read — HubSpot models search as a POST because the
// filter goes in the body). There is deliberately NO create, update, associate or
// delete in this module, and none should be added: the agent reads the CRM and writes
// to the GRAPH (via `record`), so Root never becomes a thing that silently edits the
// customer's system of record. If a write to HubSpot is ever wanted it belongs behind
// an explicit propose/approve path, like email sending, not here.

import { decrypt } from '../providers/crypto.mjs';

const HUBSPOT_RETRYABLE = new Set([429, 500, 502, 503, 504]);

/** Mirrors core's internal hubspotFetch: bounded retry on 429/5xx, honouring retry-after. */
async function hubspotFetch(url, init = {}, token) {
  const headers = { ...(init.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  let last = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { ...init, headers });
    if (!HUBSPOT_RETRYABLE.has(res.status)) return res;
    last = res;
    if (attempt === 3) break;
    const retryAfter = Number(res.headers.get('retry-after'));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 15_000)
      : 1_000 * Math.pow(2, attempt);
    await new Promise(r => setTimeout(r, waitMs));
  }
  return last;
}

/** The workspace's token for a provider, decrypted. Same path fetch_crm_stages uses. */
export async function providerToken(supabase, workspaceId, name) {
  const { data: prov } = await supabase.from('workflow_providers').select('id').eq('name', name).maybeSingle();
  if (!prov?.id) return null;
  const { data: conn } = await supabase.from('workflow_provider_connections')
    .select('encrypted_credentials')
    .eq('workspace_id', workspaceId).eq('provider_id', prov.id)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!conn) return null;
  const creds = {};
  for (const [k, v] of Object.entries(conn.encrypted_credentials || {})) creds[k] = decrypt(v);
  return creds.access_token || creds.api_key || Object.values(creds).find(Boolean) || null;
}

// The properties worth returning per object. Everything HubSpot holds is too much for a
// model's context and most of it is empty; these are the ones a person asks about.
const PROPS = {
  companies: ['name', 'domain', 'industry', 'numberofemployees', 'city', 'country', 'lifecyclestage', 'hs_lead_status', 'annualrevenue'],
  contacts:  ['firstname', 'lastname', 'email', 'jobtitle', 'phone', 'company', 'lifecyclestage', 'hs_lead_status', 'hubspot_owner_id'],
  deals:     ['dealname', 'amount', 'dealstage', 'pipeline', 'closedate', 'hs_deal_stage_probability', 'hubspot_owner_id'],
};
const OBJECTS = new Set(Object.keys(PROPS));

/** Strip HubSpot's empties so the model isn't reading a wall of nulls. */
const clean = (props) => Object.fromEntries(
  Object.entries(props || {}).filter(([, v]) => v !== null && v !== '' && v !== undefined));

/**
 * The deal pipelines and their stages, as HubSpot has them right now — including the
 * display order and which stages HubSpot counts as closed-won/lost.
 */
export async function hubspotPipelines(token) {
  const res = await hubspotFetch('https://api.hubapi.com/crm/v3/pipelines/deals', {}, token);
  if (!res?.ok) throw new Error(`HubSpot pipelines ${res?.status} — ${await res?.text?.().catch(() => '') ?? ''}`);
  const d = await res.json();
  return (d.results ?? []).map(p => ({
    id: p.id,
    label: p.label,
    stages: (p.stages ?? [])
      .slice()
      .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
      .map(s => ({
        id: s.id,
        label: s.label,
        // HubSpot's own view of what the stage MEANS — the bit a stage name alone can't tell you.
        closed_won: s.metadata?.isClosed === 'true' && Number(s.metadata?.probability) === 1,
        closed_lost: s.metadata?.isClosed === 'true' && Number(s.metadata?.probability) === 0,
        probability: s.metadata?.probability ?? null,
      })),
  }));
}

/** Free-text search over one object type. HubSpot models search as a POST; it is a read. */
export async function hubspotSearch(token, object, query, limit = 10) {
  if (!OBJECTS.has(object)) throw new Error(`unsupported object: ${object}`);
  const res = await hubspotFetch(
    `https://api.hubapi.com/crm/v3/objects/${object}/search`,
    {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: String(query), properties: PROPS[object], limit: Math.min(limit, 25) }),
    }, token);
  if (!res?.ok) throw new Error(`HubSpot ${object} search ${res?.status} — ${await res?.text?.().catch(() => '') ?? ''}`);
  const d = await res.json();
  return (d.results ?? []).map(r => ({ id: String(r.id), ...clean(r.properties) }));
}

/** One record by id, with the associations that say who it belongs to. */
export async function hubspotGet(token, object, id) {
  if (!OBJECTS.has(object)) throw new Error(`unsupported object: ${object}`);
  const assoc = object === 'companies' ? 'contacts,deals' : object === 'contacts' ? 'companies,deals' : 'companies,contacts';
  const url = `https://api.hubapi.com/crm/v3/objects/${object}/${encodeURIComponent(id)}`
    + `?properties=${PROPS[object].join(',')}&associations=${assoc}`;
  const res = await hubspotFetch(url, {}, token);
  if (res?.status === 404) return null;
  if (!res?.ok) throw new Error(`HubSpot ${object} get ${res?.status} — ${await res?.text?.().catch(() => '') ?? ''}`);
  const r = await res.json();
  const associations = {};
  for (const [k, v] of Object.entries(r.associations ?? {})) {
    const ids = (v?.results ?? []).map(x => String(x.id ?? x.toObjectId)).filter(Boolean);
    if (ids.length) associations[k] = ids.slice(0, 25);
  }
  return { id: String(r.id), ...clean(r.properties), ...(Object.keys(associations).length ? { associations } : {}) };
}
