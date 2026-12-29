// Promises our side made customers (GET-1856): read for agents, and the records their check reads.
//
// A promise is a fact the read files on the account it was made to (engineV2/file.mjs, kind "promise"):
// category our_commitment, metadata.side 'ours', metadata.promise { deliverable, due_at, due_phrase,
// promised_by, promised_to, promised_to_contact_id }. Our side's, so no buyer view, Insight or task shows it;
// agents read it here (brief lists them first) and through sql. The check (engineV2/promiseCheck.mjs) keeps
// metadata.promise_check on the same fact.

import { listFiles } from '../brain/files.mjs';
import { PROMISE_EARLIER_DAYS } from '../engineV2/promiseCheck.mjs';

const must = ({ data, error }) => { if (error) throw new Error(error.message ?? String(error)); return data ?? []; };
const CRM_SOURCES = ['hubspot', 'pipedrive', 'crm'];

/** A promise fact as agents read it. Pure. */
export function promiseView(c) {
  const v = c?.value ?? {};
  const m = v.metadata ?? {};
  const p = m.promise ?? {};
  const check = m.promise_check ?? null;
  return {
    id: c.id, entity_id: c.entity_id ?? null,
    deliverable: p.deliverable ?? v.content ?? null, fact: v.content ?? null,
    due_at: p.due_at ?? null, due_phrase: p.due_phrase ?? null,
    promised_by: p.promised_by ?? m.speaker ?? null, promised_to: p.promised_to ?? null, promised_to_contact_id: p.promised_to_contact_id ?? null,
    visibility: m.visibility ?? 'shared', owner_user_id: m.owner_user_id ?? null,
    said_at: v.said_at ?? c.valid_from ?? null, source_title: m.source_title ?? null, source_ref: m.source_ref ?? null, quote: m.quote ?? null,
    check: check ? {
      logged: check.logged ?? 'unknown', known_to_delivery: check.known_to_delivery ?? 'unknown',
      on_roadmap: check.on_roadmap ?? 'unknown', delivered: check.delivered ?? 'unknown', why: check.why ?? null,
      evidence: {
        logged: check.logged_evidence ?? [], known_to_delivery: check.known_to_delivery_evidence ?? [],
        on_roadmap: check.on_roadmap_evidence ?? [], delivered: check.delivered_evidence ?? [],
      },
      checked_at: check.checked_at ?? null,
    } : null,
  };
}

const PROMISE_COLS = 'id, entity_id, value, valid_from, computed_at';
const promiseRows = (sb, ws, ids) => sb.from('claims').select(PROMISE_COLS).eq('workspace_id', ws).in('entity_id', ids)
  .is('invalid_at', null).like('property', 'note.%').eq('value->>category', 'our_commitment').order('valid_from', { ascending: false }).order('id').limit(500);

/** The account a person works at now (works_at), or null. */
async function companyOfPerson(sb, ws, personId) {
  const rows = must(await sb.from('relationships').select('to_entity_id').eq('workspace_id', ws).eq('from_entity_id', personId)
    .eq('type', 'works_at').is('valid_to', null).limit(1));
  return rows[0]?.to_entity_id ?? null;
}
/** A company's people (works_at). */
async function peopleOf(sb, ws, companyId) {
  return must(await sb.from('relationships').select('from_entity_id').eq('workspace_id', ws).eq('to_entity_id', companyId)
    .eq('type', 'works_at').limit(1000)).map(r => r.from_entity_id);
}

/**
 * The promises made to an entity, newest first. A company: every promise on it. A person: those on them,
 * and those on their account made to them (the API resolves a deal to its account first). One from a conversation kept private
 * (metadata.visibility 'personal') only for its owner, viewerId.
 */
export async function promisesFor(sb, ws, entity, { viewerId = null } = {}) {
  if (!entity?.id) return [];
  let ids = [entity.id];
  let person = null;
  if (entity.type === 'person') {
    person = entity.id;
    const co = await companyOfPerson(sb, ws, entity.id);
    if (co) ids.push(co);
  }
  const rows = must(await promiseRows(sb, ws, ids));
  return rows
    .filter(c => !person || c.entity_id === person || c.value?.metadata?.promise?.promised_to_contact_id === person)
    .map(promiseView)
    // From a conversation kept private: its owner's alone.
    .filter(p => p.visibility !== 'personal' || (viewerId && p.owner_user_id === viewerId))
    .sort((a, b) => String(b.said_at ?? '').localeCompare(String(a.said_at ?? '')));
}

/** Every promise in the workspace, for the check's nightly pass. */
export async function listPromiseClaims(sb, ws, { limit = 5000 } = {}) {
  const out = [];
  for (let from = 0; from < limit; from += 500) {
    const page = must(await sb.from('claims').select(PROMISE_COLS).eq('workspace_id', ws).is('invalid_at', null).like('property', 'note.%')
      .not('value->metadata->promise', 'is', null).order('computed_at', { ascending: false }).order('id').range(from, Math.min(from + 500, limit) - 1));
    out.push(...page);
    if (page.length < 500) break;
  }
  return out;
}

const crmText = (o) => {
  const v = o.value ?? {};
  return [v.title, v.subject, v.summary ?? v.body ?? v.text ?? v.description].filter(x => typeof x === 'string' && x.trim()).join(' · ');
};

/**
 * What the check reads for one promise fact, before numbering: the account's facts said since the promise
 * (both sides, every person on the account), its CRM records (notes, calls, tasks the CRM holds), and the
 * Brain's files (team files only). Returns { promise, account, facts, crm, brainFiles }.
 */
export async function loadPromiseEvidence(sb, ws, claim) {
  const v = claim.value ?? {};
  const m = v.metadata ?? {};
  const said = v.said_at ?? claim.valid_from ?? null;
  const ent = must(await sb.from('entities').select('id, type').eq('workspace_id', ws).eq('id', claim.entity_id).limit(1))[0] ?? null;
  const companyId = ent?.type === 'company' ? ent.id : await companyOfPerson(sb, ws, claim.entity_id);
  const people = companyId ? await peopleOf(sb, ws, companyId) : [];
  const deals = companyId ? must(await sb.from('relationships').select('from_entity_id').eq('workspace_id', ws).eq('to_entity_id', companyId)
    .eq('type', 'belongs_to').limit(200)).map(r => r.from_entity_id) : [];
  const ids = [...new Set([claim.entity_id, companyId, ...people, ...deals].filter(Boolean))];
  const account = companyId ? must(await sb.from('companies').select('name').eq('workspace_id', ws).eq('id', companyId).limit(1))[0]?.name ?? null : null;

  const factRows = [];
  for (let i = 0; i < ids.length; i += 100) {
    let q = sb.from('claims').select('id, value, valid_from').eq('workspace_id', ws).in('entity_id', ids.slice(i, i + 100)).is('invalid_at', null)
      .like('property', 'note.%').is('value->metadata->>doc_type', null).order('valid_from', { ascending: false }).order('id').limit(3000);
    // From a while before the promise: our side's earlier words about what we build and plan say whether it is on the roadmap.
    if (said && Number.isFinite(Date.parse(said))) q = q.gte('valid_from', new Date(Date.parse(said) - PROMISE_EARLIER_DAYS * 86_400_000).toISOString());
    factRows.push(...must(await q));
  }
  // Never a fact from a conversation kept private (its owner's alone): what the check cites is kept on
  // the promise, which the whole team reads. One the promise's own owner kept private stays theirs.
  const owner = m.owner_user_id ?? null;
  const privateOk = m.visibility === 'personal';
  const facts = factRows.filter(r => r.id !== claim.id)
    .filter(r => r.value?.metadata?.visibility !== 'personal' || (privateOk && owner && r.value?.metadata?.owner_user_id === owner)).map(r => ({
    id: r.id, at: r.value?.said_at ?? r.valid_from ?? null, side: r.value?.metadata?.side === 'ours' ? 'ours' : 'theirs',
    speaker: r.value?.metadata?.speaker ?? null, text: r.value?.content ?? null, quote: r.value?.metadata?.quote ?? null,
    source_title: r.value?.metadata?.source_title ?? null,
  }));

  const crm = [];
  for (let i = 0; i < ids.length; i += 100) {
    const obs = must(await sb.from('observations').select('id, property, value, observed_at, source').eq('workspace_id', ws)
      .in('entity_id', ids.slice(i, i + 100)).in('source', CRM_SOURCES).eq('kind', 'event').order('observed_at', { ascending: false }).order('id').limit(500));
    for (const o of obs) crm.push({ id: o.id, at: o.observed_at, kind: String(o.property).replace(/^interaction\./, '').replace(/_/g, ' '), text: crmText(o) });
  }
  // The CRM's own tasks, mirrored as action items whose source is the CRM.
  for (let i = 0; i < ids.length; i += 100) {
    const tasks = must(await sb.from('claims').select('id, value, valid_from').eq('workspace_id', ws).in('entity_id', ids.slice(i, i + 100))
      .is('invalid_at', null).like('property', 'action_item.%').order('id').limit(500));
    for (const t of tasks) {
      const src = String(t.value?.source_id ?? t.value?.source ?? '');
      if (!CRM_SOURCES.some(s => src.toLowerCase().includes(s))) continue;
      crm.push({ id: t.id, at: t.value?.created_at ?? t.valid_from ?? null, kind: 'task', text: t.value?.title ?? null });
    }
  }

  const brainFiles = (await listFiles(sb, ws, {}).catch(() => [])).map(f => ({ path: f.path, body: f.body }));
  const promise = {
    claim_id: claim.id, ...(m.promise ?? {}), fact: v.content ?? null, said_at: said,
    source_title: m.source_title ?? null, quote: m.quote ?? null,
  };
  return { promise, account, facts, crm, brainFiles };
}

/** Keep a check on the promise fact (metadata.promise_check), nothing else changed. */
export async function savePromiseCheck(sb, ws, claimId, check) {
  const row = must(await sb.from('claims').select('value').eq('workspace_id', ws).eq('id', claimId).limit(1))[0];
  if (!row) return false;
  const value = { ...(row.value ?? {}), metadata: { ...(row.value?.metadata ?? {}), promise_check: check } };
  must(await sb.from('claims').update({ value }).eq('workspace_id', ws).eq('id', claimId).select('id'));
  return true;
}
