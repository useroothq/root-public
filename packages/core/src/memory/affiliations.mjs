// Who works where, as memory heard it (GET-1359).
//
// "Rhea is leaving the company" used to change one topic's beliefs and nothing else: the person's
// record kept its label, the company still listed them, Key people showed them with no mark and their
// open tasks stayed under their name. This file reads the change as a change to the PERSON.
//
// Detection rides on the topics reader (topics.mjs buildAssignPrompt): the model that already reads
// every fact to give it a topic also returns a "job" object for the few facts that say someone left,
// joined, moved or changed role. No extra model call. Code then resolves the person and the company to
// records and writes one row per change into entity_affiliations: a dated log, never edited.
//
// Where someone stands is FOLDED from that log at read time, per viewer: the newest change that this
// viewer may see wins (said order, not import order, as beliefs do). A change heard on a private call
// (fact metadata visibility 'personal') is its owner's alone, the same rule as the fact (factVisible).
//
// The CRM-shaped works_at link in `relationships` is left alone: it has one row per person and company,
// no source or privacy, and the contacts view, the company_id trigger and CRM sync all read it. A
// private fact must never end a link everyone sees.

const must = ({ data, error }) => { if (error) throw error; return data ?? []; };
const clean = (s, n = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const lower = (s) => clean(s, 200).toLowerCase();

export const JOB_CHANGES = ['left', 'joined', 'moved', 'role'];

/** A company name as a key: lower case, no punctuation, no legal suffix ("Harborline, Inc." → "harborline"). Pure. */
export function companyKey(name) {
  return lower(name).normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\b(inc|incorporated|ltd|limited|llc|gmbh|ag|corp|corporation|co|company|plc|sa|bv|ug|pty)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

/**
 * The "job" object from the topics reply, validated (GET-1359). Null when it is not a usable change:
 * no person, an unknown change, or no company to attach it to. Pure.
 *   { person, change: left|joined|moved|role, company, to, role, was }
 */
export function normJob(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const change = lower(raw.change);
  if (!JOB_CHANGES.includes(change)) return null;
  const person = clean(raw.person, 80);
  const company = clean(raw.company, 80) || null;
  const to = clean(raw.to, 80) || null;
  if (!person) return null;
  if (change === 'moved' ? !(company || to) : !company) return null;
  return { person, change, company, to: change === 'moved' ? to : null, role: clean(raw.role, 60) || null, was: clean(raw.was, 60) || null };
}

/**
 * One job change as the rows it writes, per company: what changed and where it leaves them. Pure.
 * Moving from A to B is leaving A and joining B; a role change keeps them there in the new role.
 */
export function jobEvents(job) {
  if (!job) return [];
  const left = (company, role) => ({ company, change: 'left', status: 'former', role, previous_role: null });
  const joined = (company, role) => ({ company, change: 'joined', status: 'current', role, previous_role: null });
  switch (job.change) {
    case 'left': return [left(job.company, job.was ?? job.role)];
    case 'joined': return [joined(job.company, job.role)];
    case 'moved': return [...(job.company ? [left(job.company, job.was)] : []), ...(job.to ? [joined(job.to, job.role)] : [])];
    case 'role': return [{ company: job.company, change: 'role', status: 'current', role: job.role, previous_role: job.was }];
    default: return [];
  }
}

const nameKeys = (n) => {
  const full = lower(n).replace(/[^\p{L}\p{N} '-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return { full, first: full.split(' ')[0] ?? '' };
};
const sameName = (a, b) => {
  const x = nameKeys(a), y = nameKeys(b);
  if (!x.full || !y.full) return false;
  if (x.full === y.full) return true;
  // "Rhea" against "Rhea Calder": a bare first name matches the record's first name.
  return (!x.full.includes(' ') || !y.full.includes(' ')) && x.first.length >= 3 && x.first === y.first;
};

/**
 * The person record a job change is about. The record the fact is on when the name is theirs, else a
 * person the fact names (fact_entities), else the one person in the workspace with that full name.
 * Null when it is not certain: a wrong record is worse than none. Pure.
 * `records`: [{ id, name, kind: 'person'|'company' }], `linked`: record ids the fact names.
 */
export function resolvePerson(name, { self = null, records = [], linked = [] } = {}) {
  const people = records.filter(r => r.kind === 'person');
  if (self?.kind === 'person' && sameName(name, self.name)) return self.id;
  const named = people.filter(r => linked.includes(r.id) && sameName(name, r.name));
  if (named.length === 1) return named[0].id;
  if (!clean(name).includes(' ')) return null;
  const full = people.filter(r => nameKeys(r.name).full === nameKeys(name).full);
  return full.length === 1 ? full[0].id : null;
}

/** The company record a name is, by key (name or domain stem), when exactly one fits. Pure. */
export function resolveCompany(name, { self = null, records = [] } = {}) {
  const k = companyKey(name);
  if (!k) return null;
  if (self?.kind === 'company' && (companyKey(self.name) === k || companyKey(String(self.domain ?? '').split('.')[0]) === k)) return self.id;
  const hits = records.filter(r => r.kind === 'company' && (companyKey(r.name) === k || (r.domain && companyKey(String(r.domain).split('.')[0]) === k)));
  return hits.length === 1 ? hits[0].id : null;
}

/** Who may see a change: the fact's own rule (visibility 'personal' is its owner's alone). Pure. */
export function changeVisibility(metadata) {
  const personal = metadata?.visibility === 'personal';
  return { visibility: personal ? 'personal' : 'shared', owner_user_id: personal && typeof metadata?.owner_user_id === 'string' ? metadata.owner_user_id : null };
}

/**
 * The rows one fact's job change writes. `fact` is { id, said_at, metadata }. Pure.
 */
export function affiliationRows(ws, { personId, job, fact, resolve = () => null }) {
  if (!personId || !job) return [];
  const vis = changeVisibility(fact.metadata);
  return jobEvents(job).filter(e => companyKey(e.company)).map(e => ({
    workspace_id: ws, person_entity_id: personId,
    company_entity_id: resolve(e.company), company_name: clean(e.company, 120), company_key: companyKey(e.company),
    change: e.change, status: e.status, role: e.role ?? null, previous_role: e.previous_role ?? null,
    said_at: fact.said_at ?? new Date().toISOString(), source_claim_id: fact.id,
    source_kind: fact.metadata?.source_kind === 'note' ? 'note' : 'fact',
    ...vis,
  }));
}

const missingTable = (error) => error && (error.code === '42P01' || error.code === 'PGRST205' || /entity_affiliations/.test(String(error.message ?? '')) && /does not exist|schema cache/.test(String(error.message ?? '')));

/**
 * Write the job changes one topics batch found. `assignments` come from parseAssign (each may carry a
 * `job`), `batch` the facts it read. Idempotent: reading a fact again writes nothing new. Never fails
 * the consolidation: before the migration is applied it does nothing. Returns rows written.
 */
export async function recordJobChanges(db, ws, { batch, assignments, self = null, records = [], linkedByFact = new Map(), log = () => {}, onRows = () => {} }) {
  const factOf = new Map(batch.map(f => [f.id, f]));
  const rows = [];
  for (const a of assignments) {
    if (!a.job) continue;
    const fact = factOf.get(a.id);
    if (!fact) continue;
    const personId = resolvePerson(a.job.person, { self, records, linked: linkedByFact.get(a.id) ?? [] });
    if (!personId) { log(`job change not filed: no single record for "${a.job.person}"`); continue; }
    rows.push(...affiliationRows(ws, { personId, job: a.job, fact, resolve: (name) => resolveCompany(name, { self, records }) }));
  }
  if (!rows.length) return 0;
  const { error } = await db.from('entity_affiliations')
    .upsert(rows, { onConflict: 'workspace_id,source_claim_id,person_entity_id,company_key,change', ignoreDuplicates: true });
  if (missingTable(error)) { log('entity_affiliations is not set up yet'); return 0; }
  if (error) throw error;
  try { await onRows(rows); } catch (err) { log(`after job changes: ${err.message}`); }
  return rows.length;
}

// ---- Reading ----

const SELECT = 'id, person_entity_id, company_entity_id, company_name, company_key, change, status, role, previous_role, said_at, source_claim_id, source_kind, visibility, owner_user_id, created_at';

/** The change log for these people and/or companies (by id or name key). Empty before the migration. */
export async function loadAffiliations(db, ws, { personIds = null, companyIds = null, companyKeys = null } = {}) {
  const out = new Map();
  const add = (rows) => rows.forEach(r => out.set(r.id, r));
  const read = async (col, ids) => {
    for (let i = 0; i < ids.length; i += 200) {
      const res = await db.from('entity_affiliations').select(SELECT).eq('workspace_id', ws).is('archived_at', null).in(col, ids.slice(i, i + 200)).limit(5000);
      if (missingTable(res.error)) return false;
      add(must(res));
    }
    return true;
  };
  if (personIds === null && companyIds === null && companyKeys === null) {
    const res = await db.from('entity_affiliations').select(SELECT).eq('workspace_id', ws).is('archived_at', null).limit(10000);
    if (missingTable(res.error)) return [];
    return must(res);
  }
  if (personIds?.length && !await read('person_entity_id', [...new Set(personIds)])) return [];
  if (companyIds?.length && !await read('company_entity_id', [...new Set(companyIds)])) return [];
  const keys = [...new Set((companyKeys ?? []).filter(Boolean))];
  if (keys.length && !await read('company_key', keys)) return [];
  return [...out.values()];
}

/**
 * Where each person stands, from the change log rows this viewer may see. Pure.
 * `canSee({ visibility, owner_user_id })` is the viewer's rule (factVisible).
 * Returns Map personId → [{ company_entity_id, company_name, company_key, status, role, previous_role,
 *   started_at, ended_at, changed_at, source: { claim_id, said_at, kind } }], current first.
 */
export function foldAffiliations(rows, canSee = () => true) {
  const groups = new Map();
  for (const r of rows ?? []) {
    if (!canSee({ visibility: r.visibility, owner_user_id: r.owner_user_id })) continue;
    const k = `${r.person_entity_id}|${r.company_key}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const out = new Map();
  for (const list of groups.values()) {
    list.sort((a, b) => String(a.said_at).localeCompare(String(b.said_at)) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
    const last = list[list.length - 1];
    const lastRole = [...list].reverse().find(r => r.role)?.role ?? null;
    const firstIn = list.find(r => r.status === 'current');
    const a = {
      company_entity_id: [...list].reverse().find(r => r.company_entity_id)?.company_entity_id ?? null,
      company_name: last.company_name, company_key: last.company_key,
      status: last.status === 'former' ? 'former' : 'current',
      role: last.role ?? lastRole,
      previous_role: last.change === 'role' ? last.previous_role ?? null : null,
      started_at: firstIn?.change === 'joined' ? firstIn.said_at : null,
      ended_at: last.status === 'former' ? last.said_at : null,
      changed_at: last.said_at,
      source: { claim_id: last.source_claim_id, said_at: last.said_at, kind: last.source_kind ?? 'fact' },
    };
    const p = last.person_entity_id;
    out.set(p, [...(out.get(p) ?? []), a]);
  }
  for (const [p, list] of out) {
    out.set(p, list.sort((x, y) => (x.status === y.status ? String(y.changed_at).localeCompare(String(x.changed_at)) : x.status === 'current' ? -1 : 1)));
  }
  return out;
}

/** The short label a record shows: "Former co-founder · left Nov 2026", "Advisor · since Nov 2026". Pure. */
export function affiliationLabel(a) {
  const month = (iso) => { const t = iso ? new Date(iso) : null; return t && !Number.isNaN(t.getTime()) ? t.toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : null; };
  const role = a.role ? a.role[0].toUpperCase() + a.role.slice(1) : null;
  if (a.status === 'former') {
    const what = role ? `Former ${a.role.toLowerCase()}` : `Left ${a.company_name}`;
    const when = month(a.ended_at);
    return role ? `${what}${when ? ` · left ${when}` : ''}` : `${what}${when ? ` · ${when}` : ''}`;
  }
  const when = month(a.previous_role ? a.changed_at : a.started_at);
  return `${role ?? a.company_name}${when ? ` · since ${when}` : ''}`;
}

/** Did this person leave the company with this key? (A former link and no current one there.) Pure. */
export function leftCompany(folded, personId, key) {
  if (!key) return null;
  const a = (folded.get(personId) ?? []).find(x => x.company_key === key);
  return a && a.status === 'former' ? a : null;
}

/** People who left every company memory has them at (a former link, no current one). Pure. */
export function departed(folded) {
  const out = new Map();
  for (const [p, list] of folded) {
    if (list.length && list.every(a => a.status === 'former')) out.set(p, list[0]);
  }
  return out;
}

/**
 * A topic's people with `left: true` when they left the company the topic is named after (GET-1359):
 * "Harborline"'s Key people mark the co-founder who left Harborline. Pure; returns new points.
 */
export function markLeft(points, folded, topicName) {
  const key = companyKey(topicName);
  return points.map(p => ({ ...p, from: (p.from ?? []).map(f => {
    const a = leftCompany(folded, f.id, key);
    return a ? { ...f, left: true, left_at: a.ended_at } : f;
  }) }));
}

/**
 * The lines a topic page writer reads about people who left or changed role (GET-1359). Only changes
 * everyone may see: the page is shared, so a private one never shapes it. Pure.
 * `names` Map id → name. Returns [{ person, company, change, role, previous_role, at }].
 */
export function departureContext(folded, names = new Map(), { keys = null, people = null } = {}) {
  const out = [];
  for (const [p, list] of folded) {
    for (const a of list) {
      if (a.status !== 'former' && !a.previous_role) continue;
      if (keys && people && !keys.has(a.company_key) && !people.has(p)) continue;
      out.push({ person: names.get(p) ?? null, company: a.company_name, change: a.status === 'former' ? 'left' : 'role', role: a.role, previous_role: a.previous_role, at: a.changed_at });
    }
  }
  return out.filter(d => d.person).sort((x, y) => String(y.at).localeCompare(String(x.at))).slice(0, 20);
}
