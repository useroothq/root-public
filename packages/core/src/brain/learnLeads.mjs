// The GTM Brain learns from lead feedback (GET-1519): thumbs on Play leads in, a SUGGESTED UPDATE to
// the ICP out.
//
// A Play finds leads; a person keeps some and drops some (db/leadFeedback.mjs, GET-1514). This half
// reads those verdicts and asks what separates the kept from the dropped, in words a person would
// write in an ICP: "Leave out: companies with more than 200 employees". Never a model weight.
//
// SAME RULES AS THE LOOP (learn.mjs, learnDeals.mjs). A suggestion, never a silent edit; it lands in
// the Brain's proposals, where accept writes it and dismiss is the Undo — and a dismissed rule is not
// suggested again for 30 days unless more leads have been judged (learn.dismissedLately).
//
// WHERE IT GOES. One computed section, "## From lead feedback", in the ICP file (brainPaths.icp), the
// same way "## Wins and losses" is written from closed deals: the section is replaced each time, and
// every other part of the ICP is left as the person wrote it. icp_check reads the whole ICP folder,
// so the next run of every Play uses what was accepted, with no change to the check.
//
// THE MODEL PROPOSES, WE COUNT. A model reads the judged leads and names candidate rules, citing
// every lead each rule matches, on both sides. We do the counting from those citations and apply
// the thresholds ourselves, so a rule's "4 of 5 dropped, 0 of 9 kept" is arithmetic, not prose the
// model wrote. A rule that also matches the leads you KEPT is not a rule about who to leave out.
//
// NOT A PATTERN UNTIL IT IS ONE. Nothing is read below LEAD_RULES.judged verdicts, and a rule needs
// LEAD_RULES.support leads behind it. Three thumbs-down on one afternoon must not rewrite an ICP.
//
// The builders are pure: they take what the loader read, so they are tested without a database or
// a model.

import { cleanEvidence } from './sections.mjs';
import { brainPaths } from './learnDeals.mjs';

export const LEAD_RULES = {
  judged: 10,      // leads judged (kept + dropped) before anything is read
  support: 3,      // leads a rule must rest on, on its own side
  leak: 0.15,      // the most of the OTHER side a rule may also match (a "leave out" that also
                   // matches 15% of what you kept is not about who to leave out)
  max: 5,          // rules in the section
  rows: 60,        // most leads per side handed to the model
};

/** The section heading this half writes. Computed: replaced every time. */
export const LEAD_SECTION = 'From lead feedback';

const KINDS = { look_for: 'Look for', leave_out: 'Leave out', title: 'Title to reach' };
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A lead as the model reads it: its own fields, short, nothing internal. Pure. */
export function leadLine(lead) {
  const row = lead?.row && typeof lead.row === 'object' ? lead.row : {};
  const parts = Object.entries(row)
    .filter(([k, v]) => v != null && v !== '' && typeof v !== 'object' && !/^(fits|why_it_fits|id|entity_id|account_id|record_id|deal_id)$/i.test(k))
    .slice(0, 12).map(([k, v]) => `${k}: ${clip(v, 120)}`);
  if (!parts.length && lead?.name) parts.push(`name: ${clip(lead.name, 120)}`);
  if (lead?.reason) parts.push(`why it was picked: ${clip(lead.reason, 140)}`);
  return parts.join(' | ');
}

/**
 * Kept and dropped leads per segment (GET-1554), from the segment each lead's row carries:
 * [{ segment, kept, dropped }], most judged first. Leads without a segment are left out. Pure.
 */
export function segmentTally(kept = [], dropped = []) {
  const t = new Map();
  const add = (l, k) => { const s = l?.row?.segment; if (typeof s !== 'string' || !s.trim()) return; const e = t.get(s) ?? { segment: s, kept: 0, dropped: 0 }; e[k] += 1; t.set(s, e); };
  kept.forEach((l) => add(l, 'kept')); dropped.forEach((l) => add(l, 'dropped'));
  return [...t.values()].sort((a, b) => (b.kept + b.dropped) - (a.kept + a.dropped));
}

/** The prompt: the ICP, then every judged lead numbered K1.. (kept) and D1.. (dropped). Pure. */
export function leadRulePrompt(icp, kept, dropped) {
  const k = kept.map((l, i) => `K${i + 1}. ${leadLine(l)}`);
  const d = dropped.map((l, i) => `D${i + 1}. ${leadLine(l)}${l.note ? ` | the person said: "${clip(l.note, 140)}"` : ''}`);
  const tally = segmentTally(kept, dropped);
  return `A team finds leads with automated Plays and marks each one kept or dropped. Find what separates the leads they KEPT from the leads they DROPPED, as rules a person would write into an ideal customer profile.

Their ideal customer profile today:

${clip(icp, 4000) || '(none written yet)'}

Leads they KEPT:
${k.join('\n') || '(none)'}

Leads they DROPPED:
${d.join('\n') || '(none)'}
${tally.length ? `\nBy segment of the profile: ${tally.map((x) => `${x.segment}: ${x.kept} kept, ${x.dropped} dropped`).join('; ')}.\n` : ''}
Give at most 6 rules. Each rule is one of:
- "leave_out": a trait the dropped leads share, e.g. "Companies with more than 200 employees", "Healthcare companies"
- "look_for": a trait the kept leads share, e.g. "Raised a Series A in the last 6 months"
- "title": a job title worth reaching, e.g. "Head of Sales Development"

Write each rule in plain words, at most 10 words, no numbers about how many leads. When a rule holds only within one segment, start it with that segment's name and a colon ("Mid-market: agencies under 20 people"). Do not repeat what the profile already says. Use only what the leads show; never invent a trait. A person's own words on a dropped lead are the strongest evidence.

For each rule, list EVERY lead it matches, kept and dropped alike, by its id (K3, D5). A rule about who to leave out that also matches kept leads must list those too.

Answer with JSON only: [{"kind":"leave_out"|"look_for"|"title","rule":"<rule>","matches":["D1","D4","K2"]}]`;
}

/** The model's answer as [{ kind, rule, kept: Set<i>, dropped: Set<i> }]. Ids outside the lists are dropped. Pure. */
export function parseLeadRules(text, keptCount, droppedCount) {
  let arr = [];
  try { arr = JSON.parse(String(text ?? '').match(/\[[\s\S]*\]/)?.[0] ?? '[]'); } catch { return []; }
  const out = [];
  for (const r of Array.isArray(arr) ? arr : []) {
    const kind = KINDS[r?.kind] ? r.kind : null;
    const rule = clip(r?.rule, 120).replace(/[.:]+$/, '');
    if (!kind || !rule) continue;
    const kept = new Set(), dropped = new Set();
    for (const id of Array.isArray(r.matches) ? r.matches : []) {
      const m = /^\s*([KD])(\d+)\s*$/i.exec(String(id));
      if (!m) continue;
      const i = Number(m[2]) - 1;
      if (m[1].toUpperCase() === 'K' && i >= 0 && i < keptCount) kept.add(i);
      if (m[1].toUpperCase() === 'D' && i >= 0 && i < droppedCount) dropped.add(i);
    }
    out.push({ kind, rule, kept, dropped });
  }
  return out;
}

/**
 * The rules that hold, as one suggestion for the ICP file. Each rule is checked here, not on the
 * model's word: enough leads on its own side, little of the other side, and not already in the ICP.
 * -> [proposal] or []. Pure.
 */
export function leadProposals({ icp = '', kept = [], dropped = [], rules = [], overlap = () => 0, limits = LEAD_RULES, segments = [] } = {}) {
  const K = kept.length, D = dropped.length;
  if (K + D < limits.judged) return [];
  const seen = new Set();
  const held = [];
  for (const r of rules) {
    const k = r.kept.size, d = r.dropped.size;
    const own = r.kind === 'leave_out' ? d : k;
    const other = r.kind === 'leave_out' ? k : d;
    const otherTotal = r.kind === 'leave_out' ? K : D;
    if (own < limits.support) continue;
    if (otherTotal > 0 && other / otherTotal > limits.leak) continue;
    if (icp && overlap(r.rule, icp) >= 0.6) continue;
    const key = r.rule.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    held.push({ ...r, strength: own / Math.max(1, r.kind === 'leave_out' ? D : K) - (otherTotal ? other / otherTotal : 0) });
  }
  if (!held.length) return [];
  held.sort((a, b) => b.strength - a.strength);
  const line = (r, text) => r.kind === 'leave_out'
    ? `- ${KINDS[r.kind]}: ${text} (${r.dropped.size} of ${D} you dropped, ${r.kept.size} of ${K} you kept)`
    : `- ${KINDS[r.kind]}: ${text} (${r.kept.size} of ${K} you kept, ${r.dropped.size} of ${D} you dropped)`;
  // A rule that names a segment ("Founder-led (5-20): ...") goes into that segment's own file
  // (GET-1569), where it shapes that segment's scorecard and nothing else; the rest into the core ICP.
  const top = held.slice(0, limits.max);
  const segOf = (r) => segments.find((s) => s?.title && s?.path && r.rule.toLowerCase().startsWith(`${String(s.title).toLowerCase()}:`)) ?? null;
  const out = [];
  for (const seg of segments) {
    const mine = top.filter((r) => segOf(r) === seg);
    if (!mine.length) continue;
    const inSeg = [...kept, ...dropped].filter((l) => l?.row?.segment === seg.title);
    const sk = inSeg.filter((l) => kept.includes(l)).length, sd = inSeg.length - sk;
    out.push({ section: 'icp', title: seg.title, path: seg.path,
      body: `## ${LEAD_SECTION}\n\nFrom leads you judged on Plays in ${seg.title}: ${sk} kept, ${sd} dropped. Each line says how many of all judged leads it rests on.\n\n${mine.map((r) => line(r, r.rule.slice(seg.title.length + 1).trim())).join('\n')}`,
      evidence: cleanEvidence({ accounts: inSeg.map((l) => l.name).filter(Boolean).slice(0, 30), counts: { accounts: inSeg.length }, note: 'From thumbs on Play leads in this segment' }),
      reason: `${plural(mine.length, 'rule')} for ${seg.title} from leads you judged on Plays` });
  }
  const lines = top.filter((r) => !segOf(r)).map((r) => line(r, r.rule));
  if (!lines.length) return out;
  // The body opens with its heading and nothing above it: text before the first "##" would replace
  // the ICP's own opening prose (markdown.applyChange).
  const body = `## ${LEAD_SECTION}\n\nFrom ${plural(K + D, 'lead')} you judged on Plays: ${K} kept, ${D} dropped. Each line says how many it rests on.\n\n${lines.join('\n')}`;
  const names = [...kept, ...dropped].map((l) => l.name).filter(Boolean).slice(0, 30);
  return [...out, {
    section: 'icp', title: 'Ideal customer profile', path: brainPaths.icp(null), body,
    evidence: cleanEvidence({ accounts: names, counts: { accounts: K + D }, note: 'From thumbs on Play leads' }),
    reason: `${plural(lines.length, 'rule')} from ${plural(K + D, 'lead')} you judged on Plays`,
  }];
}

/** The judged leads, newest verdict per lead: { kept, dropped, newest }. */
export async function readLeadVerdicts(db, ws, { now = Date.now(), days = 180, limit = 2000 } = {}) {
  const since = new Date(now - days * 86_400_000).toISOString();
  const { data, error } = await db.from('ri_decisions')
    .select('entity_id, verdict, verdict_note, verdict_at, rationale, proposal, payload, updated_at')
    .eq('workspace_id', ws).eq('category', 'lead_feedback').gte('created_at', since)
    .order('updated_at', { ascending: false }).limit(limit);
  if (error) throw error;
  const byLead = new Map();
  for (const r of data ?? []) {
    if (!['accepted', 'rejected'].includes(r.verdict)) continue;
    const key = r.entity_id ?? r.proposal;
    if (!key || byLead.has(key)) continue;   // newest first: a lead judged twice counts once, as last judged
    byLead.set(key, {
      name: r.payload?.row?.name ?? (String(r.proposal ?? '').replace(/^Reach out to /, '') || null),
      row: r.payload?.row ?? null, reason: r.rationale ?? null, note: r.verdict_note ?? null,
      verdict: r.verdict, at: r.verdict_at ?? r.updated_at ?? null,
    });
  }
  const all = [...byLead.values()];
  const newest = all.reduce((m, l) => (l.at && (!m || l.at > m) ? l.at : m), null);
  return { kept: all.filter((l) => l.verdict === 'accepted'), dropped: all.filter((l) => l.verdict === 'rejected'), newest };
}
