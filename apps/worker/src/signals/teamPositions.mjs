// Our team's position on an account, from our own internal calls (GET-1805).
//
// When two of us talk about a customer between ourselves, the internal meeting summary already
// scopes each decision, next step, conclusion and open question to one account
// ("account:Harborline"). Until now those stayed on the call's summary page, filed on a teammate,
// so the account itself, its briefs and every agent reading it never learned where we are with it.
//
// Here each account-scoped item becomes one our-side fact on that account (our_decision, our_plan,
// our_view), with who owns it (the name, and the member when the name is exactly one of us) and the
// call it came from. They are facts, so they are shared with the team like every fact (3 Dec
// ruling); the transcript stays with the people who were on the call. The briefs read them with
// everything else, so a brief forms around whatever the account is actually about.
//
// Nothing here creates a company: an account the call named that is not on file is skipped.

import { teamPositionsOf, loadMemberRoster, memberForSpeaker } from '@useroothq/core';
import { saveOurSideFacts } from './ourSide.mjs';

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/\b(inc|llc|ltd|gmbh|corp|co|the)\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The account record for each name the summary used. First the companies the call's mentions
 * resolved to (the memory layer already judged them); then a company on file whose name is exactly
 * that name, when there is only one. Returns Map<normalised name, entity id>.
 */
export async function resolveAccounts(supabase, workspaceId, names, resolved = []) {
  const out = new Map();
  const want = [...new Set((names ?? []).map(norm).filter(Boolean))];
  for (const c of resolved ?? []) {
    const k = norm(c.name);
    if (k && want.includes(k) && c.entityId && !out.has(k)) out.set(k, c.entityId);
  }
  for (const k of want.filter(k => !out.has(k))) {
    const raw = (names ?? []).find(n => norm(n) === k);
    const { data } = await supabase.from('companies').select('id, name')
      .eq('workspace_id', workspaceId).ilike('name', String(raw).replace(/[%_]/g, '')).limit(3);
    const hits = (data ?? []).filter(r => norm(r.name) === k);
    if (hits.length === 1) out.set(k, hits[0].id);
  }
  return out;
}

/**
 * File one internal meeting's positions on the accounts it was about. Best-effort: logs and
 * returns what it wrote, never throws.
 * @returns {Promise<{ written: number, skipped: string[] }>} skipped = account names not on file
 */
export async function fileTeamPositions({ supabase, workspaceId, summary, sourceRef, documentId = null, occurredAt = null,
  resolvedCompanies = [], sourceSystem = null, title = null, roster = null, dryRun = false }) {
  const none = { written: 0, skipped: [] };
  try {
    const positions = teamPositionsOf(summary);
    if (!positions.length || !sourceRef) return none;
    const accounts = await resolveAccounts(supabase, workspaceId, positions.map(p => p.account), resolvedCompanies);
    const members = roster ?? await loadMemberRoster(supabase, workspaceId).catch(() => []);
    const facts = [];
    const skipped = new Set();
    for (const p of positions) {
      const companyId = accounts.get(norm(p.account));
      if (!companyId) { skipped.add(p.account); continue; }
      facts.push({
        companyId, onAccountId: companyId, betweenUs: true, teamPosition: true, documentId, sourceTitle: title,
        category: p.category, label: p.label, content: p.content, quote: p.quote,
        speaker: p.speaker, speakerUserId: memberForSpeaker(members, p.speaker),
      });
    }
    if (skipped.size) console.log(`[TEAM_POSITION] ${sourceRef}: not on file, skipped: ${[...skipped].join(', ')}`);
    const written = await saveOurSideFacts(supabase, workspaceId, facts,
      { type: 'internal_meeting', source: sourceSystem, sourceRef, occurredAt, dryRun });
    if (written.length) console.log(`[TEAM_POSITION] ${sourceRef}: ${written.length} position(s) filed on ${new Set(facts.map(f => f.companyId)).size} account(s)`);
    return { written: written.length, skipped: [...skipped] };
  } catch (err) {
    console.warn('[TEAM_POSITION] failed:', err?.message ?? err);
    return none;
  }
}
