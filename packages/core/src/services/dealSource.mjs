// A deal's source, and wins by source (GET-1857).
//
// Where a deal came from is read off its account, never typed in: the EARLIEST source a call or an
// email stated plainly for the company (a doubtful one only when nothing else was said) (engineV2/dealSource.mjs files those as `acquisition_source` state
// observations). When nothing was ever said, the first touch on record decides it: an email we sent
// before they ever wrote to us is outbound, marked `basis: 'first_touch'` because it is weaker than
// a stated source (a founder's intro also often starts with our email). Otherwise the source is
// unknown, never a guess.
//
// Pure: the caller hands in the observations.

import { normaliseSource, SOURCE_LABEL, SOURCE_CHANNELS } from '../engineV2/dealSource.mjs';
import { pct1 } from '../metrics/rates.mjs';

const t = (o) => new Date(o?.observed_at ?? o?.created_at ?? 0).getTime();
// A source said with doubt ("I think a Slack community? Or maybe a podcast") gives way to one said
// plainly, whichever came first (GET-1885). Read on the quote and the fact the reader wrote.
const HEDGED_RE = /\b(i think|i guess|or maybe|maybe it was|not sure|unsure|can'?t remember|don'?t remember|might have been|probably)\b|\?\s*or\b/i;
export const hedgedSource = (o) => HEDGED_RE.test(`${o?.raw?.quote ?? ''} ${o?.raw?.fact ?? ''}`);
// An incidental outbound remark ("following up on my email", "reached out to book a call") should
// not beat a plain stated origin (founder_network, partner, referral, inbound_trial, event) when
// both exist on the same account. Explicit cold-outbound attribution still holds its own weight.
const EXPLICIT_OUTBOUND_RE = /\b(cold\s+(email|outreach|call|outbound|dm|message)|outbound\s+(campaign|sequence|cadence|prospecting|motion)|prospecting|sdr|bdr|cold\s+reached\s+out)\b/i;
export const weakOutbound = (o, s) => (s?.channel === 'outbound' && !EXPLICIT_OUTBOUND_RE.test(`${o?.raw?.quote ?? ''} ${o?.raw?.fact ?? ''}`)) ? 1 : 0;

/**
 * One account's source. `stated` are its acquisition_source observations ({ value, observed_at,
 * source_ref, raw }); `touches` are its interaction observations ({ property, observed_at }). Pure.
 */
export function dealSource({ stated = [], touches = [] } = {}) {
  const said = stated
    .map(o => ({ o, s: normaliseSource(o.value) }))
    .filter(x => x.s)
    .sort((a, b) =>
      hedgedSource(a.o) - hedgedSource(b.o)
      || weakOutbound(a.o, a.s) - weakOutbound(b.o, b.s)
      || t(a.o) - t(b.o)
      || String(a.o.id ?? '').localeCompare(String(b.o.id ?? '')));
  if (said.length) {
    const { o, s } = said[0];
    // A later statement naming who brought them fills in the name the first one left out.
    const via = s.via ?? said.find(x => x.s.channel === s.channel && x.s.via)?.s.via ?? null;
    return { channel: s.channel, via, basis: 'stated', quote: o.raw?.quote ?? null, fact: o.raw?.fact ?? null, speaker: o.raw?.speaker ?? null,
      source_ref: o.source_ref ?? null, said_at: o.observed_at ?? null, statements: said.length };
  }
  const first = [...touches].filter(o => /^interaction\.(email_sent|email_received|message_sent|message_received|meeting_held)$/.test(o.property ?? ''))
    .sort((a, b) => t(a) - t(b) || String(a.id ?? '').localeCompare(String(b.id ?? '')))[0];
  if (first && /_sent$/.test(first.property)) return { channel: 'outbound', via: null, basis: 'first_touch', first_touch_at: first.observed_at ?? null };
  return { channel: 'unknown', via: null, basis: 'none' };
}

/** The key a source is grouped under: a partner by name ("partner: Fernpoint"), the rest by channel. */
export const sourceGroupKey = (s) => (s.channel === 'partner' && s.via ? `partner:${s.via.toLowerCase()}` : s.channel);

/**
 * Wins by source: `rows` are { deal_id, entity_id, name, value_usd, source }. Every win is in one
 * group, so the counts add up to the wins. Pure.
 */
export function summarizeWinsBySource(rows = []) {
  const groups = new Map();
  for (const r of rows) {
    const s = r.source ?? { channel: 'unknown' };
    const k = sourceGroupKey(s);
    const g = groups.get(k) ?? { key: k, channel: s.channel, via: s.channel === 'partner' ? s.via ?? null : null,
      label: s.channel === 'partner' && s.via ? `${SOURCE_LABEL.partner} (${s.via})` : SOURCE_LABEL[s.channel] ?? s.channel,
      wins: 0, value_usd: 0, stated: 0, first_touch: 0, deals: [] };
    g.wins++;
    const v = Number(r.value_usd);
    if (Number.isFinite(v) && v > 0) g.value_usd += v;
    if (s.basis === 'stated') g.stated++;
    if (s.basis === 'first_touch') g.first_touch++;
    g.deals.push({ deal_id: r.deal_id ?? null, entity_id: r.entity_id ?? null, name: r.name ?? null, via: s.via ?? null, basis: s.basis ?? 'none', quote: s.quote ?? null, source_ref: s.source_ref ?? null });
    groups.set(k, g);
  }
  const total = rows.length;
  const order = new Map([...SOURCE_CHANNELS.map((c, i) => [c.key, i]), ['unknown', 99]]);
  const sources = [...groups.values()]
    .map(g => ({ ...g, value_usd: g.value_usd || null, share_pct: pct1(g.wins, total) }))
    .sort((a, b) => b.wins - a.wins || (order.get(a.channel) ?? 50) - (order.get(b.channel) ?? 50) || a.key.localeCompare(b.key));
  return {
    total,
    known: rows.filter(r => r.source && r.source.channel !== 'unknown').length,
    sources,
    // One line per source, with the count: "founder_network 6, partner (Fernpoint) 1, inbound_trial 2".
    split: sources.map(s => `${s.label}: ${s.wins}`),
  };
}

export const WINS_BY_SOURCE_DEFINITION = () => 'Won deals grouped by where the customer came from, so the counts add up to the wins: the earliest source a call or an email stated for the account (a founder\'s network, a partner by name, a referral, the free trial, inbound, outbound, an event); else outbound when our email was the first touch on record, marked first_touch; else no source on record. The CRM\'s source field is not read. Kept on each won deal in the win/loss report as `source`.';
