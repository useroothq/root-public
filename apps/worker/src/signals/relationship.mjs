// Who is this call with (GET-1147)? One small read of the call itself, before the fact pass, that
// gives every person from outside a group from the workspace's extraction groups (@useroothq/core
// relationshipGroups), and the call one. Nothing about the people is looked up: no earlier marks, no
// CRM state, no deal. The verdict is kept per call in call_relationships, and a call already placed
// keeps its verdict: a re-read (a sweep, a transcript arriving after the summary) asks nothing again,
// and a person's correction (decided_by 'person') stands.
//
// A person's relationship set by hand (GET-1157, contact_relationships) always wins: when everyone
// from outside has one, nothing is asked; when some do, the read is told them as fixed and places
// only the rest. It may say the call contradicts a setting (marked unsure, with why), never undo it.
// Someone set as a teammate is read as one of us.
//
// Never fails a read: a model or database error reads the call as the fallback group, today's
// behaviour, and the verdict says the read failed (read_failed): Routing shows it as "Not read",
// and the next pass over the call reads it again instead of keeping the fallback.

import * as core from '@useroothq/core';
import {
  loadExtractionGroups, buildRelationshipPrompt, parseRelationship, mergeGroups, FALLBACK_GROUP, TEAM_GROUP, isSyncOnly, renderContextPack,
  loadSetRelationships, applySetRelationships, callGroupOf, isNotRead, loadMemberIdentities, ownSideMatch, sampleCall, CONFIDENCE_FLOOR,
} from '@useroothq/core';
import { mayReadWorkspace } from '../lib/creditGate.mjs';
import { createMessage, pipelineModel, messageText } from '../lib/llm.mjs';
import { meterLLM } from '../utils/meterLLM.mjs';
import { proposePeople } from './personRelationships.mjs';

const MISSING = new Set(['42P01', 'PGRST205', '42703']);
const UNKNOWN_COLUMN = new Set(['PGRST204', '42703']);

/** The verdict already on file for this call with the same people, or null. A read that never happened is not one. */
async function verdictOnFile(supabase, workspaceId, sourceRef, count) {
  const { data, error } = await supabase.from('call_relationships')
    .select('*').eq('workspace_id', workspaceId).eq('source_ref', sourceRef).maybeSingle();
  if (error || !data) return null;
  const people = Array.isArray(data.people) ? data.people : [];
  // A newly resolved attendee is a new room: read it again.
  if (people.length !== count) return null;
  // The read errored (credits out, model down) and the call was only filed: read it now (GET-1157).
  if (isNotRead(data)) return null;
  return { group: data.group_key, read: data.read_key ?? null, confidence: Number(data.confidence ?? 0), why: data.why ?? null, unsure: !!data.unsure, people,
    thin: !!data.thin,
    speaks_for: data.speaks_for ? { company: data.speaks_for, quote: data.speaks_for_quote ?? null } : null };
}

/**
 * @param {object}   a
 * @param {object[]} a.participants the people from outside, as the extractor has them ({ name, company, email?, contactId? })
 * @param {string[]} a.ourNames     our team on the call, by name
 * @param {string}   a.transcript   what was said
 * @param {string?}  a.title        the call's title, when the source has one
 * @param {string?}  a.occurredAt   when the call was, kept with the verdict for Settings > Extraction
 * @param {string?}  a.sourceRef    the call, for keeping the verdict
 * @returns {Promise<{ groups: object[], group: object, verdict: object }>}
 */
export async function classifyCall({ supabase, workspaceId, participants = [], ourNames = [], transcript, title = null, occurredAt = null, sourceRef = null, dryRun = false, ownerUserId = null }, deps = {}) {
  const ask = deps.ask ?? (async (prompt) => {
    const msg = await createMessage({
      meter: false, workspaceId, feature: 'call-relationship', model: pipelineModel(), max_tokens: 400,
      messages: [{ role: 'user', content: prompt }],
    });
    await meterLLM(supabase, workspaceId, 'call-relationship', msg);
    return messageText(msg);
  });
  const groups = await (deps.loadGroups ?? loadExtractionGroups)(supabase, workspaceId).catch((err) => {
    console.warn('[CALL_RELATIONSHIP] groups unreadable, using the defaults:', err.message);
    return mergeGroups([]);
  });
  const keys = new Set(groups.map(g => g.key));
  const contactIds = participants.map(p => (p.contactId ? String(p.contactId) : ''));
  // What someone set on these people (GET-1157). Unreadable: nothing set, the read decides.
  const set = await Promise.resolve().then(() => (deps.loadSet ?? loadSetRelationships)(supabase, workspaceId, contactIds)).catch(() => new Map());
  const chosen = (i) => { const s = contactIds[i] ? set.get(contactIds[i]) : null; return s && keys.has(s.group) ? s.group : null; };
  // One of our own members under another address or by their full name (GET-1159): ours, never an
  // outsider. A looser likeness only proposes, in Routing.
  const members = await Promise.resolve().then(() => (deps.loadMembers ?? loadMemberIdentities)(supabase, workspaceId)).catch(() => []);
  const ours = participants.map(p => { const m = ownSideMatch({ name: p.name, email: p.email }, members); return m && m.how !== 'fuzzy'; });
  const chosenAt = participants.map((_, i) => chosen(i));
  const setOf = (i) => chosenAt[i] ?? (ours[i] ? TEAM_GROUP : null);
  // Laid over a verdict on file the same way as a set relationship.
  for (let i = 0; i < participants.length; i++) {
    if (ours[i] && contactIds[i] && !chosenAt[i]) set.set(contactIds[i], { group: TEAM_GROUP, set_at: null, own: true });
  }

  const known = sourceRef ? await verdictOnFile(supabase, workspaceId, sourceRef, participants.length).catch(() => null) : null;
  if (known && keys.has(known.group) && known.people.every(k => keys.has(k))) {
    // Kept as it was, with anything set since laid over it.
    const verdict = applySetRelationships(known, contactIds, set, groups);
    return { groups, group: groups.find(g => g.key === verdict.group), verdict };
  }

  // A new person is judged once, as a PERSON (GET-1159): on their history plus this call, with the
  // evidence code can read first. The proposal is kept (Routing: Proposed) and used like a setting,
  // so the call proceeds now and is never held for an answer. Tests that stub only the call read
  // (deps.ask without deps.proposePeople) keep the call read alone.
  const propose = deps.proposePeople !== undefined ? deps.proposePeople : (deps.ask ? null : proposePeople);
  if (propose && !dryRun) {
    const fresh = [...new Set(contactIds.filter(id => id && !set.has(id)))];
    if (fresh.length) {
      const extra = new Map(fresh.map(id => [id, [{ kind: 'call', at: occurredAt, title, text: sampleCall(transcript ?? '') }]]));
      const judged = await Promise.resolve().then(() => propose(supabase, workspaceId, fresh, { ownerUserId, extra })).catch((err) => {
        console.warn('[CALL_RELATIONSHIP] person read failed, reading the call alone:', err?.message);
        return new Map();
      });
      for (const [id, j] of judged) if (keys.has(j.group)) set.set(id, { group: j.group, status: 'proposed', confidence: j.confidence ?? null });
      // The proposals now stand in for settings on this call.
      for (let i = 0; i < participants.length; i++) if (!chosenAt[i]) chosenAt[i] = chosen(i);
    }
  }
  const proposedAt = (i) => set.get(contactIds[i])?.status === 'proposed';

  const keep = async (verdict, decidedBy) => {
    if (!sourceRef || dryRun) return;
    const row = {
      workspace_id: workspaceId, source_ref: sourceRef, group_key: verdict.group, read_key: verdict.read,
      confidence: verdict.confidence, why: verdict.why, unsure: verdict.unsure, people: verdict.people, decided_by: decidedBy,
      title: title ?? null, occurred_at: occurredAt ?? null, contact_ids: contactIds,
      // Our team spoke for another company on this call: the live file learns our other businesses from it.
      speaks_for: verdict.speaks_for?.company ?? null, speaks_for_quote: verdict.speaks_for?.quote ?? null,
      // GET-1157: a read that errored is told apart from an unsure one; a call with nothing to read says so.
      read_failed: !!verdict.failed, thin: !!verdict.thin,
      updated_at: new Date().toISOString(),
    };
    let { error } = await supabase.from('call_relationships').upsert(row, { onConflict: 'workspace_id,source_ref' });
    // A database without the newer columns yet keeps the verdict without them.
    if (error && UNKNOWN_COLUMN.has(error.code)) {
      const { speaks_for: _s, speaks_for_quote: _q, read_failed: _f, thin: _t, ...older } = row;
      ({ error } = await supabase.from('call_relationships').upsert(older, { onConflict: 'workspace_id,source_ref' }));
    }
    if (error && !MISSING.has(error.code)) console.warn('[CALL_RELATIONSHIP] not kept:', error.message);
  };

  // Everyone from outside has a relationship set: nothing to ask.
  if (participants.length && participants.every((_, i) => setOf(i))) {
    const people = participants.map((_, i) => setOf(i));
    const g = callGroupOf(people, groups);
    // Proposals stand in for settings, but are the agent's, not a person's word: a weak one is unsure.
    const proposed = participants.map((_, i) => (proposedAt(i) ? Number(set.get(contactIds[i])?.confidence ?? 0.5) : 1));
    const confidence = Math.min(...proposed);
    const anyProposed = proposed.some((_, i) => proposedAt(i));
    const verdict = { group: g, read: g, confidence, why: null, unsure: confidence < CONFIDENCE_FLOOR, people, speaks_for: null, thin: false, failed: false, all: true };
    console.log(`[CALL_RELATIONSHIP] ${sourceRef ?? 'call'}: ${g} (${anyProposed ? 'proposed' : 'set'}) [${people.join(', ')}]`);
    await keep(verdict, participants.every((_, i) => chosenAt[i] && !set.get(contactIds[i])?.own) && !anyProposed ? 'person' : 'agent');
    return { groups, group: groups.find(x => x.key === g), verdict };
  }

  // Only the people with nothing set are placed. Those set as teammates are read as our team; the
  // rest are given as fixed.
  const open = participants.map((p, i) => ({ p, i })).filter(({ i }) => !setOf(i));
  const roster = open.map(({ p }) => ({ name: p.name ?? null, company: p.company ?? null, email: p.email ?? null }));
  const given = participants.map((p, i) => ({ name: p.name ?? null, company: p.company ?? null, group: setOf(i) }))
    .filter(x => x.group && x.group !== TEAM_GROUP);
  const setTeam = participants.filter((_, i) => setOf(i) === TEAM_GROUP);
  const ourTeam = [...new Set([...ourNames, ...setTeam.map(p => p.name).filter(Boolean)])];

  // Our own company's name, so the read can tell "speaking for X" from speaking for us.
  const ourCompany = deps.ourCompany !== undefined ? deps.ourCompany : await (async () => {
    try { return (await supabase.from('workspaces').select('name').eq('id', workspaceId).maybeSingle())?.data?.name ?? null; } catch { return null; }
  })();
  // What we know about us and the people on the call (GET-1152's context pack), when core has it:
  // our businesses, teammates on personal addresses, the names we're heard as. No model call. Until
  // it exists, or when it fails, the call is read alone.
  const packFor = deps.contextPack ?? core.contextPackForCall;
  const pack = typeof packFor === 'function'
    ? await Promise.resolve().then(() => packFor(supabase, workspaceId, { ownerUserId, participants, ourNames })).catch((err) => {
      console.warn('[CALL_RELATIONSHIP] context pack unavailable:', err?.message);
      return null;
    })
    : null;
  // Someone set as a teammate is ours (GET-1157): the read hears them as one of us.
  if (pack?.owner && setTeam.length) {
    pack.owner.teammates = [...(pack.owner.teammates ?? []),
      ...setTeam.map(p => ({ name: p.name ?? null, emails: p.email ? [String(p.email).toLowerCase()] : [], aliases: [] }))];
  }
  const context = renderContextPack(pack);
  // Our own names, misheard ones included: "spoke for OpenNews" is us, not another business.
  const ownNames = [ourCompany, ...(pack?.owner?.ourNames ?? [])].filter(Boolean);
  let read;
  try {
    read = parseRelationship(await ask(buildRelationshipPrompt({ title, roster, ourTeam, transcript, groups, ourCompany, context, given })), groups, roster.length, transcript, ownNames);
  } catch (err) {
    console.warn('[CALL_RELATIONSHIP] read failed, filing the call as a prospect call, not read:', err.message);
    read = { group: FALLBACK_GROUP, read: null, confidence: 0, why: null, unsure: true, people: roster.map(() => FALLBACK_GROUP), speaks_for: null, thin: false, conflict: null, failed: true };
  }
  // Back in the call's order: what was set, then what the read placed.
  const people = participants.map((_, i) => setOf(i) ?? read.people[open.findIndex(o => o.i === i)] ?? read.group);
  const anySet = participants.some((_, i) => setOf(i));
  const callGroup = !anySet || (read.read && read.read !== TEAM_GROUP) ? read.group : callGroupOf(people, groups);
  // The read may say the call contradicts a setting: unsure, with its reason. The setting stands.
  const { conflict, ...rest } = read;
  const verdict = { ...rest, people, group: callGroup, unsure: read.unsure || !!conflict, why: conflict ?? read.why, failed: !!read.failed };
  const group = groups.find(g => g.key === verdict.group) ?? groups.find(g => g.key === FALLBACK_GROUP);
  console.log(`[CALL_RELATIONSHIP] ${sourceRef ?? 'call'}: ${verdict.group}${verdict.failed ? ' (not read)' : verdict.unsure ? ` (unsure, read ${verdict.read ?? 'nothing'})` : ''} ${verdict.confidence.toFixed(2)} [${verdict.people.join(', ')}]`);
  await keep(verdict, 'agent');
  return { groups, group, verdict };
}

/**
 * Read who the call is with ONCE, before a handler starts extraction and scoring side by side
 * (GET-1147): the extraction reads the kept verdict instead of asking again, and scoreCall, which
 * also fires the after-call draft, skips a call with no one we sell to. Same arguments as
 * classifyCall. Never throws, and asks nothing while history is only being filed or the
 * workspace's credits are paused: the extraction would not read the call then either.
 */
export async function routeCall(args, deps = {}) {
  if (!args?.participants?.length || !args?.transcript) return null;
  if ((deps.syncOnly ?? isSyncOnly)()) return null;
  const gate = await (deps.mayRead ?? mayReadWorkspace)(args.workspaceId).catch(() => ({ allowed: true }));
  if (!gate.allowed) return null;
  return classifyCall(args, deps).catch((err) => {
    console.warn('[CALL_RELATIONSHIP] route failed:', err.message);
    return null;
  });
}
