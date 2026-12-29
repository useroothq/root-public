// The reason they gave, for deals already lost (GET-1847). For every deal in a workspace that closed
// without winning, re-read only the last one or two conversations before its close with the loss-reason
// pass (core engineV2/lossReason.mjs) and file the buyer's stated reason on the deal. The deal's main
// loss reason then prefers it, once its close record is rebuilt.
//
// The reads go through the workspace's model door (withWorkspace), so a workspace that runs its AI on a
// runner reads on its runner. Model: --model, else ENGINE_V2_MODEL, else the live read's default.
//
// SAFE BY DEFAULT: a dry run prints deal, kind, competitor and quote and writes nothing. --apply writes.
// Idempotent: a conversation already read for a deal is skipped (--force reads it again, replacing it).
//
// Usage (worker container, cd /app/apps/worker):
//   node src/backfillLossReasons.mjs --workspace <id>                 dry run
//   node src/backfillLossReasons.mjs --workspace <id> --apply         write the stated reasons
//   node src/backfillLossReasons.mjs --workspace <id> --apply --rebuild   ... then rebuild the close records
//   node src/backfillLossReasons.mjs --workspace <id> --rebuild-only      only rebuild the close records
//
//   --limit <n>      at most n deals (newest close first)
//   --per-deal <n>   conversations per deal, the last ones before its close (default 2)
//   --deal <id>      one deal
//   --force          read conversations already read for the deal again
//   --model <id>     the model for the pass
//   --rebuild        with --apply: afterwards rebuild every closed deal's record and main reason (force)
//   --rebuild-only   read nothing; rebuild every closed deal's record and main reason (force). This is
//                    closeRecords' own force path, runCloseRecords({ workspaceId, force: true })
//   --judge          read nothing: judge each lost deal's reason from the facts already filed (GET-1848,
//                    core engineV2/lossJudge.mjs), one small ask per deal. A deal judged by the current
//                    version over the same facts is skipped (--force judges it again). --votes <n> asks n
//                    times and takes the majority (default 3). With --apply and --rebuild as above.

import './bootEnv.mjs';
import './lib/llm.mjs';
import {
  getSupabaseClient, withWorkspace, gtmBrain, lossReadLines, readLossReason, fileLossReasons, lossReasonProperty,
  LOSS_REASON_STATED_PREFIX, LOST_OUTCOMES, loadOurSide, LOSS_JUDGE_VERSION, JUDGE_VOTES,
} from '@useroothq/core';
import { makeEngineV2Ask, engineV2Models, engineV2WhoWeAre } from './signals/engineV2Live.mjs';
import { competitorNamesFrom, runCloseRecords, evidenceFromClaim } from './workers/closeRecords.mjs';
import { judgeOneDeal } from './workers/lossJudge.mjs';

const DAY = 86_400_000;
const must = ({ data, error }) => { if (error) throw new Error(error.message ?? String(error)); return data ?? []; };
const EMAIL_TOOLS = new Set(['gmail', 'outlook']);
const toolOf = (ref) => /^source:\/\/([a-z0-9_-]+)\//i.exec(String(ref ?? ''))?.[1]?.toLowerCase() ?? null;

export function args(argv) {
  const o = { apply: false, force: false, rebuild: false, rebuildOnly: false, judge: false, limit: null, perDeal: 2, deal: null, model: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--workspace') o.workspace = argv[++i];
    else if (a === '--apply') o.apply = true;
    else if (a === '--force') o.force = true;
    else if (a === '--rebuild') o.rebuild = true;
    else if (a === '--rebuild-only') o.rebuildOnly = true;
    else if (a === '--judge') o.judge = true;
    else if (a === '--votes') o.votes = Number(argv[++i]);
    else if (a === '--limit') o.limit = Number(argv[++i]);
    else if (a === '--per-deal') o.perDeal = Number(argv[++i]);
    else if (a === '--deal') o.deal = argv[++i];
    else if (a === '--model') o.model = argv[++i];
  }
  if (!(o.perDeal >= 1)) o.perDeal = 2;
  if (o.limit != null && !(o.limit >= 1)) o.limit = null;
  return o;
}

/** "Mara Fenwick <mara@harborline.example>" → "Mara Fenwick"; a bare address stays. Pure. */
export function senderName(from) {
  const s = String(from ?? '').trim();
  const m = /^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/.exec(s);
  return (m ? m[1] : s).trim() || 'Unknown sender';
}

/** An email body without the quoted thread under it ("On ... wrote:", "> ..."), on one line. Pure. */
export function ownWords(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const out = [];
  for (const l of lines) {
    if (/^\s*On .{4,200}wrote:\s*$/i.test(l) || /^\s*-{2,}\s*(Original Message|Forwarded message)/i.test(l) || /^\s*From: .+/i.test(l) && out.length) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join(' ').replace(/\s+/g, ' ').trim().slice(0, 4000);
}

/**
 * An email thread's messages as the pass reads them: one line per message, our sent mail on our side,
 * received mail on theirs. rows: observations { property, observed_at, raw }. Pure.
 */
export function emailLines(rows) {
  const sorted = [...rows].sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)));
  const roster = [];
  const refOf = new Map();
  const lines = [];
  for (const r of sorted) {
    const text = ownWords(r.raw?.text ?? r.raw?.body_text ?? '');
    if (!text) continue;
    const name = senderName(r.raw?.from ?? r.raw?.participants?.from);
    const side = r.property === 'interaction.email_sent' ? 'us' : 'them';
    const key = `${side}|${name.toLowerCase()}`;
    if (!refOf.has(key)) {
      const ref = `${side === 'us' ? 'u' : 'p'}${roster.filter(p => p.side === side).length + 1}`;
      roster.push({ ref, name, side });
      refOf.set(key, ref);
    }
    lines.push({ id: `L${lines.length + 1}`, ref: refOf.get(key), speaker: name, at: String(r.observed_at ?? '').slice(0, 10), text });
  }
  return lines.length ? { lines, roster } : null;
}

/** A call's people as the pass reads them: our members, and the people on the card's other side. Pure. */
export function callPeople(members, participants) {
  const people = [];
  for (const m of members) people.push({ ref: `u${people.length + 1}`, name: m.users?.name || m.users?.email || 'Us', aliases: [m.users?.email?.split('@')[0]].filter(Boolean), side: 'us', id: m.user_id });
  let n = 0;
  for (const p of participants ?? []) {
    if (!p?.name || people.some(x => x.name === p.name)) continue;
    if (p.side === 'us') people.push({ ref: `u${people.length + 1}`, name: p.name, aliases: [], side: 'us', id: p.entity_id ?? null });
    else people.push({ ref: `p${++n}`, name: p.name, side: 'them', id: p.entity_id ?? null });
  }
  return people;
}

/** What the pass reads for one conversation card: { lines, roster } or null when there are no words. */
async function linesOf(sb, ws, card, members) {
  if (EMAIL_TOOLS.has(toolOf(card.ref))) {
    const thread = card.ref.split('/').slice(3).join('/');
    if (!thread || thread.startsWith('subj-')) return null;
    const rows = must(await sb.from('observations').select('property, observed_at, raw').eq('workspace_id', ws)
      .in('property', ['interaction.email_sent', 'interaction.email_received']).eq('raw->>thread_id', thread).limit(200));
    return emailLines(rows);
  }
  const docs = must(await sb.from('claims').select('value').eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
    .eq('value->metadata->>source_ref', card.ref).in('value->metadata->>doc_type', ['transcript', 'meeting_notes']).limit(10)).map(d => d.value);
  const doc = docs.sort((a, b) => (b?.metadata?.doc_type === 'transcript') - (a?.metadata?.doc_type === 'transcript') || String(b?.content ?? '').length - String(a?.content ?? '').length)[0];
  if (!doc?.content) return null;
  return lossReadLines({ content: doc.content, people: callPeople(members, card.participants) });
}

/**
 * The pass over one workspace. `ask` and `model` are the read's (the live ask through the door in
 * production, a fake in tests). Returns { deals, read, stated, none, skipped, filed, rows }.
 */
export async function backfillLossReasons(sb, ws, { ask, model, apply = false, force = false, limit = null, perDeal = 2, deal = null, ourCompany = 'our company', whatWeSell = '', competitorNames = [], log = () => {} }) {
  const counts = { deals: 0, read: 0, stated: 0, none: 0, skipped: 0, no_words: 0, filed: 0, failed: 0 };
  const rows = [];
  let outcomes = must(await sb.from('deal_outcomes').select('deal_id, entity_id, outcome, closed_at')
    .eq('workspace_id', ws).in('outcome', [...LOST_OUTCOMES]).not('deal_id', 'is', null).order('closed_at', { ascending: false }).limit(5000));
  // One row per deal: its latest close.
  const byDeal = new Map();
  for (const o of outcomes) if (!byDeal.has(o.deal_id) || String(o.closed_at) > String(byDeal.get(o.deal_id).closed_at)) byDeal.set(o.deal_id, o);
  outcomes = [...byDeal.values()].filter(o => !deal || o.deal_id === deal).sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)));
  if (limit) outcomes = outcomes.slice(0, limit);
  counts.deals = outcomes.length;
  if (!outcomes.length) return { ...counts, rows };

  const dealIds = outcomes.map(o => o.deal_id);
  const done = new Set();
  const names = new Map();
  for (let i = 0; i < dealIds.length; i += 200) {
    const ids = dealIds.slice(i, i + 200);
    for (const r of must(await sb.from('claims').select('entity_id, property').eq('workspace_id', ws).in('entity_id', ids)
      .like('property', `${LOSS_REASON_STATED_PREFIX}%`).is('invalid_at', null))) done.add(`${r.entity_id}|${r.property}`);
    for (const r of must(await sb.from('claims').select('entity_id, value').eq('workspace_id', ws).in('entity_id', ids)
      .eq('property', 'name').is('invalid_at', null))) names.set(r.entity_id, typeof r.value === 'string' ? r.value : r.value?.value ?? null);
  }
  const members = must(await sb.from('workspace_members').select('user_id, users(name, email)').eq('workspace_id', ws));

  for (const o of outcomes) {
    const until = new Date(Date.parse(o.closed_at) + DAY).toISOString();
    const cards = must(await sb.from('conversations').select('ref, kind, title, occurred_at, participants')
      .eq('workspace_id', ws).eq('account_id', o.entity_id).lte('occurred_at', until)
      .order('occurred_at', { ascending: false }).limit(20))
      .filter(c => c.occurred_at && c.kind !== 'slack')
      .sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)))
      .slice(0, perDeal);
    const d = { deal_id: o.deal_id, outcome: o.outcome, closed_at: o.closed_at, name: names.get(o.deal_id) ?? null };
    for (const card of cards) {
      if (!force && done.has(`${o.deal_id}|${lossReasonProperty(card.ref)}`)) { counts.skipped++; continue; }
      const read = await linesOf(sb, ws, card, members);
      if (!read) { counts.no_words++; continue; }
      let reason;
      try {
        ({ reason } = await readLossReason({ ask, model, ...read, deals: [d], competitorNames, ourCompany, whatWeSell, date: card.occurred_at, sourceType: card.kind ?? 'call' }));
      } catch (err) {
        counts.failed++;
        log(`  ${o.deal_id} ${card.ref}: not read (${err?.message ?? err})`);
        continue;
      }
      counts.read++;
      if (reason) counts.stated++; else counts.none++;
      const row = { deal_id: o.deal_id, deal: d.name, outcome: o.outcome, closed_at: o.closed_at, ref: card.ref, at: card.occurred_at,
        kind: reason?.kind ?? 'none', competitor: reason?.competitor ?? null, quote: reason?.quote ?? null };
      rows.push(row);
      log(`  ${o.deal_id}${d.name ? ` (${d.name})` : ''} ${o.outcome} ${String(o.closed_at).slice(0, 10)} · ${card.ref} ${String(card.occurred_at).slice(0, 10)} → ${row.kind}${row.competitor ? ` · ${row.competitor}` : ''}${row.quote ? ` · "${row.quote}"` : ''}`);
      if (!apply) continue;
      try {
        await fileLossReasons(sb, ws, { reason, deals: [d], sourceRef: card.ref, title: card.title ?? null, occurredAt: card.occurred_at });
        counts.filed++;
      } catch (err) {
        counts.failed++;
        log(`  ${o.deal_id} ${card.ref}: not filed (${err?.message ?? err})`);
      }
    }
  }
  return { ...counts, rows };
}

/**
 * Judge every lost deal's reason from the facts already filed (GET-1848). Nothing is read again: the
 * buyer's facts on the deal's account and its people go to one ask per deal, and the verdict is filed as
 * the deal's LOSS_JUDGE_PROPERTY claim. A deal whose judgment is current (same version) is skipped unless
 * `force`. Returns { deals, judged, reasons, none, skipped, no_facts, filed, failed, rows }.
 */
export async function judgeLostDeals(sb, ws, { ask, model, apply = false, force = false, votes = undefined, limit = null, deal = null, ourCompany = 'our company', whatWeSell = '', competitorNames = [], ourSide = { names: [], ids: [] }, log = () => {} }) {
  const counts = { deals: 0, judged: 0, reasons: 0, none: 0, skipped: 0, no_facts: 0, filed: 0, failed: 0 };
  const rows = [];
  let outcomes = must(await sb.from('deal_outcomes').select('deal_id, entity_id, outcome, closed_at')
    .eq('workspace_id', ws).in('outcome', [...LOST_OUTCOMES]).not('deal_id', 'is', null).order('closed_at', { ascending: false }).limit(5000));
  const byDeal = new Map();
  for (const o of outcomes) if (!byDeal.has(o.deal_id) || String(o.closed_at) > String(byDeal.get(o.deal_id).closed_at)) byDeal.set(o.deal_id, o);
  outcomes = [...byDeal.values()].filter(o => !deal || o.deal_id === deal).sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)));
  if (limit) outcomes = outcomes.slice(0, limit);
  counts.deals = outcomes.length;

  for (const o of outcomes) {
    const nameRow = must(await sb.from('claims').select('value').eq('workspace_id', ws).eq('entity_id', o.deal_id)
      .is('invalid_at', null).eq('property', 'name').limit(1))[0];
    const name = typeof nameRow?.value === 'string' ? nameRow.value : nameRow?.value?.value ?? null;
    let r;
    try {
      r = await judgeOneDeal(sb, ws, o, { ask, model, toEvidence: evidenceFromClaim, ours: ourSide, name, competitorNames, ourCompany, whatWeSell, apply, force, votes });
    } catch (err) {
      counts.failed++;
      log(`  ${o.deal_id}: not judged (${err?.message ?? err})`);
      continue;
    }
    if (r.status === 'current') { counts.skipped++; continue; }
    if (r.status === 'no_facts') { counts.no_facts++; log(`  ${name ?? o.deal_id}: no facts to judge`); continue; }
    const value = r.value;
    counts.judged++;
    if (value.kind !== 'none') counts.reasons++; else counts.none++;
    if (apply) counts.filed++;
    const row = { deal_id: o.deal_id, deal: name, outcome: o.outcome, closed_at: o.closed_at, facts: r.facts.length,
      kind: value.kind, competitor: value.competitor?.name ?? null, why: value.why ?? null, source_ref: value.source_ref ?? null, votes: value.votes ?? null };
    rows.push(row);
    log(`  ${name ?? o.deal_id} ${String(o.closed_at).slice(0, 10)} · ${r.facts.length} facts → ${row.kind}${value.basis ? ` (${value.basis})` : ''}${row.competitor ? ` · ${row.competitor}` : ''}${row.why ? ` · ${row.why}` : ''}${row.votes ? ` · votes ${JSON.stringify(row.votes)}` : ''}`);
    if (value.kind === 'none') log(`    answer: ${String(r.answer?.text ?? '').replace(/\s+/g, ' ').slice(0, 400)}`);
  }
  return { ...counts, rows };
}

/** The command that rebuilds a workspace's close records with force, run from apps/worker. Pure. */
export const REBUILD_HINT = (ws) => `node src/backfillLossReasons.mjs --workspace ${ws} --rebuild-only`;

/** Every closed deal's record and main reason, rebuilt (closeRecords' force path). */
const rebuild = (sb, ws) => runCloseRecords({ supabase: sb, workspaceId: ws, force: true, limit: 100000 });

async function main() {
  const o = args(process.argv.slice(2));
  if (!o.workspace) { console.log('--workspace <id> is required.'); process.exit(1); }
  const sb = getSupabaseClient();
  if (o.rebuildOnly) {
    console.log(`[LOSS_REASONS] ${o.workspace} · rebuilding the close records (force)`);
    console.log(JSON.stringify(await rebuild(sb, o.workspace)));
    return;
  }
  const model = o.model || engineV2Models().interpret;
  const us = await engineV2WhoWeAre(sb, o.workspace);
  const files = await gtmBrain.listFiles(sb, o.workspace, {}, { folder: 'competitors' }).catch(() => []);
  if (o.judge) {
    const ourSide = await loadOurSide(sb, o.workspace).catch(() => ({ names: [], ids: [] }));
    console.log(`[LOSS_JUDGE] ${o.workspace} · ${o.apply ? 'APPLY' : 'DRY RUN'} · model ${model} · judge v${LOSS_JUDGE_VERSION} · ${o.votes || JUDGE_VOTES} vote(s)${o.limit ? ` · at most ${o.limit} deals` : ''}`);
    const r = await withWorkspace(o.workspace, () => judgeLostDeals(sb, o.workspace, {
      ask: makeEngineV2Ask(), model, apply: o.apply, force: o.force, votes: o.votes, limit: o.limit, deal: o.deal,
      ourCompany: us.company, whatWeSell: us.sells, competitorNames: competitorNamesFrom(files), ourSide, log: (l) => console.log(l),
    }));
    const { rows, ...counts } = r;
    const byKind = {};
    for (const x of rows) byKind[x.kind] = (byKind[x.kind] ?? 0) + 1;
    console.log(`\n${o.apply ? 'WROTE' : 'DRY RUN'}: ${JSON.stringify(counts)}\nby kind: ${JSON.stringify(byKind)}`);
    if (o.apply && o.rebuild) { console.log('\nRebuilding the close records (force)...'); console.log(JSON.stringify(await rebuild(sb, o.workspace))); }
    return;
  }
  console.log(`[LOSS_REASONS] ${o.workspace} · ${o.apply ? 'APPLY' : 'DRY RUN'} · model ${model} · ${o.perDeal} conversation(s) per deal${o.limit ? ` · at most ${o.limit} deals` : ''}`);
  const r = await withWorkspace(o.workspace, () => backfillLossReasons(sb, o.workspace, {
    ask: makeEngineV2Ask(), model, apply: o.apply, force: o.force, limit: o.limit, perDeal: o.perDeal, deal: o.deal,
    ourCompany: us.company, whatWeSell: us.sells, competitorNames: competitorNamesFrom(files), log: (l) => console.log(l),
  }));
  const { rows, ...counts } = r;
  const byKind = {};
  for (const x of rows) byKind[x.kind] = (byKind[x.kind] ?? 0) + 1;
  console.log(`\n${o.apply ? 'WROTE' : 'DRY RUN'}: ${JSON.stringify(counts)}\nby kind: ${JSON.stringify(byKind)}`);
  if (o.apply && o.rebuild) {
    console.log('\nRebuilding the close records (force)...');
    console.log(JSON.stringify(await rebuild(sb, o.workspace)));
  } else if (o.apply) {
    console.log(`\nNext, rebuild the close records so each deal's main reason uses what was filed (or run again with --rebuild):\n  ${REBUILD_HINT(o.workspace)}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
