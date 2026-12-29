export type MentionKind =
  | "prospect_signal"
  | "competitor"
  | "vendor_tool"
  | "partner_intro"
  | "customer_example"
  | "general_mention";

const LEGACY_MAP: Record<string, MentionKind> = {
  design_partner: "partner_intro",
  referral: "partner_intro",
  partner: "partner_intro",
  intro: "partner_intro",
  high_fit_account: "prospect_signal",
  prospect: "prospect_signal",
  lead: "prospect_signal",
  churn_risk: "customer_example",
  customer: "customer_example",
  case_study: "customer_example",
  vendor: "vendor_tool",
  tool: "vendor_tool",
  software: "vendor_tool",
  other: "general_mention",
};

export const MENTION_KIND_META: Record<MentionKind, { label: string; cls: string }> = {
  prospect_signal: {
    label: "Prospect signal",
    cls: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
  },
  competitor: {
    label: "Competitor",
    cls: "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/20",
  },
  vendor_tool: {
    label: "Vendor / Tool",
    cls: "bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/20",
  },
  partner_intro: {
    label: "Partner / Intro",
    cls: "bg-violet-500/10 text-violet-700 dark:text-violet-400 border-violet-500/20",
  },
  customer_example: {
    label: "Customer example",
    cls: "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20",
  },
  general_mention: {
    label: "Mention",
    cls: "bg-muted text-muted-foreground border-border/70",
  },
};

export function normalizeMentionKind(raw?: string | null): MentionKind {
  const k = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (k in MENTION_KIND_META) return k as MentionKind;
  if (k in LEGACY_MAP) return LEGACY_MAP[k];
  return "general_mention";
}

export function mentionKindMeta(raw?: string | null): { kind: MentionKind; label: string; cls: string } {
  const kind = normalizeMentionKind(raw);
  return { kind, ...MENTION_KIND_META[kind] };
}
