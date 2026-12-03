// The AI fills a workspace's own fields from a call (GET-1113). After a call is read, every field
// marked "filled by AI" on its people, its companies, their open deals, and the workspace's own
// records linked to those companies or deals (GET-1115) is asked of the call once.
// A value goes in as an observation pointing at the call (source_ref, and the quote in raw), and the
// claim is derived from it, so a value a person set stays theirs (asserted claims are sticky).
// No AI fields in the workspace: no model call at all.

import { buildAiFieldsPrompt, parseAiFieldsAnswer, recordObservation, recomputeClaim } from '@useroothq/core';
import { createMessage, messageText, pipelineModel } from '../lib/llm.mjs';
import { meterLLM } from '../utils/meterLLM.mjs';

const MAX_LINKED = 10;
const MAX_DEALS = 3;
const CLOSED = new Set(['won', 'lost', 'closed', 'closed_won', 'closed_lost', 'closedwon', 'closedlost']);
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);

/** The workspace's AI fields, by object. An unset-up database has none. */
export async function loadAiFields(supabase, workspaceId) {
  const { data, error } = await supabase.from('field_definitions')
    .select('object, key, label, type, options, description')
    .eq('workspace_id', workspaceId).eq('filled_by', 'ai').is('archived_at', null);
  if (error) return {};
  const out = {};
  for (const f of data ?? []) (out[f.object] ??= []).push({ ...f, options: Array.isArray(f.options) ? f.options : [] });
  return out;
}

async function claimsOf(supabase, workspaceId, ids, props) {
  if (!ids.length) return {};
  const { data, error } = await supabase.from('claims').select('entity_id, property, value')
    .eq('workspace_id', workspaceId).in('entity_id', ids).in('property', props).is('invalid_at', null);
  if (error) throw error;
  const out = {};
  for (const c of data ?? []) (out[c.entity_id] ??= {})[c.property] = plain(c.value);
  return out;
}

/** The call's records: its people, their companies, and those companies' open deals. */
export async function callRecords(supabase, workspaceId, participants, fields) {
  const people = fields.person?.length ? [...new Set(participants.map(p => p.contactId).filter(Boolean))] : [];
  const companies = [...new Set(participants.map(p => p.companyId).filter(Boolean))];
  let deals = [];
  if (fields.deal?.length && companies.length) {
    const { data } = await supabase.from('relationships').select('from_entity_id, computed_at')
      .eq('workspace_id', workspaceId).eq('type', 'belongs_to').in('to_entity_id', companies).is('valid_to', null)
      .order('computed_at', { ascending: false }).limit(20);
    const ids = [...new Set((data ?? []).map(r => r.from_entity_id))];
    const state = await claimsOf(supabase, workspaceId, ids, ['status', 'stage']);
    deals = ids.filter(id => !CLOSED.has(String(state[id]?.status ?? '').toLowerCase()) && !/closed/i.test(String(state[id]?.stage ?? ''))).slice(0, MAX_DEALS);
  }
  const companyIds = fields.company?.length ? companies : [];
  // The workspace's own records linked to the call's companies or deals, when their object has AI fields.
  const customObjects = Object.keys(fields).filter(k => !['company', 'person', 'deal'].includes(k) && fields[k]?.length);
  const linked = [];
  const anchors = [...companies, ...deals];
  if (customObjects.length && anchors.length) {
    const rels = [];
    for (const side of ['from_entity_id', 'to_entity_id']) {
      const { data } = await supabase.from('relationships').select('from_entity_id, to_entity_id')
        .eq('workspace_id', workspaceId).like('type', 'link:%').is('valid_to', null).in(side, anchors).limit(100);
      rels.push(...(data ?? []));
    }
    const others = [...new Set(rels.flatMap(r => [r.from_entity_id, r.to_entity_id]).filter(x => !anchors.includes(x)))];
    if (others.length) {
      const { data } = await supabase.from('entities').select('id, object')
        .eq('workspace_id', workspaceId).eq('type', 'record').eq('status', 'active').in('object', customObjects).in('id', others).limit(MAX_LINKED);
      linked.push(...(data ?? []));
    }
  }
  const names = await claimsOf(supabase, workspaceId, [...people, ...companyIds, ...deals, ...linked.map(r => r.id)], ['name', 'first_name', 'last_name']);
  const nameOf = (id, object) => object === 'person'
    ? [names[id]?.first_name, names[id]?.last_name].filter(Boolean).join(' ') || names[id]?.name || ''
    : names[id]?.name ?? '';
  const out = [];
  for (const [object, ids] of [['deal', deals], ['company', companyIds], ['person', people]]) {
    for (const id of ids) out.push({ ref: `r${out.length + 1}`, id, object, name: nameOf(id, object) });
  }
  for (const r of linked) out.push({ ref: `r${out.length + 1}`, id: r.id, object: r.object, name: nameOf(r.id, r.object) });
  return out;
}

/**
 * Fill the AI fields this call answers. Never throws: a failure is logged and the call's read
 * stands. Returns how many values were written.
 */
export async function fillAiFields({ supabase, workspaceId, participants = [], transcript, title = null, occurredAt = null, sourceRef = null, source = 'meeting' }, deps = {}) {
  try {
    const fields = await (deps.loadFields ?? loadAiFields)(supabase, workspaceId);
    if (!Object.values(fields).some(fs => fs.length)) return 0;
    const records = await (deps.loadRecords ?? callRecords)(supabase, workspaceId, participants, fields);
    if (!records.some(r => fields[r.object]?.length)) return 0;
    const { system, user } = buildAiFieldsPrompt({ records, fields, transcript, title, occurredAt });
    const text = await (deps.ask ?? (async () => {
      const msg = await createMessage({
        meter: false, workspaceId, feature: 'ai-fields-extract', model: pipelineModel(), max_tokens: 1500,
        system, messages: [{ role: 'user', content: user }],
      });
      await meterLLM(supabase, workspaceId, 'ai-fields-extract', msg);
      return messageText(msg);
    }))({ system, user });
    const values = parseAiFieldsAnswer(text, { records, fields, transcript });
    const byRef = new Map(records.map(r => [r.ref, r]));
    const write = deps.write ?? (async (entityId, property, value, quote) => {
      await recordObservation(supabase, {
        workspaceId, entityId, kind: 'state', property, value, source: source || 'meeting', method: 'extraction',
        observedAt: occurredAt ?? undefined, sourceRef: sourceRef ?? undefined,
        raw: { feature: 'ai-fields', quote, source_ref: sourceRef, title },
      });
      await recomputeClaim(supabase, workspaceId, entityId, property);
    });
    let n = 0;
    for (const v of values) {
      const r = byRef.get(v.ref);
      if (!r) continue;
      await write(r.id, `field.${v.key}`, v.value, v.quote);
      n++;
    }
    if (n) console.log(`[AI_FIELDS] ${sourceRef ?? 'call'}: ${n} value(s) filled on ${new Set(values.map(v => v.ref)).size} record(s)`);
    return n;
  } catch (err) {
    console.warn('[AI_FIELDS_ERROR]', err.message);
    return 0;
  }
}
