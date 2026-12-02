// Coloured tags and per-field currency (GET-1236). The pure half: which colour an option has, how a
// tag reads in light and dark, which currency a field is in and how an amount reads in the reader's
// language. No React here, so it is tested with node --test (tests/fieldTags.test.ts).
//
// Stored in the field's config, so existing fields read as before:
//   config.option_colors  { [option]: "red" | … }  an option without one gets a stable automatic colour
//   config.currency       "EUR"                     ISO 4217; none means USD, today's behaviour

import { appLocale } from "../i18n/languages.ts";

export const TAG_COLORS = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"] as const;
export type TagColor = (typeof TAG_COLORS)[number];
export const isTagColor = (c: unknown): c is TagColor => typeof c === "string" && (TAG_COLORS as readonly string[]).includes(c);

/** A tag's look per colour, readable on light and dark. Literal classes, so Tailwind keeps them. */
export const TAG_CLS: Record<TagColor, string> = {
  gray: "bg-zinc-500/15 text-zinc-700 dark:bg-zinc-400/15 dark:text-zinc-300",
  red: "bg-red-500/15 text-red-700 dark:bg-red-400/15 dark:text-red-300",
  orange: "bg-orange-500/15 text-orange-800 dark:bg-orange-400/15 dark:text-orange-300",
  yellow: "bg-yellow-400/25 text-yellow-800 dark:bg-yellow-300/15 dark:text-yellow-200",
  green: "bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
  teal: "bg-teal-500/15 text-teal-700 dark:bg-teal-400/15 dark:text-teal-300",
  blue: "bg-blue-500/15 text-blue-700 dark:bg-blue-400/15 dark:text-blue-300",
  purple: "bg-violet-500/15 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300",
  pink: "bg-pink-500/15 text-pink-700 dark:bg-pink-400/15 dark:text-pink-300",
};
/** The small dot that stands for a colour in a picker. */
export const SWATCH_CLS: Record<TagColor, string> = {
  gray: "bg-zinc-400", red: "bg-red-500", orange: "bg-orange-500", yellow: "bg-yellow-400", green: "bg-emerald-500",
  teal: "bg-teal-500", blue: "bg-blue-500", purple: "bg-violet-500", pink: "bg-pink-500",
};

/** The automatic colour of an option: from its text, so it never moves when options are reordered.
 *  Gray is left for "no value" and for what a person picks on purpose. */
export function autoColor(option: string): TagColor {
  let h = 0;
  for (const ch of String(option).trim().toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return TAG_COLORS[1 + (h % (TAG_COLORS.length - 1))];
}

type WithConfig = { config?: { option_colors?: Record<string, string> | null; currency?: string | null } | null };

/** An option's colour on this field: the one picked, else the automatic one. */
export function optionColor(field: WithConfig | null | undefined, option: string): TagColor {
  const picked = field?.config?.option_colors?.[option];
  return isTagColor(picked) ? picked : autoColor(option);
}

/** The colours to store: only real options and real colours; an option at its automatic colour is
 *  kept too, so what a person saw is what stays. */
export function cleanOptionColors(options: string[], colors: Record<string, unknown> | null | undefined): Record<string, TagColor> {
  const out: Record<string, TagColor> = {};
  for (const o of options) { const c = colors?.[o]; if (isTagColor(c)) out[o] = c; }
  return out;
}

// ---- Currency per field ----

export const DEFAULT_CURRENCY = "USD";
/** The short list offered first; any other ISO 4217 code can be typed. */
export const COMMON_CURRENCIES = ["USD", "EUR", "GBP", "CHF", "CAD", "AUD", "JPY", "SEK", "NOK", "DKK", "PLN", "INR", "BRL", "SGD"] as const;

/** A real ISO 4217 code, upper-cased, or null. */
export function normalizeCurrency(raw: unknown): string | null {
  const s = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(s)) return null;
  const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  const known = typeof supported === "function" ? supported("currency") : null;
  return !known || known.includes(s) ? s : null;
}

/** The currency a field's amounts are in. */
export function currencyOf(field: WithConfig | null | undefined): string {
  return normalizeCurrency(field?.config?.currency) ?? DEFAULT_CURRENCY;
}

const moneyFmt = new Map<string, Intl.NumberFormat>();
/** An amount in its currency, in the reader's language: "€13.38" in English, "13,38 €" in German.
 *  Whole amounts drop the cents ("$1,000"), as the tables always have. */
export function formatCurrency(n: number, currency: string = DEFAULT_CURRENCY, locale: string = appLocale("en-US") ?? "en-US"): string {
  const code = normalizeCurrency(currency) ?? DEFAULT_CURRENCY;
  const whole = Number.isInteger(n);
  const k = `${locale}|${code}|${whole}`;
  let f = moneyFmt.get(k);
  if (!f) {
    f = new Intl.NumberFormat(locale, { style: "currency", currency: code, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
    moneyFmt.set(k, f);
  }
  return f.format(n);
}

/** A currency's symbol in the reader's language, for a picker: "€", "CHF", "$". */
export function currencySymbol(code: string, locale: string = appLocale("en-US") ?? "en-US"): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency: code }).formatToParts(0).find((p) => p.type === "currency")?.value ?? code;
  } catch { return code; }
}
