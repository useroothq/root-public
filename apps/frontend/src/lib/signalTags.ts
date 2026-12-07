// A signal's tag (GET-894): the tinted pill for an account signal's kind, and the line beside it.
// The server decides the tone of every kind once (packages/core/src/services/signalTone.mjs; the API
// sends `label`, `tone` and `text` with the latest signal). This file only paints a tone, so it holds
// the palette and nothing about meanings. Pure, so tests/signalTags.test.ts can pin it.

export type SignalTone = 'red' | 'green' | 'blue' | 'amber' | 'orange' | 'purple' | 'slate' | 'teal' | 'pink' | 'indigo';

/** Tinted, not loud: a 10% wash and a readable ink, lighter ink in dark mode. Literal strings so Tailwind keeps them. */
export const SIGNAL_TONE_CLASS: Record<SignalTone, string> = {
  red: 'bg-red-500/10 text-red-700 dark:bg-red-500/15 dark:text-red-300',
  green: 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  blue: 'bg-blue-500/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300',
  amber: 'bg-amber-500/10 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  orange: 'bg-orange-500/10 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300',
  purple: 'bg-violet-500/10 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300',
  slate: 'bg-slate-500/10 text-slate-700 dark:bg-slate-400/15 dark:text-slate-300',
  teal: 'bg-teal-500/10 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300',
  pink: 'bg-pink-500/10 text-pink-700 dark:bg-pink-500/15 dark:text-pink-300',
  indigo: 'bg-indigo-500/10 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300',
};

export type LatestSignal = {
  kind: string;
  title?: string | null;
  at?: string | null;
  label?: string | null;
  tone?: string | null;
  text?: string | null;
  content?: string | null;
  quote?: string | null;
};

const sentence = (kind: string) => {
  const w = kind.replace(/^custom_/, '').replace(/[_.]+/g, ' ').trim() || 'signal';
  return w[0].toUpperCase() + w.slice(1);
};

/** Fallback tone map for signal kinds / legacy inbox prefixes when the server didn't attach a tone. */
const KIND_TONE_FALLBACK: Record<string, SignalTone> = {
  churn_risk: 'red', expansion_declined: 'red', stakeholder_left: 'red', next_step_missed: 'red',
  usage_dropped: 'red', account_inactive: 'red',
  buying_signal: 'green', expansion_signal: 'green', objection_resolved: 'green', feature_adopted: 'green',
  product_qualified: 'green', seats_growing: 'green', account_activated: 'green', market_mention: 'green',
  stakeholder_identified: 'blue', stakeholder_joined: 'blue',
  competitor_mentioned: 'amber', competitor_evaluating: 'amber',
  objection_raised: 'orange', next_step_slipped: 'orange', seat_dropped: 'orange',
  budget_discussed: 'purple',
  reply: 'amber', followup: 'blue', stalled: 'orange',
};

const PREFIX_KIND: [RegExp, { kind: string; label: string; tone: SignalTone }][] = [
  [/^churn risk:\s*/i, { kind: 'churn_risk', label: 'Churn risk', tone: 'red' }],
  [/^buying signal:\s*/i, { kind: 'buying_signal', label: 'Buying signal', tone: 'green' }],
  [/^expansion(?: signal)?:\s*/i, { kind: 'expansion_signal', label: 'Expansion signal', tone: 'green' }],
  [/^objection raised:\s*/i, { kind: 'objection_raised', label: 'Objection raised', tone: 'orange' }],
  [/^competitor mentioned:\s*/i, { kind: 'competitor_mentioned', label: 'Competitor mentioned', tone: 'amber' }],
  [/^evaluating a competitor:\s*/i, { kind: 'competitor_evaluating', label: 'Competitor evaluating', tone: 'amber' }],
  [/^budget discussed:\s*/i, { kind: 'budget_discussed', label: 'Budget discussed', tone: 'purple' }],
  [/^stakeholder (?:left|departed):\s*/i, { kind: 'stakeholder_left', label: 'Stakeholder left', tone: 'red' }],
  [/^stakeholder (?:identified|joined):\s*/i, { kind: 'stakeholder_identified', label: 'Stakeholder identified', tone: 'blue' }],
];

/** What the cell shows: the pill's label and class, the line, and the full text for the tooltip. */
export function signalTag(s: LatestSignal) {
  const label = s.label?.trim() || sentence(String(s.kind ?? ''));
  const tone = (s.tone && s.tone in SIGNAL_TONE_CLASS ? s.tone : KIND_TONE_FALLBACK[s.kind] ?? 'slate') as SignalTone;
  const text = s.text?.trim() || s.content?.trim() || (s.label ? '' : s.title?.trim() ?? '') || null;
  return { label, tone, className: SIGNAL_TONE_CLASS[tone], text, tooltip: text ? `${label} · ${text}` : label };
}

/**
 * Turn an Inbox item (reply, followup, signal, stalled) into a LatestSignal so the Inbox table
 * and Signal detail page render the exact same colored pills and hover cards as Companies & People.
 */
export function inboxRowSignal(r: {
  kind: string;
  label?: string | null;
  signal: string;
  since?: string | null;
  signal_kind?: string | null;
  signal_label?: string | null;
  signal_tone?: string | null;
  signal_text?: string | null;
  signal_quote?: string | null;
}): LatestSignal {
  if (r.signal_kind) {
    return {
      kind: r.signal_kind,
      label: r.signal_label ?? null,
      tone: r.signal_tone ?? KIND_TONE_FALLBACK[r.signal_kind] ?? null,
      text: r.signal_text ?? r.signal,
      quote: r.signal_quote ?? null,
      at: r.since ?? null,
    };
  }
  const raw = (r.signal ?? '').trim();
  for (const [re, meta] of PREFIX_KIND) {
    if (re.test(raw)) {
      const rest = raw.replace(re, '').trim();
      return { kind: meta.kind, label: meta.label, tone: meta.tone, text: rest || raw, quote: r.signal_quote ?? null, at: r.since ?? null };
    }
  }
  const fallbackLabel = r.label?.trim() || sentence(r.kind);
  const fallbackTone = KIND_TONE_FALLBACK[r.kind] ?? 'slate';
  return { kind: r.kind, label: fallbackLabel, tone: fallbackTone, text: raw, quote: r.signal_quote ?? null, at: r.since ?? null };
}
