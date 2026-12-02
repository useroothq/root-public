// Who left, joined, moved or changed role, read for one viewer (GET-1359). The change log is
// entity_affiliations (core memory/affiliations.mjs); each change follows the fact it was heard in, so a
// change from someone's private call is only theirs to see (factVisible).

import { affiliations, factVisible, memoryTopics } from '@useroothq/core';

const { loadAffiliations, foldAffiliations, affiliationLabel, companyKey, departed } = affiliations;

const seen = (ctx) => (v) => factVisible(v, ctx);

/** Where the fact behind each change came from, for the ones this viewer may read: Map id → source. */
async function sourcesOf(db, ws, list, ctx) {
  const ids = [...new Set(list.map(a => a.source?.claim_id).filter(Boolean))];
  if (!ids.length) return new Map();
  const facts = await memoryTopics.loadFactsById(db, ws, ids);
  const out = new Map();
  for (const f of facts.values()) {
    if (!factVisible(f.metadata, ctx)) continue;
    out.set(f.id, { fact_id: f.id, said_at: f.said_at, content: f.content, source_title: f.source_title, source_ref: f.source_ref });
  }
  return out;
}

const shape = (a, sources) => ({
  company_id: a.company_entity_id, company_name: a.company_name, status: a.status, role: a.role, previous_role: a.previous_role,
  started_at: a.started_at, ended_at: a.ended_at, changed_at: a.changed_at, label: affiliationLabel(a),
  source: sources.get(a.source?.claim_id) ?? (a.source ? { fact_id: null, said_at: a.source.said_at, kind: a.source.kind } : null),
});

/** A person's companies as memory heard them: { current: [...], former: [...] }, each with its label and source. */
export async function personAffiliations(db, ws, personId, ctx) {
  const folded = foldAffiliations(await loadAffiliations(db, ws, { personIds: [personId] }), seen(ctx));
  const list = folded.get(personId) ?? [];
  const sources = await sourcesOf(db, ws, list, ctx);
  return {
    current: list.filter(a => a.status === 'current').map(a => shape(a, sources)),
    former: list.filter(a => a.status === 'former').map(a => shape(a, sources)),
  };
}

/** The people who left this company: Map personId → their shaped former link. */
export async function companyFormerPeople(db, ws, company, ctx) {
  const key = companyKey(company?.name ?? '') || companyKey(String(company?.domain ?? '').split('.')[0]);
  const rows = await loadAffiliations(db, ws, { companyIds: [company.id], companyKeys: key ? [key] : [] });
  if (!rows.length) return new Map();
  const folded = foldAffiliations(rows, seen(ctx));
  const left = [];
  for (const [p, list] of folded) {
    const a = list.find(x => x.company_entity_id === company.id || (key && x.company_key === key));
    if (a && a.status === 'former') left.push([p, a]);
  }
  const sources = await sourcesOf(db, ws, left.map(([, a]) => a), ctx);
  return new Map(left.map(([p, a]) => [p, shape(a, sources)]));
}

/**
 * Former people split from a company's people list, and what to show for them. Pure.
 * `people` rows carry `id`; returns { current, former } with each former row carrying its link.
 */
export function splitFormer(people, formerById, names = new Map()) {
  const current = people.filter(p => !formerById.has(p.id));
  const known = new Map(people.map(p => [p.id, p]));
  const former = [...formerById].map(([id, a]) => ({
    ...(known.get(id) ?? { id, name: names.get(id) ?? null }),
    status: 'former', role: a.role, left_at: a.ended_at, label: a.label, source: a.source,
  })).sort((x, y) => String(y.left_at ?? '').localeCompare(String(x.left_at ?? '')));
  return { current, former };
}

/**
 * The people this viewer knows have left every company memory has them at, keyed the ways a task names
 * its owner: { byEmail: Map email → change, byName: Map lower full name → change }.
 */
export async function departedOwners(db, ws, ctx) {
  const gone = departed(foldAffiliations(await loadAffiliations(db, ws), seen(ctx)));
  const byEmail = new Map(), byName = new Map();
  if (!gone.size) return { byEmail, byName };
  const { data } = await db.from('contacts').select('id, first_name, last_name, email').eq('workspace_id', ws).in('id', [...gone.keys()]);
  for (const c of data ?? []) {
    const a = gone.get(c.id);
    if (c.email) byEmail.set(String(c.email).trim().toLowerCase(), a);
    const full = [c.first_name, c.last_name].filter(Boolean).join(' ').trim().toLowerCase();
    if (full.includes(' ')) byName.set(full, a);
  }
  return { byEmail, byName };
}

/**
 * Flag a task whose owner left (GET-1359): `owner_left: true` and when. Nothing is reassigned. Pure.
 * A task row has owner_email / owner_name, and an assignee with an email when it is a seat.
 */
export function flagOwnerLeft(row, { byEmail, byName }) {
  const email = String(row.owner_email ?? row.assignee?.email ?? '').trim().toLowerCase();
  const name = String(row.owner_name ?? row.assignee?.name ?? '').trim().toLowerCase();
  const a = (email && byEmail.get(email)) || (name.includes(' ') && byName.get(name)) || null;
  row.owner_left = !!a;
  row.owner_left_at = a ? a.ended_at ?? null : null;
  return row;
}
