// The size of a company's Customer Success team, as a call or an email states it (GET-1858). The ICP
// names a CS team size ("a CS team of 10 or more"), and the only way to check it against who buys is
// what buyers say: "me and two CSMs", "we're four in CS now". The reader puts the number on the fact
// about their company (`cs_team`), and the filer turns it into a state observation on the company,
// the same way a stated headcount becomes one (GET-1838).
//
// Only an explicit count of the team today, at their company: never a past job ("I had fourteen CSMs
// at my last place"), never the whole company, never our own team.
//
// Pure: no database, no model.

import { normaliseHeadcount } from './headcount.mjs';

const MAX_CS_TEAM = 5_000;

/**
 * The reader's `cs_team` field, checked: a whole number or { min, max }, as normaliseHeadcount reads
 * it, and no bigger than any CS team is. Anything else is null. Pure.
 */
export function normaliseCsTeam(v) {
  const n = normaliseHeadcount(v);
  if (n == null) return null;
  const hi = typeof n === 'number' ? n : n.max;
  return hi <= MAX_CS_TEAM ? n : null;
}

/** The cs_team a learned fact about a company carries, or null. Pure. */
export function csTeamOf(item) {
  if (!item || item.kind !== 'learned' || !String(item.about ?? '').startsWith('c:')) return null;
  return normaliseCsTeam(item.cs_team);
}

export const CS_TEAM_PROPERTY = 'cs_team_size';

/**
 * The state observation one stated CS team size becomes on its company: keyed on the conversation and
 * the company, so filing the same conversation again writes nothing new. Pure.
 */
export function csTeamObservation({ workspaceId, entityId, value, sourceRef, observedAt, quote = null, fact = null, speaker = null, lines = null, claimId = null }) {
  return {
    workspaceId, entityId, kind: 'state', property: CS_TEAM_PROPERTY, value,
    source: 'conversation', method: 'extraction', observedAt: observedAt ?? undefined,
    externalId: `cs_team:${sourceRef ?? claimId}:${entityId}`,
    sourceRef: sourceRef ?? undefined,
    raw: { quote, fact, speaker, lines, claim_id: claimId },
  };
}

/** A CS team size as words: 3 → "3 people in CS", { min: 3, max: 4 } → "3-4 people in CS". Pure. */
export function csTeamText(v) {
  if (typeof v === 'number') return `${v} ${v === 1 ? 'person' : 'people'} in CS`;
  if (v && typeof v === 'object' && v.min != null && v.max != null) return `${v.min}-${v.max} people in CS`;
  return null;
}
