// What KIND of statement a Pulse point is (GET-1298): the topic says what it is about, the tag what
// sort of thing was said. Same keys as packages/core/src/memory/topics.mjs PULSE_TAGS.

export const PULSE_TAGS: { key: string; label: string; side: "them" | "us" }[] = [
  { key: "objection", label: "Objection", side: "them" },
  { key: "feature_ask", label: "Feature ask", side: "them" },
  { key: "bug", label: "Bug", side: "them" },
  { key: "friction", label: "Friction", side: "them" },
  { key: "pricing", label: "Pricing", side: "them" },
  { key: "praise", label: "Praise", side: "them" },
  { key: "comparison", label: "Comparison", side: "them" },
  { key: "buying_signal", label: "Buying signal", side: "them" },
  { key: "churn_risk", label: "Churn risk", side: "them" },
  { key: "referral", label: "Referral", side: "them" },
  { key: "pain", label: "Pain", side: "them" },
  { key: "goal", label: "Goal", side: "them" },
  { key: "must_have", label: "Must-have", side: "them" },
  { key: "current_setup", label: "Current setup", side: "them" },
  { key: "why_now", label: "Why now", side: "them" },
  { key: "decision", label: "Decision", side: "us" },
  { key: "promise", label: "Promise", side: "us" },
  { key: "open_question", label: "Open question", side: "us" },
  { key: "lesson", label: "Lesson", side: "us" },
  { key: "risk", label: "Risk", side: "us" },
  { key: "idea", label: "Idea", side: "us" },
  { key: "milestone", label: "Milestone", side: "us" },
  { key: "advice", label: "Advice", side: "us" },
];

const LABEL = new Map(PULSE_TAGS.map((t) => [t.key, t.label]));
export const tagLabel = (k: string) => LABEL.get(k) ?? k;

/**
 * A tag's colour (GET-1312): what it means at a glance. Red is a warning, green is good news, grey is
 * the product's own problems, and the rest each have their own family. Full class strings, so
 * Tailwind keeps them.
 */
type Tone = "red" | "green" | "grey" | "blue" | "amber" | "violet" | "teal";
const TONE_OF: Record<string, Tone> = {
  objection: "red", churn_risk: "red", risk: "red",
  buying_signal: "green", praise: "green", referral: "green", milestone: "green",
  bug: "grey", friction: "grey", current_setup: "grey",
  feature_ask: "blue", must_have: "blue", goal: "blue",
  pricing: "amber", pain: "amber", why_now: "amber", open_question: "amber",
  comparison: "violet", decision: "violet", promise: "violet",
  lesson: "teal", idea: "teal", advice: "teal",
};
const CHIP: Record<Tone, string> = {
  red: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300",
  green: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300",
  grey: "border-neutral-200 bg-neutral-100 text-neutral-600 dark:border-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300",
  blue: "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-300",
  amber: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300",
  violet: "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/60 dark:bg-violet-950/40 dark:text-violet-300",
  teal: "border-teal-200 bg-teal-50 text-teal-700 dark:border-teal-900/60 dark:bg-teal-950/40 dark:text-teal-300",
};
const DOT: Record<Tone, string> = {
  red: "bg-red-500", green: "bg-emerald-500", grey: "bg-neutral-400", blue: "bg-sky-500",
  amber: "bg-amber-500", violet: "bg-violet-500", teal: "bg-teal-500",
};
export const tagChipClass = (k: string) => CHIP[TONE_OF[k] ?? "grey"];
export const tagDotClass = (k: string) => DOT[TONE_OF[k] ?? "grey"];


/** A Feature ask, Bug or Friction can be sent to Linear (GET-1299). */
const PRODUCT_TAGS = new Set(["feature_ask", "bug", "friction"]);
export const canSendToLinear = (tags?: string[] | null) => !!tags?.some((t) => PRODUCT_TAGS.has(t));
