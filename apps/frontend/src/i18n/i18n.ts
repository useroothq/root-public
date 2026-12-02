// The i18n instance (GET-1216), without React, so plain modules can translate too.
//
// Library: i18next. Catalogs are TypeScript objects in ./locales/<lang>/, bundled (no fetch), so
// the instance is ready synchronously and a key typo is a type error (see ./keys.ts).
//
// German copy rules: short product German as a German SaaS writes it. Labels are neutral
// imperatives or nouns ("Speichern", "Einstellungen", "Neues Objekt"); where a sentence has to
// address the reader it says "du", never "Sie". No sub-descriptions the English lacks.
import i18next from "i18next";
import { en } from "./locales/en/index.ts";
import { de } from "./locales/de/index.ts";
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_LOCALES,
  LANGUAGE_STORAGE_KEY,
  resolveLanguage,
  setCurrentLanguage,
  type AppLanguage,
} from "./languages.ts";
import type { TFn } from "./keys.ts";

export const resources = {
  en: { translation: en },
  de: { translation: de },
} as const;

/** The language a reload starts in before /me answers: the remembered one, else English. */
export function bootLanguage(): AppLanguage {
  try {
    if (typeof localStorage !== "undefined") return resolveLanguage(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch { /* storage blocked: English */ }
  return DEFAULT_LANGUAGE;
}

export const i18n = i18next.createInstance();

const initial = bootLanguage();
setCurrentLanguage(initial);
void i18n.init({
  resources,
  lng: initial,
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: ["en", "de"],
  defaultNS: "translation",
  interpolation: { escapeValue: false }, // React escapes
  returnNull: false,
  initAsync: false,
});

/** Translate outside React (lib modules, toasts fired from plain functions). */
export const t: TFn = (key, options) => i18n.t(key, options as any) as string;

/** Switch the whole app. Formatting (lib/format.ts, appLocale) follows at once. */
export function applyLanguage(lang: AppLanguage): void {
  setCurrentLanguage(lang);
  if (i18n.language !== lang) void i18n.changeLanguage(lang);
  try {
    if (typeof document !== "undefined") document.documentElement.lang = LANGUAGE_LOCALES[lang].slice(0, 2);
    if (typeof localStorage !== "undefined") localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  } catch { /* storage blocked: the profile still has it */ }
}
