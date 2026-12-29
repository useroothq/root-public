// The written ICP, criterion by criterion, against who actually buys (GET-1858).
//
// "Does our written ICP match who buys?" needs three things the agent kept rebuilding by hand, and
// got wrong: what the ICP says (each criterion, with where it was written and when), what each win
// looks like on that criterion (its headcount, its CS team), and the count of wins that meet it. This
// reads the criteria Root can check against facts out of brain/icp/core.md, deterministically:
//
//   size        "200 to 1,000 employees", "500+ employees", "fewer than 50 people"
//   cs_team     "a Customer Success team of 10 or more", "CS team of 10+", "10 or more people in Customer Success"
//   funding     "Series B or later", "Series B+"        (named; no funding facts to check it against yet)
//   onboarding  "onboarding projects longer than 30 days" (named; no onboarding-length facts yet)
//
// A criterion the text does not state is left out, never guessed. A win with no value on record for a
// criterion is `unknown`, never counted as meeting or missing it.
//
// The parsing and the review are pure; loadWrittenIcpReview reads the database.

import { ICP_PATH } from '../brain/markdown.mjs';
import { headcountByEntity } from '../db/headcount.mjs';
import { CS_TEAM_PROPERTY } from '../engineV2/csTeam.mjs';
import { pct1 } from '../metrics/rates.mjs';

const num = (s) => Number(String(s).replace(/,/g, ''));
const RANGE = String.raw`(\d[\d,]*)\s*(?:to|-|–|—)\s*(\d[\d,]*)`;
const PEOPLE = String.raw`(?:employees|people|staff|FTEs?|headcount)`;
const CS = String.raw`(?:customer success|CS)`;

/** Front matter (`updated`, `sources`, `source`, `written`) and the body, from a Brain file. Pure. */
export function frontMatter(md) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(String(md ?? ''));
  if (!m) return { meta: {}, body: String(md ?? '') };
  const meta = {};
  let list = null;
  for (const line of m[1].split('\n')) {
    const item = /^\s+-\s*(.+)$/.exec(line);
    if (item && list) { meta[list].push(item[1].replace(/^["'<]+|[>"']+$/g, '').trim()); continue; }
    const kv = /^([a-z_]+):\s*(.*)$/i.exec(line);
    if (!kv) continue;
    list = null;
    if (kv[2] === '') { meta[kv[1]] = []; list = kv[1]; } else meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { meta, body: String(md).slice(m[0].length) };
}

/** The line a criterion was read from, trimmed of markdown. */
const lineOf = (body, index) => {
  const start = body.lastIndexOf('\n', index) + 1;
  const end = body.indexOf('\n', index);
  return body.slice(start, end < 0 ? undefined : end).replace(/[*_`#>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
};

/**
 * The criteria a written ICP states that Root can name: [{ key, label, min, max, stage, days, text }].
 * The first statement of each wins (the headline before the table). Pure.
 */
export function writtenIcpCriteria(markdown) {
  const { body } = frontMatter(markdown);
  const out = [];
  const add = (c) => { if (!out.some(x => x.key === c.key)) out.push(c); };
  let m;
  if ((m = new RegExp(String.raw`${RANGE}\s*${PEOPLE}`, 'i').exec(body))) add({ key: 'size', label: 'Company size', min: num(m[1]), max: num(m[2]), text: lineOf(body, m.index) });
  else if ((m = new RegExp(String.raw`(\d[\d,]*)\s*(?:\+|or more)\s*${PEOPLE}`, 'i').exec(body))) add({ key: 'size', label: 'Company size', min: num(m[1]), max: null, text: lineOf(body, m.index) });
  else if ((m = new RegExp(String.raw`(?:fewer than|under|less than|up to)\s*(\d[\d,]*)\s*${PEOPLE}`, 'i').exec(body))) add({ key: 'size', label: 'Company size', min: null, max: num(m[1]), text: lineOf(body, m.index) });
  const csPatterns = [
    String.raw`${CS}\s+team\s+of\s+(\d+)\s*(?:\+|or more|or above|and up)`,
    String.raw`(\d+)\s*(?:\+|or more)\s+(?:people\s+)?in\s+${CS}`,
    String.raw`(\d+)\s*(?:\+|or more)\s+(?:CSMs|customer success managers)`,
    String.raw`${CS}\s+team\s*(?:\||:)?\s*(\d+)\s*(?:\+|or more)`,
  ];
  for (const p of csPatterns) {
    if ((m = new RegExp(p, 'i').exec(body))) { add({ key: 'cs_team', label: 'Customer Success team', min: num(m[1]), max: null, text: lineOf(body, m.index) }); break; }
  }
  if ((m = /series\s+([a-e])\s*(?:\+|or later|and (?:up|later|beyond)|or (?:above|beyond))/i.exec(body))) {
    add({ key: 'funding', label: 'Funding stage', stage: `Series ${m[1].toUpperCase()} or later`, text: lineOf(body, m.index) });
  }
  if ((m = /onboarding[^.\n|]{0,40}?(?:longer than|over|more than|at least)\s*(\d+)\s*days/i.exec(body))) {
    add({ key: 'onboarding', label: 'Onboarding length', days: Number(m[1]), text: lineOf(body, m.index) });
  }
  return out;
}

const mid = (v) => (typeof v === 'number' ? v : v && typeof v === 'object' && v.min != null && v.max != null ? (v.min + v.max) / 2 : null);
const shown = (v) => (typeof v === 'number' ? v : v && typeof v === 'object' ? `${v.min}-${v.max}` : null);
const inRange = (v, min, max) => (min == null || v >= min) && (max == null || v <= max);
const rangeText = (c) => (c.min != null && c.max != null ? `${c.min.toLocaleString('en-US')} to ${c.max.toLocaleString('en-US')}` : c.min != null ? `${c.min.toLocaleString('en-US')} or more` : `up to ${c.max.toLocaleString('en-US')}`);

/**
 * Each criterion against the wins: `wins` are { name, entity_id, headcount, cs_team } (a number, a
 * { min, max }, or null). Counts add up to the wins: meets + misses + unknown. Pure.
 */
export function reviewWrittenIcp({ criteria = [], wins = [] } = {}) {
  return criteria.map((c) => {
    const field = c.key === 'size' ? 'headcount' : c.key === 'cs_team' ? 'cs_team' : null;
    if (!field) {
      return { ...c, checkable: false, wins: wins.length, meets: null, misses: null, unknown: wins.length,
        note: `No ${c.key === 'funding' ? 'funding stage' : 'onboarding length'} on record for the wins, so this criterion cannot be checked yet.` };
    }
    const rows = wins.map((w) => ({ name: w.name ?? null, entity_id: w.entity_id ?? null, value: shown(w[field]), v: mid(w[field]) }));
    const meets = rows.filter(r => r.v != null && inRange(r.v, c.min, c.max));
    const misses = rows.filter(r => r.v != null && !inRange(r.v, c.min, c.max));
    const unknown = rows.filter(r => r.v == null);
    const known = rows.filter(r => r.v != null).map(r => r.v);
    const what = c.key === 'size' ? 'employees' : 'people in CS';
    return {
      ...c, checkable: true, written: `${rangeText(c)} ${what}`,
      wins: wins.length, meets: meets.length, misses: misses.length, unknown: unknown.length,
      meets_pct: pct1(meets.length, meets.length + misses.length),
      range_of_wins: known.length ? { min: Math.min(...known), max: Math.max(...known) } : null,
      below: misses.filter(r => c.min != null && r.v < c.min).length,
      above: misses.filter(r => c.max != null && r.v > c.max).length,
      deals: rows.map(({ v, ...r }) => ({ ...r, meets: v == null ? null : inRange(v, c.min, c.max) })),
    };
  });
}

/** A plain line per criterion: "Company size: the ICP says 200 to 1,000 employees; 1 of 10 wins meets it, 9 below, 0 unknown." Pure. */
export function writtenIcpSummary(review) {
  return review.map((r) => (r.checkable && r.unknown === r.wins
    ? `${r.label}: the ICP says ${r.written}; none of the ${r.wins} wins has it on record, so it cannot be checked yet.`
    : r.checkable
    ? `${r.label}: the ICP says ${r.written}; ${r.meets} of ${r.wins} wins meet it${r.below ? `, ${r.below} below` : ''}${r.above ? `, ${r.above} above` : ''}${r.unknown ? `, ${r.unknown} with nothing on record` : ''}${r.range_of_wins ? ` (wins range ${r.range_of_wins.min} to ${r.range_of_wins.max})` : ''}.`
    : `${r.label}: the ICP says ${r.stage ?? `${r.days}+ day onboarding`}; ${r.note}`));
}

export const WRITTEN_ICP_DEFINITION = 'The written ICP (brain/icp/core.md) criterion by criterion against every won deal: company size against each win\'s headcount, the Customer Success team against each win\'s CS team size as calls and emails state it. meets + misses + unknown add up to the wins; unknown is nothing on record, never counted either way. Funding stage and onboarding length are named but not checked until the wins carry them. written_at and source say where and when the ICP was written.';

const CHUNK = 100;
const must = ({ data, error }) => { if (error) throw error; return data ?? []; };

/** Each account's CS team size: the newest stated value no member kept private. */
export async function csTeamByEntity(sb, ws, entityIds) {
  const ids = [...new Set((entityIds ?? []).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const obs = must(await sb.from('observations').select('id, entity_id, value, observed_at, source_ref').eq('workspace_id', ws)
      .eq('property', CS_TEAM_PROPERTY).eq('kind', 'state').is('owner_user_id', null).in('entity_id', part)
      .order('observed_at', { ascending: false }).order('id', { ascending: false }).limit(part.length * 20));
    for (const o of obs) if (o.value != null && !out.has(o.entity_id)) out.set(o.entity_id, { cs_team: o.value, observed_at: o.observed_at ?? null, source_ref: o.source_ref ?? null });
  }
  return out;
}

/**
 * The written ICP against every won deal: { path, written_at, source, criteria: review, summary,
 * definition } or { not_assessed }. Reads brain/icp/core.md, the won deals, and each win's headcount
 * and CS team size.
 */
export async function loadWrittenIcpReview(sb, ws) {
  const file = must(await sb.from('workspace_context_files').select('path, body, created_at, updated_at').eq('workspace_id', ws).eq('path', ICP_PATH).limit(1))[0];
  if (!file?.body) return { not_assessed: `No written ICP in the Brain (${ICP_PATH}).` };
  const { meta } = frontMatter(file.body);
  const criteria = writtenIcpCriteria(file.body);
  const sources = Array.isArray(meta.sources) ? meta.sources : meta.source ? [meta.source] : [];
  const head = {
    path: file.path,
    // When it was written: what the file says, else when it reached the Brain (say which).
    written_at: meta.written ?? meta.updated ?? null,
    reached_brain_at: file.created_at ?? null,
    source: sources.length ? sources : null,
  };
  if (!criteria.length) return { ...head, not_assessed: 'The written ICP names no size, CS team, funding or onboarding criterion Root can read.' };
  const won = must(await sb.from('deal_outcomes').select('entity_id, deal_id, closed_at').eq('workspace_id', ws).eq('outcome', 'won').order('closed_at', { ascending: true }).order('entity_id', { ascending: true }).limit(5000));
  const ids = [...new Set(won.map(d => d.entity_id))];
  const [hc, cs, names] = await Promise.all([
    headcountByEntity(sb, ws, ids),
    csTeamByEntity(sb, ws, ids),
    (async () => {
      const m = new Map();
      for (let i = 0; i < ids.length; i += CHUNK) for (const c of must(await sb.from('companies').select('id, name').eq('workspace_id', ws).in('id', ids.slice(i, i + CHUNK)))) m.set(c.id, c.name);
      return m;
    })(),
  ]);
  const wins = ids.map(id => ({ entity_id: id, name: names.get(id) ?? null, headcount: hc.get(id)?.headcount ?? null, cs_team: cs.get(id)?.cs_team ?? null }));
  const review = reviewWrittenIcp({ criteria, wins });
  return { ...head, wins: wins.length, criteria: review, summary: writtenIcpSummary(review), definition: WRITTEN_ICP_DEFINITION };
}
