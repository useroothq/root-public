// A call's mentions into memory (GET-1152): after an internal meeting's summary is saved, its
// `mentions[]` are grounded against the transcript (line range, speaker), resolved to records
// (one judge call for the whole call, none when nothing is open), and written to memory_mentions.
//
// No model call extracts them: they come out of the summary call that already runs. Every row is
// personal to the call's owner by default (GET-1143); nothing here creates a person or a company.

import {
  getWorkspaceEntityId, getInternalEntityIds, loadResolutionPool, mainAccountScope, resolveMentions, writeMemoryMentions,
  loadMemberRoster, memberForSpeaker,
} from '@useroothq/core';
import { read } from '../noema/read.mjs';
import { trackMemoryWrite } from './pending.mjs';

/** The judge: one small extraction-tier read, short answer. Returns the raw text, or null. */
export function meetingJudge(supabase, workspaceId) {
  return async (prompt) => {
    const r = await read({
      supabase, workspaceId,
      feature: 'memory-resolve',
      tier: 'extraction',
      maxTokens: 1200,
      accept: (t) => /"answers"\s*:/.test(String(t ?? '')),
      parse: (t) => String(t ?? ''),
      prompt,
    });
    return r.ok ? r.value : null;
  };
}

/** Our own names: the workspace's name and the aliases stored on the workspace record (its known
 *  mishearings). None of them is ever a mention. */
export async function ownNamesFor(supabase, workspaceId) {
  const names = [];
  const { data: ws } = await supabase.from('workspaces').select('name').eq('id', workspaceId).maybeSingle();
  if (ws?.name) names.push(ws.name);
  const self = await getWorkspaceEntityId(supabase, workspaceId).catch(() => null);
  if (self) {
    const { data } = await supabase.from('entity_aliases').select('spoken').eq('workspace_id', workspaceId).eq('entity_id', self).limit(50);
    for (const a of data ?? []) if (a?.spoken) names.push(a.spoken);
  }
  return names;
}

/**
 * @param {object} a
 * @param {import('@supabase/supabase-js').SupabaseClient} a.supabase
 * @param {string}   a.workspaceId
 * @param {{ mentions?: import('@useroothq/core').SpokenMention[] }} a.summary  the parsed internal summary
 * @param {string}   a.transcript     the text the summary read (quotes are grounded against it)
 * @param {string=}  a.title
 * @param {string=}  a.occurredAt
 * @param {string}   a.sourceRef      `source://<system>/<id>`
 * @param {string=}  a.documentId     the call_summary document
 * @param {string=}  a.ownerUserId    whose call it is; rows are personal to them
 * @param {string[]=} a.participantIds outside people on the call (scope). Teammates are dropped here.
 * @param {string[]=} a.teamEntityIds  our own people on the call: never scope, never a candidate
 * @param {string[]=} a.teamNames      our own people's names: a mention of one is us, never stored
 * @param {Function=} a.judge         injected for tests; defaults to one extraction-tier read
 * @returns {Promise<{ written: number, linked: number, probably: number, unresolved: number, judged: string, ownNameDropped: string[] }>}
 */
export function writeMeetingMentions(args) {
  // Tracked, so a run that ends on its own waits for it (pending.mjs).
  return trackMemoryWrite(writeMeetingMentionsNow(args));
}

async function writeMeetingMentionsNow({
  supabase, workspaceId, summary, transcript, title = null, occurredAt = null, sourceRef, documentId = null,
  ownerUserId = null, participantIds = [], teamEntityIds = [], teamNames = [], judge = undefined,
}) {
  const none = { written: 0, linked: 0, probably: 0, unresolved: 0, judged: 'skipped', ownNameDropped: [], companies: [] };
  if (!sourceRef) return none;
  const src = { ownerUserId, sourceKind: 'meeting', sourceId: sourceRef, documentId, channel: 'call', sourceTitle: title, saidAt: occurredAt };
  const mentions = summary?.mentions ?? [];
  // Always rewrite: a re-read that names nobody clears what an earlier read stored.
  if (!mentions.length || !transcript) {
    await writeMemoryMentions(supabase, workspaceId, src, []);
    return none;
  }

  // Our own people are "us": never in scope and never a candidate, whatever the call.
  const team = new Set([...teamEntityIds.filter(Boolean), ...(await getInternalEntityIds(supabase, workspaceId).catch(() => new Set()))]);
  const ownNames = await ownNamesFor(supabase, workspaceId);
  const names = mentions.map(m => ({ name: m.name, kind: m.kind }));
  let scope = [...new Set(participantIds.filter(id => id && !team.has(id)))];
  const load = async () => {
    const p = await loadResolutionPool(supabase, workspaceId, { names, scopeEntityIds: scope, ownerUserId });
    return { ...p, profiles: p.profiles.filter(x => !team.has(x.id)), aliases: p.aliases.filter(a => !team.has(a.entityId)) };
  };
  let pool = await load();
  // The accounts the call is plainly about join the scope, so their people are found first.
  const main = mainAccountScope(mentions, pool.profiles).filter(id => !scope.includes(id));
  if (main.length) {
    scope = [...scope, ...main];
    pool = await load();
  }

  const res = await resolveMentions({
    mentions, source: transcript, title,
    peopleOnCall: Math.max(2, participantIds.length + teamEntityIds.length + (ownerUserId ? 1 : 0)),
    profiles: pool.profiles, aliases: pool.aliases, scopeEntityIds: scope, ownNames, teamNames,
    truncatedNames: pool.truncatedNames,
    // What earlier answers taught (GET-1157): names turned down, and which kinds of match to trust.
    rejections: pool.rejections ?? [], calibration: pool.calibration ?? {},
    visibility: 'personal',
    judge: judge === undefined ? meetingJudge(supabase, workspaceId) : judge,
  });
  // Who said each one, as a member (GET-1807): a name alone changes and repeats.
  const roster = await loadMemberRoster(supabase, workspaceId).catch(() => []);
  for (const m of res.mentions) m.speakerUserId = memberForSpeaker(roster, m.speaker);
  const written = await writeMemoryMentions(supabase, workspaceId, src, res.mentions);
  const count = (t) => res.mentions.filter(m => !m.folded && m.tier === t).length;
  // The companies the call was about, as records (GET-1805): where our team's positions are filed.
  const companies = res.mentions.filter(m => m.kind === 'company' && m.tier === 'linked' && m.entityId).map(m => ({ name: m.name, entityId: m.entityId }));
  return { written, linked: count('linked'), probably: count('probably'), unresolved: count('unresolved'), judged: res.judged, ownNameDropped: res.ownNameDropped, companies };
}
