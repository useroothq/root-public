// Worker schedules say exactly the minutes they run (GET-1560).
//
// node-cron 3 reads a range with a step as the multiples of the step inside the range: `8-59/15`
// fires at :15, :30, :45, not at :08, :23, :38, :53 (tested in the worker container). Every sweep
// "staggered" that way ran at the same minute as the others, a CPU burst on the Micro database every
// 15 minutes. So a schedule is a plain list (`8,23,38,53 * * * *`), never a range with a step.
//
// Run: cd apps/worker && node --test tests/cronSchedules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import cron from 'node-cron';

import { existsSync } from 'node:fs';
// src/hosted/index.mjs is checked when this checkout carries it (the open-source export has none).
const FILES = ['../src/index.mjs', '../src/hosted/index.mjs'].map((f) => new URL(f, import.meta.url)).filter((u) => existsSync(u));
const schedules = () => FILES.flatMap((u) => {
  const src = readFileSync(u, 'utf8');
  return [...src.matchAll(/cron\.schedule\(\s*'([^']+)'/g)].map((m) => ({ file: u.pathname.split('/src/')[1], expr: m[1] }));
});

test('no schedule uses a range with a step (node-cron runs it on the multiples, not the offset)', () => {
  const bad = schedules().filter(({ expr }) => /\d+-\d+\/\d+/.test(expr));
  assert.deepEqual(bad, [], `write these as explicit minute lists: ${bad.map((b) => `${b.file} '${b.expr}'`).join(', ')}`);
});

test('every schedule is valid for node-cron', () => {
  const all = schedules();
  assert.ok(all.length > 40, 'the worker schedules were found');
  for (const { file, expr } of all) assert.ok(cron.validate(expr), `${file}: '${expr}'`);
});
