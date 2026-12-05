// The Brief tab's written briefs for one record, as the viewer may see them, and their rewrite in
// the background when the record's facts have moved past them (GET-1800).
//
// A page load never waits on the model: it gets the stored briefs, plus a "writing" row for each
// brief the facts call for that has not been written yet, and the next load gets the text. The
// rewrite reads the record's full fact set and writes only the briefs whose facts changed (core
// staleBriefs), one record at a time, at most once per record per RETRY_MS.
//
// The viewer rule is the topic summaries' rule (intelTopics.mjs): a brief was written from all of
// its facts, so a viewer who may not read every one of them gets its title and question, not its
// text. See packages/core/src/db/recordBriefs.ts for what a brief is.

import {
  loadIntelTopics, loadRecordBriefs, briefSpecs, staleBriefs, writeRecordBrief, topicFacts,
  loadDealCandidates, insightBoardModel, listClaimLinks, WHERE_IT_STANDS,
} from '@useroothq/core';
import { createMessage, messageText } from './llm.mjs';

const inFlight = new Set();
const lastTry = new Map();            // entityId -> ms of the last rewrite pass
const RETRY_MS = 10 * 60 * 1000;      // one pass per record per ten minutes, whatever the traffic
const MAX_PER_PASS = 8;               // briefs written in one pass; the rest wait for the next

async function ask(prompt, workspaceId) {
  try {
    const msg = await createMessage({
      meter: { workspaceId },
      feature: 'record-brief', model: insightBoardModel(), max_tokens: 2000,
      accept: (t) => String(t ?? '').trim().length > 0,
      messages: [{ role: 'user', content: prompt }],
    });
    return messageText(msg) || null;
  } catch (err) {
    console.warn('[RECORD_BRIEF] model failed:', err.message);
    return null;
  }
}

/**
 * The cause links between these facts (claim_links caused_by, GET-1053) as { from, to }: `from`
 * happened because of `to`. Only links with both ends among the facts given, so a viewer never
 * learns of a fact they may not read. [] on any failure.
 */
export async function factLinksAmong(supabase, workspaceId, notes) {
  const ids = [...new Set((notes ?? []).map((n) => n?.id).filter(Boolean))];
  if (!ids.length) return [];
  const have = new Set(ids);
  const links = await listClaimLinks(supabase, workspaceId, ids).catch(() => []);
  const seen = new Set();
  const out = [];
  for (const l of links) {
    const k = `${l.from_claim_id}>${l.to_claim_id}`;
    if (!have.has(l.from_claim_id) || !have.has(l.to_claim_id) || seen.has(k)) continue;
    seen.add(k);
    out.push({ from: l.from_claim_id, to: l.to_claim_id });
  }
  return out;
}

const personName = (c) => [c.first_name, c.last_name].filter(Boolean).join(' ').trim() || c.email || null;

/**
 * The records a brief may name: the account, its people and its deals. For a person, their
 * account's (so a colleague or the deal they are on can be a chip too). Never throws.
 */
export async function briefEntities(supabase, workspaceId, { companyId = null, personId = null } = {}) {
  try {
    let cid = companyId;
    const out = [];
    if (personId && !cid) {
      const { data: me } = await supabase.from('contacts').select('company_id').eq('workspace_id', workspaceId).eq('id', personId).maybeSingle();
      cid = me?.company_id ?? null;
    }
    if (cid) {
      const { data: co } = await supabase.from('companies').select('id, name, domain').eq('workspace_id', workspaceId).eq('id', cid).maybeSingle();
      if (co?.name) out.push({ id: co.id, kind: 'company', name: co.name, detail: co.domain ?? null, domain: co.domain ?? null });
    }
    const people = cid
      ? (await supabase.from('contacts').select('id, first_name, last_name, email, job_title, photo_url')
        .eq('workspace_id', workspaceId).eq('company_id', cid).limit(40)).data ?? []
      : personId
        ? (await supabase.from('contacts').select('id, first_name, last_name, email, job_title, photo_url')
          .eq('workspace_id', workspaceId).eq('id', personId)).data ?? []
        : [];
    for (const p of people) {
      const name = personName(p);
      if (name) out.push({ id: p.id, kind: 'person', name, detail: p.job_title ?? null, photo_url: p.photo_url ?? null });
    }
    if (cid) {
      const deals = await loadDealCandidates(supabase, workspaceId, cid).catch(() => []);
      for (const d of deals.slice(0, 12)) {
        if (d.name) out.push({ id: d.dealEntityId, kind: 'deal', name: d.name, detail: d.stage ?? null });
      }
    }
    return out;
  } catch (err) {
    console.warn('[RECORD_BRIEF] entities failed:', err.message);
    return [];
  }
}

/** Write the briefs of one record whose facts changed. Returns how many were written. */
export async function rewriteRecordBriefs(supabase, workspaceId, entityId, { object, name, loadNotes, loadEntities }) {
  const [notes, topicsRow, rows] = await Promise.all([
    loadNotes(), loadIntelTopics(supabase, workspaceId, entityId), loadRecordBriefs(supabase, workspaceId, entityId),
  ]);
  const facts = topicFacts(notes ?? []);
  const links = await factLinksAmong(supabase, workspaceId, facts);
  const specs = briefSpecs({ object, name, facts, topics: topicsRow?.topics ?? null, links });
  const todo = staleBriefs(specs, rows).slice(0, MAX_PER_PASS);
  if (!todo.length) return 0;
  const entities = await loadEntities();
  let n = 0;
  for (const spec of todo) {
    const r = await writeRecordBrief(supabase, workspaceId, entityId, {
      spec, subject: { object, name }, facts, entities, model: insightBoardModel(),
      ask: (prompt) => ask(prompt, workspaceId),
    }).catch((err) => { console.warn('[RECORD_BRIEF] save failed:', err.message); return 'failed'; });
    if (r === 'built') n += 1;
  }
  return n;
}

function scheduleRewrite(supabase, workspaceId, entityId, opts) {
  if (inFlight.has(entityId)) return;
  if (Date.now() - (lastTry.get(entityId) ?? 0) < RETRY_MS) return;
  inFlight.add(entityId);
  lastTry.set(entityId, Date.now());
  rewriteRecordBriefs(supabase, workspaceId, entityId, opts)
    .then((n) => { if (n) console.log(`[RECORD_BRIEF] ${entityId} wrote ${n}`); })
    .catch((err) => console.warn('[RECORD_BRIEF] rewrite failed:', err.message))
    .finally(() => inFlight.delete(entityId));
}

/**
 * The briefs this viewer sees on one record, in order: Where it stands, then the topics' briefs in
 * the topics' order. `visibleNotes` is already privacy-scoped; `loadNotes` returns the record's full
 * fact set and `loadEntities` the records a brief may name (both read only for a rewrite).
 *
 * Each row: { key, title, question, status, refreshed_at, body, entities }. status is
 * 'ok' | 'failed' | 'writing' (the facts call for it, not written yet) | 'restricted' (the viewer
 * may not read every fact behind it; no body). Returns [] when the record has no facts.
 */
export async function recordBriefsFor(supabase, workspaceId, entityId, { object, name, visibleNotes, loadNotes, loadEntities, schedule = scheduleRewrite }) {
  const [topicsRow, rows] = await Promise.all([
    loadIntelTopics(supabase, workspaceId, entityId), loadRecordBriefs(supabase, workspaceId, entityId),
  ]);
  const visible = topicFacts(visibleNotes ?? []);
  const seen = new Set((visibleNotes ?? []).map((n) => n.id));
  // What the viewer's facts call for. The rewrite works from the full set; this is the page's list.
  const specs = briefSpecs({ object, name, facts: visible, topics: topicsRow?.topics ?? null });
  if (!specs.length && !rows.length) return [];
  schedule(supabase, workspaceId, entityId, { object, name, loadNotes, loadEntities });

  const byKey = new Map(rows.map((r) => [r.key, r]));
  const order = specs.map((s) => s.key);
  // A written brief whose topic is still there, or Where it stands, even when the viewer's own
  // facts would not have called for it.
  if (byKey.has(WHERE_IT_STANDS) && !order.includes(WHERE_IT_STANDS)) order.unshift(WHERE_IT_STANDS);
  const out = [];
  for (const key of order) {
    const r = byKey.get(key);
    const spec = specs.find((s) => s.key === key);
    if (!r) {
      out.push({ key, title: spec.title, question: spec.question, status: 'writing', refreshed_at: null, body: null, entities: {} });
      continue;
    }
    const whole = (r.fact_ids ?? []).every((id) => seen.has(id));
    out.push({
      key, title: spec?.title ?? r.title, question: spec?.question ?? r.question,
      status: !whole ? 'restricted' : r.status, refreshed_at: r.refreshed_at,
      body: whole && r.status === 'ok' ? r.body : null,
      entities: whole ? (r.entities ?? {}) : {},
    });
  }
  return out;
}
