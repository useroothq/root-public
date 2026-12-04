// Read the database schema the way a fresh install gets it, for tests that pin a piece of SQL
// (GET-1768). The old migrations were folded into supabase/schema.sql and deleted, so a test reads
// the object's definition from there, or from a later migration that redefines it.
//
//   sqlFunction('is_free_email_domain')       CREATE ... FUNCTION public.<name>(...) through its body
//   sqlStatement('CREATE TABLE public.users (') one statement, from that text to its closing ';'
//   schemaSql()                                the whole of supabase/schema.sql

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCHEMA = join(REPO, 'supabase', 'schema.sql');
const MIGRATIONS = join(REPO, 'supabase', 'migrations');

let cached = null;
export function schemaSql() {
  if (cached === null) cached = readFileSync(SCHEMA, 'utf8');
  return cached;
}

/** The migrations still in supabase/migrations, newest last (they apply on top of schema.sql). */
function laterMigrations() {
  return readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'));
}

function functionIn(sql, name) {
  const re = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`, 'gi');
  let last = null;
  for (const m of sql.matchAll(re)) last = m.index;
  if (last === null) return null;
  const open = /\$[A-Za-z_]*\$/.exec(sql.slice(last));
  if (!open) return null;
  const bodyStart = last + open.index + open[0].length;
  const end = sql.indexOf(open[0], bodyStart);
  return end < 0 ? null : sql.slice(last, end + open[0].length);
}

/** The current definition of public.<name>: the last migration that defines it, else schema.sql. */
export function sqlFunction(name) {
  for (const sql of laterMigrations().reverse()) {
    const fn = functionIn(sql, name);
    if (fn) return fn;
  }
  const fn = functionIn(schemaSql(), name);
  if (!fn) throw new Error(`no function public.${name} in supabase/schema.sql`);
  return fn;
}

/** The statement in schema.sql that starts with `start`, through its closing `;`. */
export function sqlStatement(start) {
  const sql = schemaSql();
  const i = sql.indexOf(start);
  if (i < 0) throw new Error(`not in supabase/schema.sql: ${start}`);
  const end = sql.indexOf(';\n', i);
  return sql.slice(i, end < 0 ? sql.length : end + 1);
}
