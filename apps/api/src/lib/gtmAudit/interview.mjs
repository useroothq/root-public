// The audit's interview round and its findings register (GET-1671). Pure.
//
// Some problems never show in a CRM: nobody wrote the stage exit criteria down, the forecast lives in a
// spreadsheet, nobody runs a weekly review. The only way to find them is to ask the right person the
// right question AFTER reading the data. Five Dots found 24% of these client-only problems with a model
// alone and 100% with this step; this is ours.
//
// How it runs:
//   - The checks run first (rules.mjs). The questions come from their results: what the data could not
//     answer, an outlier to confirm, a pipeline that looks parked, the cause behind a red check.
//   - At most three rounds, asked by the user's own agent. Round 1 settles what would change the numbers
//     (an outlier, a pipeline kept apart on purpose) and asks the standing questions; round 2 asks the
//     causes of what is still red; round 3 picks up what is left.
//   - Every answer is a choice the agent maps the person's words to, plus their words and who said it.
//     The register is computed from the choices, never from the words, so the same answers give the
//     same register.
//
// The rules (Five Dots' published method, which is right):
//   - A sample explains why; it never estimates how common. Rates come from the checks only.
//   - "I don't know" is an open question with who should answer it, never a finding.
//   - Never invent a value to fill a gap.
//   - The three traps are never flagged: a real large deal, an intentional exception queue, a pipeline
//     excluded on purpose. Each is a question first; confirmed, it leaves the register.

import { auditSnapshot } from './index.mjs';
import { isOpen, isWon } from './rules.mjs';
import { monthsBefore } from '@useroothq/core';

export const MAX_ROUNDS = 3;
const PER_ROUND = 8;
const DAY = 86_400_000;
const OUTLIER_X = 6;          // a deal this many times the median amount is asked about
const MIN_AMOUNTS = 8;        // fewer deals with an amount than this: no median worth comparing to
const MAX_OUTLIERS = 3;
const PARKED_MIN_OPEN = 5;    // a pipeline needs this many open deals before it can look parked
const PARKED_MIN_RATE = 0.5;
const ANSWER_WINDOW_DAYS = 90; // older answers are history; the next audit asks again
const UNKNOWN = 'unknown';
const HOW_WE_SELL = 'brain/HOW-WE-SELL.md';

const median = (xs) => {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

// ── the standing questions: what a CRM can never show ───────────────────────
//
// gap: the choices that are a finding. brain: where a defining answer is proposed (the admin decides).
export const STANDING = [
  {
    id: 'Q-EXIT', area: 'process', severity: 'medium', who: 'the head of sales',
    ask: 'Are the exit criteria for each pipeline stage written down? If so, where, and what are they?',
    choices: ['written', 'not_written', UNKNOWN],
    gap: { not_written: 'Stage exit criteria are not written down, so each rep decides when a deal moves.' },
    working: { written: 'Stage exit criteria are written down.' },
    brain: { written: { path: HOW_WE_SELL, title: 'Stage exit criteria' } },
  },
  {
    id: 'Q-FORECAST', area: 'reporting', severity: 'high', who: 'whoever builds the forecast',
    ask: 'Where is the forecast built: in the CRM, in a spreadsheet, or nowhere yet?',
    choices: ['crm', 'spreadsheet', 'none', UNKNOWN],
    gap: {
      spreadsheet: 'The forecast is built in a spreadsheet, outside the CRM, so it cannot be checked against the deals.',
      none: 'There is no forecast.',
    },
    working: { crm: 'The forecast is built from the CRM.' },
  },
  {
    id: 'Q-REVIEW', area: 'process', severity: 'medium', who: 'the head of sales',
    ask: 'Is there a weekly pipeline review? Who runs it?',
    choices: ['weekly', 'less_often', 'none', UNKNOWN],
    gap: { less_often: 'The pipeline is reviewed less than weekly.', none: 'There is no regular pipeline review.' },
    working: { weekly: 'There is a weekly pipeline review.' },
    brain: { weekly: { path: HOW_WE_SELL, title: 'Pipeline review' } },
  },
  {
    // PIPE-11 (GET-1688, GET-1747): with where the forecast is built and the weekly review, the third question
    // only people can answer about the forecast.
    id: 'Q-CATEGORIES', area: 'reporting', severity: 'medium', who: 'whoever builds the forecast',
    ask: 'Are the forecast categories (Commit, Best case, Pipeline) defined in writing, the same for every rep? What does each mean?',
    choices: ['defined', 'not_defined', 'no_categories', UNKNOWN],
    gap: {
      not_defined: 'Forecast categories are not defined, so each rep decides what Commit means.',
      no_categories: 'Deals are not put into forecast categories, so there is no commit to hold anyone to.',
    },
    working: { defined: 'Forecast categories are defined the same for everyone.' },
    brain: { defined: { path: HOW_WE_SELL, title: 'Forecast categories' } },
  },
  {
    id: 'Q-HANDOFF', area: 'renewals', severity: 'medium', who: 'the revenue leader',
    ask: 'Who owns each handoff: marketing to sales, sales to onboarding, customer success to renewal?',
    choices: ['all_owned', 'some_owned', 'none_owned', UNKNOWN],
    gap: { some_owned: 'Some handoffs have no owner.', none_owned: 'No handoff has a named owner.' },
    working: { all_owned: 'Every handoff has an owner.' },
    brain: { all_owned: { path: HOW_WE_SELL, title: 'Handoffs' }, some_owned: { path: HOW_WE_SELL, title: 'Handoffs' } },
  },
  {
    id: 'Q-ICP', area: 'icp', severity: 'medium', who: 'the founder or head of sales',
    ask: 'Is there a written ICP with a bad-fit tier: the companies you will not sell to?',
    choices: ['with_bad_fit', 'no_bad_fit', 'none', UNKNOWN],
    gap: { no_bad_fit: 'The ICP has no bad-fit tier, so nothing tells a rep which deals to walk away from.', none: 'There is no written ICP.' },
    working: { with_bad_fit: 'The ICP is written down with a bad-fit tier.' },
    // When ICP-01 already found no written ICP, asking again adds nothing.
    skip: (results) => results.some(r => r.id === 'ICP-01' && r.status === 'ok' && r.rag === 'red'),
  },
  {
    id: 'Q-AI', area: 'ai', severity: 'low', who: 'the revenue leader',
    ask: 'Who owns AI in revenue? What runs in production, what is only licensed, and which data would it use?',
    choices: ['owned_in_production', 'licensed_only', 'no_owner', UNKNOWN],
    gap: { licensed_only: 'AI tools are licensed but nothing runs in production.', no_owner: 'Nobody owns AI in revenue.' },
    working: { owned_in_production: 'AI in revenue has an owner and runs in production.' },
  },
];

// The causes worth offering for a red check. 'other' takes the person's words. Every rule a cause question
// can be asked about has real choices here (GET-1778), never only 'other' and 'unknown'.
export const CAUSES = {
  'ICP-01': ['never_written_down', 'written_outside_root', 'other', UNKNOWN],
  'ICP-03': ['icp_is_wrong', 'icp_scores_wrong', 'icp_changed', 'other', UNKNOWN],
  'ICP-05': ['companies_added_after_scoring', 'companies_created_by_an_integration', 'other', UNKNOWN],
  'ACT-01': ['work_happens_outside_tracked_channels', 'email_and_calls_not_connected', 'deals_are_dead_not_closed', 'other', UNKNOWN],
  'DQ-04': ['companies_created_from_contacts', 'imports_without_required_fields', 'fields_not_required', 'other', UNKNOWN],
  'DQ-05': ['no_account_ownership_rule', 'owner_left_the_company', 'companies_created_by_an_integration', 'other', UNKNOWN],
  'PIPE-01': ['deals_are_dead_not_closed', 'work_happens_outside_tracked_channels', 'too_many_deals_per_rep', 'other', UNKNOWN],
  'PIPE-02': ['dates_never_updated', 'deals_are_dead_not_closed', 'date_is_a_placeholder', 'other', UNKNOWN],
  'PIPE-03': ['fields_not_required', 'deals_created_too_early', 'other', UNKNOWN],
  'PIPE-04': ['field_not_required', 'lost_deals_closed_in_bulk', 'reps_skip_it', 'other', UNKNOWN],
  'PIPE-05': ['one_pipeline_for_everything', 'reps_pick_the_wrong_pipeline', 'other', UNKNOWN],
  'PIPE-06': ['no_exit_criteria', 'deals_are_dead_not_closed', 'stage_is_a_waiting_room', 'other', UNKNOWN],
  'PIPE-08': ['close_date_is_a_guess', 'deals_pushed_instead_of_closed_lost', 'buyer_keeps_delaying', 'other', UNKNOWN],
  'PIPE-09': ['close_date_not_updated_after_the_call', 'rep_sets_the_date_not_the_buyer', 'quarter_end_pressure', 'other', UNKNOWN],
  'PROC-04': ['deals_logged_at_signature', 'crm_adopted_recently', 'other', UNKNOWN],
  'DQ-01': ['owner_left_the_company', 'deals_created_by_an_integration', 'other', UNKNOWN],
  'DQ-02': ['deals_created_by_an_integration', 'reps_skip_it', 'other', UNKNOWN],
  'DQ-03': ['imports_without_dedupe', 'subsidiaries_on_one_domain', 'other', UNKNOWN],
  'ICP-02': ['icp_changed', 'opportunistic_deals', 'icp_scores_wrong', 'other', UNKNOWN],
  'ICP-06': ['icp_changed', 'no_qualification_step', 'icp_scores_wrong', 'other', UNKNOWN],
  'ICP-04': ['icp_written_for_winning_not_keeping', 'onboarding_not_fit_for_the_segment', 'renewals_not_tracked_in_the_crm', 'other', UNKNOWN],
  'ICP-07': ['icp_changed', 'opportunistic_deals', 'new_segment_being_tested', 'other', UNKNOWN],
};
const DEFAULT_CAUSES = ['other', UNKNOWN];
// Causes that say the check counted something it should not have: the finding is explained, not open.
const EXPLAINS = new Set(['subsidiaries_on_one_domain', 'crm_adopted_recently']);

// What the data already suggests about a cause, before anyone is asked. Shown as suspected.
const SUSPECTED = {
  'PIPE-07': () => 'The quiet deals sit with one owner, so it is how one book is worked, not the process.',
  'PROC-04': () => 'Won deals created within a day of closing were most likely logged at signature.',
  'PIPE-05': () => 'Renewals and upsells are in the new-business pipeline because there is no pipeline for them.',
};

// ── the data-driven questions ───────────────────────────────────────────────

/** Deals whose amount is far above the median: real, or a typo? Open deals and recent wins. */
export function outlierQuestions(snapshot, { now = Date.now() } = {}) {
  const deals = (snapshot.deals ?? []).filter(d => !d.archived && Number(d.amount) > 0);
  const m = median(deals.map(d => Number(d.amount)));
  if (deals.length < MIN_AMOUNTS || !m) return [];
  const recent = (d) => isOpen(d) || (isWon(d) && Number.isFinite(Date.parse(d.close_date ?? '')) && Date.parse(d.close_date) >= monthsBefore(now, 18));
  return deals.filter(d => recent(d) && Number(d.amount) >= OUTLIER_X * m)
    .sort((a, b) => Number(b.amount) - Number(a.amount)).slice(0, MAX_OUTLIERS)
    .map(d => {
      const x = Math.round(Number(d.amount) / m);
      return {
        id: `Q-OUTLIER:${d.id}`, kind: 'outlier', area: 'data_hygiene', who: 'the deal owner',
        ask: `${d.name ?? 'This deal'} is ${x}× your median deal (${Number(d.amount).toLocaleString('en-US')} against ${m.toLocaleString('en-US')}). Is the amount real, or a data error?`,
        choices: ['real', 'data_error', UNKNOWN],
        record: { id: d.id, name: d.name ?? null, amount: Number(d.amount) },
      };
    });
}

/**
 * A pipeline where most open deals are quiet or past their close date, far more than the rest: worked,
 * or kept apart on purpose (a parked pipeline, an exception queue)? Only with more than one pipeline.
 */
export function pipelineQuestions(snapshot, { now = Date.now() } = {}) {
  const deals = (snapshot.deals ?? []).filter(d => !d.archived);
  const ids = [...new Set(deals.filter(isOpen).map(d => d.pipeline_id).filter(Boolean))];
  if (ids.length < 2) return [];
  const out = [];
  for (const pid of ids) {
    const inside = auditSnapshot({ ...snapshot, deals: deals.filter(d => d.pipeline_id === pid) }, { now, area: 'pipeline' }).results;
    const rest = auditSnapshot({ ...snapshot, deals: deals.filter(d => d.pipeline_id !== pid) }, { now, area: 'pipeline' }).results;
    const open = deals.filter(d => isOpen(d) && d.pipeline_id === pid).length;
    if (open < PARKED_MIN_OPEN) continue;
    for (const id of ['PIPE-01', 'PIPE-02']) {
      const a = inside.find(r => r.id === id); const b = rest.find(r => r.id === id);
      if (a?.status !== 'ok' || a.rate == null || a.rate < PARKED_MIN_RATE) continue;
      if (b?.status === 'ok' && b.rate != null && a.rate < 2 * b.rate) continue;
      const what = id === 'PIPE-01' ? 'have gone quiet' : 'are past their close date';
      out.push({
        id: `Q-PIPELINE:${pid}`, kind: 'pipeline', area: 'pipeline', who: 'the head of sales',
        ask: `In pipeline ${pid}, ${a.affected} of ${a.eligible} open deals ${what}${b?.rate != null ? `, against ${Math.round(b.rate * 100)}% in the other pipelines` : ''}. Is it a pipeline the team works, or one kept apart on purpose (parked deals, an exception queue)?`,
        choices: ['worked', 'kept_apart', UNKNOWN],
        record: { pipeline_id: pid, check: id, affected: a.affected, eligible: a.eligible },
      });
      break;
    }
  }
  return out;
}

/** The cause behind each red check that is still open, worst first. */
function causeQuestions(results) {
  const SEV = { high: 3, medium: 2, low: 1 };
  return results.filter(r => r.status === 'ok' && r.rag === 'red' && r.finding && !SUSPECTED[r.id])
    .sort((a, b) => SEV[b.severity] - SEV[a.severity] || (b.rate ?? 0) - (a.rate ?? 0))
    .map(r => ({
      id: `Q-CAUSE:${r.id}`, kind: 'cause', area: r.area, rule_id: r.id, who: 'the head of sales',
      ask: `${r.finding[0].toUpperCase()}${r.finding.slice(1)}. What is the cause?`,
      choices: CAUSES[r.id] ?? DEFAULT_CAUSES,
      record: { rule_id: r.id, samples: (r.samples ?? []).slice(0, 3) },
    }));
}

// ── answers ─────────────────────────────────────────────────────────────────

/**
 * The answers that count: the latest per question within the window, with a valid shape. An answer is
 * { question_id, choice, text?, by, at, round }.
 */
export function currentAnswers(answers = [], { now = Date.now() } = {}) {
  const by = new Map();
  for (const a of answers ?? []) {
    if (!a?.question_id || !a?.choice) continue;
    const at = Date.parse(a.at ?? '');
    if (Number.isFinite(at) && now - at > ANSWER_WINDOW_DAYS * DAY) continue;
    const prev = by.get(a.question_id);
    if (!prev || (Date.parse(a.at ?? '') || 0) >= (Date.parse(prev.at ?? '') || 0)) by.set(a.question_id, a);
  }
  return by;
}

/** Check one incoming answer against the question it names. Returns the error, or null. Pure. */
export function answerError(answer, question) {
  if (!question) return 'unknown_question';
  if (!question.choices.includes(answer?.choice)) return 'unknown_choice';
  if (answer.choice === 'other' && !String(answer.text ?? '').trim()) return 'other_needs_text';
  return null;
}

// ── the round and the register ──────────────────────────────────────────────

/**
 * Run the audit with the interview. Returns { audit, interview } where audit is the register over the
 * snapshot as the answers leave it (pipelines kept apart are out of it) and interview holds the next
 * questions, the findings register, what is working, the unknowns and the Brain proposals.
 */
export function interviewAudit(snapshot, answers = [], { now = Date.now() } = {}) {
  const got = currentAnswers(answers, { now });
  const choice = (id) => got.get(id)?.choice ?? null;

  // Round 1's trap questions come from the raw snapshot, so they can be asked before anything moves.
  const traps = [...outlierQuestions(snapshot, { now }), ...pipelineQuestions(snapshot, { now })];

  // A pipeline confirmed kept apart leaves the register; its deals are not this team's pipeline.
  const excluded = traps.filter(q => q.kind === 'pipeline' && choice(q.id) === 'kept_apart')
    .map(q => ({ pipeline_id: q.record.pipeline_id, by: got.get(q.id).by ?? null, said: got.get(q.id).text ?? null }));
  const out = new Set(excluded.map(e => e.pipeline_id));
  const working = out.size ? { ...snapshot, deals: (snapshot.deals ?? []).filter(d => !out.has(d.pipeline_id)) } : snapshot;
  const audit = auditSnapshot(working, { now });
  if (out.size) audit.snapshot.caveats = [...(audit.snapshot.caveats ?? []), `Left out on purpose, as the team said: pipeline ${[...out].join(', ')}.`];

  const standing = STANDING.filter(q => !q.skip?.(audit.results)).map(q => ({ ...q, kind: 'standing' }));
  audit.not_yet_checked = notYetChecked(audit.not_yet_checked, got);
  const causes = causeQuestions(audit.results);
  const all = [...traps, ...standing, ...causes];
  const byId = new Map(all.map(q => [q.id, q]));

  // Rounds: how many distinct rounds have answers. The next round asks what is still open: round 1 the
  // traps and the standing questions, then the causes (they depend on what the traps took out).
  const roundsDone = new Set([...got.values()].map(a => Number(a.round) || 1)).size;
  const pending = (qs) => qs.filter(q => !got.has(q.id));
  let next = [];
  if (roundsDone < MAX_ROUNDS) {
    const first = pending([...traps, ...standing]);
    next = (roundsDone === 0 || !causes.length ? [...first, ...pending(causes)] : [...pending(causes), ...first]).slice(0, PER_ROUND);
  }

  const answerOf = (id) => {
    const a = got.get(id);
    return a ? { question_id: id, choice: a.choice, ...(a.text ? { said: a.text } : {}), by: a.by ?? null, at: a.at ?? null } : null;
  };

  // ── the findings register: one row per finding ──
  const findings = [];
  for (const r of audit.results) {
    if (r.status !== 'ok' || !r.rag || r.rag === 'green' || !r.finding) continue;
    const qid = `Q-CAUSE:${r.id}`;
    const a = got.get(qid);
    const knownCause = a && a.choice !== UNKNOWN;
    const explained = knownCause && EXPLAINS.has(a.choice);
    findings.push({
      area: r.area, rule_id: r.id, severity: r.severity, title: r.title,
      observation: r.finding, count: r.affected, eligible: r.eligible, rate: r.rate, rag: r.rag,
      cause: knownCause ? 'confirmed' : SUSPECTED[r.id] ? 'suspected' : 'unresolved',
      cause_text: knownCause ? (a.choice === 'other' ? a.text : a.choice.replace(/_/g, ' ')) : SUSPECTED[r.id]?.(r) ?? null,
      evidence: { records: (r.samples ?? []).map(s => s.id), answers: [answerOf(qid)].filter(Boolean) },
      // Only with evidence: a value the check computed, never an estimate.
      consequence: consequenceOf(r),
      status: explained ? 'explained' : 'open',
    });
  }
  for (const q of standing) {
    const c = choice(q.id);
    if (!c || !q.gap?.[c]) continue;
    findings.push({
      area: q.area, rule_id: q.id, severity: q.severity, title: q.ask,
      observation: q.gap[c], count: null, eligible: null, rate: null, rag: q.severity === 'high' ? 'red' : 'yellow',
      cause: 'confirmed', cause_text: got.get(q.id).text ?? null,
      evidence: { records: [], answers: [answerOf(q.id)] }, consequence: null, status: 'open',
    });
  }
  for (const q of traps.filter(t => t.kind === 'outlier' && choice(t.id) === 'data_error')) {
    findings.push({
      area: 'data_hygiene', rule_id: 'Q-OUTLIER', severity: 'medium', title: 'A deal amount entered wrong',
      observation: `${q.record.name ?? 'A deal'} carries ${q.record.amount.toLocaleString('en-US')}, which the team says is a data error.`,
      count: 1, eligible: null, rate: null, rag: 'yellow', cause: 'confirmed', cause_text: got.get(q.id).text ?? 'data error',
      evidence: { records: [q.record.id], answers: [answerOf(q.id)] }, consequence: null, status: 'open',
    });
  }

  // ── what is working: the audit is credible because it does not only complain ──
  const workingList = [
    ...audit.results.filter(r => r.status === 'ok' && r.rag === 'green')
      .map(r => ({ area: r.area, rule_id: r.id, what: r.title, measured: r.rate != null ? `${r.affected} of ${r.eligible}` : r.finding ?? null })),
    ...standing.filter(q => q.working?.[choice(q.id)]).map(q => ({ area: q.area, rule_id: q.id, what: q.working[choice(q.id)], measured: null, by: got.get(q.id).by ?? null })),
    ...traps.filter(t => t.kind === 'outlier' && choice(t.id) === 'real')
      .map(t => ({ area: 'pipeline', rule_id: 'Q-OUTLIER', what: `${t.record.name ?? 'A large deal'} at ${t.record.amount.toLocaleString('en-US')} is real, as the team confirmed.`, measured: null })),
  ];

  // ── the scorecard: what people said colours the areas the data cannot (GET-1672) ──
  // A gap they confirmed can only make an area worse; what they say works colours an area no check
  // covers green. Marked from_interview, so a reader knows the colour came from an answer.
  const RAGR = { green: 0, yellow: 1, red: 2 };
  const rowFor = (area) => (audit.scorecard ?? []).find(a => a.area === area);
  for (const f of findings.filter(x => x.rule_id.startsWith('Q-'))) {
    const row = rowFor(f.area);
    if (!row) continue;
    if (row.rag == null || RAGR[f.rag] > RAGR[row.rag]) { row.rag = f.rag; row.headline = f.observation; }
    row.from_interview = true;
    delete row.not_checked;
  }
  for (const w of workingList.filter(x => x.rule_id.startsWith('Q-') && x.rule_id !== 'Q-OUTLIER')) {
    const row = rowFor(w.area);
    if (!row || row.rag != null) continue;
    row.rag = 'green'; row.headline = w.what; row.from_interview = true;
    delete row.not_checked;
  }

  // ── unknowns: open questions, each with who should answer ──
  const unknowns = all.filter(q => choice(q.id) === UNKNOWN || (!got.has(q.id) && !next.some(n => n.id === q.id)))
    .map(q => ({ question_id: q.id, ask: q.ask, who: q.who, ...(choice(q.id) === UNKNOWN ? { asked: true } : { asked: false }) }));

  // ── the Brain: an answer that defines something is proposed; the admin decides ──
  const brain_proposals = [];
  for (const q of standing) {
    const a = got.get(q.id);
    const target = a && q.brain?.[a.choice];
    const said = String(a?.text ?? '').trim();
    if (!target || said.length < 20) continue;
    brain_proposals.push({
      // A section of its own, so the rest of the file stays as it is (brain applyChange).
      path: target.path, block: target.title, body: `## ${target.title}\n\n${said}`, question_id: q.id,
      reason: `Said in the GTM audit${a.by ? ` by ${a.by}` : ''}: ${q.ask}`,
      evidence: { quotes: [{ text: said.slice(0, 280), label: a.by ?? 'GTM audit', at: a.at ?? null }] },
    });
  }

  return {
    audit,
    interview: {
      rounds: { done: roundsDone, max: MAX_ROUNDS, finished: roundsDone >= MAX_ROUNDS || next.length === 0 },
      next_round: next.length ? roundsDone + 1 : null,
      questions: next.map(({ skip, gap, working: _w, brain, severity, ...q }) => q),
      excluded,
      findings,
      working: workingList,
      unknowns,
      brain_proposals,
    },
    questionFor: (id) => byId.get(id) ?? null,
  };
}

// What only people can say, in the order auditSnapshot lists it, and the question that answers each part.
const PEOPLE_ITEMS = [['Q-EXIT', 'written exit criteria'], ['Q-FORECAST', 'where the forecast is built'], ['Q-REVIEW', 'a weekly pipeline review'], ['Q-CATEGORIES', 'defined forecast categories']];

// The questions a one-area run lists beside its checks (GET-1747): the pipeline area is what the forecast and
// pipeline review skills open with, and PIPE-11 is these three.
const AREA_QUESTIONS = { pipeline: ['Q-FORECAST', 'Q-REVIEW', 'Q-CATEGORIES'] };

/** The standing questions for one area, each with the answer already given (or null). Pure. */
export function areaQuestions(area, answers = [], { now = Date.now() } = {}) {
  const ids = AREA_QUESTIONS[area];
  if (!ids) return null;
  const got = currentAnswers(answers, { now });
  return ids.map(id => STANDING.find(q => q.id === id)).filter(Boolean)
    .map(q => ({ id: q.id, ask: q.ask, who: q.who, choices: q.choices, answered: got.get(q.id)?.choice ?? null }));
}
export const PEOPLE_PREFIX = 'what only people can say: ';

/**
 * not_yet_checked once the interview has answered some of it (GET-1778): an answered part leaves the list,
 * and the line goes when nothing is left. "I don't know" is still open (it is in unknowns), so it stays. Pure.
 */
export function notYetChecked(list = [], got = new Map()) {
  const open = PEOPLE_ITEMS.filter(([id]) => !got.has(id) || got.get(id)?.choice === UNKNOWN).map(([, what]) => what);
  return list.flatMap(x => (!String(x).startsWith(PEOPLE_PREFIX) ? [x] : open.length ? [`${PEOPLE_PREFIX}${open.join(', ')}`] : []));
}

/** The business consequence, only where the check measured one: the share of open value affected. */
function consequenceOf(r) {
  const share = r.extra?.affected_value_share ?? r.extra?.value_share;
  if (Number.isFinite(share) && share > 0) return { share_of_value: share, basis: 'the affected deals\' amounts over the eligible deals\' amounts' };
  return null;
}
