// Review that learns (GET-1157), the SQL on a real, throwaway Postgres: the migration applies on top of
// the baseline and again (re-runnable); replace_memory_mentions keeps a mention's match kind and its
// title flag; update_memory_resolution accepts a calibrated link ('history') and still only moves up;
// a negative alias is one row per record and name; an alias's context defaults to none.
// Same image as scripts/check-schema-baseline.sh; never connects to Supabase.
//
// Opt-in, because it needs Docker: MEMORY_SQL_TEST=1 node --test packages/core/test/memoryLearningSql.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const on = process.env.MEMORY_SQL_TEST === '1' && spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
const skip = !on && 'set MEMORY_SQL_TEST=1 with Docker';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NAME = `memory-learning-${process.pid}`;
const IMAGE = process.env.PG_IMAGE || 'pgvector/pgvector:pg17';

const psql = (sql) => execFileSync('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'mem', '-q', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, encoding: 'utf8' }).trim();
const file = (path) => execFileSync('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'mem', '-q', '-X', '-v', 'ON_ERROR_STOP=1', '-f', `/repo/${path}`], { encoding: 'utf8' });
const json = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;

const WS = '11111111-1111-4111-8111-111111111111';
const OWNER = '55555555-5555-4555-8555-555555555555';
const CLAIRE = 'd0000000-0000-4000-8000-0000000000c1';
const ROWAN = 'd0000000-0000-4000-8000-0000000000c2';

before(() => {
  if (!on) return;
  execFileSync('docker', ['run', '-d', '--name', NAME, '--tmpfs', '/var/lib/postgresql/data:rw,size=2g', '-e', 'POSTGRES_PASSWORD=postgres', '-v', `${ROOT}:/repo:ro`, IMAGE]);
  const ready = () => spawnSync('docker', ['exec', NAME, 'pg_isready', '-U', 'postgres', '-q']).status === 0;
  const wait = () => { for (let i = 0; i < 120 && !ready(); i++) spawnSync('sleep', ['1']); };
  wait(); spawnSync('sleep', ['3']); wait();
  execFileSync('docker', ['exec', NAME, 'psql', '-U', 'postgres', '-q', '-c', 'create database mem']);
  file('supabase/bare-postgres-shims.sql');
  file('supabase/schema.sql');
  // Applied on top as well: it is re-runnable, and this proves it.
  file('supabase/migrations/2026_11_04_memory_review_learning.sql');
  psql(`
    insert into teams (id, name) values ('22222222-2222-4222-8222-222222222222', 't');
    insert into workspaces (id, team_id, name) values ('${WS}', '22222222-2222-4222-8222-222222222222', 'Lumen');
    insert into entities (id, workspace_id, type) values ('${CLAIRE}', '${WS}', 'person'), ('${ROWAN}', '${WS}', 'person');
  `);
});
after(() => { if (on) spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' }); });

const row = (o) => ({ owner_user_id: OWNER, channel: 'call', spoken_name: 'Claire', mention_kind: 'person', share: 'main', standing: 'first_hand',
  visibility: 'personal', tier: 'probably', method: 'judge', resolved_entity_id: CLAIRE, said_at: '2026-11-01T10:00:00Z', ...o });

test('replace_memory_mentions keeps the match kind and the title flag', { skip }, () => {
  psql(`select replace_memory_mentions('${WS}', 'meeting', 'source://t/1', ${json([
    row({ match_kind: 'first_name', quote: 'Claire said the pilot can start' }),
    row({ spoken_name: 'Rowan', tier: 'unresolved', method: 'none', resolved_entity_id: null, quote: null, from_title: true }),
  ])});`);
  assert.equal(psql(`select string_agg(spoken_name || ':' || coalesce(match_kind, '-') || ':' || from_title, ',' order by spoken_name) from memory_mentions where source_id = 'source://t/1'`),
    'Claire:first_name:false,Rowan:-:true');
});

test('update_memory_resolution: a calibrated link moves a Probably row up as history; never down, never a confirmation', { skip }, () => {
  psql(`select replace_memory_mentions('${WS}', 'meeting', 'source://t/2', ${json([row({ match_kind: 'first_name' })])});`);
  const id = psql(`select id from memory_mentions where source_id = 'source://t/2'`);
  const changed = psql(`select update_memory_resolution('${WS}', ${json([{ id, resolve: true, resolved_entity_id: CLAIRE, tier: 'linked', method: 'history', evidence: 'history', confidence: 0.9 }])});`);
  assert.equal(changed, '1');
  assert.equal(psql(`select tier || ':' || method from memory_mentions where id = '${id}'`), 'linked:history');
  // Not them, then a history link again: the turned-down record is never linked back.
  psql(`update memory_mentions set resolved_entity_id = null, tier = 'unresolved', method = 'rejected', rejected_entity_ids = array['${CLAIRE}'::uuid] where id = '${id}'`);
  assert.equal(psql(`select update_memory_resolution('${WS}', ${json([{ id, resolve: true, resolved_entity_id: CLAIRE, tier: 'linked', method: 'history' }])});`), '0');
});

test('a negative alias is one row per person, record and name; an alias context defaults to none', { skip }, () => {
  const add = (user) => psql(`insert into entity_alias_rejections (workspace_id, user_id, entity_id, entity_kind, spoken, normalized)
    values ('${WS}', ${user ? `'${user}'` : 'null'}, '${CLAIRE}', 'person', 'Claire', 'claire') on conflict do nothing;`);
  add(OWNER); add(OWNER);
  assert.equal(psql(`select count(*) from entity_alias_rejections where entity_id = '${CLAIRE}'`), '1');
  // Another person's answer is their own row; a workspace-wide one (reserved) is one more.
  add('66666666-6666-4666-8666-666666666666'); add(null); add(null);
  assert.equal(psql(`select count(*) from entity_alias_rejections where entity_id = '${CLAIRE}'`), '3');
  psql(`insert into entity_aliases (workspace_id, entity_id, entity_kind, spoken, normalized, source) values ('${WS}', '${CLAIRE}', 'person', 'Claire', 'claire', 'confirmed');`);
  assert.equal(psql(`select context_entity_ids::text from entity_aliases where entity_id = '${CLAIRE}'`), '{}');
  psql(`insert into memory_review_answers (workspace_id, owner_user_id, match_kind, verdict, entity_id) values ('${WS}', '${OWNER}', 'first_name', 'yes', '${CLAIRE}');`);
  assert.throws(() => psql(`insert into memory_review_answers (workspace_id, match_kind, verdict) values ('${WS}', 'first_name', 'maybe');`));
});
