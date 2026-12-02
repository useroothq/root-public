// Read again the calls whose live read was cut short (GET-1174). Live ingest saves the transcript,
// then reads it in the background; a worker restart in those minutes (a deploy) lost the read, and
// nothing came back to it: the call sat on the record with its transcript and nothing learned from
// it. Every 15 minutes this finds those calls (core cutShortMeetings) and reads them once, through
// the same reader a backfill uses. A read that runs to the end is stamped (readFinished), so a call
// that yields nothing, a friend's, is not read again.
import { cutShortMeetings, READ_DONE, READABLE_MEETING_SOURCES, CUT_SHORT_SINCE } from '@useroothq/core';
import { readFiledMeetings } from './readFiledMeetings.mjs';

const DAYS = 3;

/** The calls cut short in one workspace, as refs. */
export async function cutShortIn(supabase, workspaceId, { now = Date.now() } = {}) {
  const since = new Date(Math.max(Date.parse(CUT_SHORT_SINCE), now - DAYS * 86_400_000)).toISOString();
  const docs = [], facts = new Set();
  for (const source of READABLE_MEETING_SOURCES) {
    const { data, error } = await supabase.from('claims')
      .select('ref:value->metadata->>source_ref, doc:value->metadata->>doc_type, filed:value->metadata->>filed_unread, computed_at')
      .eq('workspace_id', workspaceId).gte('property', 'note.').lt('property', 'note/').is('invalid_at', null)
      .like('value->metadata->>source_ref', `source://${source}/%`).gte('computed_at', since).limit(5000);
    if (error) throw error;
    for (const c of data ?? []) {
      if (c.doc) docs.push({ ref: c.ref, filedAt: c.computed_at, filedUnread: c.filed });
      else facts.add(c.ref);
    }
  }
  if (!docs.length) return new Set();
  const { data: stamps, error } = await supabase.from('observations').select('external_id')
    .eq('workspace_id', workspaceId).eq('property', READ_DONE).gte('ingested_at', since).limit(5000);
  if (error) throw error;
  const done = new Set((stamps ?? []).map(s => String(s.external_id).replace(/^read_done_/, '')));
  // A call can be cited by facts filed before this window: ask about those few directly.
  for (const d of docs) {
    if (facts.has(d.ref) || done.has(d.ref)) continue;
    // Live note facts first: the note range and invalid_at let Postgres use claims_note_source_ref_idx
    // (cost 14 instead of a scan of the workspace's claims, GET-1478). Only a call with no live fact
    // falls back to the old lookup, which also counts retired facts, so the answer is unchanged.
    const { data: live } = await supabase.from('claims').select('id').eq('workspace_id', workspaceId)
      .gte('property', 'note.').lt('property', 'note/').is('invalid_at', null)
      .eq('value->metadata->>source_ref', d.ref).is('value->metadata->>doc_type', null).limit(1);
    if (live?.length) { facts.add(d.ref); continue; }
    const { data: any } = await supabase.from('claims').select('id').eq('workspace_id', workspaceId)
      .eq('value->metadata->>source_ref', d.ref).is('value->metadata->>doc_type', null).limit(1);
    if (any?.length) facts.add(d.ref);
  }
  return cutShortMeetings({ docs, facts, done, now });
}

/** Every workspace with a call filed in the window: read its cut-short calls. */
export async function retryUnreadMeetings(supabase) {
  const since = new Date(Math.max(Date.parse(CUT_SHORT_SINCE), Date.now() - DAYS * 86_400_000)).toISOString();
  const { data, error } = await supabase.from('observations').select('workspace_id')
    .in('source', READABLE_MEETING_SOURCES).like('property', 'interaction.meeting%').gte('ingested_at', since).limit(5000);
  if (error) throw error;
  let read = 0;
  for (const ws of new Set((data ?? []).map(r => r.workspace_id))) {
    try {
      const refs = await cutShortIn(supabase, ws);
      if (!refs.size) continue;
      console.log(`[READ_RETRY] ${ws}: ${refs.size} call(s) whose read was cut short`);
      const stats = await readFiledMeetings(supabase, ws, { days: DAYS + 1, refs, onceOnly: false, concurrency: 1 });
      read += stats.read;
    } catch (err) {
      console.error(`[READ_RETRY] ${ws} failed:`, err?.message || err);
    }
  }
  return read;
}
