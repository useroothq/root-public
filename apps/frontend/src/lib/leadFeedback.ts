// Thumbs on a Play's leads (GET-1524): the shapes, and what the line above the table says. Pure, so it
// is tested without React or the network; useLeadFeedback (hooks/) does the fetching.

export type Thumb = "up" | "down";
export type LeadVerdict = { verdict: Thumb; note: string | null };
export type LeadFeedback = {
  verdicts: Record<string, LeadVerdict>;
  kept: number;
  dropped: number;
  total: number;
  /** Judged leads the Brain needs before it suggests a rule. */
  floor: number;
  enough: boolean;
};

export const EMPTY: LeadFeedback = { verdicts: {}, kept: 0, dropped: 0, total: 0, floor: 10, enough: false };

/** What the line above the table says. Pure. */
export function feedbackLine(f: Pick<LeadFeedback, "kept" | "dropped" | "total" | "floor" | "enough">): string {
  if (!f.total) return "Thumbs up the leads worth reaching, thumbs down the rest. Your Brain learns who to look for from it.";
  const counts = `${f.kept} kept · ${f.dropped} dropped`;
  if (f.enough) return `${counts}. Your Brain is learning from these: new rules show up as suggestions in the Brain.`;
  const left = f.floor - f.total;
  return `${counts}. ${left} more and your Brain starts suggesting who to look for.`;
}
