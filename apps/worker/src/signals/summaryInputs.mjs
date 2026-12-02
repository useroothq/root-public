// What the account and person summaries are written from (GET-1255). Pure, so the tests can read
// exactly what the model is shown.
//
// Two rules the summaries kept breaking:
//   1. Every writer's facts count, not only the worker's extractor. The account summary filtered on
//      `source === 'signal_extraction'`, which listAccountNotes stopped doing for the same reason:
//      a fact from a meeting reader, an agent's `record` or a person typed in was invisible, and an
//      account with only those facts read "nothing to summarize" and never got a summary.
//   2. The model is told where the deal stands. The person summary loaded the stage and never put it
//      in the prompt, so a CTO in negotiation came out as "a prospect in early-stage engagement".

/** Is this note a fact a summary may use? Bookkeeping (documents, health reads, speaker-link notes)
 *  is not. Matches the account record's own test (listAccountNotes / isFact). */
export function isSummaryFact(n) {
  return !!n && n.intel !== false && !n.metadata?.doc_type && typeof n.content === 'string' && n.content.trim() !== '';
}

const day = (iso) => {
  const t = iso ? new Date(iso) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : null;
};

/** The facts a summary reads, newest said first, capped. */
export function summaryFacts(notes, limit = 25) {
  return (notes || [])
    .filter(isSummaryFact)
    .sort((a, b) => String(b.said_at ?? b.created_at ?? '').localeCompare(String(a.said_at ?? a.created_at ?? '')))
    .slice(0, limit);
}

/** One fact as a prompt line: category, what was said, when, and who said it when known. */
export function factLine(f, whoById = null) {
  const who = whoById && f.metadata?.voiced_by_contact_id ? whoById.get(f.metadata.voiced_by_contact_id) : null;
  const when = day(f.said_at ?? f.created_at);
  return `- [${f.category || 'general'}] ${String(f.content).trim()}${who ? ` (said by ${who})` : ''}${when ? ` (${when})` : ''}`;
}

/** Plain words for a canonical stage, for a prompt. */
export function stageWords(stage) {
  if (!stage) return null;
  return String(stage).replace(/_/g, ' ');
}

/** Facts about what they want from OUR product read like facts about them; say so once. */
export const PRODUCT_REQUEST_RULE =
  'A fact about how they want our product, our reports or our service to work is a request to us. Mention it as their request, never as advice on how to talk to them.';

/**
 * The person summary prompt. `offSale` is { label } for a peer, investor or partner (GET-1147),
 * who is never called a prospect.
 */
/**
 * The names we keep, for a summary to spell them right (GET-1316): unique, trimmed, at most `max`. Pure.
 * Transcripts mishear names ("YHA" for Fernpointcap); the record's own spelling wins.
 */
export function spellings(list, max = 30) {
  const seen = new Set();
  const out = [];
  for (const n of list ?? []) {
    const t = String(n ?? '').replace(/\s+/g, ' ').trim();
    if (t.length < 2 || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
}

export function contactSummaryPrompt({ name, title = null, company = null, stage = null, offSale = null, actLines = '', facts = [], pulse = [], us = 'our company', names = [] }) {
  const who = [title, company ? `at ${company}` : null].filter(Boolean).join(' ');
  const known = [
    who ? `${name} is ${who}.` : null,
    !offSale && stage ? `Pipeline stage: ${stageWords(stage)}.` : null,
  ].filter(Boolean).join(' ');
  const factLines = facts.map((f) => factLine(f)).join('\n');
  const pulseLines = pulse.map((p) => `- ${p.topic}: ${p.text}`).join('\n');
  // A portrait, not a log (GET-1281): who they are, what they are to us, what they work on and care
  // about, then one line on where things stand. Counting meetings and emails told nobody who someone is.
  return `Write a short portrait of ${name} for anyone at ${us} about to talk to them: at most 4 sentences, about 80 words, plain prose, no markdown, no bullets.
Say who ${name} is (role, company, background), what they are to ${us}, and what they work on and care about; how they think or decide when the facts show it. End with one sentence on where things stand with them now.
It is not a log: never list or count meetings, emails or messages, and never write "the next step is" unless a fact says so.
The whole team reads it: leave out private matters (money troubles, debt, health, family, relationships) unless they shape working with us. Pick what matters most; it is not a list of everything known.
The summary is about ${name} and nobody else. Other names may appear in what follows (a colleague, our own people) and none of them is the subject. Never describe ${name} using something we said or something said about someone else.
${PRODUCT_REQUEST_RULE}
Use only what is written below, and take the stage and the relationship as given: do not guess.${names.length ? `
Facts come from transcripts, which mishear names. Spell people and companies as they are written here: ${names.join(', ')}. A name in a fact that sounds like one of these is that one (an abbreviation or a misheard company is the company under Known).` : ''}
${offSale?.team
  ? `${name} is on ${us}'s own team (a co-founder, colleague or contractor): describe their role at ${us} and what they own. Never call them a prospect, a buyer, a lead or someone who wants to join; their reviews of our product are a teammate's, not a buyer's.`
  : offSale
  ? `${name} is ${offSale.label} to us, not a buyer: never call them a prospect, a lead or a deal, and never pitch them.`
  : `Say where they stand in the pipeline only if they are buying from us, and only as given.`}${known ? `\n\nKnown: ${known}` : ''}${pulseLines ? `\n\nWhat we know about ${name}, by topic:\n${pulseLines}` : ''}${factLines ? `\n\nStored facts, newest first:\n${factLines}` : ''}${actLines ? `\n\nRecent activity (for the last sentence only), each line marked with who sent it:\n${actLines}` : ''}\n\nSummary:`;
}

/** Their pulse (GET-1281): the beliefs about this record, newest first, as [{ topic, text }]. */
export async function pulseFor(supabase, workspaceId, entityId, limit = 14) {
  const { data } = await supabase.from('memory_beliefs').select('text, last_said_at, source_claim_ids, memory_topics(name)')
    .eq('workspace_id', workspaceId).eq('scope_entity_id', entityId).eq('status', 'current')
    .order('last_said_at', { ascending: false, nullsFirst: false }).limit(limit * 3);
  // The summary is read by the whole team (GET-1282): a point built on someone's personal call stays
  // out, the same rule the Pulse view applies to a viewer who cannot see that call.
  const ids = [...new Set((data ?? []).flatMap((b) => b.source_claim_ids ?? []))];
  const hidden = new Set(), current = new Set();
  for (let i = 0; i < ids.length; i += 200) {
    const { data: rows } = await supabase.from('claims').select('id, value').eq('workspace_id', workspaceId)
      .in('id', ids.slice(i, i + 200)).is('invalid_at', null);
    for (const r of rows ?? []) { current.add(r.id); if (r.value?.metadata?.visibility === 'personal') hidden.add(r.id); }
  }
  return teamPulse(data ?? [], current, hidden).slice(0, limit);
}

/** The points the whole team may read: at least one current source fact, none of them personal. */
export function teamPulse(beliefs, current, hidden) {
  return beliefs.filter((b) => {
    const src = (b.source_claim_ids ?? []).filter((id) => current.has(id));
    return src.length > 0 && !src.some((id) => hidden.has(id));
  }).map((b) => ({ topic: b.memory_topics?.name ?? 'Notes', text: String(b.text ?? '').slice(0, 300) })).filter((p) => p.text);
}

/**
 * Accounts whose newest fact is newer than their summary (or that have none), from note rows
 * ({ workspace_id, entity_id, computed_at }) and each person's company. Restart-proof: it reads the
 * data, not a timer that a deploy drops.
 *
 * @param rows        live note.* claims written in the window
 * @param companyOf   Map person entity id → company id
 * @param companyIds  Set of ids that are companies
 * @param summaryAt   Map company id → summary_generated_at (ISO) or missing
 * @returns [{ workspaceId, companyId, newestFactAt }] newest first
 */
export function accountsBehind(rows, { companyOf, companyIds, summaryAt }) {
  const newest = new Map();   // companyId → { workspaceId, at }
  for (const r of rows || []) {
    const cid = companyIds.has(r.entity_id) ? r.entity_id : companyOf.get(r.entity_id);
    if (!cid || !r.computed_at) continue;
    const prev = newest.get(cid);
    if (!prev || r.computed_at > prev.at) newest.set(cid, { workspaceId: r.workspace_id, at: r.computed_at });
  }
  const out = [];
  for (const [companyId, { workspaceId, at }] of newest) {
    const s = summaryAt.get(companyId);
    if (!s || new Date(s).getTime() < new Date(at).getTime()) out.push({ workspaceId, companyId, newestFactAt: at });
  }
  return out.sort((a, b) => b.newestFactAt.localeCompare(a.newestFactAt));
}
