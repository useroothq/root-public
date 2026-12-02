// The memory layer's SQL (GET-1152) on a real, throwaway Postgres: replace_memory_mentions rewrites a
// source in one go (stale rows gone, confirmed links carried forward, never onto a joke), the trigger
// turns a link lost to a deleted record into unresolved, and memory_for_entity reads a company with
// its people and its merged records, owner-only for personal rows. "Not them" (rejected_entity_ids)
// survives a re-read: the record turned down is never linked again for that name in that source.
//
// Opt-in, because it needs Docker and takes a while: MEMORY_SQL_TEST=1 node --test packages/core/test/memorySql.test.mjs
// Same image as scripts/check-schema-baseline.sh. Never connects to any Supabase project.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const on = process.env.MEMORY_SQL_TEST === '1' && spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NAME = `memory-sql-${process.pid}`;
const IMAGE = process.env.PG_IMAGE || 'pgvector/pgvector:pg17';

const psql = (sql) => execFileSync('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'mem', '-q', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, encoding: 'utf8' }).trim();
const file = (path) => execFileSync('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'mem', '-q', '-X', '-v', 'ON_ERROR_STOP=1', '-f', `/repo/${path}`], { encoding: 'utf8' });

const WS = '11111111-1111-4111-8111-111111111111';
const OWNER = '55555555-5555-4555-8555-555555555555';
const MATE = '66666666-6666-4666-8666-666666666666';
const CO = 'a0000000-0000-4000-8000-00000000000a';
const OLD = 'b0000000-0000-4000-8000-00000000000b';
const P = 'd0000000-0000-4000-8000-00000000000d';
const GONE = 'e0000000-0000-4000-8000-00000000000e';
const P2 = 'f0000000-0000-4000-8000-00000000000f';
const row = (o) => ({ owner_user_id: OWNER, channel: 'call', spoken_name: 'Harborline', mention_kind: 'company', share: 'main', standing: 'first_hand',
  visibility: 'personal', tier: 'linked', method: 'judge', resolved_entity_id: CO, said_at: '2026-11-01T10:00:00Z', ...o });
const replace = (source, rows) => psql(`select replace_memory_mentions('${WS}', 'meeting', '${source}', '${JSON.stringify(rows).replace(/'/g, "''")}'::jsonb);`);

before(() => {
  if (!on) return;
  execFileSync('docker', ['run', '-d', '--name', NAME, '--tmpfs', '/var/lib/postgresql/data:rw,size=2g', '-e', 'POSTGRES_PASSWORD=postgres', '-v', `${ROOT}:/repo:ro`, IMAGE]);
  const ready = () => spawnSync('docker', ['exec', NAME, 'pg_isready', '-U', 'postgres', '-q']).status === 0;
  const wait = () => { for (let i = 0; i < 120 && !ready(); i++) spawnSync('sleep', ['1']); };
  wait(); spawnSync('sleep', ['3']); wait();
  execFileSync('docker', ['exec', NAME, 'psql', '-U', 'postgres', '-q', '-c', 'create database mem']);
  file('supabase/bare-postgres-shims.sql');
  file('supabase/schema.sql');
  psql(`
    insert into teams (id, name) values ('22222222-2222-4222-8222-222222222222', 't');
    insert into workspaces (id, team_id, name) values ('${WS}', '22222222-2222-4222-8222-222222222222', 'Lumen');
    insert into entities (id, workspace_id, type) values ('${CO}', '${WS}', 'company'), ('${P}', '${WS}', 'person'), ('${GONE}', '${WS}', 'person'), ('${P2}', '${WS}', 'person');
    insert into entities (id, workspace_id, type, status, merged_into) values ('${OLD}', '${WS}', 'company', 'merged', '${CO}');
    insert into relationships (workspace_id, from_entity_id, to_entity_id, type) values ('${WS}', '${P}', '${CO}', 'works_at');`);
});
after(() => { if (on) spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' }); });

test('replace_memory_mentions rewrites a source, carries a confirmed link, and clears on zero rows', { skip: !on && 'set MEMORY_SQL_TEST=1 with Docker' }, () => {
  assert.equal(replace('source://t/1', [row({}), row({ spoken_name: 'Tia', mention_kind: 'person', resolved_entity_id: null, tier: 'unresolved', method: 'none' })]), '2');
  psql(`update memory_mentions set resolved_entity_id = '${P}', tier = 'linked', method = 'confirmed' where spoken_name = 'Tia';`);
  // Read again: the judge could not tell, but the person's confirmation stands.
  replace('source://t/1', [row({}), row({ spoken_name: 'Tia', mention_kind: 'person', resolved_entity_id: null, tier: 'unresolved', method: 'none' }),
    row({ spoken_name: 'tia', mention_kind: 'person', standing: 'joke', resolved_entity_id: null, tier: 'unresolved', method: 'not_linkable' })]);
  assert.equal(psql(`select string_agg(spoken_name || ':' || coalesce(resolved_entity_id::text, '-') || ':' || tier || ':' || method, ',' order by method, spoken_name) from memory_mentions where source_id = 'source://t/1';`),
    `Tia:${P}:linked:confirmed,Harborline:${CO}:linked:judge,tia:-:unresolved:not_linkable`);
  assert.equal(replace('source://t/1', []), '0');
  assert.equal(psql(`select count(*) from memory_mentions where source_id = 'source://t/1';`), '0');
});

test('a link lost to a deleted record turns unresolved; a linked row with no record is refused', { skip: !on && 'set MEMORY_SQL_TEST=1 with Docker' }, () => {
  replace('source://t/2', [row({ spoken_name: 'Gone', mention_kind: 'person', resolved_entity_id: GONE })]);
  psql(`delete from entities where id = '${GONE}';`);
  assert.equal(psql(`select tier || ':' || coalesce(resolved_entity_id::text, '-') from memory_mentions where source_id = 'source://t/2';`), 'unresolved:-');
  // The trigger fixes an insert that claims a tier with no record, rather than storing it.
  replace('source://t/3', [row({ resolved_entity_id: null, tier: 'linked' })]);
  assert.equal(psql(`select tier from memory_mentions where source_id = 'source://t/3';`), 'unresolved');
});

test('memory_for_entity: the company, its people, its merged records; personal rows for their owner only', { skip: !on && 'set MEMORY_SQL_TEST=1 with Docker' }, () => {
  replace('source://t/4', [
    row({ said_at: '2026-11-04T10:00:00Z' }),
    row({ resolved_entity_id: OLD, said_at: '2026-11-03T10:00:00Z' }),
    row({ resolved_entity_id: P, spoken_name: 'Tia', mention_kind: 'person', tier: 'probably', said_at: '2026-11-02T10:00:00Z' }),
    row({ owner_user_id: MATE, said_at: '2026-11-05T10:00:00Z' }),
    row({ standing: 'hypothetical', resolved_entity_id: null, tier: 'unresolved', said_at: '2026-11-06T10:00:00Z' }),
    row({ channel: 'email', said_at: '2026-10-01T10:00:00Z' }),
  ]);
  const read = (viewer, channels = 'null') => psql(`select string_agg(coalesce(resolved_entity_id::text, '-') || '@' || to_char(said_at, 'MM-DD'), ',') from memory_for_entity('${WS}', '${CO}', ${viewer}, ${channels}, 50) where source_id = 'source://t/4';`);
  assert.equal(read(`'${OWNER}'`), `${CO}@11-04,${OLD}@11-03,${P}@11-02,${CO}@10-01`);
  assert.equal(read(`'${OWNER}'`, `array['email']`), `${CO}@10-01`);
  assert.equal(read(`'${MATE}'`), `${CO}@11-05`);
  assert.equal(read('null'), '');
});

test('Not them survives a re-read: the record turned down is not linked again; another one still can be', { skip: !on && 'set MEMORY_SQL_TEST=1 with Docker' }, () => {
  const tia = (o) => row({ spoken_name: 'Tia', mention_kind: 'person', resolved_entity_id: P, tier: 'probably', method: 'judge', ...o });
  replace('source://t/5', [tia({})]);
  // What rejectMention writes (learn.ts).
  psql(`update memory_mentions set resolved_entity_id = null, tier = 'unresolved', method = 'rejected', confidence = null,
    rejected_entity_ids = array['${P}'::uuid] where source_id = 'source://t/5';`);
  const state = () => psql(`select string_agg(coalesce(resolved_entity_id::text, '-') || ':' || tier || ':' || method || ':' || array_to_string(rejected_entity_ids, '|'), ',' order by spoken_name)
    from memory_mentions where source_id = 'source://t/5';`);
  // The judge picks the same record again, even with high confidence: it stays unresolved.
  replace('source://t/5', [tia({ tier: 'linked', confidence: 0.95 })]);
  assert.equal(state(), `-:unresolved:rejected:${P}`);
  // And again, case aside: the rejection is still carried.
  replace('source://t/5', [tia({ spoken_name: 'tia' })]);
  assert.equal(state(), `-:unresolved:rejected:${P}`);
  // A different record may still be picked; the record turned down stays remembered.
  replace('source://t/5', [tia({ resolved_entity_id: P2 })]);
  assert.equal(state(), `${P2}:probably:judge:${P}`);
  // A rejection never touches another name, and writes no alias.
  replace('source://t/5', [tia({ resolved_entity_id: P2 }), row({})]);
  assert.equal(psql(`select resolved_entity_id || ':' || array_length(rejected_entity_ids, 1) is null from memory_mentions where source_id = 'source://t/5' and spoken_name = 'Harborline';`), 't');
  assert.equal(psql(`select count(*) from entity_aliases;`), '0');
});

test('a confirmation after Not them wins on a re-read', { skip: !on && 'set MEMORY_SQL_TEST=1 with Docker' }, () => {
  replace('source://t/6', [row({ spoken_name: 'Tia', mention_kind: 'person', resolved_entity_id: null, tier: 'unresolved', method: 'none' })]);
  psql(`update memory_mentions set resolved_entity_id = '${P2}', tier = 'linked', method = 'confirmed', rejected_entity_ids = array['${P}'::uuid] where source_id = 'source://t/6';`);
  replace('source://t/6', [row({ spoken_name: 'Tia', mention_kind: 'person', resolved_entity_id: P, tier: 'linked', method: 'judge' })]);
  assert.equal(psql(`select resolved_entity_id || ':' || tier || ':' || method from memory_mentions where source_id = 'source://t/6';`), `${P2}:linked:confirmed`);
});
