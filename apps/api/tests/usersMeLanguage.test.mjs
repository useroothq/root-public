// PATCH /api/users/me takes the app language (GET-1216): English or German, per person, nothing else.
// Before the users.language migration is applied the save answers language_not_available rather
// than a bare 500, and /me (select '*') simply has no language, which the app reads as English.
//
// Run: node --test apps/api/tests/usersMeLanguage.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/routes/api/users.mjs', import.meta.url), 'utf8');
const patch = src.slice(src.indexOf("usersRouter.patch('/me'"), src.indexOf('// POST /api/users/me/default-signature'));

test('the languages are English and German', () => {
  assert.match(src, /export const APP_LANGUAGES = \['en', 'de'\];/);
});

test('language is validated before it is written, and only then', () => {
  const validate = patch.indexOf('if (!APP_LANGUAGES.includes(language)) return res.status(400)');
  const assign = patch.indexOf('updateData.language = language');
  const update = patch.indexOf(".from('users').update(updateData)");
  assert.ok(validate > 0 && assign > validate && update > assign);
});

test('a database without the column answers language_not_available, not a 500', () => {
  assert.match(patch, /status\(503\)\.json\(\{ error: 'language_not_available' \}\)/);
});
