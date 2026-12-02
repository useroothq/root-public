// A recorded meeting's notes carry the meeting's own time, never the moment it was synced (GET-1174).
// A backfill replays months of calls at once: with the sync's time every call lands on one day, and
// Last activity, the order calls are read in and "Working on now" all go wrong. Fireflies did this
// until 2026-11-06. This pins every meeting handler that saves a document.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const files = [
  ...readdirSync(join(here, '../src/webhooks/handlers')).map((f) => join(here, '../src/webhooks/handlers', f)),
  join(here, '../src/webhooks/recordedMeeting.mjs'),
].filter((f) => f.endsWith('.mjs'));

test('every meeting document is saved with the meeting\'s time, not the sync\'s', () => {
  let checked = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/saveDocument\(supabase, workspaceId, \{/g)) {
      const call = src.slice(m.index, m.index + 500);
      const date = /\bdate:\s*([^,\n]+)/.exec(call)?.[1];
      if (!date) continue;
      checked++;
      assert.doesNotMatch(date, /new Date\(\)/, `${f.split('/').pop()} saves a meeting document dated now`);
    }
    assert.doesNotMatch(src, /occurredAt:\s*new Date\(\)\.toISOString\(\),\s*title: ev\.title/, `${f.split('/').pop()} files evidence dated now`);
  }
  assert.ok(checked >= 5, `expected the meeting handlers' saves, found ${checked}`);
});
