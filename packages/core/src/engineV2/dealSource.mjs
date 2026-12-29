// Where a customer came from, as a call or an email states it (GET-1857). The CRM's source field is
// often empty; the truth is said out loud: "Oskar sent us your way", "we found you through the free
// trial", "six of our last ten wins came through people I know". The reader puts a `source` on the
// fact about that company, and the filer turns it into a state observation on the company, the same
// way a stated headcount becomes one (GET-1838). The deal's source is derived from those
// (services/dealSource.mjs).
//
// Pure: no database, no model.

/** The channels a customer can come in through, with the words a report shows. */
export const SOURCE_CHANNELS = Object.freeze([
  { key: 'founder_network', label: "A founder's own network" },
  { key: 'partner', label: 'A partner' },
  { key: 'referral', label: 'A referral from a customer or contact' },
  { key: 'inbound_trial', label: 'Inbound: the free trial' },
  { key: 'inbound', label: 'Inbound: they found us' },
  { key: 'outbound', label: 'Outbound: we reached out' },
  { key: 'event', label: 'An event' },
]);
const KEYS = new Set(SOURCE_CHANNELS.map(c => c.key));
export const SOURCE_LABEL = Object.freeze(Object.fromEntries([...SOURCE_CHANNELS.map(c => [c.key, c.label]), ['unknown', 'No source on record']]));

// What a reader might write instead of a key.
const ALIAS = {
  network: 'founder_network', founder: 'founder_network', personal_network: 'founder_network', founders_network: 'founder_network',
  partnership: 'partner', reseller: 'partner', agency: 'partner',
  intro: 'referral', introduction: 'referral', customer_referral: 'referral', word_of_mouth: 'referral',
  trial: 'inbound_trial', free_trial: 'inbound_trial', self_serve: 'inbound_trial', signup: 'inbound_trial',
  website: 'inbound', search: 'inbound', content: 'inbound', organic: 'inbound',
  cold: 'outbound', cold_email: 'outbound', prospecting: 'outbound',
  conference: 'event', webinar: 'event', meetup: 'event',
};

const keyOf = (v) => {
  const k = String(v ?? '').trim().toLowerCase().replace(/['’]/g, '').replace(/[\s-]+/g, '_');
  if (KEYS.has(k)) return k;
  return ALIAS[k] ?? null;
};

/**
 * The reader's `source` field, checked: { channel, via } with a known channel, or a bare channel
 * string. `via` is who or what brought them (a partner's name, the person who introduced them),
 * at most 60 characters. Anything else is null. Pure.
 */
export function normaliseSource(v) {
  if (v == null || v === '') return null;
  const raw = typeof v === 'string' ? { channel: v } : (typeof v === 'object' && !Array.isArray(v) ? v : null);
  if (!raw) return null;
  const channel = keyOf(raw.channel ?? raw.kind ?? raw.type);
  if (!channel) return null;
  const via = String(raw.via ?? raw.by ?? '').trim().slice(0, 60) || null;
  return { channel, via };
}

export const SOURCE_PROPERTY = 'acquisition_source';
export const SOURCE_OBS_SOURCE = 'conversation';

/**
 * The state observation one stated source becomes on its company: keyed on the conversation and
 * the company, so filing the same conversation again writes nothing new. Pure.
 */
export function sourceObservation({ workspaceId, entityId, value, sourceRef, observedAt, quote = null, fact = null, speaker = null, lines = null, claimId = null }) {
  return {
    workspaceId, entityId, kind: 'state', property: SOURCE_PROPERTY, value,
    source: SOURCE_OBS_SOURCE, method: 'extraction', observedAt: observedAt ?? undefined,
    externalId: `source:${sourceRef ?? claimId}:${entityId}`,
    sourceRef: sourceRef ?? undefined,
    raw: { quote, fact, speaker, lines, claim_id: claimId },
  };
}

/** A source as words: { channel: 'partner', via: 'Fernpoint' } → "A partner (Fernpoint)". Pure. */
export function sourceText(v) {
  const s = normaliseSource(v);
  if (!s) return null;
  return s.via ? `${SOURCE_LABEL[s.channel]} (${s.via})` : SOURCE_LABEL[s.channel];
}
