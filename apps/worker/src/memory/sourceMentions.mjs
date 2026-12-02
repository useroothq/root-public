// An external conversation's mentions into memory (GET-1152, slice 2): calls with customers,
// email threads, DMs and Slack.
//
// No model call extracts them. The claim extractor that already reads the conversation appends one
// `mentions` element to its JSON answer (MENTIONS_PROMPT in @useroothq/core, read off by readReply), and
// the extractor's call sites hand the answers here, fire-and-forget. This grounds them, drops the
// conversation's own participants (they are its subject, not a mention) and our own people, resolves
// the rest with one judge call for the whole conversation (none when nothing is open), and rewrites
// the source's rows in `memory_mentions` through replace_memory_mentions, so a re-read never makes a
// second copy and a confirmation or a "Not them" carries forward.
//
// Personal by default: the owner is the seat whose mailbox or connection produced the source. No
// owner, no reader (fail closed). Nothing here creates a person or a company. The same mention from
// another source is another row (corroboration is grouped at read time, never merged here).

import {
  getInternalEntityIds, loadResolutionPool, resolveMentions, writeMemoryMentions, locateMentionQuote, normalizeName,
  isOwnName, isTeamName, messageText, mentionsFromAnswer, parseExternalMentions, mentionKey, isIdentifierName,
  channelForSource, placeEmailMentions, isSyncOnly, MENTIONS_PROMPT,
} from '@useroothq/core';
import { read } from '../noema/read.mjs';
import { meetingJudge, ownNamesFor } from './meetingMentions.mjs';
import { trackMemoryWrite } from './pending.mjs';

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const fullName = (c) => [str(c?.first_name), str(c?.last_name)].filter(Boolean).join(' ') || str(c?.name) || null;

/**
 * The raw mentions in what the extractor answered: model messages (their text is read) or replies
 * readReply already read (their `mentions`). `answered` is false when not one of them was readable,
 * so a failed read never clears what an earlier read stored.
 */
export function collectMentions(answers = []) {
  const raw = [];
  let answered = false;
  for (const a of answers ?? []) {
    if (!a) continue;
    if (Array.isArray(a.mentions) && typeof a.status === 'string') {
      if (a.status === 'facts' || a.status === 'empty') answered = true;
      raw.push(...a.mentions);
      continue;
    }
    const got = mentionsFromAnswer(messageText(a));
    if (got === null) continue;
    answered = true;
    raw.push(...got);
  }
  return { mentions: parseExternalMentions(raw), answered };
}

/** Whose source it is: the first owner on the activities it came from. Null when none has one. */
export async function ownerOf(supabase, workspaceId, activityIds) {
  const ids = [...new Set(activityIds.filter(Boolean))];
  if (!ids.length) return null;
  const { data } = await supabase.from('observations').select('id, owner_user_id').eq('workspace_id', workspaceId).in('id', ids);
  const byId = new Map((data ?? []).map(r => [r.id, r.owner_user_id ?? null]));
  for (const id of ids) if (byId.get(id)) return byId.get(id);
  return null;
}

/** Our team's names: every seat's name. A person mention of one is us, never stored. */
async function teamNamesOf(supabase, workspaceId) {
  const { data } = await supabase.from('workspace_members').select('users:user_id(name)').eq('workspace_id', workspaceId);
  return (data ?? []).map(m => (Array.isArray(m.users) ? m.users[0] : m.users)?.name).filter(Boolean);
}

/** Participants' records: name and company. Rows the caller already has are used as they are. */
async function participantRecords(supabase, workspaceId, participants) {
  const out = [];
  const missing = participants.filter(p => p?.contactId && !(p.name && 'companyId' in p)).map(p => p.contactId);
  const loaded = new Map();
  if (missing.length) {
    const { data } = await supabase.from('contacts').select('id, first_name, last_name, company, company_id')
      .eq('workspace_id', workspaceId).in('id', [...new Set(missing)]);
    for (const c of data ?? []) loaded.set(c.id, c);
  }
  for (const p of participants) {
    if (!p) continue;
    const c = p.contactId ? loaded.get(p.contactId) : null;
    out.push({
      contactId: p.contactId ?? null,
      name: str(p.name) ?? fullName(c),
      company: str(p.company) ?? str(c?.company),
      companyId: p.companyId ?? c?.company_id ?? null,
    });
  }
  return out;
}

/** Email: the header line each message has in the rendered thread, so a row points at its message. */
const SIDE_HEADER = /^--- (us|them) · .* ---$/;
function messageBlocks(text) {
  const lines = String(text ?? '').split('\n');
  const starts = [];
  lines.forEach((l, i) => { if (SIDE_HEADER.test(l)) starts.push(i); });
  return starts.map((s, i) => ({ start: s + 1, lines: lines.slice(s + 1, starts[i + 1] ?? lines.length) }));
}

/**
 * Write one external conversation's mentions.
 *
 * @param {object} a
 * @param {import('@supabase/supabase-js').SupabaseClient} a.supabase
 * @param {string}   a.workspaceId
 * @param {object[]=} a.answers       the extractor's answers: model messages or readReply results
 * @param {object[]=} a.mentions      or raw mentions already taken out of them
 * @param {string}   a.text           the text the extractor read; quotes are grounded against it
 * @param {string=}  a.type           the extractor's type (meeting_held, email_thread, slack_dm, …)
 * @param {string=}  a.source         the activity's source (gmail, slack, linkedin, fireflies, …)
 * @param {string=}  a.channel        set to override the channel the type and source give
 * @param {string=}  a.sourceRef      `source://<system>/<id>` when the conversation has one
 * @param {string=}  a.aboutUsRef     a rollup's thread ref when it has no sourceRef
 * @param {string=}  a.activityId     the activity it came from (its owner owns the rows)
 * @param {string[]=} a.activityIds   more activities it came from (a call's attendees, a thread's messages)
 * @param {string=}  a.ownerUserId    the owner, when the caller knows it
 * @param {{contactId?: string, name?: string, company?: string, companyId?: string}[]=} a.participants
 *                                    the outside people on it: never a mention, and the scope
 * @param {string[]=} a.ourNames      our side's names as the text labels them
 * @param {{ id: string, body?: string, from?: string, to?: string }[]=} a.messages  an email's messages,
 *                                    oldest first: quoted history counts once, at the message that wrote it
 * @param {string[]=} a.headerAddresses  addresses from the participant headers (the only identifiers)
 * @param {string=}  a.title
 * @param {string=}  a.occurredAt
 * @param {boolean=} a.dryRun
 * @param {Function=} a.judge         injected for tests; defaults to one extraction-tier read
 */
export function writeSourceMentions(args) {
  // Tracked, so a run that ends on its own waits for it (pending.mjs).
  return trackMemoryWrite(writeSourceMentionsNow(args));
}

async function writeSourceMentionsNow({
  supabase, workspaceId, answers = null, mentions: given = null, text, type = null, source = null, channel = null,
  sourceRef = null, aboutUsRef = null, activityId = null, activityIds = [], ownerUserId = undefined,
  participants = [], ourNames = [], messages = null, headerAddresses = [], title = null, occurredAt = null,
  dryRun = false, judge = undefined,
}) {
  const none = { written: 0, linked: 0, probably: 0, unresolved: 0, judged: 'skipped', skipped: null };
  if (dryRun || isSyncOnly()) return { ...none, skipped: 'dry_run' };
  const ch = channel ?? channelForSource(type, source);
  if (!ch) return { ...none, skipped: 'not_a_conversation' };
  const collected = given ? { mentions: parseExternalMentions(given), answered: true } : collectMentions(answers ?? []);
  // A read that failed outright says nothing about who was named: what is stored stays.
  if (!collected.answered) return { ...none, skipped: 'no_answer' };

  // The mailbox's owner rides on an email thread's messages; otherwise it is the activity's.
  const owner = ownerUserId !== undefined ? ownerUserId
    : (messages ?? []).map(m => m?.owner_user_id).find(Boolean)
      ?? await ownerOf(supabase, workspaceId, [activityId, ...activityIds, ...(messages ?? []).map(m => m?.id)]).catch(() => null);
  const sourceKind = ch === 'call' && sourceRef ? 'meeting' : 'activity';
  // A rollup is one thread per teammate's account: the owner keeps two owners' threads apart.
  const sourceId = sourceRef ?? (aboutUsRef ? `${aboutUsRef}${owner ? `#${owner}` : ''}` : activityId ? `activity://${activityId}` : null);
  if (!sourceId) return { ...none, skipped: 'no_source' };
  const src = { ownerUserId: owner ?? null, sourceKind, sourceId, documentId: null, channel: ch, sourceTitle: title, saidAt: occurredAt };
  const source_ = String(text ?? '');

  // Who is "us", and who is on the conversation.
  const team = await getInternalEntityIds(supabase, workspaceId).catch(() => new Set());
  const teamNames = [...new Set([...(ourNames ?? []), ...(await teamNamesOf(supabase, workspaceId).catch(() => []))].filter(n => n && n !== 'You'))];
  const ownNames = await ownNamesFor(supabase, workspaceId).catch(() => []);
  const people = (await participantRecords(supabase, workspaceId, participants ?? [])).filter(p => !p.contactId || !team.has(p.contactId));
  const participantIds = new Set(people.map(p => p.contactId).filter(Boolean));
  const participantCompanyIds = new Set(people.map(p => p.companyId).filter(Boolean));
  const participantNames = people.map(p => p.name).filter(Boolean);
  const participantCompanies = new Set(people.map(p => normalizeName(p.company, 'company')).filter(Boolean));
  // Identifiers come only from the participant headers: the From and To lines, never the body.
  const headers = new Set([...(headerAddresses ?? []), ...(messages ?? []).flatMap(m => [m?.from, m?.to])]
    .flatMap(a => String(a ?? '').toLowerCase().match(/[^\s@<>(),;"']+@[^\s@<>(),;"']+/g) ?? []));

  // Not mentions: our own names, our people, the participants and their companies.
  const dropped = [];
  let spoken = [];
  for (const m of collected.mentions) {
    const isUs = isOwnName(m.name, ownNames) || (m.kind === 'person' && isTeamName(m.name, teamNames));
    const isThem = (m.kind === 'person' && isTeamName(m.name, participantNames))
      || (m.kind === 'company' && participantCompanies.has(normalizeName(m.name, 'company')))
      || headers.has(m.name.trim().toLowerCase());
    if (isUs || isThem) { dropped.push(m.name); continue; }
    spoken.push(m);
  }

  // Email: the same sentence down a thread counts once; reply history in a message read on its own
  // was read with the message it quotes.
  let placed = null;
  if (ch === 'email') {
    const msgs = messages?.length ? messages : [{ id: activityId ?? 'message', body: source_ }];
    placed = placeEmailMentions(spoken, msgs, { historyCovered: !messages?.length });
    spoken = placed.map(p => p.mention);
  }

  // An identifier in body text never resolves anyone: stored as said, never linked.
  const bodyIds = spoken.filter(m => isIdentifierName(m.name));
  const open = spoken.filter(m => !isIdentifierName(m.name));

  // Scope: the participants and their companies first. Our own people are never scope or candidates.
  const scope = [...new Set([...participantIds, ...participantCompanyIds])].filter(id => !team.has(id));
  let res = { mentions: [], judged: 'skipped', ownNameDropped: [] };
  if (open.length) {
    const pool = await loadResolutionPool(supabase, workspaceId, { names: open.map(m => ({ name: m.name, kind: m.kind })), scopeEntityIds: scope, ownerUserId: owner ?? null });
    res = await resolveMentions({
      mentions: open, source: source_, title,
      peopleOnCall: Math.max(2, people.length + 1),
      profiles: pool.profiles.filter(p => !team.has(p.id)), aliases: pool.aliases.filter(a => !team.has(a.entityId)),
      scopeEntityIds: scope, ownNames, teamNames, truncatedNames: pool.truncatedNames,
      // What earlier answers taught (GET-1157): names turned down, and which kinds of match to trust.
      rejections: pool.rejections ?? [], calibration: pool.calibration ?? {},
      visibility: 'personal',
      judge: judge === undefined ? meetingJudge(supabase, workspaceId) : judge,
    });
  }
  const unresolvedAsSaid = bodyIds.map((m) => {
    const loc = locateMentionQuote(m.quote, source_);
    return { name: m.name.trim(), kind: m.kind, quote: loc.quote, why: m.why, share: m.share, speaker: loc.speaker ?? m.speaker ?? null,
      speakerUncertain: true, lineStart: loc.lineStart, lineEnd: loc.lineEnd, standing: m.standing, sensitive: !!m.sensitive,
      visibility: 'personal', entityId: null, tier: 'unresolved', method: 'none', evidence: null, confidence: null, failures: ['identifier_in_body'] };
  });

  // A participant (or their company) reached by another name is still the subject, not a mention.
  let rows = [...res.mentions.filter(m => !m.folded), ...unresolvedAsSaid]
    .filter(r => !(r.entityId && (participantIds.has(r.entityId) || participantCompanyIds.has(r.entityId))));

  // Email rows point at the message that wrote the line: its lines in the thread, its sender.
  if (placed && messages?.length) {
    const blocks = messageBlocks(source_);
    const byKey = new Map(placed.map(p => [mentionKey(p.mention), p]));
    rows = rows.map((r) => {
      const p = byKey.get(mentionKey(r));
      const i = p?.messageId ? messages.findIndex(m => m.id === p.messageId) : -1;
      if (i < 0) return r;
      const block = blocks[i];
      const loc = block ? locateMentionQuote(r.quote, block.lines.join('\n')) : null;
      return { ...r, speaker: str(messages[i].from) ?? r.speaker, speakerUncertain: !str(messages[i].from),
        ...(loc?.quote ? { lineStart: block.start + loc.lineStart, lineEnd: block.start + loc.lineEnd } : {}) };
    });
  }

  const written = await writeMemoryMentions(supabase, workspaceId, src, rows);
  const count = (t) => rows.filter(m => m.tier === t).length;
  return { written, linked: count('linked'), probably: count('probably'), unresolved: count('unresolved'), judged: res.judged, dropped, skipped: null, sourceId, owner: owner ?? null };
}

/**
 * A conversation the relationship read places entirely with our own team (GET-1147: a co-founder who
 * is not a seat, on a personal address). Nothing about them is extracted, so no extractor answer
 * carries its mentions; the asides about accounts in it are exactly what memory is for. So it gets
 * one read of its own that asks for the mentions only, never a fact, and they are written like any
 * other source's. Fire-and-forget like writeSourceMentions, and tracked the same way.
 * Takes writeSourceMentions' arguments, without `answers`.
 */
export function writeTeamMentions(args) {
  return trackMemoryWrite((async () => {
    if (args.dryRun || isSyncOnly()) return { written: 0, skipped: 'dry_run' };
    return writeSourceMentionsNow({ ...args, answers: await readMentionsOnly(args) });
  })());
}

/** The mentions-only read: one extraction-tier call. An answer readReply-shaped, or none. */
export async function readMentionsOnly({ supabase, workspaceId, text, type = null }) {
  const r = await read({
    supabase, workspaceId,
    feature: 'memory-mentions-extract',
    maxTokens: 2000,
    accept: (t) => mentionsFromAnswer(t) !== null,
    parse: (t) => mentionsFromAnswer(t),
    prompt: `This ${type === 'email_thread' ? 'email thread' : 'conversation'} is between people on our own team. Record NO facts about anyone: answer only with the mentions, as [{"mentions": [...]}], or [] when nobody else is named.

${MENTIONS_PROMPT}

<<<CONVERSATION
${String(text ?? '')}
CONVERSATION>>>`,
  });
  return r.ok ? [{ status: r.value.length ? 'facts' : 'empty', mentions: r.value }] : [];
}

// The prompt fragment, re-exported so the extractor's one import brings both.
export { MENTIONS_PROMPT } from '@useroothq/core';
