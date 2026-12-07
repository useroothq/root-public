// GET-1821: every `section:` and `signal:` tag a skill or an MCP tool description tells the agent to
// filter on is one a conversation card can carry. The skills filtered objections on
// `section:objections`, which no card has (objections sit under `section:risks` with `signal:objection`),
// so the Objections skill, the pre-meeting brief and coach-reps found nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARD_SECTIONS, CARD_SIGNALS, normalizeTag } from '@useroothq/core';

const here = dirname(fileURLToPath(import.meta.url));
const ROOTS = [join(here, '../src/systemSkills'), join(here, '../../mcp/src')];

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (/\.(md|js|mjs)$/.test(name)) yield p;
  }
}

test('the card tags are the reader\'s sections and signals, written as tags', () => {
  assert.ok(CARD_SECTIONS.includes('risks') && !CARD_SECTIONS.includes('objections'));
  assert.ok(CARD_SIGNALS.includes('objection'));
});

test('skills and tool descriptions only name tags a card can carry', () => {
  const known = new Set([
    ...CARD_SECTIONS.map(s => `section:${normalizeTag(s)}`),
    ...CARD_SIGNALS.map(s => `signal:${normalizeTag(s)}`),
  ]);
  const bad = [];
  let seen = 0;
  for (const root of ROOTS) {
    for (const f of files(root)) {
      for (const m of readFileSync(f, 'utf8').matchAll(/\b(section|signal):([a-z][a-z_-]*)/g)) {
        seen++;
        if (!known.has(`${m[1]}:${normalizeTag(m[2])}`)) bad.push(`${f.split('/apps/')[1]}: ${m[0]}`);
      }
    }
  }
  assert.ok(seen > 3, 'expected the skills to name some tags');
  assert.deepEqual(bad, []);
});
