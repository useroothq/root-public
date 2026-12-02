// The Data model (GET-1617) for the preview: the built-in Companies, People and Deals as the API
// lists them (lib/fieldRegistry's objectList), and four HubSpot object types the sync keeps in the
// warehouse with their rows, invented. PREVIEW_NO_CRM=1 answers no synced tables, which is what a workspace without
// a CRM connection sees (the "Connect HubSpot" state).
import { linkList, objectList } from "../../../api/src/lib/fieldRegistry.mjs";

const RECORDS = { company: 20, person: 22, deal: 9 };
/** Companies, People and Deals with their standard fields and a record count each. */
export const builtInObjects = () => objectList().filter((o) => o.standard).map((o) => ({ ...o, records: RECORDS[o.key] ?? null }));
/** The links the product keeps itself (works at, belongs to, stakeholder of, subsidiary of). */
export const builtInLinks = () => linkList();
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();

const TABLES = [
  { provider: "hubspot", object_type: "companies", rows: 18, keys: ["annualrevenue", "city", "country", "createdate", "domain", "hs_lastmodifieddate", "hubspot_owner_id", "industry", "lifecyclestage", "name", "numberofemployees", "phone"] },
  { provider: "hubspot", object_type: "contacts", rows: 21, keys: ["company", "createdate", "email", "firstname", "hs_lastmodifieddate", "hs_lead_status", "hubspot_owner_id", "jobtitle", "lastname", "lifecyclestage", "phone"] },
  { provider: "hubspot", object_type: "deals", rows: 9, keys: ["amount", "closedate", "createdate", "deal_currency_code", "dealname", "dealstage", "hs_lastmodifieddate", "hubspot_owner_id", "pipeline"] },
  { provider: "hubspot", object_type: "calls", rows: 146, keys: ["hs_call_direction", "hs_call_duration", "hs_call_status", "hs_call_title", "hs_timestamp", "hubspot_owner_id"] },
].map((t) => ({ ...t, fields: t.keys.length, last_fetched_at: ago(2) }));

// The rows behind those tables, invented, so /data/hubspot:<type> has a grid to page, sort and search.
const COMPANIES = ["Harborline Freight", "Fernpoint Clinics", "Brightwell Labs", "Cobalt Ridge", "Marlow Analytics", "Tidewater Supply",
  "Quarry Lane", "Juniper Works", "Alder and Finch", "Saltmarsh Media", "Kestrel Robotics", "Bramble Health", "Orchard Row", "Pinecrest Legal",
  "Wexford Labs", "Ashgrove Retail", "Lumen Desk", "Copperfield Energy"];
const FIRST = ["Dana", "Leo", "Mira", "Bram", "Priya", "Owen", "Tess", "Ravi", "Nadia", "Elliot", "June", "Hugo", "Ines", "Kai", "Lena", "Marco", "Nora", "Pia", "Sam", "Theo", "Vera"];
const LAST = ["Whitlock", "Marsh", "Holt", "Okafor", "Nair", "Reyes", "Castellan", "Lindqvist", "Brandt", "Moreau", "Sato"];
const STAGES = ["appointmentscheduled", "qualifiedtobuy", "presentationscheduled", "decisionmakerboughtin", "contractsent", "closedwon", "closedlost"];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const day = (d) => new Date(Date.UTC(2026, 10, 27) - d * 864e5).toISOString();
const ROWS = {
  companies: COMPANIES.map((name, i) => ({ name, domain: `${slug(name)}.example`, industry: ["Logistics", "Health", "Software", "Retail", "Energy"][i % 5], city: ["Hamburg", "Austin", "Leeds", "Lyon", "Denver"][i % 5], country: ["Germany", "United States", "United Kingdom", "France"][i % 4], lifecyclestage: i % 3 ? "customer" : "opportunity", numberofemployees: String(40 + i * 37), annualrevenue: String(2_000_000 + i * 750_000), createdate: day(400 - i * 9), hs_lastmodifieddate: day(i), hubspot_owner_id: String(9100 + (i % 3)), phone: `+1 555 01${String(i).padStart(2, "0")}` })),
  contacts: Array.from({ length: 21 }, (_, i) => { const c = COMPANIES[i % COMPANIES.length]; const f = FIRST[i % FIRST.length]; const l = LAST[i % LAST.length]; return { firstname: f, lastname: l, email: `${slug(f)}.${slug(l)}@${slug(c)}.example`, company: c, jobtitle: ["VP Sales", "Head of RevOps", "CFO", "Sales Manager", "Founder"][i % 5], lifecyclestage: i % 4 ? "salesqualifiedlead" : "customer", hs_lead_status: i % 2 ? "OPEN" : "CONNECTED", createdate: day(300 - i * 5), hs_lastmodifieddate: day(i), hubspot_owner_id: String(9100 + (i % 3)), phone: "" }; }),
  deals: Array.from({ length: 9 }, (_, i) => ({ dealname: `${COMPANIES[i]} · ${["Pilot", "Platform", "Expansion"][i % 3]}`, amount: String(6000 + i * 4500), dealstage: STAGES[i % STAGES.length], pipeline: "default", closedate: day(-30 + i * 11), createdate: day(120 - i * 7), deal_currency_code: "USD", hs_lastmodifieddate: day(i), hubspot_owner_id: String(9100 + (i % 3)) })),
  calls: Array.from({ length: 146 }, (_, i) => ({ hs_call_title: `${["Discovery", "Pricing review", "Security review", "Check-in", "Renewal"][i % 5]} with ${COMPANIES[i % COMPANIES.length]}`, hs_call_direction: i % 3 ? "OUTBOUND" : "INBOUND", hs_call_duration: String((8 + (i % 40)) * 60000), hs_call_status: i % 9 ? "COMPLETED" : "NO_ANSWER", hs_timestamp: day(i * 0.6), hubspot_owner_id: String(9100 + (i % 3)) })),
};
const NAME_KEYS = ["name", "domain", "dealname", "email", "firstname", "lastname", "company", "hs_call_title"];

function syncedRowsPage(type, q) {
  const all = (ROWS[type] ?? []).map((properties, i) => ({ id: String(30_000 + i), properties, updated_at: properties.hs_lastmodifieddate ?? properties.hs_timestamp ?? null, archived: false }));
  const keys = [...new Set(all.flatMap((r) => Object.keys(r.properties)))].sort();
  const term = (q.get("q") ?? "").trim().toLowerCase();
  let rows = term ? all.filter((r) => NAME_KEYS.some((k) => String(r.properties[k] ?? "").toLowerCase().includes(term))) : all;
  const sort = keys.includes(q.get("sort") ?? "") ? q.get("sort") : null;
  const dir = q.get("dir") === "asc" ? "asc" : "desc";
  const val = (r) => (sort ? String(r.properties[sort] ?? "") : r.updated_at ?? "");
  rows = [...rows].sort((a, b) => (val(a) < val(b) ? -1 : val(a) > val(b) ? 1 : 0) * (dir === "asc" ? 1 : -1));
  const limit = Math.min(200, Number(q.get("limit")) || 50), offset = Math.max(0, Number(q.get("offset")) || 0);
  return { provider: "hubspot", object_type: type, rows: rows.slice(offset, offset + limit), total: rows.length, keys, limit, offset, sort, dir };
}

// History (GET-1173): two changes, one from the app and one from an agent.
const VERSIONS = [
  { id: "v2", created_at: ago(5), summary: "Added Found as on ICP buyers", note: null, via: "agent", actor_user_id: null, changes: [], reverts: null, undone_by: null, undoable: true },
  { id: "v1", created_at: ago(30), summary: "Added ICP buyers with Title, Company and Domain", note: null, via: "settings", actor_user_id: null, changes: [], reverts: null, undone_by: null, undoable: true },
];

export const dataModelRoutes = [
  ["GET", /^\/api\/fields\/versions$/, () => ({ set_up: true, versions: VERSIONS })],
  ["GET", /^\/api\/data-model\/synced\/hubspot\/([a-z_]+)\/rows$/, (m, q) => (process.env.PREVIEW_NO_CRM === "1" ? { rows: [], total: 0, keys: [] } : syncedRowsPage(m[1], q))],
  ["GET", /^\/api\/data-model\/synced$/, () => (process.env.PREVIEW_NO_CRM === "1"
    ? { tables: [], runs: {} }
    : { tables: TABLES, runs: { hubspot: { status: "success", started_at: ago(2.1), finished_at: ago(2) } } })],
];
