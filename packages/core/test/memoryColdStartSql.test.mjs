// Memory's cold start SQL (GET-1152) on a real, throwaway Postgres: update_memory_resolution only
// moves a row up, never over a confirmation, never onto a turned-down record, never a joke, and twice
// is the same as once; replace_memory_review_groups rewrites one owner's open groups and never asks
// an answered one again. Same image as scripts/check-schema-baseline.sh; never connects to Supabase.
//
// Opt-in, because it needs Docker: MEMORY_SQL_TEST=1 node --test packages/core/test/memoryColdStartSql.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const on = process.env.MEMORY_SQL_TEST === '1' && spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
const skip = !on && 'set MEMORY_SQL_TEST=1 with Docker';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NAME = `memory-cold-${process.pid}`;
const IMAGE = process.env.PG_IMAGE || 'pgvector/pgvector:pg17';

const psql = (sql) => execFileSync('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'mem', '-q', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, encoding: 'utf8' }).trim();
const file = (path) => execFileSync('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'mem', '-q', '-X', '-v', 'ON_ERROR_STOP=1', '-f', `/repo/${path}`], { encoding: 'utf8' });
const json = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;

const WS = '11111111-1111-4111-8111-111111111111';
const OWNER = '55555555-5555-4555-8555-555555555555';
const MATE = '66666666-6666-4666-8666-666666666666';
const FERN = 'a0000000-0000-4000-8000-00000000000a';
const OTHER = 'b0000000-0000-4000-8000-00000000000b';
const id = (n) => `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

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
  file('supabase/migrations/2026_11_03_memory_cold_start.sql');
  const m = (n, o) => `('${id(n)}', '${WS}', ${o.owner === null ? 'null' : `'${o.owner ?? OWNER}'`}, 'meeting', 'source://t/${o.src ?? n}', '${o.name ?? 'the London team'}', '${o.kind ?? 'company'}',
    '${o.standing ?? 'first_hand'}', ${o.entity ? `'${o.entity}'` : 'null'}, '${o.tier ?? 'unresolved'}', '${o.method ?? 'none'}', ${o.rejected ? `array['${o.rejected}'::uuid]` : `'{}'`})`;
  psql(`
    insert into teams (id, name) values ('22222222-2222-4222-8222-222222222222', 't');
    insert into workspaces (id, team_id, name) values ('${WS}', '22222222-2222-4222-8222-222222222222', 'Lumen');
    insert into entities (id, workspace_id, type) values ('${FERN}', '${WS}', 'company'), ('${OTHER}', '${WS}', 'company');
    insert into memory_mentions (id, workspace_id, owner_user_id, source_kind, source_id, spoken_name, mention_kind, standing, resolved_entity_id, tier, method, rejected_entity_ids) values
      ${[
        m(1, {}),
        m(2, { entity: OTHER, tier: 'probably', method: 'judge' }),
        m(3, { entity: OTHER, tier: 'probably', method: 'confirmed' }),
        m(4, { method: 'rejected', rejected: FERN }),
        m(5, { standing: 'joke', method: 'not_linkable' }),
        m(6, { entity: FERN, tier: 'linked', method: 'judge' }),
        m(7, {}),
        m(8, { owner: MATE }),
      ].join(',\n')};`);
});
after(() => { if (on) spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' }); });

const up = (n, o = {}) => ({ id: id(n), resolve: true, resolved_entity_id: FERN, tier: 'probably', method: 'judge', evidence: 'the London team', confidence: 0.7, retry_key: 'k1', ...o });
const state = () => psql(`select string_agg(right(id::text, 2) || ':' || coalesce(right(resolved_entity_id::text, 2), '-') || ':' || tier || ':' || method || ':' || coalesce(retry_key, '-'), ',' order by id) from memory_mentions;`);

test('update_memory_resolution: up only, never a confirmation, a turned-down record or a joke; twice is once', { skip }, () => {
  const rows = [
    up(1),                                         // unresolved → probably
    up(2, { tier: 'linked' }),                     // probably → linked, onto another record
    up(3, { tier: 'linked' }),                     // confirmed: never
    up(4),                                         // Fern was turned down: never
    up(5),                                         // a joke: never
    up(6, { tier: 'probably' }),                   // linked already: never down
    up(7, { resolve: false, resolved_entity_id: null, tier: 'unresolved', method: 'none', retry_key: 'k7' }),  // judged, nothing better: key only
    up(1, { tier: 'probably', method: 'confirmed' }),  // a method the pass never writes
  ];
  assert.equal(psql(`select update_memory_resolution('${WS}', ${json(rows)});`), '2');
  const once = state();
  assert.equal(once, [
    '01:0a:probably:judge:k1', '02:0a:linked:judge:k1', '03:0b:probably:confirmed:-', '04:-:unresolved:rejected:k1',
    '05:-:unresolved:not_linkable:-', '06:0a:linked:judge:-', '07:-:unresolved:none:k7', '08:-:unresolved:none:-',
  ].join(','));
  assert.equal(psql(`select update_memory_resolution('${WS}', ${json(rows)});`), '0');
  assert.equal(state(), once);
  // Another workspace's id changes nothing.
  assert.equal(psql(`select update_memory_resolution('33333333-3333-4333-8333-333333333333', ${json([up(8, { tier: 'linked' })])});`), '0');
});

test('replace_memory_review_groups: rewrites open groups, never asks an answered one again', { skip }, () => {
  const g = (key, ids, cand = null) => ({ group_key: key, mention_kind: 'company', mention_ids: ids.map(id), descriptors: ['place:london'], candidate_entity_id: cand });
  const groups = () => psql(`select string_agg(group_key || ':' || status, ',' order by group_key) from memory_review_groups where owner_user_id = '${OWNER}';`);
  assert.equal(psql(`select replace_memory_review_groups('${WS}', '${OWNER}', ${json([g('a', [1, 7], FERN), g('b', [4, 7])])});`), '2');
  // Again: same groups, no copies.
  assert.equal(psql(`select replace_memory_review_groups('${WS}', '${OWNER}', ${json([g('a', [1, 7], FERN), g('b', [4, 7])])});`), '2');
  assert.equal(groups(), 'a:open,b:open');
  // A group with a teammate's mention in it is refused.
  psql(`select replace_memory_review_groups('${WS}', '${OWNER}', ${json([g('a', [1, 7], FERN), g('b', [4, 7]), g('c', [1, 8])])});`);
  assert.equal(groups(), 'a:open,b:open');
  // The owner turns "a" down; "b" is no longer proposed.
  psql(`update memory_review_groups set status = 'rejected' where group_key = 'a';`);
  assert.equal(psql(`select replace_memory_review_groups('${WS}', '${OWNER}', ${json([g('a2', [1, 7], FERN), g('a3', [1], null)])});`), '0');
  assert.equal(groups(), 'a:rejected');
  // The same mentions with another record: a new question.
  assert.equal(psql(`select replace_memory_review_groups('${WS}', '${OWNER}', ${json([g('a4', [1, 7], OTHER)])});`), '1');
  assert.equal(groups(), 'a:rejected,a4:open');
});
