// The follow-up engine (workspace redesign Phase 3). Every 10 minutes, for each workspace that has
// it switched on (follow_up_settings.enabled), find customer meetings that ended with real notes,
// and turn each into ONE follow-up card: what happened, the tasks it created, the updates worth
// logging, a drafted email, the "which deal?" question, and a "deal change required" flag. A card
// is a proposal; nothing reaches the task list or the CRM until a person approves it.
//
// The rules (which meeting is which, what is real text, when to merge) live in @useroothq/core
// (services/followUps.ts) and are unit-tested there; this file loads the data, asks the model,
// and writes the row. It never changes ingestion: it only READS meetings already stored.
//
// Bounded on purpose: a few meetings per workspace per run, a 48-hour live window (the launch
// backfill window is follow_up_settings.backfill_from), and `write: false` for a dry run that
// reads everything, asks the model, prints the cards and writes nothing at all.
import {
  getSupabaseClient,
  FOLLOW_UP_MEETING_PROPERTIES, LIVE_WINDOW_MS, ENDED_GRACE_MS,
  groupMeetings, cleanMeetingText, meetingKind, skipReason, mergeTarget, isSameMeetingAsCard,
  dedupeSameMeeting, dedupeAcrossSources, buildFollowUpPrompt, parseFollowUpAnswer, isWorthACard, pickRecipients, hasMeetingNotes,
  loadOwnDomains, isOwnEmail, resolveDuePhrase, getWorkspaceTimezone, intelligenceFor, intelligenceRefs, isSellingCall,
} from '@useroothq/core';
import { builtinEmailVoices } from '@useroothq/core/features';
import { createMessage, pipelineModel } from '../lib/llm.mjs';
import { meterLLM } from '../utils/meterLLM.mjs';

const PER_RUN_PER_WORKSPACE = 6;   // cards built per workspace per run; the rest wait 10 minutes
const PAGE = 1000;
const emailDomain = (e) => String(e ?? '').toLowerCase().split('@')[1]?.trim() || '';
const unwrap = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);

async function pageAll(build) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

/** Meeting rows in the window, oldest first. Only events, only the meeting properties. */
async function loadMeetingRows(supabase, workspaceId, { since, until }) {
  return pageAll((a, b) => supabase.from('observations')
    .select('id, entity_id, property, source, observed_at, external_id, raw')
    .eq('workspace_id', workspaceId).eq('kind', 'event')
    .in('property', [...FOLLOW_UP_MEETING_PROPERTIES])
    .gte('observed_at', new Date(since).toISOString()).lte('observed_at', new Date(until).toISOString())
    .order('observed_at', { ascending: true }).range(a, b));
}

/** People and companies behind a set of entity ids: type, email, company, internal flag. */
async function describeEntities(supabase, workspaceId, ids) {
  const out = new Map();
  const unique = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const [{ data: ents }, { data: emails }, { data: contacts }, { data: internal }] = await Promise.all([
      supabase.from('entities').select('id, type').in('id', chunk),
      supabase.from('entity_identifiers').select('entity_id, value').eq('workspace_id', workspaceId).eq('kind', 'email').in('entity_id', chunk),
      supabase.from('contacts').select('id, company_id, first_name, last_name').in('id', chunk),
      supabase.from('claims').select('entity_id, value').eq('workspace_id', workspaceId).eq('property', 'is_internal').is('invalid_at', null).in('entity_id', chunk),
    ]);
    for (const e of ents ?? []) out.set(e.id, { id: e.id, type: e.type, email: null, companyId: e.type === 'company' ? e.id : null, name: null, internal: false });
    for (const r of emails ?? []) { const d = out.get(r.entity_id); if (d && !d.email) d.email = String(r.value).toLowerCase(); }
    for (const c of contacts ?? []) {
      const d = out.get(c.id); if (!d) continue;
      d.companyId = c.company_id ?? null;
      d.name = [c.first_name, c.last_name].filter(Boolean).join(' ') || null;
    }
    for (const r of internal ?? []) { const d = out.get(r.entity_id); if (d && unwrap(r.value) === true) d.internal = true; }
  }
  return out;
}

/** Fellow keeps the meeting's notes + transcript as a meeting_notes note tagged with the note id. */
async function fellowNotes(supabase, workspaceId, noteId) {
  const { data } = await supabase.from('claims').select('entity_id, value')
    .eq('workspace_id', workspaceId).gte('property', 'note.').lt('property', 'note/')
    .eq('value->metadata->>note_id', String(noteId)).limit(1);
  const v = data?.[0]?.value ?? null;
  // The note is filed on the account the Fellow handler resolved (parents, company groups and our
  // own staff already accounted for). That is a better answer than counting attendees' companies.
  return v ? { text: String(v.content ?? ''), subject: data[0].entity_id ?? null, attendeeEmails: Array.isArray(v.metadata?.attendee_emails) ? v.metadata.attendee_emails : [] } : null;
}

/**
 * A recorder's meeting (Granola, Fireflies, Fathom): its notes + transcript, the meeting_notes
 * document the recorder's webhook saved under `source_ref` (GET-897). The activity rows carry no
 * text of their own, so without this every recorder's meeting read as "no real notes" and only
 * Fellow and HubSpot meetings ever got a follow-up card. The longest copy wins (one is saved per
 * attendee). -> { text, attendeeEmails } | null
 */
export async function recorderNotes(supabase, workspaceId, notesRef) {
  if (!notesRef) return null;
  const { data } = await supabase.from('claims').select('value')
    .eq('workspace_id', workspaceId).gte('property', 'note.').lt('property', 'note/')
    .eq('value->metadata->>source_ref', String(notesRef)).limit(20);
  const best = (data ?? []).map((r) => r.value ?? {}).filter((v) => v.content)
    .sort((a, b) => String(b.content).length - String(a.content).length)[0];
  return best ? { text: String(best.content), attendeeEmails: Array.isArray(best.metadata?.attendee_emails) ? best.metadata.attendee_emails : [] } : null;
}

/** The account's facts the brief needs: name, domain, customer?, open deals, owners. */
async function accountContext(supabase, workspaceId, accountId) {
  const [{ data: row }, { data: deals }] = await Promise.all([
    supabase.from('entity_list_rows').select('name, domain, owner_name, owner_email, cs')
      .eq('workspace_id', workspaceId).eq('entity_id', accountId).eq('kind', 'account').maybeSingle(),
    supabase.from('entity_list_rows').select('entity_id, name, stage, pipeline_value, close_date, owner_name, owner_email, status')
      .eq('workspace_id', workspaceId).eq('kind', 'deal').eq('company_id', accountId),
  ]);
  const open = (deals ?? []).filter((d) => (d.status ?? 'open') === 'open')
    .map((d) => ({ id: d.entity_id, name: d.name ?? null, stage: d.stage ?? null, value: d.pipeline_value == null ? null : Number(d.pipeline_value), close_date: d.close_date ? String(d.close_date).slice(0, 10) : null, owner_name: d.owner_name ?? null, owner_email: d.owner_email ?? null }));
  const cs = row?.cs ?? null;
  const isCustomer = cs?.status === 'client';
  // Who reviews it: the CS owner for a customer (the AE handed it over), else the account's AE,
  // else the owner of its biggest open deal.
  const biggest = [...open].sort((a, b) => (b.value ?? 0) - (a.value ?? 0))[0] ?? null;
  const reviewer = isCustomer && cs?.owner_name
    ? { name: cs.owner_name, email: cs.owner_email ?? null }
    : row?.owner_name ? { name: row.owner_name, email: row.owner_email ?? null }
      : biggest?.owner_name ? { name: biggest.owner_name, email: biggest.owner_email ?? null } : { name: null, email: null };
  return { name: row?.name ?? null, domain: row?.domain ?? null, isCustomer, openDeals: open, reviewer };
}

/** Tasks the call scorer already filed from this meeting (shown on the card, never re-proposed). */
async function tasksFiledFor(supabase, workspaceId, entityIds, sourceIds) {
  if (!entityIds.length || !sourceIds.length) return [];
  const { data } = await supabase.from('claims').select('value')
    .eq('workspace_id', workspaceId).in('entity_id', entityIds.slice(0, 200))
    .gte('property', 'action_item.').lt('property', 'action_item/');
  return (data ?? []).map((r) => r.value ?? {})
    .filter((v) => sourceIds.includes(String(v.source_id ?? '')) && (v.status ?? 'open') === 'open' && v.title)
    .map((v) => String(v.title));
}

async function existingCards(supabase, workspaceId, accountIds) {
  if (!accountIds.length) return [];
  const { data, error } = await supabase.from('follow_ups')
    .select('id, account_entity_id, status, meeting_keys, meetings, content, history, updated_at')
    .eq('workspace_id', workspaceId).in('account_entity_id', accountIds.slice(0, 500))
    .in('status', ['ready', 'approved', 'synced', 'skipped']);
  if (error) throw error;
  return data ?? [];
}

async function cardsHoldingKeys(supabase, workspaceId, keys) {
  if (!keys.length) return new Set();
  const held = new Set();
  for (let i = 0; i < keys.length; i += 200) {
    const { data } = await supabase.from('follow_ups').select('meeting_keys')
      .eq('workspace_id', workspaceId).overlaps('meeting_keys', keys.slice(i, i + 200));
    for (const r of data ?? []) for (const k of r.meeting_keys ?? []) held.add(k);
  }
  return held;
}

/**
 * The team's email voice for the follow-up's emails (GET-902): the "Email voice" context file of the
 * box that holds the built-in (core builtinEmailVoices), read once per workspace pass. Null when
 * there is none or it cannot be read: the email then reads as it always did.
 */
export async function followUpEmailVoice(supabase, workspaceId, { voices = builtinEmailVoices } = {}) {
  try { return (await voices(supabase, workspaceId)).get('sales_follow_up')?.text ?? null; }
  catch (err) { console.warn(`[follow-ups] ${workspaceId}: email voice unreadable: ${err?.message ?? err}`); return null; }
}

/**
 * What the workspace has learned for this account (GET-1042): the Intelligence files' points that
 * bear on it, read as a draft, so the email may use an answer that has worked before. `refs` are the
 * points it was shown, kept on the card. Null when there is none or it cannot be read: the card then
 * reads as it always did.
 */
export async function followUpIntelligence(supabase, workspaceId, accountId, { read = intelligenceFor } = {}) {
  try {
    const out = await read(supabase, workspaceId, { companyId: accountId, purpose: 'draft', budget: 2500 });
    return out?.text ? { text: out.text, refs: intelligenceRefs(out.text) } : null;
  } catch (err) {
    console.warn(`[follow-ups] ${workspaceId}: intelligence unreadable: ${err?.message ?? err}`);
    return null;
  }
}

/**
 * Build (or, with write:false, just draft and return) the follow-up cards for one workspace.
 * Returns what it did, so the dry run and the logs can say it plainly.
 */
export async function buildFollowUpsForWorkspace(supabase, workspaceId, {
  now = Date.now(), since = null, write = true, limit = PER_RUN_PER_WORKSPACE, log = console.log,
} = {}) {
  const windowStart = since ?? now - LIVE_WINDOW_MS;
  const report = { considered: 0, skipped: {}, cards: [], merged: 0, duplicates: 0 };
  const skip = (why) => { report.skipped[why] = (report.skipped[why] ?? 0) + 1; };

  const rows = await loadMeetingRows(supabase, workspaceId, { since: windowStart, until: now - ENDED_GRACE_MS });
  const meetings = groupMeetings(rows);
  report.considered = meetings.length;
  if (!meetings.length) return report;

  const held = write ? await cardsHoldingKeys(supabase, workspaceId, meetings.map((m) => m.key)) : new Set();
  const fresh = meetings.filter((m) => { if (held.has(m.key)) { skip('already has a card'); return false; } return true; });

  const own = await loadOwnDomains(supabase, workspaceId).catch(() => new Set());
  const ents = await describeEntities(supabase, workspaceId, fresh.flatMap((m) => m.entityIds));
  const { data: ws } = await supabase.from('workspaces').select('name').eq('id', workspaceId).maybeSingle();
  const timeZone = await getWorkspaceTimezone(supabase, workspaceId).catch(() => undefined);
  const emailVoice = await followUpEmailVoice(supabase, workspaceId);

  // Resolve each meeting to ONE customer account; read its text.
  const byAccount = new Map();
  for (const m of fresh) {
    const people = m.entityIds.map((id) => ents.get(id)).filter(Boolean);
    const outside = people.filter((p) => !p.internal && !(p.email && isOwnEmail(p.email, own)));
    if (!outside.length) { skip('internal or no customer on it'); continue; }
    const companies = outside.map((p) => p.companyId).filter(Boolean);
    const counts = new Map(); for (const c of companies) counts.set(c, (counts.get(c) ?? 0) + 1);
    let accountId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

    let text = cleanMeetingText(m.rawText);
    let attendeeEmails = outside.map((p) => p.email).filter((e) => e && !isOwnEmail(e, own));
    if (m.fellowNoteId) {
      const n = await fellowNotes(supabase, workspaceId, m.fellowNoteId).catch(() => null);
      if (n?.text) text = cleanMeetingText(n.text);
      if (n?.attendeeEmails?.length) attendeeEmails = n.attendeeEmails.filter((e) => !isOwnEmail(e, own));
      if (n?.subject) {
        const subj = (await describeEntities(supabase, workspaceId, [n.subject]).catch(() => new Map())).get(n.subject);
        const fromNote = subj?.type === 'company' ? subj.id : subj?.companyId ?? null;
        if (fromNote) accountId = fromNote;
      }
    }
    let recorded = false;
    if (m.notesRef) {
      const n = await recorderNotes(supabase, workspaceId, m.notesRef).catch(() => null);
      if (n?.text) { text = cleanMeetingText(n.text); recorded = true; }
      if (n?.attendeeEmails?.length) {
        const theirs = n.attendeeEmails.map((e) => String(e).toLowerCase()).filter((e) => !isOwnEmail(e, own));
        if (theirs.length) attendeeEmails = [...new Set([...attendeeEmails, ...theirs])];
      }
    }
    if (!accountId) { skip('no account for the attendees'); continue; }
    const why = skipReason({ ...m, hasNotes: !!m.fellowNoteId || recorded || hasMeetingNotes(m.rawText) }, text, { now, since: windowStart });
    if (why) { skip(why); continue; }
    // A call with no one we sell to gets no follow-up card (GET-1147): its route says who it was with.
    if (m.notesRef && !(await isSellingCall(supabase, workspaceId, m.notesRef).catch(() => true))) { skip('not a sales call'); continue; }
    const list = byAccount.get(accountId) ?? [];
    list.push({ ...m, accountId, text, textLength: text.length, attendeeEmails, attendeeEntityIds: outside.map((p) => p.id) });
    byAccount.set(accountId, list);
  }

  // One meeting recorded by two tools can sit under two accounts; fold those first (richest wins).
  const unique = new Set(dedupeAcrossSources([...byAccount.values()].flat()));
  for (const [acct, list] of byAccount) {
    const keep = list.filter((m) => unique.has(m));
    report.duplicates += list.length - keep.length;
    if (keep.length) byAccount.set(acct, keep); else byAccount.delete(acct);
  }

  const cards = write ? await existingCards(supabase, workspaceId, [...byAccount.keys()]) : [];
  let built = 0;
  for (const [accountId, list] of byAccount) {
    for (const m of dedupeSameMeeting(list)) {
      if (built >= limit) { skip('waiting for the next run'); continue; }
      const target = mergeTarget(cards, accountId, now);
      // The same meeting arriving from a second source: remember the key, change nothing else.
      if (target && isSameMeetingAsCard(target, m.at)) {
        report.duplicates++;
        if (write) {
          await supabase.from('follow_ups').update({ meeting_keys: [...new Set([...(target.meeting_keys ?? []), m.key])] }).eq('id', target.id);
        }
        continue;
      }

      const ctx = await accountContext(supabase, workspaceId, accountId);
      const sourceIds = [m.fellowNoteId, m.key.split(':').slice(1).join(':')].filter(Boolean);
      const existingTasks = await tasksFiledFor(supabase, workspaceId, [accountId, ...m.attendeeEntityIds], sourceIds).catch(() => []);
      const repName = ctx.reviewer.name ?? null;
      const meetingRef = { key: m.key, source: m.source, kind: meetingKind(m.title), title: m.title, at: m.endsAt ?? m.at, observation_id: m.observationIds[0] ?? null };
      const allMeetings = target ? [...(target.meetings ?? []), meetingRef] : [meetingRef];
      const intel = await followUpIntelligence(supabase, workspaceId, accountId);

      const { system, user } = buildFollowUpPrompt({
        ourCompany: ws?.name ?? null, repName,
        account: { name: ctx.name, domain: ctx.domain, isCustomer: ctx.isCustomer },
        deals: ctx.openDeals,
        meetings: [{ kind: meetingRef.kind, title: m.title, at: m.at, text: m.text }],
        existingTasks,
        previous: target ? { tasks: (target.content?.tasks ?? []).filter((t) => !t.existing).map((t) => ({ id: t.id, text: t.text })), summary: target.content?.summary ?? null } : null,
        emailVoice,
        intelligence: intel?.text ?? null,
      });

      let msg;
      try {
        msg = await createMessage({
          meter: false, workspaceId,
          feature: 'follow-up-card', model: pipelineModel(), max_tokens: 3000, system,
          messages: [{ role: 'user', content: user }],
          accept: (t) => /\{[\s\S]*"summary"[\s\S]*\}/.test(String(t ?? '')),
        });
      } catch (err) {
        log(`[follow-ups] ${workspaceId} ${m.key}: model failed: ${err?.message ?? err}`);
        skip('model failed'); continue;
      }
      if (write) await meterLLM(supabase, workspaceId, 'follow-up-card', msg).catch(() => {});
      const answer = (msg.content || []).find((b) => b.type === 'text')?.text ?? '';
      const content = parseFollowUpAnswer(answer, {
        previous: target?.content ?? null, existingTasks, openDeals: ctx.openDeals, recipients: pickRecipients(m.attendeeEmails, ctx.domain),
      });
      if (!isWorthACard(content)) { skip('nothing to follow up on'); continue; }
      // Which Intelligence points the email was shown, so a sent follow-up can be traced to them.
      if (intel?.refs.length) content.intelligence = intel.refs;
      // The model says "Friday"; code turns it into a date against the MEETING's day.
      for (const t of content.tasks) if (!t.existing && !t.due && t.due_phrase) t.due = resolveDuePhrase(t.due_phrase, new Date(m.at), timeZone);
      built++;

      const row = {
        workspace_id: workspaceId, account_entity_id: accountId,
        deal_entity_id: ctx.openDeals.length === 1 ? ctx.openDeals[0].id : null,
        status: 'ready', meetings: allMeetings,
        meeting_keys: [...new Set([...(target?.meeting_keys ?? []), m.key])],
        content, reviewer_name: ctx.reviewer.name, reviewer_email: ctx.reviewer.email,
        model: msg.model ?? pipelineModel(), updated_at: new Date(now).toISOString(),
      };
      report.cards.push({ account: ctx.name, accountId, merged: !!target, ...row });
      if (!write) continue;
      if (target) {
        report.merged++;
        const history = [...(Array.isArray(target.history) ? target.history : []), { at: new Date(now).toISOString(), content: target.content, meetings: target.meetings }];
        const { error } = await supabase.from('follow_ups').update({ ...row, history }).eq('id', target.id);
        if (error) log(`[follow-ups] ${workspaceId} merge into ${target.id} failed: ${error.message}`);
        else Object.assign(target, { ...row, history });
      } else {
        const { data, error } = await supabase.from('follow_ups').insert(row).select('id, account_entity_id, status, meeting_keys, meetings, content, history, updated_at').maybeSingle();
        if (error) log(`[follow-ups] ${workspaceId} insert failed: ${error.message}`);
        else if (data) cards.push(data);
      }
    }
  }
  return report;
}

/** Cron entry: every workspace that switched the engine on. */
export async function runFollowUpBuilder() {
  const supabase = getSupabaseClient();
  const { data: settings, error } = await supabase.from('follow_up_settings').select('workspace_id, backfill_from').eq('enabled', true);
  if (error) { console.warn('[follow-ups] settings unreadable:', error.message); return; }
  for (const s of settings ?? []) {
    try {
      const now = Date.now();
      const backfill = s.backfill_from ? Date.parse(s.backfill_from) : null;
      const since = backfill && backfill < now - LIVE_WINDOW_MS ? backfill : now - LIVE_WINDOW_MS;
      const r = await buildFollowUpsForWorkspace(supabase, s.workspace_id, { now, since });
      if (r.cards.length || r.duplicates) {
        console.log(`[follow-ups] ${s.workspace_id}: ${r.cards.length} card(s) (${r.merged} merged), ${r.duplicates} duplicate(s) folded, skipped ${JSON.stringify(r.skipped)}`);
      }
    } catch (err) {
      console.warn(`[follow-ups] ${s.workspace_id} failed:`, err?.message ?? err);
    }
  }
}
