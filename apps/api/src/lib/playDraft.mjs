// A draft on every row (GET-1479): the ready-made Plays that are about writing to someone (Deal went
// quiet, You owe a reply, You promised a follow-up) come with the email already drafted, from the
// person's account record, in the team's house rules and the sender's own directives. Written behind
// the request, once per row, kept on the row (ri_recommendations evidence.draft). Nothing is sent:
// the person copies it, or approves the row.
import { getAccountRecord } from '@useroothq/core';
import { requireUsage } from './meters.mjs';
import { createMessage, messageText } from './llm.mjs';
import { EMAIL_DRAFT_SYSTEM, parseEmailDraft, DEFAULT_SUBJECT } from './emailDraft.mjs';
import { loadMemberProfile, buildMemberBlock } from './agentDirectives.mjs';

export const DRAFT_MAX = 10;        // drafts per Play per pass; the rest come on the next load
export const DRAFT_PLAYS = {
  'deal-went-quiet': 'A short, specific nudge to restart the deal: pick up exactly where the last conversation left off, offer one easy next step. No guilt, no "just checking in".',
  'owes-reply': 'Reply to what they last asked or said. Answer it if the record has the answer; if not, say when they will have it. Short.',
  'promised-follow-up': 'Deliver on the promise made: say what was promised and give it, or the date it comes. Short.',
};
export const draftsFor = (slug) => Object.hasOwn(DRAFT_PLAYS, slug);

/** The model's user turn for one row. Pure. */
export function rowDraftRequest(slug, row, context) {
  const e = row.evidence ?? {};
  return [
    `Recipient: ${e.person?.name ?? e.person?.email ?? 'there'}${e.account?.name ? ` at ${e.account.name}` : ''}`,
    `Why you are writing (Root noticed this): ${row.text ?? ''}`,
    e.cells?.last_title ? `Last talked about: ${e.cells.last_title}` : null,
    e.cells?.deal ? `The deal: ${e.cells.deal}${e.cells.stage ? `, at ${e.cells.stage}` : ''}` : null,
    `What to write: ${DRAFT_PLAYS[slug]}`,
    '',
    `Account record:\n${context}`,
  ].filter((l) => l !== null).join('\n');
}

async function contextOf(supabase, ws, personId, viewer) {
  const ctx = { workspaceId: ws, viewerUserId: viewer, viewerScope: 'member', openVisibility: true, teamOnly: true };
  const acc = await getAccountRecord(supabase, ws, personId, ctx).catch(() => null);
  const claims = acc?.claims ?? {};
  return JSON.stringify({
    claims: Object.fromEntries(Object.entries(claims).slice(0, 40).map(([k, c]) => [k, c?.value ?? c])),
    facts: (acc?.facts ?? []).slice(0, 15),
    documents: (acc?.documents ?? []).slice(0, 4),
  }).slice(0, 8000);
}

async function writeDraft({ supabase, ws, slug, row, viewer, memberBlock }) {
  const context = await contextOf(supabase, ws, row.evidence.person.id, viewer);
  const msg = await createMessage({
    meter: { workspaceId: ws }, feature: 'play-draft', tier: 'writing', max_tokens: 900,
    system: [EMAIL_DRAFT_SYSTEM, memberBlock].filter(Boolean).join('\n\n'),
    messages: [{ role: 'user', content: rowDraftRequest(slug, row, context) }],
  });
  const { subject, body } = parseEmailDraft(messageText(msg));
  return body ? { subject: subject || DEFAULT_SUBJECT, body } : null;
}

const inFlight = new Set();

/**
 * Waiting rows with a person and no draft get one. `kept`: [{ id, status, text, evidence }].
 * `write` is the drafter (tests hand their own). -> number of rows drafted
 */
export async function fillDrafts(supabase, ws, slug, kept, { viewer = null, write = writeDraft, max = DRAFT_MAX, usage = usageOk } = {}) {
  if (!draftsFor(slug)) return 0;
  const key = `${ws}:${slug}`;
  if (inFlight.has(key)) return 0;
  const need = kept.filter((r) => r.status === 'open' && r.evidence?.person?.id && !r.evidence?.draft).slice(0, max);
  if (!need.length) return 0;
  inFlight.add(key);
  try {
    // Drafts are usage (metered to the workspace): none when its usage is paused or there is no plan.
    if (!(await usage(supabase, ws))) return 0;
    const profile = viewer ? await loadMemberProfile(supabase, ws, viewer).catch(() => null) : null;
    const memberBlock = profile ? buildMemberBlock(profile, { includePrefs: false }) : '';
    let n = 0;
    for (const row of need) {
      try {
        const d = await write({ supabase, ws, slug, row, viewer, memberBlock });
        if (!d) continue;
        // Read the row again: the fit check may have written its line meanwhile.
        const { data: now } = await supabase.from('ri_recommendations').select('evidence').eq('workspace_id', ws).eq('id', row.id).maybeSingle();
        const { error } = await supabase.from('ri_recommendations').update({ evidence: { ...(now?.evidence ?? row.evidence), draft: { ...d, at: new Date().toISOString() } } }).eq('workspace_id', ws).eq('id', row.id);
        if (!error) n++;
      } catch (e) { console.warn(`[play-draft] ${slug} ${row.id}: ${e?.message ?? e}`); }
    }
    return n;
  } finally { inFlight.delete(key); }
}

export async function usageOk(supabase, ws) {
  return (await requireUsage(supabase, ws).catch(() => ({ ok: true }))).ok;
}
