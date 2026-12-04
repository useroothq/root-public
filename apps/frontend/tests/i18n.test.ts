// The Language setting (GET-1216): English and German, English by default, per person.
//
// Run: node --test apps/frontend/tests/i18n.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { en } from "../src/i18n/locales/en/index.ts";
import { de } from "../src/i18n/locales/de/index.ts";
import {
  APP_LANGUAGES, DEFAULT_LANGUAGE, LANGUAGE_STORAGE_KEY, appLocale, getAppLanguage, resolveLanguage,
} from "../src/i18n/languages.ts";
import { applyLanguage, bootLanguage, i18n, t } from "../src/i18n/i18n.ts";
import { day, due, inDays, money, num, signed, when } from "../src/lib/format.ts";

type Tree = { [k: string]: string | Tree };

function leaves(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out.set(key, v);
    else for (const [kk, vv] of leaves(v, key)) out.set(kk, vv);
  }
  return out;
}

const EN = leaves(en as unknown as Tree);
const DE = leaves(de as unknown as Tree);
const vars = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();

test("every English key has a German translation", () => {
  const missing = [...EN.keys()].filter((k) => !DE.has(k));
  assert.deepEqual(missing, [], `missing in de: ${missing.join(", ")}`);
});

test("German has no keys English lacks", () => {
  const extra = [...DE.keys()].filter((k) => !EN.has(k));
  assert.deepEqual(extra, [], `only in de: ${extra.join(", ")}`);
});

test("no translation is empty, and each keeps the English placeholders", () => {
  for (const [k, v] of EN) {
    assert.ok(v.trim(), `empty English string: ${k}`);
    const g = DE.get(k)!;
    assert.ok(g.trim(), `empty German string: ${k}`);
    assert.deepEqual(vars(g), vars(v), `placeholders differ for ${k}: en "${v}" / de "${g}"`);
  }
});

test("the catalogs are not trivially small (the app shell, Settings, records, workflows, logs)", () => {
  for (const area of ["common", "shell", "settings", "dataModel", "records", "workflows", "logs"]) {
    assert.ok(area in en, `no "${area}" area in the English catalog`);
  }
  assert.ok(EN.size > 300, `only ${EN.size} keys`);
});

test("the setting: English by default, a saved German respected, anything else English", () => {
  assert.deepEqual([...APP_LANGUAGES], ["en", "de"]);
  assert.equal(DEFAULT_LANGUAGE, "en");
  // A profile without the column (undefined), with it unset (null) or with junk reads English.
  for (const v of [undefined, null, "", "fr", "EN", 1, {}]) assert.equal(resolveLanguage(v), "en");
  assert.equal(resolveLanguage("de"), "de");
  assert.equal(resolveLanguage("en"), "en");
});

test("a reload starts in the remembered language until the profile answers", () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  try {
    assert.equal(bootLanguage(), "en", "nothing remembered: English");
    store.set(LANGUAGE_STORAGE_KEY, "de");
    assert.equal(bootLanguage(), "de");
    store.set(LANGUAGE_STORAGE_KEY, "xx");
    assert.equal(bootLanguage(), "en");
    applyLanguage("de");
    assert.equal(store.get(LANGUAGE_STORAGE_KEY), "de", "a choice is remembered for the next reload");
  } finally {
    applyLanguage("en");
    delete (globalThis as any).localStorage;
  }
});

test("switching the language switches the words, the locale and back", () => {
  applyLanguage("de");
  try {
    assert.equal(getAppLanguage(), "de");
    assert.equal(i18n.language, "de");
    assert.equal(t("common.save"), "Speichern");
    assert.equal(appLocale("en-US"), "de-DE");
    assert.equal(appLocale(), "de-DE");
  } finally {
    applyLanguage("en");
  }
  assert.equal(t("common.save"), "Save");
  assert.equal(appLocale("en-GB"), "en-GB", "English calls keep their own locale");
  assert.equal(appLocale(), undefined, "and the browser default where they had none");
});

test("German dates and numbers: 08.11.2026, 1.162 €, vor 3 Std.", () => {
  const NOW = new Date(2026, 10, 8, 15, 0);
  applyLanguage("de");
  try {
    assert.equal(day(new Date(2026, 10, 8), NOW), "08.11.2026");
    assert.equal(day(new Date(2025, 0, 3), NOW), "03.01.2025");
    assert.equal(num(6700), "6.700");
    assert.equal(money(1162, "table", "€"), "1.162 €");
    assert.equal(money(186000), "186.000 $");
    assert.equal(money(94500, "stat", "€"), "94,5 Tsd. €");
    assert.equal(money(1420000, "stat", "€"), "1,42 Mio. €");
    assert.equal(signed(3.1, { percent: true }), "+3,1 %");
    assert.equal(when(new Date(2026, 10, 8, 12, 0), NOW), "vor 3 Std.");
    assert.equal(when(new Date(2026, 10, 7, 12, 0), NOW), "Gestern");
    assert.equal(due(new Date(2026, 10, 9), NOW), "Morgen");
    assert.equal(inDays(new Date(2026, 10, 9), NOW), "in 1 Tag");
    assert.equal(inDays(new Date(2026, 10, 5), NOW), "vor 3 Tagen");
  } finally {
    applyLanguage("en");
  }
  // English is untouched.
  assert.equal(day(new Date(2026, 10, 8), NOW), "8 Nov");
  assert.equal(money(186000), "$186,000");
  assert.equal(when(new Date(2026, 10, 8, 12, 0), NOW), "3h ago");
});

test("the API accepts exactly the app's languages, and the schema defaults to English", () => {
  const api = readFileSync(new URL("../../api/src/routes/api/users.mjs", import.meta.url), "utf8");
  assert.match(api, /export const APP_LANGUAGES = \['en', 'de'\];/);
  assert.match(api, /if \(!APP_LANGUAGES\.includes\(language\)\) return res\.status\(400\)/);
  const sql = readFileSync(new URL("../../../supabase/schema.sql", import.meta.url), "utf8");
  const users = sql.slice(sql.indexOf("CREATE TABLE public.users ("), sql.indexOf(");\n", sql.indexOf("CREATE TABLE public.users (")));
  assert.match(users, /language text DEFAULT 'en'::text NOT NULL/);
  assert.match(users, /CHECK \(\(language = ANY \(ARRAY\['en'::text, 'de'::text\]\)\)\)/);
});
