// Write each closed deal's record of why it closed (GET-405).
//
// The decision is `buildCloseRecord` in core, pure. This is the loader: for every closed deal in
// `deal_outcomes` that has no `deal.close_record` claim yet (or all of them, with --force), gather
// the evidence the way the deal page does since GET-404 — the deal's own claims and its roster's,
// with the ones whose conversation is attributed to the deal marked as such — plus the touches,
// the CRM's close-date history and the rep's stated reason, and write one claim on the deal.
//
// Runs daily from the worker (a deal that closed today gets its record tomorrow, which is soon
// enough for a record and cheap enough to never think about), and by hand as a script for the
// backfill. No model calls: every event is a claim that already exists, a date the CRM wrote, or
// arithmetic over touches.
//
// Reads by entity id in batches, never by property across the workspace.

import {
  getSupabaseClient, buildCloseRecord, CLOSE_RECORD_PROPERTY, PRIMARY_REASON_PROPERTY, primaryReasonFact, assertClaims,
  withBackfillLock, lockHolder, LockHeldError, gtmBrain, loadOurSide, statedReasonFromClaim, LOSS_REASON_STATED_PREFIX,
  withWorkspace, lossJudgeCurrent, LOSS_JUDGE_PROPERTY,
} from '@useroothq/core';
import { judgeOneDeal } from './lossJudge.mjs';

const PAGE = 1000;
const DEALS_PER_RUN = 400;
const DAY = 86_400_000;

// A real touch: the buyer and us actually talking. Mirrors apps/api/src/lib/activityKinds.mjs,
// which the worker cannot import; the two lists are checked against each other by test.
export const NOT_A_TOUCH = /_opened$|_scheduled$|_cancelled$|_no_show$|_missed$|^added_to_campaign$|^enrichment_run$|^icp_scored$|^contact_created$|^website_visit$|^pricing_page_visit$|^deal_(won|lost|disqualified)$|^signed_up$|^product_used$|^trial_started$|^subscription_|^proposal_viewed$|^meeting_interest$/;
const typeOf = (o) => String(o.property ?? '').replace(/^interaction\./, '');
export const isTouch = (o) => String(o.property ?? '').startsWith('interaction.') && !NOT_A_TOUCH.test(typeOf(o));

/**
 * A read that retries a statement timeout, with a pause. On the first customer the database
 * carries a steady load of short PostgREST transactions, and a cheap, indexed read of the
 * outcomes ledger still hit the timeout twice in a row while several other transactions sat
 * in BEGIN. A retry after a few seconds is the difference between a
 * pass that runs and one that dies on the cheapest query it makes.
 */
async function withRetry(make, { attempts = 4, pauseMs = 4000 } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    const res = await make();
    if (!res.error || !/timeout/i.test(res.error.message)) return res;
    last = res;
    await new Promise(r => setTimeout(r, pauseMs * (i + 1)));
  }
  return last;
}

async function pageAll(make) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await withRetry(() => make(from, from + PAGE - 1));
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

/** The competitor names the Brain holds (titles and aliases), to name a competitor the extractor left unnamed (GET-1837). Pure. */
export function competitorNamesFrom(files = []) {
  return [...new Set((files ?? []).filter(f => f && f.status !== 'archived')
    .flatMap(f => [f.title ?? f.name, ...(Array.isArray(f.fields?.aliases) ? f.fields.aliases : [])])
    .map(n => String(n ?? '').trim()).filter(Boolean))];
}

/**
 * The claims one closed deal gets: its record, and on a deal that did not close the main reason as its own
 * fact, `deal.primary_reason` (GET-1837), so a reader groups it without rebuilding it. Pure.
 */
export function closeClaimValues(outcome, record, competitorFiles = []) {
  const values = { [CLOSE_RECORD_PROPERTY]: record };
  if (record.primary_reason) {
    values[PRIMARY_REASON_PROPERTY] = primaryReasonFact(record.primary_reason, {
      outcome: outcome.outcome, closedAt: outcome.closed_at, competitorFiles, now: new Date(record.built_at),
    });
  }
  return values;
}

/** The reader's stated-reason claims (GET-1847), by deal, as primaryLossReason reads them. Pure. */
export function statedReasonsByDeal(rows = []) {
  const out = new Map();
  for (const r of rows ?? []) {
    const s = statedReasonFromClaim(r);
    if (!s) continue;
    if (!out.has(r.entity_id)) out.set(r.entity_id, []);
    out.get(r.entity_id).push(s);
  }
  return out;
}

/** A claim row → the shape the builder reads. Pure. */
export function evidenceFromClaim(row, attributedIds) {
  const v = row.value ?? {};
  const m = v.metadata ?? {};
  const ids = [
    ...(Array.isArray(row.supporting_observation_ids) ? row.supporting_observation_ids : []),
    ...(Array.isArray(m.source_observation_ids) ? m.source_observation_ids : []),
    ...(m.source_activity_id ? [m.source_activity_id] : []),
  ].map(String);
  return {
    id: row.id,
    category: String(v.category ?? '').toLowerCase(),
    content: String(v.content ?? '').slice(0, 400),
    quote: m.quote ? String(m.quote).slice(0, 400) : null,
    at: String(m.occurred_at ?? row.valid_from ?? row.computed_at ?? ''),
    status: m.status ?? null, hardness: m.hardness ?? null, stance: m.stance ?? null,
    severity: m.severity ?? null, role: m.role ?? null, entity: m.entity ?? null, product: m.product ?? null,
    filedToDeal: ids.some(id => attributedIds.has(id)),
    // Where it was said, so a lost deal's main reason carries its source (GET-1837).
    source_ref: m.source_ref ? String(m.source_ref) : null,
    competitor_entity_id: m.competitor_entity_id ?? null,
    // Who said it: our side's words are never a lost deal's main reason (GET-1844).
    side: m.side ?? null,
    speaker: m.speaker ? String(m.speaker) : null,
    voiced_by: m.voiced_by_contact_id ?? null,
    entity_id: row.entity_id ?? null,
  };
}

const val = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);

/**
 * Read rows for a list of entity ids in small groups. A group that hits the statement timeout is
 * halved and retried down to a floor, then skipped with a warning rather than taking the whole
 * pass down: a deal read without one person's rows is still a deal read, and the daily pass
 * comes back tomorrow. Both reads here — claims and observations — timed out on the first
 * customer at a hundred ids, the shape the smaller surfaces get away with because they ask
 * for far less per id.
 */
async function readInGroups(label, entityIds, make, { size = 20, floor = 5 } = {}) {
  const out = [];
  for (let i = 0; i < entityIds.length; i += size) {
    const ids = entityIds.slice(i, i + size);
    const { data, error } = await withRetry(() => make(ids), { attempts: 2, pauseMs: 3000 });
    if (error) {
      if (/timeout/i.test(error.message) && size > floor) {
        out.push(...await readInGroups(label, ids, make, { size: Math.max(floor, Math.ceil(size / 2)), floor }));
        continue;
      }
      if (/timeout/i.test(error.message)) { console.warn(`[CLOSE_RECORDS] ${label} skipped for ${ids.length} entities (timeout)`); continue; }
      throw new Error(error.message);
    }
    out.push(...(data ?? []));
  }
  return out;
}

/**
 * Build and write records for one workspace. Returns counts. `dryRun` builds and reports without
 * writing; `force` rebuilds deals that already have a record.
 */
export async function buildCloseRecordsForWorkspace(supabase, workspaceId, { force = false, dryRun = false, limit = DEALS_PER_RUN, log = () => {}, judge = null } = {}) {
  const counts = { closed: 0, todo: 0, written: 0, explained: 0, unexplained: 0, failed: 0 };

  const outcomes = await pageAll((f, t) => supabase.from('deal_outcomes')
    .select('deal_id, entity_id, outcome, opened_at, closed_at')
    .eq('workspace_id', workspaceId).not('deal_id', 'is', null)
    .order('closed_at', { ascending: false }).range(f, t));
  counts.closed = outcomes.length;
  if (!outcomes.length) return counts;

  // Which are done: a record, and on a deal that did not close its main reason too (GET-1837). A deal whose
  // record predates the main reason gets rebuilt once, so the fact reaches every lost deal.
  const haveRecord = new Set(), haveReason = new Set();
  // A reason the buyer gave, filed after the deal's main reason was built (GET-1847): that deal is rebuilt.
  const reasonAt = new Map(), statedAt = new Map();
  // The judged reason on file (GET-1855), per deal: a lost deal with none, or one judged by an older
  // version, is built again so the judge sees it (only when a judge is given).
  const judgedOf = new Map();
  if (!force) {
    const dealIds = outcomes.map(o => o.deal_id);
    for (let i = 0; i < dealIds.length; i += 200) {
      const { data } = await supabase.from('claims').select('entity_id, property, computed_at')
        .eq('workspace_id', workspaceId).in('property', [CLOSE_RECORD_PROPERTY, PRIMARY_REASON_PROPERTY]).is('invalid_at', null)
        .in('entity_id', dealIds.slice(i, i + 200));
      for (const r of data ?? []) {
        (r.property === PRIMARY_REASON_PROPERTY ? haveReason : haveRecord).add(r.entity_id);
        if (r.property === PRIMARY_REASON_PROPERTY) reasonAt.set(r.entity_id, String(r.computed_at ?? ''));
      }
      const { data: stated } = await supabase.from('claims').select('entity_id, computed_at')
        .eq('workspace_id', workspaceId).like('property', `${LOSS_REASON_STATED_PREFIX}%`).is('invalid_at', null)
        .in('entity_id', dealIds.slice(i, i + 200));
      for (const r of stated ?? []) if (String(r.computed_at ?? '') > (statedAt.get(r.entity_id) ?? '')) statedAt.set(r.entity_id, String(r.computed_at ?? ''));
      if (judge) {
        const { data: judged } = await supabase.from('claims').select('entity_id, value')
          .eq('workspace_id', workspaceId).eq('property', LOSS_JUDGE_PROPERTY).is('invalid_at', null)
          .in('entity_id', dealIds.slice(i, i + 200));
        for (const r of judged ?? []) judgedOf.set(r.entity_id, r.value);
      }
    }
  }
  const staleJudge = (o) => !!judge && o.outcome !== 'won' && !lossJudgeCurrent(judgedOf.get(o.deal_id));
  const staleReason = (o) => statedAt.has(o.deal_id) && statedAt.get(o.deal_id) > (reasonAt.get(o.deal_id) ?? '');
  const done = (o) => haveRecord.has(o.deal_id) && (o.outcome === 'won' || (haveReason.has(o.deal_id) && !staleReason(o) && !staleJudge(o)));
  const todo = outcomes.filter(o => !done(o)).slice(0, limit);
  counts.todo = todo.length;
  if (!todo.length) return counts;
  // The Brain's competitor files, once per workspace: a lost deal's main reason names the vendor the way
  // the Brain does (GET-1837).
  const competitorFiles = await gtmBrain.listFiles(supabase, workspaceId, {}, { folder: 'competitors' }).catch(() => []);
  const competitorNames = competitorNamesFrom(competitorFiles);
  // Our side, once per workspace: a rep's words are never the buyer's reason (GET-1844).
  const ourSide = await loadOurSide(supabase, workspaceId).catch(() => ({ names: [], ids: [] }));

  for (let b = 0; b < todo.length; b += 50) {
    const batch = todo.slice(b, b + 50);
    const dealIds = batch.map(o => o.deal_id);

    // Roster (stakeholder_of), attribution (observation_deals), close-date history and the rep's
    // word, one read each for the batch.
    const [{ data: roster }, { data: attributed }, { data: history }, { data: repRows }, { data: statedRows }] = await Promise.all([
      withRetry(() => supabase.from('relationships').select('from_entity_id, to_entity_id')
        .eq('workspace_id', workspaceId).eq('type', 'stakeholder_of').in('to_entity_id', dealIds)),
      withRetry(() => supabase.from('observation_deals').select('observation_id, deal_entity_id')
        .eq('workspace_id', workspaceId).in('deal_entity_id', dealIds).limit(20000)),
      withRetry(() => supabase.from('observations').select('entity_id, value, observed_at')
        .eq('workspace_id', workspaceId).eq('property', 'close_date').in('entity_id', dealIds)
        .order('observed_at', { ascending: true }).limit(5000)),
      withRetry(() => supabase.from('claims').select('entity_id, property, value')
        .eq('workspace_id', workspaceId).is('invalid_at', null).in('entity_id', dealIds)
        .in('property', ['lost_reason_stated', 'lost_reason_note', 'won_reason_stated'])),
      // The reasons the buyer gave, as the reader filed them on the deal (GET-1847).
      withRetry(() => supabase.from('claims').select('id, entity_id, value')
        .eq('workspace_id', workspaceId).is('invalid_at', null).in('entity_id', dealIds)
        .like('property', `${LOSS_REASON_STATED_PREFIX}%`).limit(5000)),
    ]);
    const rosterOf = new Map(dealIds.map(id => [id, new Set([id])]));
    for (const r of roster ?? []) rosterOf.get(r.to_entity_id)?.add(r.from_entity_id);
    for (const o of batch) rosterOf.get(o.deal_id).add(o.entity_id); // the account itself
    const attributedOf = new Map(dealIds.map(id => [id, new Set()]));
    for (const a of attributed ?? []) attributedOf.get(a.deal_entity_id)?.add(String(a.observation_id));
    const historyOf = new Map(dealIds.map(id => [id, []]));
    for (const h of history ?? []) historyOf.get(h.entity_id)?.push({ at: h.observed_at, value: val(h.value) == null ? null : String(val(h.value)) });
    const repOf = new Map();
    for (const r of repRows ?? []) {
      const cur = repOf.get(r.entity_id) ?? {};
      cur[r.property] = val(r.value);
      repOf.set(r.entity_id, cur);
    }
    const statedOf = statedReasonsByDeal(statedRows);

    // Claims and touches on every entity any deal in the batch reads, then indexed.
    const entityIds = [...new Set([...rosterOf.values()].flatMap(s => [...s]))];
    const earliest = Math.min(...batch.map(o => Date.parse(o.opened_at ?? o.closed_at)).filter(Number.isFinite));
    const lookback = new Date(earliest - 30 * DAY).toISOString();
    // No date floor on the claims read: the lookback is 30 days before the batch's EARLIEST
    // open, which on a CRM-sized workspace is years, so the floor bought nothing and cost the
    // planner an index. The window is applied per deal by the builder. No property pattern on
    // the observations read: `like 'interaction.%'` over a CRM-sized observations table was the first timeout, and
    // the prefix is cheap to test here.
    const claims = (await readInGroups('claims', entityIds, (ids) => supabase.from('claims')
      .select('id, entity_id, value, valid_from, computed_at, supporting_observation_ids')
      .eq('workspace_id', workspaceId).is('invalid_at', null).in('entity_id', ids)
      .like('property', 'note.%').is('value->metadata->>side', null).limit(4000)))   // GET-1052: buyer facts only
      .filter(c => !c.valid_from || c.valid_from >= lookback);
    const touches = (await readInGroups('touches', entityIds, (ids) => supabase.from('observations')
      .select('entity_id, property, observed_at')
      .eq('workspace_id', workspaceId).in('entity_id', ids).gte('observed_at', lookback)
      .order('observed_at', { ascending: false }).limit(4000)))
      .filter(isTouch);
    const claimsByEntity = new Map(), touchesByEntity = new Map();
    for (const c of claims) { if (!claimsByEntity.has(c.entity_id)) claimsByEntity.set(c.entity_id, []); claimsByEntity.get(c.entity_id).push(c); }
    for (const o of touches) { if (!touchesByEntity.has(o.entity_id)) touchesByEntity.set(o.entity_id, []); touchesByEntity.get(o.entity_id).push(o.observed_at); }

    for (const o of batch) {
      // The judge first (GET-1855): a lost deal's reason judged from its facts, asked only when the answer on
      // file is from an older version or other facts. A failure leaves the deal on what is already filed.
      if (judge && o.outcome !== 'won') {
        try {
          const r = await judgeOneDeal(supabase, workspaceId, o, { ...judge, toEvidence: evidenceFromClaim, ours: ourSide,
            competitorNames, apply: !dryRun, prior: force ? undefined : judgedOf.get(o.deal_id) ?? null });
          if (r.value) {
            const mine = statedReasonFromClaim({ id: null, value: r.value });
            statedOf.set(o.deal_id, [...(statedOf.get(o.deal_id) ?? []).filter(x => !x.judged), ...(mine ? [mine] : [])]);
          }
        } catch (err) {
          console.warn(`[CLOSE_RECORDS] ${o.deal_id}: not judged (${err?.message ?? err})`);
        }
      }
      const members = rosterOf.get(o.deal_id);
      const attr = attributedOf.get(o.deal_id) ?? new Set();
      const rep = repOf.get(o.deal_id) ?? {};
      const record = buildCloseRecord({
        outcome: o.outcome, openedAt: o.opened_at, closedAt: o.closed_at,
        claims: [...members].flatMap(id => (claimsByEntity.get(id) ?? []).map(c => evidenceFromClaim(c, attr))),
        touches: [...members].flatMap(id => touchesByEntity.get(id) ?? []),
        closeDateChanges: historyOf.get(o.deal_id) ?? [],
        repReason: rep.lost_reason_stated ?? rep.won_reason_stated ?? rep.lost_reason_note ?? null,
        competitorNames, ourNames: ourSide.names, ourIds: ourSide.ids,
        statedReasons: statedOf.get(o.deal_id) ?? [],
      });
      if (record.explained) counts.explained++; else counts.unexplained++;
      log(o, record);
      if (dryRun) continue;
      try {
        await assertClaims(supabase, workspaceId, o.deal_id, { values: closeClaimValues(o, record, competitorFiles) });
        counts.written++;
      } catch (err) {
        counts.failed++;
        console.warn(`[CLOSE_RECORDS] ${o.deal_id}: ${err?.message ?? err}`);
      }
    }
  }
  return counts;
}

/** The daily pass over every workspace. */
export async function runCloseRecords({ supabase = getSupabaseClient(), workspaceId = null, force = false, dryRun = false, limit = DEALS_PER_RUN, judgeFor = null } = {}) {
  const ws = workspaceId ? [{ id: workspaceId }]
    : (await supabase.from('workspaces').select('id').order('id')).data ?? [];
  const totals = { closed: 0, todo: 0, written: 0, explained: 0, unexplained: 0, failed: 0 };
  for (const w of ws) {
    try {
      // One writer at a time (GET-412): a backfill holding the workspace skips this pass; the
      // deals it would have built get their record tomorrow.
      const c = await withBackfillLock(supabase, w.id, 'closeRecords', { holder: lockHolder('closeRecords'), leaseMinutes: 60 },
        async () => {
          // The loss judge for this workspace (GET-1855), or null: off, or no reading allowed on our models.
          const judge = judgeFor ? await Promise.resolve(judgeFor(w.id)).catch(() => null) : null;
          // Its model calls go through the workspace's door, as a read does.
          return withWorkspace(w.id, () => buildCloseRecordsForWorkspace(supabase, w.id, { force, dryRun, limit, judge }));
        });
      for (const k of Object.keys(totals)) totals[k] += c[k];
      if (c.todo) console.log(`[CLOSE_RECORDS] ${w.id}: ${c.closed} closed · ${c.todo} built · ${c.explained} explained, ${c.unexplained} unexplained · ${dryRun ? 'dry run' : `written ${c.written}, failed ${c.failed}`}`);
    } catch (err) {
      if (err instanceof LockHeldError) { console.log(`[CLOSE_RECORDS] ${w.id}: skipped — ${err.message}`); continue; }
      console.error(`[CLOSE_RECORDS] ${w.id}: ${err?.message ?? err}`);
    }
  }
  return totals;
}
