// Who each person is to us, judged once per PERSON before extraction (GET-1159). The pure half
// (evidence, prior, prompt, priority, rules) is @useroothq/core personJudgment; this file reads the
// evidence from the database, asks, and keeps the proposals in contact_relationships.
//
//   proposeForWindow   a backfill's phase 1: everyone from outside with a call or an email in the
//                      window, judged once each, before anything is extracted.
//   proposePeople      live sync: the new people on one call, judged once each on their history plus
//                      this call, so the call proceeds without waiting (marked Proposed for the owner).
//
// A person with a row (set, proposed or ignored) is never judged again: a proposal is used like a
// setting, and confirming or changing it in Routing re-reads their calls through the existing queue.

import * as core from '@useroothq/core';
import {
  buildPersonEvidence, judgePerson, askPriority, domainRulesFrom, examplesFrom, loadExtractionGroups, mergeGroups,
  getInternalEntityIds, loadMemberIdentities, ownSideMatch, renderContextPack, loadFiledMeetingRows,
} from '@useroothq/core';
import { createMessage, pipelineModel, messageText } from '../lib/llm.mjs';
import { meterLLM } from '../utils/meterLLM.mjs';

const MISSING = new Set(['42P01', 'PGRST205', '42703', 'PGRST204']);
const EMAIL_PROPS = ['interaction.email_received', 'interaction.email_sent'];
const CRM_SOURCE = /hubspot|salesforce|attio|pipedrive|crm/i;
const CHUNK = 200;
const MAX_PEOPLE = 400;

const chunks = (xs, n = CHUNK) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const nameOf = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(' ') || null;

/** The model call for one person, metered like any read (on the person's own plan inside withOwnModel). */
export function defaultAsk(supabase, workspaceId) {
  return async (prompt) => {
    const msg = await createMessage({
      meter: false, workspaceId, feature: 'person-relationship', model: pipelineModel(), max_tokens: 300,
      messages: [{ role: 'user', content: prompt }],
    });
    await meterLLM(supabase, workspaceId, 'person-relationship', msg);
    return messageText(msg);
  };
}

/** What we know about us, once per run (the context pack, rendered). '' when unavailable. */
async function ourContext(supabase, workspaceId, ownerUserId) {
  try { return renderContextPack(await core.contextPackForCall(supabase, workspaceId, { ownerUserId, participants: [] })); } catch { return ''; }
}

/** Confirmed people (examples) and domain rules in force, for the judgments. */
async function learned(supabase, workspaceId) {
  const [ex, rules] = await Promise.all([
    supabase.from('contact_relationships').select('evidence, group_key, set_at').eq('workspace_id', workspaceId).eq('status', 'set')
      .not('evidence', 'is', null).order('set_at', { ascending: false }).limit(8).then(r => r.data ?? [], () => []),
    supabase.from('relationship_domain_rules').select('domain, group_key').eq('workspace_id', workspaceId).eq('status', 'set')
      .then(r => (r.data ?? []).map(x => ({ domain: x.domain, group: x.group_key })), () => []),
  ]);
  return { examples: examplesFrom(ex), rules };
}

/**
 * Every person's evidence, from the database (code only). `extra`: Map contactId -> conversations to
 * add (the live call being read). Returns Map contactId -> evidence.
 */
export async function gatherEvidence(supabase, workspaceId, contactIds, { since = null, ownerUserId = null, extra = new Map(), rules = [] } = {}) {
  const ids = [...new Set(contactIds.filter(Boolean).map(String))].slice(0, MAX_PEOPLE);
  const out = new Map();
  if (!ids.length) return out;
  const [ws, domains, members] = await Promise.all([
    supabase.from('workspaces').select('name').eq('id', workspaceId).maybeSingle().then(r => r.data, () => null),
    supabase.from('workspace_own_domains').select('domain').eq('workspace_id', workspaceId).then(r => (r.data ?? []).map(d => d.domain), () => []),
    loadMemberIdentities(supabase, workspaceId).catch(() => []),
  ]);
  const ownerName = members.find(m => m.userId === ownerUserId)?.name ?? members[0]?.name ?? null;
  const owner = { name: ownerName, ownDomains: domains, rules, company: ws?.name ?? null };

  const contacts = new Map(), convs = new Map(), stage = new Map(), slack = new Set();
  const push = (id, c) => convs.set(id, [...(convs.get(id) ?? []), c]);
  for (const part of chunks(ids)) {
    const [cs, obs, verdicts, slackIds] = await Promise.all([
      supabase.from('contacts').select('id, first_name, last_name, email, job_title, company, pipeline_stage, pipeline_stage_source').eq('workspace_id', workspaceId).in('id', part)
        .then(r => r.data ?? [], () => []),
      (() => {
        let q = supabase.from('observations').select('entity_id, property, observed_at, title:value->>description, from:raw->>from')
          .eq('workspace_id', workspaceId).in('entity_id', part).in('property', [...EMAIL_PROPS, 'interaction.meeting_held']);
        if (since) q = q.gte('observed_at', since);
        return q.order('observed_at', { ascending: false }).limit(4000).then(r => r.data ?? [], () => []);
      })(),
      supabase.from('call_relationships').select('source_ref, title, occurred_at, contact_ids, people').eq('workspace_id', workspaceId).overlaps('contact_ids', part)
        .limit(1000).then(r => r.data ?? [], () => []),
      supabase.from('entity_identifiers').select('entity_id').eq('workspace_id', workspaceId).eq('kind', 'slack_user').in('entity_id', part)
        .then(r => r.data ?? [], () => []),
    ]);
    for (const c of cs) {
      contacts.set(c.id, c);
      if (c.pipeline_stage && CRM_SOURCE.test(String(c.pipeline_stage_source ?? ''))) stage.set(c.id, c.pipeline_stage);
    }
    for (const s of slackIds) slack.add(s.entity_id);
    for (const o of obs) {
      if (o.property === 'interaction.meeting_held') push(o.entity_id, { kind: 'call', at: o.observed_at, title: o.title ?? null });
      else push(o.entity_id, { kind: 'email', at: o.observed_at, title: o.title ?? null, direction: o.property === 'interaction.email_sent' ? 'out' : 'in' });
    }
    // Who else was on their calls, and what those people are.
    for (const v of verdicts) {
      const cids = v.contact_ids ?? [];
      for (const id of cids) {
        if (!part.includes(id)) continue;
        const others = cids.map((o, i) => ({ contactId: o, group: v.people?.[i] ?? null })).filter(o => o.contactId && o.contactId !== id);
        const list = convs.get(id) ?? [];
        const same = list.find(c => c.kind === 'call' && c.title === v.title);
        if (same) same.others = others; else push(id, { kind: 'call', at: v.occurred_at, title: v.title ?? null, others });
      }
    }
  }
  // Names for the co-participants, and what is set on them.
  const otherIds = [...new Set([...convs.values()].flat().flatMap(c => (c.others ?? []).map(o => o.contactId)))].filter(id => !contacts.has(id));
  const set = await core.loadSetRelationships(supabase, workspaceId, [...ids, ...otherIds]).catch(() => new Map());
  const names = new Map([...contacts.values()].map(c => [c.id, nameOf(c)]));
  for (const part of chunks(otherIds)) {
    const { data } = await supabase.from('contacts').select('id, first_name, last_name').eq('workspace_id', workspaceId).in('id', part).then(r => r, () => ({ data: [] }));
    for (const c of data ?? []) names.set(c.id, nameOf(c));
  }
  // Colleagues: people at the same domain with a relationship set, a prior for the rest.
  const byDomain = new Map();
  for (const c of contacts.values()) {
    const d = String(c.email ?? '').toLowerCase().split('@')[1];
    const s = set.get(c.id);
    if (!d || !s || s.status !== 'set') continue;
    const m = byDomain.get(d) ?? new Map(); m.set(s.group, (m.get(s.group) ?? 0) + 1); byDomain.set(d, m);
  }
  for (const id of ids) {
    const c = contacts.get(id) ?? { id };
    const email = String(c.email ?? '').toLowerCase();
    const d = email.split('@')[1];
    const colleagues = d && byDomain.has(d)
      ? [...byDomain.get(d).entries()].map(([group, count]) => ({ group, count: count - (set.get(id)?.group === group ? 1 : 0) })).filter(x => x.count > 0)
      : [];
    const conversations = [...(convs.get(id) ?? []), ...(extra.get(id) ?? [])].map(cv => ({
      ...cv, others: (cv.others ?? []).map(o => ({ ...o, name: o.name ?? names.get(o.contactId) ?? null, group: o.group ?? set.get(o.contactId)?.group ?? null })),
    }));
    out.set(id, buildPersonEvidence({
      person: { contactId: id, name: nameOf(c), email, title: c.job_title ?? null, company: c.company ?? null },
      owner, conversations, colleagues, crmStage: stage.get(id) ?? null, slack: slack.has(id),
      ownSide: !!(ownSideMatch({ name: nameOf(c), email }, members)?.how === 'address' || ownSideMatch({ name: nameOf(c), email }, members)?.how === 'name'),
    }));
  }
  return out;
}

/** Keep one person's judgment as a proposal, unless something is already on file for them. */
async function keepProposal(supabase, workspaceId, id, judged, evidence) {
  const now = new Date().toISOString();
  const row = {
    workspace_id: workspaceId, contact_id: id, group_key: judged.group ?? 'prospect', status: judged.ignore ? 'ignored' : 'proposed',
    evidence: judged.reason ?? null, confidence: judged.confidence ?? null, secondary_group: judged.secondary ?? null,
    volume: evidence.volume, ask_priority: askPriority({ confidence: judged.confidence, volume: evidence.volume, ignore: judged.ignore }),
    proposed_at: now, set_at: now, set_by: null,
  };
  // Never over a person's word, nor an earlier proposal: first one in stands.
  const { error } = await supabase.from('contact_relationships').upsert(row, { onConflict: 'workspace_id,contact_id', ignoreDuplicates: true });
  if (error && !MISSING.has(error.code)) console.warn('[PERSON_RELATIONSHIP] not kept:', error.message);
  return row;
}

/**
 * Judge these people once each and keep the proposals. People with anything on file are skipped.
 * Returns Map contactId -> { group, status, confidence, reason } for those judged (ignored ones left out).
 */
export async function proposePeople(supabase, workspaceId, contactIds, { ask = null, ownerUserId = null, extra = new Map(), since = null, context = null, dryRun = false, deps = {} } = {}) {
  const ids = [...new Set(contactIds.filter(Boolean).map(String))];
  const out = new Map();
  if (!ids.length) return out;
  const onFile = await core.loadSetRelationships(supabase, workspaceId, ids).catch(() => new Map());
  // Ignored rows aren't returned by loadSetRelationships; read them so a bulk sender isn't judged again.
  const ignored = new Set(await supabase.from('contact_relationships').select('contact_id').eq('workspace_id', workspaceId).eq('status', 'ignored').in('contact_id', ids)
    .then(r => (r.data ?? []).map(x => x.contact_id), () => []));
  const internal = await getInternalEntityIds(supabase, workspaceId).catch(() => new Set());
  const todo = ids.filter(id => !onFile.has(id) && !ignored.has(id) && !internal.has(id));
  if (!todo.length) return out;
  const groups = await loadExtractionGroups(supabase, workspaceId).catch(() => mergeGroups([]));
  const { examples, rules } = await (deps.learned ?? learned)(supabase, workspaceId);
  const evidence = await (deps.gather ?? gatherEvidence)(supabase, workspaceId, todo, { since, ownerUserId, extra, rules });
  const ctx = context ?? await ourContext(supabase, workspaceId, ownerUserId);
  const asker = ask ?? defaultAsk(supabase, workspaceId);
  for (const id of todo) {
    const e = evidence.get(id);
    if (!e) continue;
    const judged = await judgePerson(e, { ask: asker, groups, context: ctx, examples });
    if (!judged.group && !judged.ignore) continue;   // nothing to go on, and the model failed: the call read decides
    if (!dryRun) await keepProposal(supabase, workspaceId, id, judged, e);
    if (!judged.ignore) out.set(id, { group: judged.group, status: 'proposed', confidence: judged.confidence, reason: judged.reason, asked: judged.asked, priority: askPriority({ ...judged, volume: e.volume }) });
  }
  return out;
}

/** Everyone from outside with a call or an email in the window (code only). */
export async function peopleInWindow(supabase, workspaceId, { since }) {
  const ids = new Set();
  const meetings = await loadFiledMeetingRows(supabase, workspaceId, since, 'entity_id').catch(() => []);
  for (const r of meetings ?? []) if (r.entity_id) ids.add(r.entity_id);
  for (const prop of EMAIL_PROPS) {
    const { data } = await supabase.from('observations').select('entity_id').eq('workspace_id', workspaceId).eq('property', prop)
      .gte('observed_at', since).limit(10000).then(r => r, () => ({ data: [] }));
    for (const r of data ?? []) if (r.entity_id) ids.add(r.entity_id);
  }
  const { data: people } = await supabase.from('contacts').select('id').eq('workspace_id', workspaceId).in('id', [...ids].slice(0, 5000)).then(r => r, () => ({ data: [] }));
  const internal = await getInternalEntityIds(supabase, workspaceId).catch(() => new Set());
  return (people ?? []).map(p => p.id).filter(id => !internal.has(id));
}

/**
 * A backfill's phase 1 (GET-1159): judge every person in the window once, keep the proposals, and
 * propose a rule for any company domain where two or more people are confirmed the same. Nothing is
 * extracted. Returns what Routing and the CLI show: counts and the people worth asking, by priority.
 */
export async function proposeForWindow(supabase, workspaceId, { days = 180, ownerUserId = null, ask = null, deps = {} } = {}) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const people = await (deps.people ?? peopleInWindow)(supabase, workspaceId, { since });
  const judged = await (deps.propose ?? proposePeople)(supabase, workspaceId, people, { ask, ownerUserId, since });
  await proposeDomainRules(supabase, workspaceId).catch(err => console.warn('[PERSON_RELATIONSHIP] rules:', err?.message));
  const ask_ = [...judged.entries()].filter(([, j]) => j.priority > 0 && j.confidence < 0.85)
    .sort((a, b) => b[1].priority - a[1].priority);
  const names = await supabase.from('contacts').select('id, first_name, last_name').eq('workspace_id', workspaceId).in('id', ask_.slice(0, 25).map(([id]) => id))
    .then(r => new Map((r.data ?? []).map(c => [c.id, nameOf(c)])), () => new Map());
  return {
    ids: [...judged.keys()], people: people.length, judged: judged.size, asked_model: [...judged.values()].filter(j => j.asked).length,
    to_confirm: ask_.length,
    top: ask_.slice(0, 25).map(([id, j]) => ({ contact_id: id, name: names.get(id) ?? null, group: j.group, confidence: j.confidence, reason: j.reason })),
  };
}

/** Domain rules from confirmed people (learning): proposed where two or more agree, never over one already decided. */
export async function proposeDomainRules(supabase, workspaceId) {
  const { data } = await supabase.from('contact_relationships').select('contact_id, group_key').eq('workspace_id', workspaceId).eq('status', 'set').limit(2000);
  const ids = (data ?? []).map(r => r.contact_id);
  if (!ids.length) return [];
  const emails = new Map();
  for (const part of chunks(ids)) {
    const { data: cs } = await supabase.from('contacts').select('id, email').eq('workspace_id', workspaceId).in('id', part);
    for (const c of cs ?? []) emails.set(c.id, c.email);
  }
  const domains = await supabase.from('workspace_own_domains').select('domain').eq('workspace_id', workspaceId).then(r => (r.data ?? []).map(d => d.domain), () => []);
  const rules = domainRulesFrom((data ?? []).map(r => ({ email: emails.get(r.contact_id), group: r.group_key })), { ownDomains: domains });
  for (const r of rules) {
    await supabase.from('relationship_domain_rules').upsert(
      { workspace_id: workspaceId, domain: r.domain, group_key: r.group, people: r.people, status: 'proposed', updated_at: new Date().toISOString() },
      { onConflict: 'workspace_id,domain', ignoreDuplicates: true });
  }
  return rules;
}
