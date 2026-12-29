// Every number in the win/loss report, computed once, in code.
//
// ── What makes this a different report from the revenue one ──
//
// The revenue report owns BEHAVIOUR: what winning deals did — how fast they followed up, how
// many stakeholders, how long they sat. This owns CAUSE: why the decision went the way it
// did, in the words of the people who decided it. Keeping that line sharp is the only reason
// two reports are worth reading. A behavioural chart that appears in both is padding in one
// of them, and a reader who spots it stops trusting the pair.
//
// ── The rep's reason is testimony, never the finding (GET-271) ──
//
// Every cause in the taxonomy is derived from what was OBSERVED while the deal was live: an
// objection still marked open, a competitor named on a call, a budget or timing constraint
// stated out loud, a silence. Nobody's dropdown habits are in that finding.
//
// A CRM does carry the rep's own answer (HubSpot `lost_reason` / `closed_lost_reason`, Pipedrive
// `lost_reason`), synced as `rep_stated` deal claims. It is reported BESIDE the evidence as its
// own view, mapped onto the same cause keys, and never used to explain a loss on its own: a
// "Price" picked at close is what the rep said, and where the conversations say something else
// the disagreement is the insight.
//
// The price of that is an UNCLASSIFIED bucket, and it is a feature. A deal that closed lost
// with no objection, no competitor and no stated constraint on the record is a deal we cannot
// explain, and saying so is worth more than assigning it the most popular cause. A taxonomy
// with no residual is a taxonomy that guessed.
//
// ── Where the evidence actually lives ──
//
// Typed claims are NOTES: `property` is `note.<uuid>` and `value` is
// `{ category, content, metadata }`, where category is one of the controlled claim taxonomy
// keys (objection · competitor · budget · timeline · authority · pain · buying_signal) and
// `metadata.status` on an objection says whether it was ever resolved. Most of them hang off
// the PERSON, not the company the deal sits on, so every deal is expanded to its people
// first — the same both-directions `works_at` walk the outcome ledger needed.

import { isTouch } from './activityKinds.mjs';
import { filterDerivedForViewer, TEAM_VIEWER, CLOSE_RECORD_PROPERTY, summarizeClosePaths, winRate, loadMetricSettings, monthsBefore, isBrandName, gtmBrain, primaryLossReason, primaryReasonFact, summarizePrimaryReasons, evidenceOf, competitorIn, nameKey, PRIMARY_REASON_PROPERTY, loadOurSide, dealSource, summarizeWinsBySource, SOURCE_PROPERTY } from '@useroothq/core';
import { pageAll } from './pageAll.mjs';
import { ensureLedger } from './revenueReport.mjs';

const DAY = 86400000;

const sum = (xs) => xs.filter((n) => Number.isFinite(n)).reduce((a, b) => a + b, 0);
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

// ── The causes ──────────────────────────────────────────────────────────────
//
// `controllable` is a judgement, not a measurement, and it is fixed here rather than left to
// the model so that the same cause is never "addressable" in one report and "structural" in
// the next. A budget freeze is not a coaching problem; an objection nobody answered is.
const CAUSES = [
  {
    key: 'objection_unresolved',
    label: 'An objection was raised and never resolved',
    controllable: 'Yes',
    evidence: 'An objection claim still marked open when the deal closed',
  },
  {
    key: 'competitor',
    label: 'A competitor was in the deal',
    controllable: 'Partly',
    evidence: 'A competitor named on a call or in a thread',
  },
  {
    key: 'no_decision_maker',
    label: 'No decision-maker was ever identified',
    controllable: 'Yes',
    evidence: 'No authority claim on the account for the life of the deal',
    // ABSENCE of evidence, not evidence. It cannot carry a quote, and a deal whose only flag
    // is this one stays in the unclassified count — "we never wrote down who decides" is a
    // gap in our record before it is a reason the deal died.
    absence: true,
  },
  {
    key: 'went_quiet',
    label: 'The conversation stopped before the decision',
    controllable: 'Yes',
    evidence: 'Three weeks or more of silence before the close date',
  },
  {
    key: 'budget',
    label: 'A budget or commercial constraint was stated',
    controllable: 'No',
    evidence: 'A budget claim during the deal',
  },
  {
    key: 'timing',
    label: 'Timing or a competing priority was stated',
    controllable: 'No',
    evidence: 'A timeline claim during the deal',
  },
];

const QUIET_DAYS = 21;
// Deals are often opened in the CRM after the first calls, so what was said in the three months
// before a deal opened counts toward it too (GET-1815): half the won deals on a test portal read
// as having no conversation at all with the window starting the day the deal opened.
const PRE_OPEN_DAYS = 90;

// A rep's reason, mapped onto the cause keys above. `icp_misfit` has no evidence twin (no claim
// says "wrong fit"), so it is reported but never compared. Anything unmatched stays `other`
// with its words, rather than being forced into the nearest cause.
const REP_CAUSES = [
  ['budget', /price|value|budget|cost|expens|cheap|afford|roi/i],
  ['competitor', /compet|went with|chose (another|a different)|vendor/i],
  ['timing', /timing|time|priorit|not now|later|next (year|quarter)|freeze/i],
  ['no_decision_maker', /decision|authority|champion|stakeholder|sign.?off|approv/i],
  ['icp_misfit', /icp|fit|qualif|too small|wrong (size|segment)/i],
];
const REP_LABEL = {
  icp_misfit: 'Not a fit for what we sell',
  other: 'Another reason, in the rep\'s words',
};
const clipText = (t, n) => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
/** A markdown section's text by its heading ("What works"), or null. Pure. */
const sectionText = (md, heading) => {
  const m = String(md ?? '').match(new RegExp(`^##+\\s+${heading}\\s*$([\\s\\S]*?)(?=^##?\\s|(?![\\s\\S]))`, 'im'));
  return m ? m[1].trim() || null : null;
};

/**
 * The objections the team keeps in the GTM Brain (brain/objections/), each with the answer that works.
 * `files`: gtmBrain.listFiles rows. Pure.
 */
export function objectionsFromBrain(files = []) {
  return (files ?? []).filter((f) => f && f.status !== 'archived').map((f) => {
    const fields = f.fields ?? {};
    const answer = fields.response ?? sectionText(f.body, 'What works');
    const sounds = sectionText(f.body, 'What it sounds like');
    const phrasings = Array.isArray(fields.phrasings) && fields.phrasings.length ? fields.phrasings
      : (sounds ?? '').split('\n').map((l) => l.replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean);
    return {
      objection: String(f.title ?? f.name ?? '').replace(/^objection:\s*/i, '').trim(),
      path: f.path ?? null,
      answer: answer ? clipText(answer, 600) : null,
      status: fields.status ?? null,
      examples: phrasings.slice(0, 2),
    };
  }).filter((o) => o.objection);
}

export const repCause = (text) => {
  const t = String(text ?? '').trim();
  if (!t) return null;
  return REP_CAUSES.find(([, re]) => re.test(t))?.[0] ?? 'other';
};

/**
 * Build every figure the win/loss report needs.
 *
 * Nothing here narrates and nothing here formats: raw numbers with a stated unit, plus the
 * verbatim lines that justify each grouping. `supports` says what the volume can carry — a
 * taxonomy over sixty losses is a finding, and over nine it is anecdote with a chart on it.
 */
/** A name that is no vendor: "unknown", "other", "none". */
const VAGUE_COMPETITOR = /^\s*(unknown|other|others|none|n\/a|competitor|a competitor)\s*$/i;

/** One line on what a competitor did to the deals that did not close. Pure. */
export function competitorVerdict(losses, mentionedLost) {
  const n = (k, word) => `${k} lost deal${k === 1 ? '' : 's'}`.replace('lost deal', word);
  if (losses > 0) return `The main reason on ${n(losses, 'lost deal')}${mentionedLost ? `, named on ${n(mentionedLost, 'lost deal')}` : ''}`;
  if (mentionedLost > 0) return `Came up on ${n(mentionedLost, 'lost deal')}, the main reason on none`;
  return 'Named only on deals we won';
}

export async function buildWinLossPayload(supabase, workspaceId, { months = 6, viewer = TEAM_VIEWER, ledger = ensureLedger, brainFiles = null, competitorFiles = null } = {}) {
  // The closed-deal list this reads is derived (outcomeLedger). Only the revenue report built it, so
  // win/loss on a workspace nobody had run that report on read 0 closed deals (GET-1815). Build it
  // here too when it is missing or a day old; never fatal.
  await ledger(supabase, workspaceId);
  const to = Date.now();
  // Calendar months (the metrics registry's window, GET-1778), the same window as the snapshot's win/loss and the audit.
  const from = monthsBefore(to, months);
  const fromIso = new Date(from).toISOString();

  const deals = await pageAll(() => supabase.from('deal_outcomes')
    .select('entity_id, deal_id, outcome, opened_at, closed_at, value_usd')
    .eq('workspace_id', workspaceId)
    .gte('closed_at', fromIso)
    .order('closed_at', { ascending: true })
    .order('entity_id', { ascending: true }));

  const closed = deals ?? [];
  const settings = await loadMetricSettings(supabase, workspaceId);
  const byOutcome = (o) => closed.filter((d) => d.outcome === o);
  const won = byOutcome('won'), lost = byOutcome('lost'), nod = byOutcome('no_decision');
  const didNotClose = [...lost, ...nod];

  const headline = {
    won: won.length,
    lost: lost.length,
    no_decision: nod.length,
    won_value_usd: sum(won.map((d) => Number(d.value_usd))) || null,
    lost_value_usd: sum(lost.map((d) => Number(d.value_usd))) || null,
    no_decision_value_usd: sum(nod.map((d) => Number(d.value_usd))) || null,
    win_rate_pct: winRate({ won: won.length, lost: lost.length, no_decision: nod.length }, settings).value_pct,
  };

  // Nothing below can be computed without closed deals, and a report that says so beats one
  // that renders a page of nulls for a model to narrate as if the nulls were findings.
  if (!closed.length) {
    return {
      window: { from: fromIso, to: new Date(to).toISOString(), months },
      headline, primary_reasons: null, wins_by_source: null, deals: [], taxonomy: { additive: false, causes: [], unclassified: null }, rep_stated: null,
      objections: [], competitors: [], traces: {},
      supports: { headline: false, primary_reasons: false, losses_by_competitor: false, wins_by_source: false, taxonomy: false, objections: false, competitors: false, traces: false, report: false },
      provenance: { caveats: ['No closed deals in this window, so there is no win/loss cohort to read.'] },
    };
  }

  const dealIds = [...new Set(closed.map((d) => d.entity_id))];

  // A deal's evidence is its own AND its people's. An objection is raised by a person, and
  // `metadata.about` on these claims is "person" far more often than "company", so a deal
  // read only on its own entity comes back clean no matter how much was said.
  const edges = await pageAll(() => supabase.from('relationships')
    .select('from_entity_id, to_entity_id, type, valid_from')
    .eq('workspace_id', workspaceId).eq('type', 'works_at')
    .order('id', { ascending: true }));

  const dealSet = new Set(dealIds);
  const peopleOf = new Map(dealIds.map((id) => [id, new Set([id])]));
  for (const e of edges ?? []) {
    if (dealSet.has(e.to_entity_id)) peopleOf.get(e.to_entity_id).add(e.from_entity_id);
    if (dealSet.has(e.from_entity_id)) peopleOf.get(e.from_entity_id).add(e.to_entity_id);
  }
  const ownerOf = new Map();               // any evidence-bearing entity → the deals it informs
  for (const [dealId, members] of peopleOf) {
    for (const m of members) {
      if (!ownerOf.has(m)) ownerOf.set(m, new Set());
      ownerOf.get(m).add(dealId);
    }
  }

  // Typed claims and activity, workspace-wide and then indexed. Filtering by a thousand ids
  // in a URL is what silently returned nothing in the first revenue payload.
  //
  // GET-269: only what a closed deal in the window could be explained by — typed claims and
  // CONVERSATIONS dated from a month before the earliest of those deals opened — read newest
  // first on a unique key. The workspace-wide oldest-first read hit pageAll's 200k ceiling on a
  // CRM-sized workspace and dropped the newest rows, which are the window itself.
  const earliestOpen = Math.min(from, ...closed.map((d) => new Date(d.opened_at ?? d.closed_at).getTime()).filter(Number.isFinite));
  const lookbackIso = new Date(earliestOpen - PRE_OPEN_DAYS * DAY).toISOString();
  const [notes, obs] = await Promise.all([
    pageAll(() => supabase.from('claims')
      .select('id, entity_id, property, value, valid_from, supporting_observation_ids')
      .eq('workspace_id', workspaceId)
      .like('property', 'note.%')
      .is('invalid_at', null)
      .is('value->metadata->>side', null)   // GET-1052: our side's words are not why a deal closed
      .gte('valid_from', lookbackIso)
      .order('valid_from', { ascending: false })
      .order('id', { ascending: false })),
    pageAll(() => supabase.from('observations')
      .select('id, entity_id, property, observed_at, created_at')
      .eq('workspace_id', workspaceId)
      .like('property', 'interaction.%')
      .gte('observed_at', lookbackIso)
      .order('observed_at', { ascending: false })
      .order('id', { ascending: false })),
  ]);

  const at = (o) => new Date(o.observed_at ?? o.created_at ?? 0).getTime();
  const obsByEntity = new Map();
  for (const o of obs ?? []) {
    if (!ownerOf.has(o.entity_id)) continue;
    if (!obsByEntity.has(o.entity_id)) obsByEntity.set(o.entity_id, []);
    obsByEntity.get(o.entity_id).push(o);
  }

  // Every typed claim, attached to the deals it could speak for and kept only if it was made
  // WHILE that deal was live. A concern raised three months after the loss is not why it was
  // lost, and counting it would make every cause look more common than it was.
  const claimsByDeal = new Map(dealIds.map((id) => [id, []]));
  // Facts are the team's; quotes out of a message the reader isn't on come back empty (GET-985). Default reader: the whole team.
  const readableNotes = await filterDerivedForViewer(supabase, workspaceId, notes ?? [], viewer);
  for (const n of readableNotes) {
    const owners = ownerOf.get(n.entity_id);
    if (!owners) continue;
    const cat = n.value?.category;
    if (!cat) continue;
    // Feedback on our product from a call with an existing customer is no objection (GET-1815).
    if (cat === 'objection' && !gtmBrain.isSalesObjection({ category: cat, frame_type: n.value?.metadata?.frame_type ?? null })) continue;
    const t = new Date(n.valid_from ?? 0).getTime();
    for (const dealId of owners) {
      const d = closed.find((x) => x.entity_id === dealId);
      if (!d) continue;
      const open = new Date(d.opened_at ?? d.closed_at).getTime();
      const close = new Date(d.closed_at).getTime();
      if (!(t >= open - PRE_OPEN_DAYS * DAY && t <= close + DAY)) continue;
      const meta = n.value?.metadata ?? {};
      claimsByDeal.get(dealId).push({
        id: n.id,
        category: cat,
        // The buyer's words and where they were said (GET-1837): the main reason carries both.
        quote: meta.quote ? String(meta.quote).slice(0, 400) : null,
        source_ref: meta.source_ref ?? null,
        stance: meta.stance ?? null,
        role: meta.role ?? null,
        said_at: meta.occurred_at ?? n.valid_from,
        content: String(n.value?.content ?? '').slice(0, 400),
        status: n.value?.metadata?.status ?? null,
        hardness: n.value?.metadata?.hardness ?? null,
        // The extractor has a slot for the competitor it resolved to. It is usually null,
        // and null is the honest answer — see the grouping below.
        // "Unknown" or "Unnamed tools" is no vendor's name: read as unnamed (GET-1815).
        entity: isBrandName(n.value?.metadata?.entity) ? n.value.metadata.entity : null,
        // Who said it: our side's words are never a lost deal's main reason (GET-1844).
        side: meta.side ?? null,
        speaker: meta.speaker ? String(meta.speaker) : null,
        voiced_by: meta.voiced_by_contact_id ?? null,
        entity_id: n.entity_id,
        at: n.valid_from,
      });
    }
  }

  // ── The taxonomy ──────────────────────────────────────────────────────────
  const flagsFor = (d) => {
    const cs = claimsByDeal.get(d.entity_id) ?? [];
    const has = (cat) => cs.some((c) => c.category === cat);
    // `addressed` counts as handled. The extractor writes one of open · addressed ·
    // resolved (156 · 35 · 22 in production), and the first draft excluded only `resolved`
    // and a `closed` value that is never written — so 35 answered objections were being
    // counted as unresolved and inflating the single largest cause in the report. The status
    // vocabulary is the extractor's, so read all of it rather than guessing at two values.
    const HANDLED = new Set(['resolved', 'addressed', 'closed']);
    const openObjection = cs.some((c) => c.category === 'objection' && !HANDLED.has(String(c.status ?? '').toLowerCase()));

    // Longest silence before the close, from the deal's own and its people's activity.
    let lastTouch = null;
    for (const m of peopleOf.get(d.entity_id) ?? []) {
      for (const o of obsByEntity.get(m) ?? []) {
        // A campaign add or an open pixel is not the buyer and us talking; silence is measured
        // on real touches only (activityKinds.mjs).
        if (!isTouch(o)) continue;
        const t = at(o);
        if (t <= new Date(d.closed_at).getTime()) lastTouch = lastTouch == null ? t : Math.max(lastTouch, t);
      }
    }
    const quietDays = lastTouch == null ? null : (new Date(d.closed_at).getTime() - lastTouch) / DAY;

    const out = new Set();
    // Nothing recorded at all (no conversation, no fact): no cause can be read, not even the absence
    // of a decision-maker (GET-1815). Counted apart as no_evidence.
    if (!cs.length && lastTouch == null) { noEvidence.add(d.entity_id); return out; }
    if (openObjection) out.add('objection_unresolved');
    if (has('competitor')) out.add('competitor');
    if (!has('authority')) out.add('no_decision_maker');
    if (quietDays != null && quietDays >= QUIET_DAYS) out.add('went_quiet');
    if (has('budget')) out.add('budget');
    if (has('timeline')) out.add('timing');
    return out;
  };

  const noEvidence = new Set();
  const flagged = new Map(didNotClose.map((d) => [d.entity_id, flagsFor(d)]));

  const causes = CAUSES.map((c) => {
    const hit = didNotClose.filter((d) => flagged.get(d.entity_id)?.has(c.key));
    // Up to three real lines per cause. A taxonomy row without a quote behind it is a label,
    // and a label is exactly what this report exists to replace.
    const quotes = [];
    for (const d of hit) {
      for (const cl of claimsByDeal.get(d.entity_id) ?? []) {
        const want = c.key === 'objection_unresolved' ? 'objection'
          : c.key === 'competitor' ? 'competitor'
          : c.key === 'budget' ? 'budget'
          : c.key === 'timing' ? 'timeline' : null;
        if (want && cl.category === want && cl.content) quotes.push(cl.content);
        if (quotes.length >= 3) break;
      }
      if (quotes.length >= 3) break;
    }
    return {
      key: c.key,
      cause: c.label,
      deals: hit.length,
      value_usd: sum(hit.map((d) => Number(d.value_usd))) || null,
      share_of_lost_pct: pct(hit.length, didNotClose.length),
      controllable: c.controllable,
      typical_evidence: c.evidence,
      // True where the flag is the absence of a record rather than something observed. The
      // report must say so: it is a gap in our own data before it is a cause.
      ...(c.absence ? { from_absence: true } : {}),
      quotes,
    };
  }).filter((r) => r.deals > 0).sort((a, b) => b.deals - a.deals);

  const unexplained = didNotClose.filter((d) => {
    if (noEvidence.has(d.entity_id)) return false;
    const f = flagged.get(d.entity_id) ?? new Set();
    // A missing decision-maker on its own explains nothing — it is the absence of a record,
    // not an observed cause, so a deal carrying only that flag stays unexplained.
    return f.size === 0 || (f.size === 1 && f.has('no_decision_maker'));
  });

  // ── What the rep said, beside what the record shows ──────────────────────
  const repDealIds = [...new Set(closed.map((d) => d.deal_id).filter(Boolean))];
  const stated = new Map();                // deal_id → { lost, note, won }
  for (let i = 0; i < repDealIds.length; i += 100) {
    const { data } = await supabase.from('claims')
      .select('entity_id, property, value')
      .eq('workspace_id', workspaceId)
      .in('entity_id', repDealIds.slice(i, i + 100))
      .in('property', ['lost_reason_stated', 'lost_reason_note', 'won_reason_stated'])
      .is('invalid_at', null);
    for (const c of data ?? []) {
      const v = c.value && typeof c.value === 'object' && 'value' in c.value ? c.value.value : c.value;
      if (v == null || v === '') continue;
      const cur = stated.get(c.entity_id) ?? {};
      cur[c.property] = String(v).slice(0, 300);
      stated.set(c.entity_id, cur);
    }
  }
  const repRows = didNotClose.flatMap((d) => {
    const s = d.deal_id ? stated.get(d.deal_id) : null;
    const words = s?.lost_reason_stated ?? s?.lost_reason_note;
    const key = repCause(words);
    return key ? [{ d, key, words, note: s?.lost_reason_note ?? null }] : [];
  });
  const repTally = new Map();
  for (const r of repRows) {
    const evidence = flagged.get(r.d.entity_id) ?? new Set();
    const comparable = r.key !== 'icp_misfit' && r.key !== 'other';
    const cur = repTally.get(r.key) ?? { deals: 0, value: 0, agrees: 0, disagrees: 0, no_evidence: 0, examples: [] };
    cur.deals += 1;
    cur.value += Number(r.d.value_usd) || 0;
    if (comparable) {
      const observed = [...evidence].filter((k) => k !== 'no_decision_maker' || r.key === 'no_decision_maker');
      if (evidence.has(r.key)) cur.agrees += 1;
      else if (observed.length) cur.disagrees += 1;
      else cur.no_evidence += 1;
    }
    if (cur.examples.length < 3 && r.key === 'other') cur.examples.push(r.words);
    repTally.set(r.key, cur);
  }
  // Deals where the rep named one cause and the record shows a different one: the rows a
  // manager should open. Capped; the counts above carry the volume.
  const conflicts = repRows
    .filter((r) => r.key !== 'icp_misfit' && r.key !== 'other')
    .map((r) => ({ r, evidence: [...(flagged.get(r.d.entity_id) ?? [])].filter((k) => k !== 'no_decision_maker') }))
    .filter(({ r, evidence }) => evidence.length && !evidence.includes(r.key))
    .slice(0, 10)
    .map(({ r, evidence }) => ({ deal_id: r.d.deal_id, entity_id: r.d.entity_id, value_usd: Number(r.d.value_usd) || null, rep_stated: r.key, rep_words: r.words, evidence }));
  const rep_stated = {
    deals_with_reason: repRows.length,
    deals_without_reason: didNotClose.length - repRows.length,
    causes: [...repTally.entries()].map(([key, t]) => ({
      key,
      cause: CAUSES.find((c) => c.key === key)?.label ?? REP_LABEL[key],
      deals: t.deals,
      value_usd: t.value || null,
      share_pct: pct(t.deals, repRows.length),
      // Of the deals where the rep gave this reason: the record shows it too · the record shows
      // a DIFFERENT cause · the record shows nothing to compare. Null where no evidence twin exists.
      ...(key === 'icp_misfit' || key === 'other' ? {} : { agrees_with_evidence: t.agrees, contradicted_by_evidence: t.disagrees, no_evidence: t.no_evidence }),
      ...(t.examples.length ? { examples: t.examples } : {}),
    })).sort((a, b) => b.deals - a.deals),
    conflicts,
  };

  const taxonomy = {
    additive: false,
    causes,
    unclassified: {
      deals: unexplained.length,
      value_usd: sum(unexplained.map((d) => Number(d.value_usd))) || null,
      share_pct: pct(unexplained.length, didNotClose.length),
    },
    // Deals with no conversation and no fact on record: nothing to read a cause from.
    no_evidence: {
      deals: noEvidence.size,
      value_usd: sum(didNotClose.filter((d) => noEvidence.has(d.entity_id)).map((d) => Number(d.value_usd))) || null,
      share_pct: pct(noEvidence.size, didNotClose.length),
    },
  };

  // ── The objections that decided it ────────────────────────────────────────
  //
  // `objection_handlers` is the one place that already holds what has WORKED against each
  // objection, which makes it the most usable section in the report: a rep can act on an
  // answer, where they can only nod at a taxonomy.
  // They live in the GTM Brain's objections folder now; objection_handlers has had no writer since
  // the Brain took over, so this section was always empty (GET-1815).
  const objFiles = brainFiles ?? await gtmBrain.listFiles(supabase, workspaceId, {}, { folder: 'objections' }).catch(() => []);
  const objections = objectionsFromBrain(objFiles);

  // ── Who we lose to ────────────────────────────────────────────────────────
  //
  // Named from the competitor claims on deals that did not close. Deliberately NOT a
  // competitor list from the whole graph: a competitor mentioned on a deal we won is not
  // someone beating us, and mixing the two turns the section into trivia.
  const compTally = new Map();
  let unresolvedCompetitorDeals = 0;
  const unresolvedQuotes = [];
  for (const d of didNotClose) {
    let sawUnresolved = false;
    for (const cl of claimsByDeal.get(d.entity_id) ?? []) {
      if (cl.category !== 'competitor' || !cl.content) continue;
      // NEVER guess the vendor from the sentence. The first draft took the first capitalised
      // word, which on real data produced "we lose to Grant" — a contact's first name, read
      // as a competitor, in the one section a CRO would quote back at their team. The claim
      // is prose about a competing tool; the extractor's `entity` is the only trustworthy
      // name in it, and when that is null the right output is a count and the verbatim line.
      if (cl.entity) {
        const name = String(cl.entity).slice(0, 60);
        const cur = compTally.get(name) ?? { name, deals: new Set(), value: 0, quotes: [] };
        if (!cur.deals.has(d.entity_id)) { cur.deals.add(d.entity_id); cur.value += Number(d.value_usd) || 0; }
        if (cur.quotes.length < 2) cur.quotes.push(cl.content);
        compTally.set(name, cur);
      } else {
        sawUnresolved = true;
        if (unresolvedQuotes.length < 4) unresolvedQuotes.push(cl.content);
      }
    }
    if (sawUnresolved) unresolvedCompetitorDeals += 1;
  }
  const competitors = {
    named: [...compTally.values()]
      .map((c) => ({ name: c.name, deals: c.deals.size, value_usd: c.value || null, quotes: c.quotes }))
      .sort((a, b) => b.deals - a.deals)
      .slice(0, 8),
    // Deals where a competitor was discussed but never resolved to a vendor. Reported as a
    // number with its lines, so the section can say "a competitor was in eleven of these and
    // we cannot name which" instead of naming one wrongly.
    unnamed_deals: unresolvedCompetitorDeals,
    unnamed_quotes: unresolvedQuotes,
  };

  // ── Two deals, traced ─────────────────────────────────────────────────────
  //
  // One won and one no-decision, chosen for the richest evidence rather than the largest
  // value: the point is a trail somebody can follow, and the biggest deal is often the one
  // that closed on a handshake with nothing recorded. One of each, not three — vivid enough
  // to land, and the section says how many others matched the shape so it cannot be waved
  // away as cherry-picked.
  const traceFor = (d) => {
    const cs = (claimsByDeal.get(d.entity_id) ?? []);
    const events = cs.map((c) => ({ date: c.at, kind: c.category, event: c.content }));
    for (const m of peopleOf.get(d.entity_id) ?? []) {
      for (const o of obsByEntity.get(m) ?? []) {
        events.push({ date: new Date(at(o)).toISOString(), kind: o.source ?? 'activity', event: null });
      }
    }
    events.sort((a, b) => new Date(a.date) - new Date(b.date));
    return {
      entity_id: d.entity_id,
      outcome: d.outcome,
      opened_at: d.opened_at,
      closed_at: d.closed_at,
      value_usd: Number(d.value_usd) || null,
      days_open: round1((new Date(d.closed_at) - new Date(d.opened_at ?? d.closed_at)) / DAY),
      flags: [...(flagged.get(d.entity_id) ?? [])],
      // Only the events that SAY something. A row reading "activity, no detail" is a line a
      // reader has to skip, and a trace is only persuasive if every line earns its place.
      events: events.filter((e) => e.event).slice(0, 12),
      evidence_count: cs.length,
    };
  };
  const richest = (rows) => rows
    .map((d) => ({ d, n: (claimsByDeal.get(d.entity_id) ?? []).length }))
    .sort((a, b) => b.n - a.n)[0];

  const wonPick = richest(won), nodPick = richest(nod.length ? nod : lost);
  const traces = {
    ...(wonPick?.n ? { won: traceFor(wonPick.d) } : {}),
    ...(nodPick?.n ? { did_not_close: traceFor(nodPick.d) } : {}),
  };

  // ── What the volume can carry ─────────────────────────────────────────────
  //
  // The floor is HIGHER than the revenue report's on purpose. That report describes a book
  // and degrades honestly when thin; this one attributes causes, and a cause attributed
  // across nine losses is a story about nine deals wearing the clothes of a pattern.
  const MIN_CLOSED = 20;
  // ── The paths (GET-405 / GET-416) ──
  // Each closed deal's record of why, as the dated sequence of its evidence, written by the
  // worker's daily pass. Deal-scoped where the CRM agent filed conversations to the deal, roster
  // otherwise — sharper than the people-walk above, which is why the report leads with these
  // where they exist. Read by deal id, never by property across the workspace.
  const recordDealIds = [...new Set(closed.map((d) => d.deal_id).filter(Boolean))];
  const records = [];
  for (let i = 0; i < recordDealIds.length; i += 200) {
    const { data } = await supabase.from('claims').select('entity_id, value')
      .eq('workspace_id', workspaceId).eq('property', CLOSE_RECORD_PROPERTY).is('invalid_at', null)
      .in('entity_id', recordDealIds.slice(i, i + 200));
    for (const r of data ?? []) if (r.value && Array.isArray(r.value.events)) records.push({ deal_id: r.entity_id, ...r.value });
  }
  const dealMeta = new Map(closed.map((d) => [d.deal_id, d]));
  const paths = records.length
    ? {
        ...summarizeClosePaths(records),
        records_n: records.length,
        // A handful of lost deals, traced: the events with their quotes, for the evidence strip.
        traces: records
          .filter((r) => r.outcome !== 'won' && r.events.length >= 2)
          .sort((a, b) => b.events.length - a.events.length)
          .slice(0, 6)
          .map((r) => ({
            deal_id: r.deal_id, entity_id: dealMeta.get(r.deal_id)?.entity_id ?? null, outcome: r.outcome, closed_at: r.closed_at,
            value_usd: Number(dealMeta.get(r.deal_id)?.value_usd) || null, rep_reason: r.rep_reason,
            events: r.events.map((e) => ({ kind: e.kind, at: e.at, text: e.text, quote: e.quote ?? null, attribution: e.attribution })),
          })),
        rep_vs_evidence: records.filter((r) => r.outcome !== 'won' && r.rep_reason).length,
      }
    : null;


  // ── Why we lost: ONE main reason per deal (GET-1837) ─────────────────────
  //
  // The taxonomy above flags every cause a deal ever touched, so on a real book nearly every loss
  // carried an open objection and a competitor and nothing told the deals apart. Each deal that did
  // not close has ONE main reason, a fact on the deal (`deal.primary_reason`, written by the daily
  // close-records job, lossReason.mjs in core): what the buyer stated nearest the close, else no
  // decision when the conversation stopped, else the strongest background mention. This report only
  // reads and groups those facts. A deal the job has not reached yet is read live from the same
  // evidence the taxonomy used, with the same function, and says so (`from: 'live'`).
  const compFiles = (competitorFiles ?? await gtmBrain.listFiles(supabase, workspaceId, {}, { folder: 'competitors' }).catch(() => []))
    .filter((f) => f && f.status !== 'archived');
  const brainNameOf = new Map();             // nameKey → the Brain's title, from its title and aliases
  for (const f of compFiles) {
    const title = String(f.title ?? f.name ?? '').trim();
    if (!title) continue;
    for (const n of [title, ...(Array.isArray(f.fields?.aliases) ? f.fields.aliases : [])]) if (nameKey(n)) brainNameOf.set(nameKey(n), title);
  }
  const aliasNames = compFiles.flatMap((f) => [String(f.title ?? f.name ?? '').trim(), ...(Array.isArray(f.fields?.aliases) ? f.fields.aliases : [])]).filter(Boolean);
  const display = (name) => (name ? brainNameOf.get(nameKey(name)) ?? String(name).slice(0, 60) : null);
  let ourSide = null;                        // our team, read once and only when a deal is read live (GET-1844)

  const factOf = new Map();                  // deal id → its deal.primary_reason value
  const lostDealIds = [...new Set(didNotClose.map((d) => d.deal_id).filter(Boolean))];
  for (let i = 0; i < lostDealIds.length; i += 200) {
    const { data } = await supabase.from('claims').select('entity_id, value')
      .eq('workspace_id', workspaceId).eq('property', PRIMARY_REASON_PROPERTY).is('invalid_at', null)
      .in('entity_id', lostDealIds.slice(i, i + 200));
    for (const r of data ?? []) if (r.value && r.value.reason_kind) factOf.set(r.entity_id, r.value);
  }
  // A stored fact's quote was written with no reader. Read it through this reader's rule (GET-985): the
  // claim it rests on, filtered for the viewer, gives the quote and the text they may see.
  const srcIds = [...new Set([...factOf.values()].map((f) => f.claim_id).filter(Boolean))];
  const readableSrc = new Map();
  for (let i = 0; i < srcIds.length; i += 200) {
    const { data } = await supabase.from('claims').select('id, entity_id, property, value')
      .eq('workspace_id', workspaceId).in('id', srcIds.slice(i, i + 200));
    for (const r of await filterDerivedForViewer(supabase, workspaceId, data ?? [], viewer)) readableSrc.set(r.id, r);
  }
  const forReader = (f) => {
    if (!f.claim_id) return f;
    const src = readableSrc.get(f.claim_id);
    // The claim is gone: keep the reason, drop the words.
    if (!src) return { ...f, quote: null, text: null };
    return { ...f, quote: src.value?.metadata?.quote ?? null, text: src.value?.content ? String(src.value.content).slice(0, 400) : f.text };
  };
  const touchesOf = (d) => {
    const out = [];
    for (const m of peopleOf.get(d.entity_id) ?? []) for (const o of obsByEntity.get(m) ?? []) if (isTouch(o)) out.push(new Date(at(o)).toISOString());
    return out;
  };
  if (didNotClose.some((d) => !(d.deal_id && factOf.has(d.deal_id)))) {
    ourSide = await loadOurSide(supabase, workspaceId).catch(() => ({ names: [], ids: [] }));
  }
  const primaryRows = didNotClose.map((d) => {
    const stored = d.deal_id ? factOf.get(d.deal_id) : null;
    if (stored) {
      const f = forReader(stored);
      return { d, reason: { ...f, competitor: f.competitor ? { ...f.competitor, name: display(f.competitor.name) } : null }, from: 'fact' };
    }
    const s = d.deal_id ? stated.get(d.deal_id) : null;
    const p = primaryLossReason({
      outcome: d.outcome, openedAt: d.opened_at, closedAt: d.closed_at,
      claims: (claimsByDeal.get(d.entity_id) ?? []).map((c) => ({ ...c, at: c.said_at ?? c.at })),
      touches: touchesOf(d), repReason: s?.lost_reason_stated ?? s?.lost_reason_note ?? null, competitorNames: aliasNames,
      ourNames: ourSide?.names ?? [], ourIds: ourSide?.ids ?? [],
    });
    return { d, reason: primaryReasonFact(p, { outcome: d.outcome, closedAt: d.closed_at, competitorFiles: compFiles, now: new Date(to) }), from: 'live' };
  });
  const primarySummary = summarizePrimaryReasons(primaryRows.map((r) => ({ deal_id: r.d.deal_id, value_usd: r.d.value_usd, reason: r.reason })));
  const primary_reasons = {
    additive: true,
    total: primarySummary.total,
    reasons: primarySummary.reasons,
    // Every reason with its count and each competitor by name on its own line (GET-1851): the answer to
    // "who are we losing to" reads straight off it ("no decision 18, Halvara 7, budget 5").
    split: primarySummary.split,
    crm_agreement: primarySummary.crm,
    unnamed_competitor_losses: primarySummary.unnamed_competitor_losses,
    from_facts: primaryRows.filter((r) => r.from === 'fact').length,
    read_live: primaryRows.filter((r) => r.from === 'live').length,
  };
  // Where the wins came from (GET-1857): each won account's earliest stated source, else outbound when
  // our email was the first touch, else unknown. One source per win, so the counts add up to the wins.
  const wonIds = [...new Set(won.map((d) => d.entity_id))];
  // Every deal that did not close, newest close first, with its one reason: "why did we lose our last 5".
  const DEALS_CAP = 100;
  const recentLosses = [...primaryRows]
    .sort((a, b) => String(b.d.closed_at).localeCompare(String(a.d.closed_at)))
    .slice(0, DEALS_CAP);
  const accountIds = [...new Set([...wonIds, ...recentLosses.map(({ d }) => d.entity_id)])];
  const wonDealIds = [...new Set(won.map((d) => d.deal_id).filter(Boolean))];
  const [srcObs, accounts, wonDealRows] = await Promise.all([
    wonIds.length ? pageAll(() => supabase.from('observations')
      .select('id, entity_id, value, observed_at, created_at, source_ref, raw')
      .eq('workspace_id', workspaceId).eq('property', SOURCE_PROPERTY).in('entity_id', wonIds)
      .order('observed_at', { ascending: true }).order('id', { ascending: true })) : [],
    accountIds.length ? pageAll(() => supabase.from('companies').select('id, name').eq('workspace_id', workspaceId).in('id', accountIds).order('id', { ascending: true })) : [],
    wonDealIds.length ? Promise.resolve(supabase.from('model_deals').select('entity_id, properties').eq('workspace_id', workspaceId).in('entity_id', wonDealIds)).then((r) => (r?.error ? [] : r?.data ?? [])).catch(() => []) : [],
  ]);
  const nameOf = new Map((accounts ?? []).map((c) => [c.id, c.name]));
  const srcBy = new Map();
  for (const o of srcObs ?? []) { if (!srcBy.has(o.entity_id)) srcBy.set(o.entity_id, []); srcBy.get(o.entity_id).push(o); }
  const touchesOfAccount = (id) => [...(peopleOf.get(id) ?? [id])].flatMap((m) => obsByEntity.get(m) ?? []);
  const crmSrcByDeal = new Map();
  for (const r of wonDealRows ?? []) {
    const p = r.properties && typeof r.properties === 'object' ? r.properties : {};
    const v = [p.hs_analytics_source, p.deal_source, p.lead_source, p.source].find((x) => typeof x === 'string' && x.trim());
    crmSrcByDeal.set(r.entity_id, v ? v.trim() : null);
  }
  const wins_by_source = summarizeWinsBySource(won.map((d) => ({
    deal_id: d.deal_id ?? null, entity_id: d.entity_id, name: nameOf.get(d.entity_id) ?? null, value_usd: d.value_usd,
    source: dealSource({ stated: srcBy.get(d.entity_id) ?? [], touches: touchesOfAccount(d.entity_id) }),
  })));
  if (wonDealRows?.length) {
    const byCrm = {};
    let recorded = 0, missing = 0;
    for (const d of won) {
      if (!d.deal_id || !crmSrcByDeal.has(d.deal_id)) continue;
      const v = crmSrcByDeal.get(d.deal_id);
      if (v) { recorded++; byCrm[v] = (byCrm[v] ?? 0) + 1; } else missing++;
    }
    wins_by_source.crm_sources = { recorded, missing, by_source: byCrm };
  }

  const dealsOut = recentLosses
    .map(({ d, reason, from }) => ({ deal_id: d.deal_id ?? null, entity_id: d.entity_id, name: nameOf.get(d.entity_id) ?? null, outcome: d.outcome, opened_at: d.opened_at ?? null, closed_at: d.closed_at,
      value_usd: Number(d.value_usd) || null, primary_reason: { ...reason, from, evidence: evidenceOf(reason) } }));

  // Losses BY COMPETITOR NAME, beside how often each was mentioned. The Brain counts mentions, and
  // the most talked-about competitor is often not the one we lose to.
  // Include competitor names already tagged in workspace claims alongside Brain competitor files so
  // mentions filed under general/objection are still counted for known competitors.
  const knownCompNames = [...new Set([
    ...aliasNames,
    ...[...claimsByDeal.values()].flat()
      .filter((cl) => cl.category === 'competitor')
      .map((cl) => display(cl.entity ?? competitorIn(`${cl.content ?? ''} ${cl.quote ?? ''}`, aliasNames)))
      .filter((n) => n && !VAGUE_COMPETITOR.test(n)),
  ])];
  const mentionedIn = (rows) => {
    const m = new Map();
    for (const d of rows) {
      for (const cl of claimsByDeal.get(d.entity_id) ?? []) {
        const text = `${cl.content ?? ''} ${cl.quote ?? ''}`;
        const name = cl.category === 'competitor'
          ? display(cl.entity ?? competitorIn(text, knownCompNames))
          : (knownCompNames.length ? display(competitorIn(text, knownCompNames)) : null);
        if (!name) continue;
        const k = nameKey(name);
        const g = m.get(k) ?? { name, deals: new Set() };
        g.deals.add(d.entity_id);
        m.set(k, g);
      }
    }
    return m;
  };
  const lostMentions = mentionedIn(didNotClose), wonMentions = mentionedIn(won);
  const lossesByKey = new Map(primarySummary.by_competitor.map((c) => [nameKey(c.name), c]));
  const fileOf = new Map(compFiles.map((f) => [nameKey(String(f.title ?? f.name ?? '')), f]));
  const compKeys = new Set([...lossesByKey.keys(), ...lostMentions.keys(), ...fileOf.keys()].filter(Boolean));
  const losses_by_competitor = [...compKeys].map((k) => {
    const l = lossesByKey.get(k), f = fileOf.get(k);
    const name = l?.name ?? lostMentions.get(k)?.name ?? String(f?.title ?? f?.name ?? k);
    const brainMentions = Number.isFinite(Number(f?.fields?.mentions)) ? Number(f.fields.mentions) : null;
    const losses = l?.losses ?? 0;
    const mentionedLost = lostMentions.get(k)?.deals.size ?? 0;
    return {
      name, losses, share_of_lost_pct: l?.share_pct ?? (losses ? null : 0), value_usd: l?.value_usd ?? null,
      mentioned_in_lost_deals: mentionedLost,
      mentioned_in_won_deals: wonMentions.get(k)?.deals.size ?? 0,
      brain_file: f?.path ?? null,
      brain_mentions: brainMentions,
      // Where the record and the Brain's file disagree: the agent proposes an update to the file.
      ...(losses > 0 && !f ? { brain_note: 'Lost deals to it, and the Brain has no file for it' } : {}),
      ...(f && losses === 0 && mentionedLost > 0 ? { brain_note: 'Mentioned on lost deals, never the reason we lost' } : {}),
      // The line to say, in words (GET-1851): a competitor named often that decided nothing is part
      // of the answer to "who do we lose to", not a footnote.
      verdict: competitorVerdict(losses, mentionedLost),
      deal_ids: l?.deal_ids ?? [],
      quotes: l?.quotes ?? [],
    };
  }).filter((c) => !VAGUE_COMPETITOR.test(c.name) && (c.losses > 0 || c.mentioned_in_lost_deals > 0 || c.mentioned_in_won_deals > 0))
    .sort((a, b) => b.losses - a.losses || b.mentioned_in_lost_deals - a.mentioned_in_lost_deals || a.name.localeCompare(b.name))
    .slice(0, 12);
  competitors.losses_by_competitor = losses_by_competitor;

  const enough = closed.length >= MIN_CLOSED;
  const supports = {
    report: enough,
    headline: true,
    primary_reasons: didNotClose.length > 0,
    losses_by_competitor: losses_by_competitor.some((c) => c.losses > 0),
    wins_by_source: wins_by_source.known > 0,
    taxonomy: enough && causes.length > 0,
    objections: objections.length > 0,
    competitors: enough && competitors.named.length > 0,
    traces: Object.keys(traces).length > 0,
    paths: !!paths && paths.lost_n >= MIN_CLOSED,
    rep_stated: rep_stated.deals_with_reason > 0,
    values_in_usd: closed.some((d) => Number(d.value_usd) > 0),
  };

  const { data: crmRow } = await supabase.from('crm_sync_configs')
    .select('provider').eq('workspace_id', workspaceId).limit(1).maybeSingle();
  const CRM_LABEL = { hubspot: 'HubSpot', pipedrive: 'Pipedrive', gohighlevel: 'GoHighLevel' };
  const crmKey = String(crmRow?.provider ?? '').toLowerCase();

  return {
    window: { from: fromIso, to: new Date(to).toISOString(), months },
    // Name the provider rather than "the CRM": stage history, close dates and the stated loss
    // reason all come from it, and a source column that says both reads as two systems.
    crm: crmKey ? (CRM_LABEL[crmKey] ?? crmKey) : 'the CRM',
    headline,
    primary_reasons,
    wins_by_source,
    deals: dealsOut,
    taxonomy,
    rep_stated,
    objections,
    competitors,
    traces,
    paths,
    supports,
    provenance: {
      observed: 'objection, competitor, budget, timeline and authority claims extracted from calls and threads, plus activity timestamps',
      derived: 'cause flags, silence before close, shares of lost pipeline',
      inferred: 'nothing — a cause is asserted only where a claim or a silence was recorded',
      caveats: [
        `Lead with \`primary_reasons\` for "why did we lose": one main reason per deal that did not close, so the counts add up to ${didNotClose.length}. \`deals\` lists each deal, newest close first, with its reason, the buyer's quote and its source. \`taxonomy.causes\` are mention flags that overlap; use them as background, never as the reason.`,
        'For "who are we losing to" or "why do we lose", give `primary_reasons.split` line by line with each count: every reason, and each competitor by name. Never fold them into "no competitor" or "other": no decision, budget and timing are different answers.',
        'Each reason carries `evidence`: `stated` (the buyer said it), `inferred` (judged from the buyer\'s own hints across the deal, still the reason: say "likely, from what they said" and quote the hint), `silence` (no decision: it went quiet), `background` (only an earlier mention, weaker). A deal the CRM marks lost is lost: never suggest it may still be alive because the reason was inferred.',
        'For "who do we lose to", read `competitors.losses_by_competitor`: deals whose main reason was that competitor, by name, beside how often it was mentioned. Where it disagrees with the Brain (a `brain_note`), propose an update to that competitor\'s Brain file with the loss count and quotes.',
        'Say each competitor\'s `verdict` by name with both counts, including one that came up on lost deals but was the main reason on none ("Pathmint came up on 9 lost deals and decided none"): that is part of who we lose to, so never leave it out.',
        'For "where do our customers come from" or "which channel works", read `wins_by_source`: every win in one source, so the counts add up to the wins, with `split` line by line, each partner by name, and the deals under each. `basis: stated` is what a call or an email said (quote it); `first_touch` is only that our email came first, weaker; `unknown` is no source on record: say how many, never guess them. Check `wins_by_source.crm_sources` to report whether the CRM source field recorded those channels or left them blank.',
        '`headline.no_decision` is the CRM\'s own outcome. The `no_decision` main reason also counts lost deals that went quiet with no stated reason.',
        ...(enough ? [] : [`Only ${closed.length} closed deals in this window, below the ${MIN_CLOSED} this report needs. Do not write it: the win/loss snapshot in the revenue report is the honest read at this volume.`]),
        ...(supports.values_in_usd ? [] : ['No deal values on the record, so every figure is a deal COUNT rather than money.']),
        ...(paths ? [] : ['No close records yet: the daily pass (or the closeRecords backfill) has not run on this workspace, so the loss paths cannot be shown. The taxonomy above stands on its own.']),
        ...(paths ? ['`paths.patterns` are ordered subsequences of event kinds, never exact paths, and each carries the won-deal rate beside the lost rate — a pattern both cohorts share is not a loss pattern. Say "of N lost deals", never a bare percentage.'] : []),
        'The taxonomy is derived from recorded evidence, never from a rep\'s dropdown — say so, because it is the reason to trust it.',
        ...(rep_stated.deals_with_reason > 0
          ? ['`rep_stated` is what reps logged in the CRM at close. Present it as their account BESIDE the evidence, never as the cause; where the two disagree, the disagreement is the finding.']
          : []),
        'Causes OVERLAP by design: one deal can carry an unresolved objection, a competitor and a silence. They never sum to a total.',
        ...(competitors.unnamed_deals > 0 && !competitors.named.length
          ? [`A competitor was discussed on ${competitors.unnamed_deals} deals that did not close, but none resolved to a named vendor. Report the count and quote the lines \u2014 never infer a vendor name from the sentence.`]
          : []),
        ...(causes.some((c) => c.from_absence)
          ? ['"No decision-maker was ever identified" is the ABSENCE of a record, not an observed cause. Present it as a gap in what was captured.']
          : []),
        ...(taxonomy.no_evidence.deals > 0
          ? [`${taxonomy.no_evidence.deals} of ${didNotClose.length} deals that did not close have no conversation or fact on record. No cause can be read for them: say so, and that calls and email on those accounts would show why.`]
          : []),
        ...(taxonomy.unclassified.deals > 0
          ? [`${taxonomy.unclassified.deals} of ${didNotClose.length} deals that did not close carry no recorded cause. Report that number rather than distributing them across the causes we can see.`]
          : []),
      ],
    },
  };
}
