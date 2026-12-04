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

// ─── Attio ──────────────────────────────────────────────────────────────────
//
// The other CRM this workspace family actually uses. Attio's query API is a POST to
// /records/query — a read, like HubSpot's search. Field shapes verified against a live
// workspace rather than guessed: every value is an array of versioned entries, so the
// current value is [0], and which sub-key holds it depends on the attribute type.

/** Attio wraps every attribute as an array of versioned values. This is "the value now".
 *  Every shape below was read off a live record, not guessed — a personal name is NOT
 *  `value` (that is a company name), and an email is `original_email_address`. Getting
 *  either wrong returns null silently, which reads as "Attio has no data" rather than
 *  "we looked in the wrong field". */
const attioVal = (rec, field) => {
  const v = rec?.values?.[field]?.[0];
  if (!v) return null;
  // personal-name: full_name, else first + last.
  if (v.full_name || v.first_name || v.last_name) {
    return v.full_name || [v.first_name, v.last_name].filter(Boolean).join(' ') || null;
  }
  return v.value                       // text, company name
      ?? v.domain                      // domains
      ?? v.email_address ?? v.original_email_address   // email_addresses
      ?? v.status?.title               // status / stage
      ?? v.currency_value              // currency
      ?? v.option?.title               // select
      ?? v.target_record_id            // reference (company on a person)
      ?? v.phone_number
      ?? null;
};

const ATTIO_SHAPE = {
  companies: (r) => ({ name: attioVal(r, 'name'), domain: attioVal(r, 'domains'), description: attioVal(r, 'description'), location: attioVal(r, 'primary_location'), linkedin: attioVal(r, 'linkedin') }),
  people:    (r) => ({ name: attioVal(r, 'name'), email: attioVal(r, 'email_addresses'), job_title: attioVal(r, 'job_title'), company: attioVal(r, 'company'), linkedin: attioVal(r, 'linkedin') }),
  deals:     (r) => ({ name: attioVal(r, 'name'), stage: attioVal(r, 'stage'), value: attioVal(r, 'value'), owner: attioVal(r, 'owner') }),
};
// What a person calls it → what Attio calls it.
export const ATTIO_OBJECT = { companies: 'companies', contacts: 'people', people: 'people', deals: 'deals' };

async function attioQuery(apiKey, object, body) {
  const res = await fetch(`https://api.attio.com/v2/objects/${encodeURIComponent(object)}/records/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Attio ${object} ${res.status} — ${(await res.text().catch(() => '')).slice(0, 200)}`);
  return (await res.json())?.data ?? [];
}

/** Free-text search over one Attio object. `$contains` on name is accepted (verified live). */
export async function attioSearch(apiKey, object, query, limit = 10) {
  const slug = ATTIO_OBJECT[object] ?? 'companies';
  const rows = await attioQuery(apiKey, slug, {
    limit: Math.min(limit, 25),
    ...(query ? { filter: { name: { '$contains': String(query) } } } : {}),
  });
  return rows.map(r => ({ id: r.id?.record_id ?? null, ...clean(ATTIO_SHAPE[slug](r)) }));
}

/** One Attio record by its record id. */
export async function attioGet(apiKey, object, id) {
  const slug = ATTIO_OBJECT[object] ?? 'companies';
  const res = await fetch(`https://api.attio.com/v2/objects/${encodeURIComponent(slug)}/records/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Attio ${slug} get ${res.status}`);
  const r = (await res.json())?.data;
  return r ? { id: r.id?.record_id ?? id, ...clean(ATTIO_SHAPE[slug](r)) } : null;
}

/** Attio has no pipeline objects — the ladder is the `stage` attribute's options. */
export async function attioStages(apiKey) {
  const res = await fetch('https://api.attio.com/v2/objects/deals/attributes/stage/statuses', {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) throw new Error(`Attio stages ${res.status}`);
  const d = await res.json();
  return [{ id: 'deals', label: 'Deals', stages: (d?.data ?? []).map(s => ({ id: s.id?.status_id ?? null, label: s.title, closed_won: null, closed_lost: null })) }];
}
