// The languages the app is written in (GET-1216): English and German, English by default.
//
// The choice is per person and lives on their profile (users.language), so it follows them across
// devices and a colleague in the same workspace keeps their own. Only the app's own words change:
// a workspace's data (object names, field labels, select options, record values) is never
// translated, and neither is AI-written text or email.
//
// Pure and dependency-free, so lib/format.ts and the node tests can read the current language.

export const APP_LANGUAGES = ["en", "de"] as const;
export type AppLanguage = (typeof APP_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: AppLanguage = "en";

/** What each language is called in the picker, in its own words. */
export const LANGUAGE_NAMES: Record<AppLanguage, string> = { en: "English", de: "Deutsch" };

/** The BCP 47 locale each language formats dates and numbers with. */
export const LANGUAGE_LOCALES: Record<AppLanguage, string> = { en: "en-US", de: "de-DE" };

/** A remembered copy of the last language, so a reload paints in it before /me answers. The
 *  profile stays the truth: once /me arrives its value wins. */
export const LANGUAGE_STORAGE_KEY = "ownable-language";

export function isAppLanguage(v: unknown): v is AppLanguage {
  return typeof v === "string" && (APP_LANGUAGES as readonly string[]).includes(v);
}

/** The language a profile asks for. Missing, null or unknown (or a database without the
 *  users.language column yet) reads as English. */
export function resolveLanguage(v: unknown): AppLanguage {
  return isAppLanguage(v) ? v : DEFAULT_LANGUAGE;
}

let current: AppLanguage = DEFAULT_LANGUAGE;

/** The language the app is showing now. */
export function getAppLanguage(): AppLanguage {
  return current;
}

/** Only i18n/index.ts calls this, as part of changing the language. */
export function setCurrentLanguage(lang: AppLanguage): void {
  current = lang;
}

/**
 * The locale for a `toLocaleString` / `Intl` call. In English it returns exactly what the call
 * used before (its own `en-US`, `en-GB`, or nothing for the browser's default), so English output
 * never changes; in German it returns `de-DE`.
 */
export function appLocale(english?: string): string | undefined {
  return current === "de" ? LANGUAGE_LOCALES.de : english;
}
