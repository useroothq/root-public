// A Play an agent writes says what it does (GET-1473).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('creating a custom Play needs a description; update can change it', async () => {
  const src = await readFile(new URL('../src/routes/v2/revPlays.mjs', import.meta.url), 'utf8');
  assert.match(src, /description_required/);
  assert.match(src, /UPDATE_FIELDS = \['name', 'description'/);
  const mcp = await readFile(new URL('../../mcp/src/server.js', import.meta.url), 'utf8');
  assert.match(mcp, /Pass `description`: one short sentence/);
});
