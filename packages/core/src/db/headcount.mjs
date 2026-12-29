// A company's headcount, read and backfilled (GET-1838).
//
// Calls and emails file what a company says about its size as a `headcount` state observation on the
// company (engineV2/file.mjs, source `conversation`); a CRM files its employee count on the same
// property under its own source (integrations/crm, companyFacts). Root derives the `headcount` claim
// from them. This reads both side by side for a list of accounts, and files the headcount the facts
// already on file state, from before the reader had the field.
import { recordObservations } from './observations.js';
import { parseHeadcount, headcountObservation, HEADCOUNT_PROPERTY } from '../engineV2/headcount.mjs';

const CHUNK = 100;
const must = ({ data, error }) => { if (error) throw error; return data ?? []; };

/**
 * Each account's headcount: the current value (the derived claim, else the newest observation) and
 * the newest value each source gave ({ source, value, observed_at, source_ref }, newest first).
 * Accounts with none are left out. Never an observation kept private to one member.
 * @returns {Promise<Map<string, { headcount: number | { min: number, max: number }, sources: Array<object> }>>}
 */
export async function headcountByEntity(sb, ws, entityIds) {
  const ids = [...new Set((entityIds ?? []).filter(Boolean))];
  const out = new Map();
  if (!ids.length) return out;
  const claims = new Map();
  const bySource = new Map();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    for (const c of must(await sb.from('claims').select('entity_id, value').eq('workspace_id', ws).eq('property', HEADCOUNT_PROPERTY)
      .is('invalid_at', null).in('entity_id', part))) {
      if (c.value != null) claims.set(c.entity_id, c.value);
    }
    const obs = must(await sb.from('observations').select('entity_id, value, source, observed_at, source_ref').eq('workspace_id', ws)
      .eq('property', HEADCOUNT_PROPERTY).eq('kind', 'state').is('owner_user_id', null).in('entity_id', part)
      .order('observed_at', { ascending: false }).limit(part.length * 20));
    for (const o of obs) {
      if (o.value == null) continue;
      const m = bySource.get(o.entity_id) ?? bySource.set(o.entity_id, new Map()).get(o.entity_id);
      const cur = m.get(o.source);
      if (!cur || Date.parse(o.observed_at) > Date.parse(cur.observed_at)) {
        m.set(o.source, { source: o.source, value: o.value, observed_at: o.observed_at ?? null, source_ref: o.source_ref ?? null });
      }
    }
  }
  for (const id of ids) {
    const sources = [...(bySource.get(id)?.values() ?? [])].sort((a, b) => Date.parse(b.observed_at ?? 0) - Date.parse(a.observed_at ?? 0));
    const headcount = claims.get(id) ?? sources[0]?.value ?? null;
    if (headcount != null) out.set(id, { headcount, sources });
  }
  return out;
}

/**
 * File the headcount the facts already on file state about a company ("About 120 people in Lyon and
 * Turin"), from before the reader had the field. Reads the live facts on company records, keeps the
 * ones whose words give a headcount (parseHeadcount), and files each as the reader would now: a state
 * observation on the company, keyed on its conversation, so running it twice files nothing twice.
 * Facts kept private to one member are skipped. `dry` counts and writes nothing.
 * @returns {Promise<{ companies: number, facts: number, found: number, filed: number, samples: Array<object> }>}
 */
export async function backfillHeadcountFromFacts(sb, ws, { dry = true, pageSize = 1000 } = {}) {
  const companyIds = [];
  for (let from = 0; ; from += pageSize) {
    const rows = must(await sb.from('entities').select('id').eq('workspace_id', ws).eq('type', 'company')
      .order('id', { ascending: true }).range(from, from + pageSize - 1));
    companyIds.push(...rows.map((r) => r.id));
    if (rows.length < pageSize) break;
  }
  const res = { companies: companyIds.length, facts: 0, found: 0, filed: 0, samples: [] };
  const inputs = [];
  for (let i = 0; i < companyIds.length; i += CHUNK) {
    const part = companyIds.slice(i, i + CHUNK);
    const facts = must(await sb.from('claims').select('id, entity_id, value, valid_from').eq('workspace_id', ws)
      .like('property', 'note.%').is('invalid_at', null).in('entity_id', part).limit(20000));
    for (const f of facts) {
      const md = f.value?.metadata ?? {};
      // A buyer's question ("onboarding for a 40-person team"), our own words, a private fact: never.
      if (md.doc_type || md.visibility === 'personal' || md.side === 'ours' || (md.kind && md.kind !== 'learned')) continue;
      res.facts++;
      // The fact's words, then its quote ("We're about 120 people"), as the reader's own path does.
      const value = parseHeadcount(f.value?.content) ?? parseHeadcount(md.quote);
      if (value == null) continue;
      res.found++;
      if (res.samples.length < 10) res.samples.push({ entity_id: f.entity_id, fact: f.value?.content, headcount: value });
      inputs.push(headcountObservation({
        workspaceId: ws, entityId: f.entity_id, value, sourceRef: md.source_ref ?? null, observedAt: f.valid_from ?? null,
        quote: md.quote ?? null, fact: f.value?.content ?? null, speaker: md.speaker ?? null, lines: md.lines ?? null, claimId: f.id,
      }));
    }
  }
  if (!dry && inputs.length) {
    for (let i = 0; i < inputs.length; i += 200) res.filed += await recordObservations(sb, inputs.slice(i, i + 200));
  }
  return res;
}
