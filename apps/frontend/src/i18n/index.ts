// The app's i18n entry (GET-1216). Components use `useT()`; plain modules import `t` from
// "@/i18n". Dates and numbers: lib/format.ts, and `appLocale()` for direct Intl calls.
import { initReactI18next, useTranslation } from "react-i18next";
import { i18n } from "./i18n.ts";
import type { TFn } from "./keys.ts";

i18n.use(initReactI18next);
// initReactI18next hooks in on init; the instance is already initialised, so register it directly.
initReactI18next.init(i18n);

export { i18n, t, applyLanguage, bootLanguage } from "./i18n.ts";
export {
  APP_LANGUAGES,
  DEFAULT_LANGUAGE,
  LANGUAGE_NAMES,
  appLocale,
  getAppLanguage,
  isAppLanguage,
  resolveLanguage,
  type AppLanguage,
} from "./languages.ts";

/** The translate function for a component. Re-renders it when the language changes. */
export function useT(): TFn {
  return useTranslation().t as unknown as TFn;
}

export type { TKey, TFn, TOptions } from "./keys.ts";
