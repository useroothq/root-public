// The fix-first roadmap (GET-1672). Pure.
//
// The audit says what is wrong; the roadmap says what to change, in what order, and how the team will
// know it worked. It is built from three things Root already holds:
//   - the audit's findings register (interview.mjs), with the cause the team confirmed or the data
//     suggests;
//   - the GTM Brain's gaps (no ICP written down);
//   - the checks that could not run, because the Context Graph is missing a source.
//
// The rules (Five Dots' published method, plus ours):
//   - A fix targets a cause, so one fix can close several findings.
//   - The order comes from the work being disrupted (severity and colour of what a fix closes), then
//     how sure we are of the cause, then dependencies, then effort. Every position carries a reason in
//     words; the arithmetic behind it stays internal.
//   - An important unknown becomes "investigate first", never an untested bulk change: a fix that
//     changes many records at once waits until someone has said why the problem exists.
//   - Every fix has an owner (a role, until the team names the person), why it is first, what changes,
//     a measurable done-when, and the findings it closes.
//   - No plan gate: every level gets the whole roadmap (GET-1445).
//
// It is offered only when the Brain is set up and the Context Graph has at least one source
// (roadmapGate in lib/setupSteps.mjs). Each roadmap is kept on the day's audit reading, so the next one
// says which fixes the team has closed since.

import { AREAS } from './rules.mjs';

const SEVERITY = { high: 3, medium: 2, low: 1 };
const COLOUR = { red: 2, yellow: 1, green: 0 };
const CONFIDENCE = { confirmed: 2, suspected: 1, unresolved: 0 };
const EFFORT = { small: 1, medium: 2, large: 3 };
export const NOW_PER_OWNER = 2; // no owner gets more than this many fixes to start now
const pct = (x) => `${Math.round(x * 100)}%`;
const AREA_ORDER = AREAS.map(a => a.area);
const AREA_LABEL = new Map(AREAS.map(a => [a.area, a.label]));

// The catalogue. `closes`: the audit rules and interview questions a fix answers. `bulk`: the fix
// changes many records at once, so it waits for a known cause. `by_cause`: what the change becomes
// when the team named that cause. `brain_gap`: a gap in the GTM Brain that calls for this fix even
// when no check measured it.
export const FIXES = [
  {
    id: 'FIX-ICP', title: 'Write the ICP into the Brain, with a bad-fit tier',
    closes: ['ICP-01', 'Q-ICP', 'ICP-05'], area: 'icp', owner: 'Founder or head of sales', effort: 'small',
    brain_gap: (b) => b?.has_icp === false,
    what: [
      'Write the ICP into the GTM Brain: the buyer, the personas, the firmographics, the signals and a bad-fit tier (the companies you will not sell to).',
      'Root scores every company against it, so every open deal gets a fit score.',
    ],
    do: { tool: 'skills', args: { skill: 'system:build-icp' } },
    done_when: 'The ICP is in the Brain with a bad-fit tier, and every company with an open deal has an ICP score.',
    // The ICP is written but nothing is scored against it (GET-1819): what is missing is its scoring
    // rules, not the text. Telling that team to write the ICP sends them to redo work they did.
    when_written: {
      title: 'Turn the written ICP into scoring rules',
      what: [
        'The ICP is written in the GTM Brain, but no company is scored against it: its criteria never became scoring rules.',
        'Save the ICP again with brain { action: "set_icp" }, which turns its criteria into the rules Root scores with. If that reports translation_failed, the workspace\'s AI was not reachable: fix that first, then save it again.',
        'Root then scores every company against it, so every open deal gets a fit score.',
      ],
      do: { tool: 'brain', args: { action: 'set_icp' } },
      done_when: 'Every company with an open deal has an ICP score.',
    },
  },
  {
    id: 'FIX-QUALIFY', title: 'Qualify against the ICP at the first stage',
    closes: ['ICP-06', 'ICP-02', 'ICP-03', 'ICP-07'], area: 'icp', owner: 'Head of sales', effort: 'medium', bulk: true, depends_on: ['FIX-ICP'],
    what: [
      'Add an ICP check to the first pipeline stage: a deal at a bad-fit company needs a written reason to move on.',
      'Go through the open deals outside the ICP one by one with their owners. Do not close them in bulk.',
    ],
    by_cause: {
      icp_scores_wrong: 'Fix the scores first: correct the ICP in the Brain and re-score, then judge the deals.',
      icp_changed: 'Re-score the pipeline against the current ICP before judging deals opened under the old one.',
      opportunistic_deals: 'Decide, in writing, when an opportunistic deal is worth taking, and log that reason on the deal.',
      no_qualification_step: 'The first stage gets an exit criterion: the company is inside the ICP, or the reason it is worth it anyway is written down.',
    },
    done_when: 'New deals at bad-fit companies carry a written reason, four weeks in a row.',
  },
  {
    id: 'FIX-REVIEW', title: 'Run a weekly pipeline review',
    closes: ['Q-REVIEW', 'PIPE-01', 'PIPE-02', 'PIPE-07'], area: 'pipeline', owner: 'Head of sales', effort: 'medium',
    what: [
      'Thirty minutes a week, the same agenda: every open deal past its close date or quiet longer than this team usually goes gets a new date, a next step, or is closed lost with a reason.',
      'Each owner answers for their own deals.',
    ],
    by_cause: {
      deals_are_dead_not_closed: 'Start with one clean-out: each owner closes lost their own dead deals, with a reason. Not a bulk close.',
      dates_never_updated: 'The close date is updated in the review, not left to each rep.',
      date_is_a_placeholder: 'A deal gets a close date only when the buyer has named a timeline; until then it stays in an earlier stage.',
      work_happens_outside_tracked_channels: 'Connect email and the note-taker, so a quiet deal is really quiet and not just unlogged.',
      too_many_deals_per_rep: 'Cap the open deals per rep, or move the oldest to a nurture stage.',
    },
    done_when: 'The review has run four weeks in a row.',
  },
  {
    id: 'FIX-EXIT', title: 'Write down the exit criteria for each stage',
    closes: ['Q-EXIT', 'PIPE-06'], area: 'process', owner: 'Head of sales', effort: 'medium',
    what: [
      'For every stage, what must be true before a deal moves on, written into the Brain (HOW-WE-SELL.md).',
      'A deal stuck past twice its stage\'s usual time becomes a question in the weekly review.',
    ],
    by_cause: {
      no_exit_criteria: 'This is the cause the team named: the criteria come first, then the stuck deals are judged by them.',
      stage_is_a_waiting_room: 'Name the waiting stage for what it is (waiting on legal, waiting on budget) with its own expected time, or remove it.',
      deals_are_dead_not_closed: 'Stuck deals that are dead are closed lost by their owners, with a reason.',
    },
    done_when: 'Each stage has written exit criteria in the Brain, and the team uses them in the review.',
  },
  {
    id: 'FIX-FIELDS', title: 'Require the fields a deal needs to be reported on',
    closes: ['PIPE-03', 'PIPE-04', 'DQ-02'], area: 'pipeline', owner: 'CRM admin', effort: 'small',
    what: [
      'Amount and close date are required to enter the first committed stage; a lost reason (a pick list, not free text) is required to close lost; every deal is linked to a company.',
      'Fill in the open deals that are missing them during the next review.',
    ],
    by_cause: {
      fields_not_required: 'This is the cause the team named: making them required stops new gaps.',
      field_not_required: 'This is the cause the team named: making the lost reason required stops new gaps.',
      deals_created_too_early: 'Open a deal at the first real meeting, not at first contact, so the fields can be known.',
      lost_deals_closed_in_bulk: 'A bulk close-out sets a reason too.',
      deals_created_by_an_integration: 'Fix the integration that creates deals so it sets the company and the owner.',
      reps_skip_it: 'Make it required; asking has not worked.',
    },
    done_when: 'No deal can reach a committed stage or close lost without the fields.',
  },
  {
    id: 'FIX-CAPTURE', title: 'Get every call and email onto the deal',
    closes: ['ACT-01'], area: 'activity', owner: 'RevOps', effort: 'small',
    what: [
      'Connect each rep\'s mailbox and the note-taker to Root, so calls and emails land on the deal without anyone logging them.',
      'Until a deal shows activity, quiet cannot be told from unlogged, and the pipeline checks cannot run.',
    ],
    by_cause: {},
    done_when: 'Fewer than one open deal in five has no activity linked to it.',
  },
  {
    id: 'FIX-FORECAST', title: 'Build the forecast from the CRM',
    closes: ['Q-FORECAST', 'Q-CATEGORIES', 'PIPE-08', 'PIPE-09'], area: 'reporting', owner: 'Forecast owner', effort: 'medium', depends_on: ['FIX-REVIEW'],
    what: [
      'After the weekly review, the forecast is read from the deals in the CRM, not kept in a spreadsheet.',
      'Commit, Best case and Pipeline are written down once, the same for every rep. A close date is the date the buyer gave, and a deal whose date keeps moving is questioned in the review, not pushed again.',
      'Root grades it every Monday (metrics kind forecast), so the team sees how close it was.',
    ],
    by_cause: {
      deals_pushed_instead_of_closed_lost: 'Agree in the review that a deal pushed a third time is closed lost with a reason, or gets a date the buyer said.',
      close_date_not_updated_after_the_call: 'After a call where the buyer named a date, the rep moves the close date to it the same day.',
    },
    done_when: 'The Friday forecast is read from the CRM four weeks in a row, and no open deal\'s close date has moved twice.',
  },
  {
    id: 'FIX-WORKED-IN-CRM', title: 'Open deals when the work starts, not at signature',
    closes: ['PROC-04'], area: 'process', owner: 'Head of sales', effort: 'small',
    what: [
      'A deal is opened at the first real meeting and moves through the stages as it is worked.',
      'Won deals logged at signature say nothing about how the team sells, and the forecast never sees them coming.',
    ],
    by_cause: { deals_logged_at_signature: 'This is the cause the team named: agree in the review that a deal exists from the first meeting.' },
    done_when: 'Won deals are opened weeks before they close, not the day of.',
  },
  {
    id: 'FIX-PIPELINES', title: 'Give renewals and expansion their own pipeline',
    closes: ['PIPE-05'], area: 'renewals', owner: 'Revenue leader', effort: 'medium', bulk: true,
    what: [
      'Create a pipeline for renewals and expansion, with its own stages.',
      'Move the renewal and upsell deals there after each owner confirms them, so new-business win rates and cycle times stop mixing two motions.',
    ],
    by_cause: {
      one_pipeline_for_everything: 'This is the cause the team named: the second pipeline is the fix.',
      reps_pick_the_wrong_pipeline: 'The pipeline exists; make the choice explicit when a deal is created, and move the misfiled ones.',
    },
    done_when: 'No open deal in the new-business pipeline reads as a renewal or upsell.',
  },
  {
    id: 'FIX-OWNERS', title: 'Give every deal and company an owner',
    closes: ['DQ-01', 'DQ-05'], area: 'data_hygiene', owner: 'CRM admin', effort: 'small', bulk: true,
    what: [
      'An assignment rule for new deals and companies, and the unowned ones reassigned by the head of sales.',
    ],
    by_cause: {
      owner_left_the_company: 'Add a leaver step: their book is reassigned the day they leave.',
      deals_created_by_an_integration: 'Fix the integration that creates records so it sets an owner.',
    },
    done_when: 'Every open deal has an owner, and new records get one when they are created.',
  },
  {
    id: 'FIX-DEDUPE', title: 'Clean up duplicate and incomplete companies',
    closes: ['DQ-03', 'DQ-04'], area: 'data_hygiene', owner: 'CRM admin', effort: 'medium', bulk: true,
    what: [
      'Review the companies that share a domain and merge only the ones a person confirms are the same company.',
      'Fill in missing names and domains, starting with companies that have open deals.',
    ],
    by_cause: { imports_without_dedupe: 'Turn on duplicate checks by domain for every import.' },
    done_when: 'No two companies share a domain unless the team confirmed they are separate.',
  },
  {
    id: 'FIX-HANDOFF', title: 'Name an owner for each handoff',
    closes: ['Q-HANDOFF'], area: 'renewals', owner: 'Revenue leader', effort: 'small',
    what: [
      'One named owner each for marketing to sales, sales to onboarding, and customer success to renewal, written into the Brain (HOW-WE-SELL.md).',
    ],
    done_when: 'Every handoff has a named owner in the Brain.',
  },
  {
    id: 'FIX-AMOUNTS', title: 'Correct the deal amounts entered wrong',
    closes: ['Q-OUTLIER'], area: 'data_hygiene', owner: 'CRM admin', effort: 'small',
    what: ['Correct the amounts the team said are data errors, so they stop skewing the pipeline and the forecast.'],
    done_when: 'The flagged amounts are corrected.',
  },
  {
    id: 'FIX-AI-OWNER', title: 'Name an owner for AI in revenue',
    closes: ['Q-AI'], area: 'ai', owner: 'Revenue leader', effort: 'small',
    what: ['One person owns which AI runs in revenue, on which data, and what is only licensed.'],
    done_when: 'AI in revenue has a named owner, and what runs in production is written down.',
  },
];

const FIX_BY_ID = new Map(FIXES.map(f => [f.id, f]));
const ruleOf = (finding) => finding.rule_id;

/** The measurable line a check adds to a fix's done-when: the check green at the next audit. */
function checkDoneLine(result) {
  if (!result?.thresholds || result.rate == null) return null;
  return `${result.id} is green at the next audit: ${result.title.charAt(0).toLowerCase()}${result.title.slice(1)}, under ${pct(result.thresholds.yellow)} (now ${pct(result.rate)}).`;
}

/** Work disrupted by a set of findings: severity times colour, summed. Internal; never shown as a score. */
const disruption = (fs) => fs.reduce((a, f) => a + (SEVERITY[f.severity] ?? 1) * (COLOUR[f.rag] ?? 1), 0);
/** How sure we are of the cause behind a fix: its least-known finding decides. */
const confidenceOf = (fs) => fs.length ? Math.min(...fs.map(f => CONFIDENCE[f.cause] ?? 0)) : CONFIDENCE.confirmed;
const CONFIDENCE_WORD = ['unresolved', 'suspected', 'confirmed'];

function worstOf(fs) {
  return [...fs].sort((a, b) => (COLOUR[b.rag] - COLOUR[a.rag]) || (SEVERITY[b.severity] - SEVERITY[a.severity]) || ((b.rate ?? 0) - (a.rate ?? 0)))[0] ?? null;
}

/** Why this fix is where it is, in words. */
function whyFirst(fix, fs, { brainGap }) {
  const parts = [];
  if (fs.length) {
    const reds = fs.filter(f => f.rag === 'red').length;
    const w = worstOf(fs);
    parts.push(`Closes ${fs.length} finding${fs.length === 1 ? '' : 's'}${reds ? ` (${reds} red)` : ''}; the worst: ${w.observation}.`);
    const conf = CONFIDENCE_WORD[confidenceOf(fs)];
    if (conf === 'confirmed') parts.push('The team confirmed the cause.');
    else if (conf === 'suspected') parts.push('The data suggests the cause; the team has not confirmed it.');
  }
  if (brainGap) parts.push('The Brain has no ICP yet, and every fit check reads it.');
  return parts.join(' ');
}

/** A fix as it reads for this Brain: FIX-ICP once the ICP is written asks for its scoring rules. Pure. */
export function variantOf(fix, brain = {}) {
  if (!fix.when_written || brain?.has_icp !== true) return fix;
  const { when_written, ...rest } = fix;
  return { ...rest, ...when_written };
}

/**
 * The roadmap for one audit. Pure.
 * @param audit   runGtmAudit's answer (results, interview.findings, interview.unknowns, since_last_reading)
 * @param brain   { has_icp } from the setup block, for the Brain's gaps
 * @returns       { fixes, investigate_first, not_measured, summary }
 */
export function buildRoadmap(audit, { brain = {} } = {}) {
  const findings = (audit?.interview?.findings ?? []).filter(f => f.status === 'open');
  const results = new Map((audit?.results ?? []).map(r => [r.id, r]));
  const unknowns = audit?.interview?.unknowns ?? [];
  const since = audit?.since_last_reading ?? null;
  const asks = new Map([...(audit?.interview?.questions ?? []), ...unknowns].map(q => [q.id ?? q.question_id, q.ask]));
  const askFor = (id) => asks.get(id) ?? null;

  const candidates = [];
  for (const entry of FIXES) {
    const fix = variantOf(entry, brain);
    const fs = findings.filter(f => fix.closes.includes(ruleOf(f)));
    const brainGap = Boolean(fix.brain_gap?.(brain));
    if (!fs.length && !brainGap) continue;
    candidates.push({ fix, fs, brainGap, weight: disruption(fs) + (brainGap ? SEVERITY.high * COLOUR.red : 0), confidence: confidenceOf(fs) });
  }

  // A bulk change on a cause nobody has named is an investigation first, never the change itself.
  const investigate = [];
  const ready = [];
  for (const c of candidates) {
    const unknownCause = c.fs.filter(f => f.cause === 'unresolved');
    if (c.fix.bulk && unknownCause.length) {
      investigate.push({
        fix_id: c.fix.id, title: c.fix.title,
        why: `It would change many records at once, and nobody has said why ${unknownCause.map(f => f.observation).join('; ')}. Find the cause first.`,
        ask: unknownCause.map(f => ({ question_id: `Q-CAUSE:${f.rule_id}`, ask: askFor(`Q-CAUSE:${f.rule_id}`) ?? `What causes this: ${f.observation}?` })),
        who: c.fix.owner,
        then: `Answer through metrics { kind: "audit", answers }; the next roadmap turns this into the fix.`,
        _weight: c.weight,
      });
    } else ready.push(c);
  }
  // A standing question answered "unknown" is something to find out, with who should know.
  for (const u of unknowns.filter(x => x.asked && !String(x.question_id).startsWith('Q-CAUSE:'))) {
    const fix = FIXES.find(f => f.closes.includes(u.question_id));
    investigate.push({ fix_id: fix?.id ?? null, title: u.ask, why: 'The team did not know the answer, and it decides what to fix.', ask: [{ question_id: u.question_id, ask: u.ask }], who: u.who, then: 'Answer through metrics { kind: "audit", answers }.', _weight: 1 });
  }

  // ── the order: one lead fix per area, then now / next / later (GET-1672) ──
  //
  // Each fix belongs to one area. Inside an area the fix that closes the most disruptive findings
  // leads, the smaller effort first on a tie. The lead fix of a red area starts now, of a yellow area
  // next; the rest of an area comes after its lead. No owner gets more than NOW_PER_OWNER fixes to start
  // now: one person cannot start five things on Monday. A fix never starts before what it depends on.
  const areaRow = new Map((audit?.scorecard ?? []).map(r => [r.area, r]));
  const areaIndex = (area) => { const i = AREA_ORDER.indexOf(area); return i < 0 ? AREA_ORDER.length : i; };
  // The area's colour from the scorecard; without one, the worst finding any of its fixes closes.
  const colourOf = (c) => {
    if (c.brainGap) return 'red';
    return areaRow.get(c.fix.area)?.rag ?? worstOf((byArea.get(c.fix.area) ?? [c]).flatMap(x => x.fs))?.rag ?? null;
  };
  const byArea = new Map();
  for (const c of ready) {
    if (!byArea.has(c.fix.area)) byArea.set(c.fix.area, []);
    byArea.get(c.fix.area).push(c);
  }
  for (const list of byArea.values()) {
    list.sort((x, y) => (y.weight - x.weight) || (EFFORT[x.fix.effort] - EFFORT[y.fix.effort]) || (y.confidence - x.confidence));
    list.forEach((c, i) => { c.lead = i === 0; c.leadOf = list[0]; c.areaRank = i; });
  }
  const areas = [...byArea.keys()].sort((x, y) => (COLOUR[colourOf(byArea.get(y)[0])] ?? -1) - (COLOUR[colourOf(byArea.get(x)[0])] ?? -1)
    || byArea.get(y)[0].weight - byArea.get(x)[0].weight || areaIndex(x) - areaIndex(y));
  const BUCKETS = ['now', 'next', 'later'];
  const nowByOwner = new Map();
  for (const area of areas) {
    for (const c of byArea.get(area)) {
      const colour = colourOf(c);
      const label = AREA_LABEL.get(area) ?? area;
      if (c.lead && colour === 'red') {
        if ((nowByOwner.get(c.fix.owner) ?? 0) >= NOW_PER_OWNER) {
          c.bucket = 'next'; c.reason = `Next: the lead fix for ${label}, which is red, but ${c.fix.owner} already has ${NOW_PER_OWNER} fixes to start now.`;
        } else {
          nowByOwner.set(c.fix.owner, (nowByOwner.get(c.fix.owner) ?? 0) + 1);
          c.bucket = 'now'; c.reason = `Now: the lead fix for ${label}, which is red.`;
        }
      } else if (c.lead) {
        c.bucket = 'next'; c.reason = `Next: the lead fix for ${label}, which is ${colour ?? 'not scored'}.`;
      } else if (colour === 'red' && c.areaRank === 1) {
        c.bucket = 'next'; c.reason = `Next: the second fix for ${label}, after "${c.leadOf.fix.title}".`;
      } else {
        c.bucket = 'later'; c.reason = `Later: ${label} has ${c.areaRank === 1 ? 'a fix' : 'fixes'} that come first.`;
      }
    }
  }
  // A fix never starts before what it depends on.
  const byId = new Map(ready.map(c => [c.fix.id, c]));
  for (let changed = true; changed;) {
    changed = false;
    for (const c of ready) {
      for (const dep of c.fix.depends_on ?? []) {
        const d = byId.get(dep);
        if (d && BUCKETS.indexOf(c.bucket) < BUCKETS.indexOf(d.bucket)) {
          if (c.bucket === 'now') nowByOwner.set(c.fix.owner, nowByOwner.get(c.fix.owner) - 1);
          c.bucket = d.bucket; c.reason = `${d.bucket[0].toUpperCase()}${d.bucket.slice(1)}: after "${d.fix.title}", which it depends on.`; changed = true;
        }
      }
    }
  }
  const areaPos = new Map(areas.map((a, i) => [a, i]));
  const ordered = [];
  const placed = new Set();
  const place = (c) => {
    if (placed.has(c.fix.id)) return;
    placed.add(c.fix.id);
    for (const dep of c.fix.depends_on ?? []) { const d = byId.get(dep); if (d && d.bucket === c.bucket) place(d); }
    ordered.push(c);
  };
  for (const bucket of BUCKETS) {
    ready.filter(c => c.bucket === bucket)
      .sort((x, y) => (areaPos.get(x.fix.area) - areaPos.get(y.fix.area)) || (x.areaRank - y.areaRank))
      .forEach(place);
  }
  const present = new Set(ready.map(c => c.fix.id));

  const fixes = ordered.map((c, i) => {
    const deps = (c.fix.depends_on ?? []).filter(d => present.has(d));
    const causes = [...new Set(c.fs.filter(f => f.cause === 'confirmed').map(f => String(f.cause_text ?? '').replace(/ /g, '_')))];
    const causeSteps = causes.map(k => c.fix.by_cause?.[k]).filter(Boolean);
    const checkLines = c.fs.map(f => checkDoneLine(results.get(f.rule_id))).filter(Boolean);
    const movedSince = since ? {
      improved: (since.improved ?? []).filter(r => c.fix.closes.includes(r.id)).map(r => r.id),
      slipped: (since.slipped ?? []).filter(r => c.fix.closes.includes(r.id)).map(r => r.id),
    } : null;
    return {
      rank: i + 1,
      status: c.bucket,
      id: c.fix.id,
      title: c.fix.title,
      area: c.fix.area,
      area_label: AREA_LABEL.get(c.fix.area) ?? c.fix.area,
      // The lead fix of its area: the one the readout shows in full.
      lead: c.lead,
      owner: { role: c.fix.owner, person: null },
      effort: { level: EFFORT[c.fix.effort], label: c.fix.effort },
      why_first: whyFirst(c.fix, c.fs, c),
      order_reason: c.reason,
      what_changes: [...causeSteps, ...c.fix.what],
      done_when: [c.fix.done_when, ...checkLines],
      closes: c.fs.map(f => ({ rule_id: f.rule_id, observation: f.observation, rag: f.rag, severity: f.severity, cause: f.cause, ...(f.consequence ? { consequence: f.consequence } : {}) })),
      cause_confidence: CONFIDENCE_WORD[c.confidence],
      ...(deps.length ? { depends_on: deps } : {}),
      ...(c.fix.do ? { do: c.fix.do } : {}),
      ...(movedSince && (movedSince.improved.length || movedSince.slipped.length) ? { since_last_reading: movedSince } : {}),
    };
  });

  // What the audit could not measure: the Context Graph is missing a source, or the data a field.
  const not_measured = (audit?.results ?? []).filter(r => r.status === 'not_assessed')
    .map(r => ({ rule_id: r.id, title: r.title, reason: r.reason }));

  investigate.sort((a, b) => b._weight - a._weight);
  return {
    summary: fixes.length || investigate.length
      ? `${fixes.length} fix${fixes.length === 1 ? '' : 'es'}: ${['now', 'next', 'later'].map(b => `${fixes.filter(f => f.status === b).length} ${b}`).join(', ')}${investigate.length ? `; ${investigate.length} thing${investigate.length === 1 ? '' : 's'} to find out first` : ''}.`
      : 'Nothing to fix from what the audit could measure.',
    fixes,
    investigate_first: investigate.map(({ _weight, ...x }) => x),
    not_measured,
  };
}

/** A roadmap as kept on the reading: the fix ids and what they close. Pure. */
export function roadmapForReading(roadmap) {
  return {
    fixes: (roadmap.fixes ?? []).map(f => ({ id: f.id, rank: f.rank, closes: f.closes.map(c => c.rule_id) })),
    investigate_first: (roadmap.investigate_first ?? []).map(x => x.fix_id ?? x.ask?.[0]?.question_id).filter(Boolean),
  };
}

/** What changed since the last kept roadmap: fixes no longer needed, new ones, still open. Pure. */
export function compareRoadmaps(current, previous) {
  if (!previous?.roadmap) return null;
  const before = new Set((previous.roadmap.fixes ?? []).map(f => f.id));
  const now = new Set((current.fixes ?? []).map(f => f.id));
  const title = (id) => FIX_BY_ID.get(id)?.title ?? id;
  return {
    previous_taken_on: previous.taken_on,
    closed: [...before].filter(id => !now.has(id)).map(id => ({ id, title: title(id) })),
    new: [...now].filter(id => !before.has(id)).map(id => ({ id, title: title(id) })),
    still_open: [...now].filter(id => before.has(id)).map(id => ({ id, title: title(id) })),
  };
}

// ── the one-page readout (GET-1672) ─────────────────────────────────────────
//
// The audit on one page, for the leadership team: where we stand (every area red, yellow or green),
// what to fix first (now / next / later, each with effort and owner), the lead fix in full, what is
// working, what we still need to know, and what moved since last time. Root keeps it as data; the
// user's own agent draws it in the format they ask for (reports live in the agent, Bennet 2026-12-01).

const RAG_ORDER = ['red', 'yellow', 'green'];

/** How the agent draws each format. Every number and line comes from the readout, never invented. */
export const READOUT_FORMATS = Object.freeze({
  // GET-1891: the report is handed over without asking, straight after the roadmap. The interactive
  // view is the default; the deck and the summary are offered after it.
  default: 'interactive',
  deck: [
    'Slide 1, Where we stand: the headline, the band counts and a strip of every area in its colour.',
    'Slide 2, Scorecard: every area with its colour and one line of evidence. Not-checked areas in grey, said so.',
    'Slide 3, Roadmap: three columns, now, next and later. Each fix with its owner and effort (one to three dots).',
    'Slide 4, Start here: fix_in_full, with what changes and how we will know it worked.',
    'Slide 5, What we need from you: open_questions with who should answer, and since_last_time.',
  ],
  interactive: 'One page with three tabs, drawn as an artifact or canvas in your host. Scorecard: a grid of area tiles, each filled red, yellow or green (grey when not checked) with its one line; a tile opens to its findings and its first fix. Roadmap: a timeline in three lanes, now, next and later, each fix a card with its owner and effort dots; filter by owner; a card opens to what changes and done-when. Readout: this page as text. Add a before and after diagram for each first fix where the visuals say so.',
  summary: 'A written summary under 400 words with five short sections: Where we stand, Fix first, Then, What we need to know, Since last time. Plain sentences, no tables.',
  // How to draw it (GET-1884): every picture is built from this readout, never from numbers of your own.
  visuals: [
    'Scorecard: one tile per area in its colour (red, yellow, green; grey for not checked), its label and its one line. Red first. Clicking a tile shows the findings behind it.',
    'Roadmap timeline: three lanes, now, next and later, left to right. Each fix a card with its title, owner and effort as one to three dots. An arrow where one fix depends on another.',
    'Before and after, for each first fix that changes a process: two rows of boxes. Before is how it works today, from the findings it closes (each finding is a fact about today; put its number on the box). After is its what_changes as steps, ending in done_when. Leave a box out rather than invent a step.',
    'Charts: only numbers the readout or metrics returned, each with its label and unit. A share of deals is a bar, a trend over readings is a line. No chart where one number says it.',
  ],
});

/** The readout of one audit and its roadmap. Pure. */
export function buildReadout(audit, roadmap) {
  const rows = (audit?.scorecard ?? []).map(a => ({
    area: a.area, label: a.label ?? AREA_LABEL.get(a.area) ?? a.area, rag: a.rag ?? null,
    line: a.rag ? (a.headline ?? null) : (a.not_checked ?? 'Could not be assessed from the data this run had.'),
    ...(a.from_interview ? { from_interview: true } : {}),
  })).sort((x, y) => {
    const ix = x.rag ? RAG_ORDER.indexOf(x.rag) : 3; const iy = y.rag ? RAG_ORDER.indexOf(y.rag) : 3;
    return ix - iy || areaRank(x.area) - areaRank(y.area);
  });
  const bands = { red: 0, yellow: 0, green: 0, not_checked: 0 };
  for (const r of rows) bands[r.rag ?? 'not_checked']++;
  const fixes = roadmap?.fixes ?? [];
  const brief = (f) => ({ title: f.title, area: f.area_label, owner: f.owner.role, effort: f.effort, why: f.why_first });
  const first = fixes.find(f => f.status === 'now') ?? fixes[0] ?? null;
  const scored = bands.red + bands.yellow + bands.green;
  const since = [];
  if (audit?.since_last_reading?.summary) since.push(`Since the last audit: ${audit.since_last_reading.summary}.`);
  const closed = roadmap?.since_last_roadmap?.closed ?? [];
  if (closed.length) since.push(`Fixes closed since the last roadmap: ${closed.map(c => c.title).join('; ')}.`);
  return {
    title: 'GTM audit: one-page readout',
    as_of: audit?.snapshot?.as_of ?? null,
    rubric_version: audit?.rubric_version ?? null,
    headline: `${bands.red} red, ${bands.yellow} yellow, ${bands.green} green across ${scored} areas${bands.not_checked ? ` (${bands.not_checked} not checked yet)` : ''}.${first ? ` Start with: ${first.title} (${first.owner.role}, ${first.effort.label} effort).` : ''}`,
    bands,
    areas: rows,
    roadmap: {
      now: fixes.filter(f => f.status === 'now').map(brief),
      next: fixes.filter(f => f.status === 'next').map(brief),
      later: fixes.filter(f => f.status === 'later').map(brief),
    },
    // One fix per area in full: the lead fix of each area, with what changes and done-when.
    fixes_in_full: fixes.filter(f => f.lead).map(f => ({ ...brief(f), status: f.status, what_changes: f.what_changes, done_when: f.done_when })),
    fix_in_full: first ? { ...brief(first), what_changes: first.what_changes, done_when: first.done_when } : null,
    working: (audit?.interview?.working ?? []).slice(0, 3).map(w => w.what),
    open_questions: (roadmap?.investigate_first ?? []).slice(0, 3).map(x => ({ ask: x.ask?.[0]?.ask ?? x.title, who: x.who })),
    since_last_time: since.length ? since.join(' ') : 'This is the first readout.',
    formats: READOUT_FORMATS,
  };
}

function areaRank(area) { const i = AREA_ORDER.indexOf(area); return i < 0 ? AREA_ORDER.length : i; }
