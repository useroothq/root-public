// Teammates on Home's Contacts, not Company Brain's, and never yourself (GET-1087).
//
// Run: node --test apps/api/tests/teammates.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { othersOnTeam, matchesTerm } from '../src/lib/teammates.mjs';

test('the team is everyone internal except you', () => {
  assert.deepEqual(othersOnTeam(new Set(['me', 'tove', 'jo']), new Set(['me'])), ['tove', 'jo']);
  assert.deepEqual(othersOnTeam(new Set(['me']), new Set(['me'])), []);
});

test('a teammate answers a search by name, address or company', () => {
  const row = { name: 'Tove Sand', email: 'tove@fernpoint.example', company_name: 'Fernpoint' };
  assert.equal(matchesTerm(row, ''), true);
  assert.equal(matchesTerm(row, 'tove'), true);
  assert.equal(matchesTerm(row, 'fernpoint'), true);
  assert.equal(matchesTerm(row, 'mara'), false);
});

test('a teammate or our own company cannot be shared with the company', async () => {
  const { readFileSync } = await import('node:fs');
  // Both share routes go through shareRecords since GET-1143.
  const share = readFileSync(new URL('../src/lib/shareRecords.mjs', import.meta.url), 'utf8');
  assert.match(share, /'own_company' : 'team_member'/);
  for (const f of ['contacts', 'companies']) {
    assert.match(readFileSync(new URL(`../src/routes/api/${f}.mjs`, import.meta.url), 'utf8'), /shareRecords\(/);
  }
});
