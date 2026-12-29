// The first gate of SQL access (GET-1616): is this text one read-only SELECT over the warehouse views,
// calling only plain built-in functions? Parsed with the real Postgres parser (libpg-query, the
// parser compiled to WASM), then walked against allowlists: a node type, function, relation or cast
// that is not on a list is refused, so anything new the parser learns is refused until someone looks
// at it. Pure: no database.
//
// This is one layer of several. The database holds on its own without it (run_readonly_sql in
// supabase/migrations/2026_11_28_sql_access.sql: a role that can read only the views, scoped to
// one workspace, rolled back after every query). This layer exists so a bad query is refused before
// it reaches the database, with a reason a person can act on.
import { parse } from 'libpg-query';

/** The views SQL access exposes, in schema root_sql. Keep in step with the migration. */
export const SQL_VIEWS = ['accounts', 'people', 'deals', 'activities', 'deal_stage_history', 'sync_runs', 'facts'] as const;
const VIEWS = new Set<string>(SQL_VIEWS);
const SCHEMA = 'root_sql';

/** Plain built-ins: aggregates, window functions, text, dates, numbers and JSON. Nothing that reads
 *  settings, sleeps, locks, touches files or another database. */
const FUNCTIONS = new Set([
  // aggregates
  'count', 'sum', 'avg', 'min', 'max', 'bool_and', 'bool_or', 'every', 'string_agg', 'array_agg',
  'jsonb_agg', 'json_agg', 'jsonb_object_agg', 'percentile_cont', 'percentile_disc', 'mode',
  'stddev', 'stddev_samp', 'stddev_pop', 'variance', 'var_samp', 'var_pop',
  // window functions
  'row_number', 'rank', 'dense_rank', 'percent_rank', 'cume_dist', 'ntile', 'lag', 'lead',
  'first_value', 'last_value', 'nth_value',
  // text (trim(), substring(... from ...), position(... in ...) parse to btrim, substring, position)
  'lower', 'upper', 'initcap', 'btrim', 'ltrim', 'rtrim', 'length', 'char_length', 'substring', 'substr',
  'concat', 'concat_ws', 'replace', 'split_part', 'left', 'right', 'position', 'strpos', 'starts_with',
  'lpad', 'rpad', 'similar_to_escape',     // x SIMILAR TO 'pattern' parses to a call of similar_to_escape
  // dates (extract(... from ...) and AT TIME ZONE parse to extract and timezone)
  'date_trunc', 'date_part', 'extract', 'age', 'now', 'timezone', 'to_char', 'make_date', 'make_interval',
  'to_date', 'to_timestamp', 'date_bin',
  // numbers
  'round', 'floor', 'ceil', 'ceiling', 'abs', 'trunc', 'mod', 'power', 'sqrt', 'sign', 'to_number',
  // arrays (array_agg's result)
  'array_length', 'cardinality', 'array_to_string',
  // JSON (the accessors -> ->> #> are operators)
  'jsonb_build_object', 'jsonb_build_array', 'json_build_object', 'json_build_array', 'jsonb_array_length',
  'jsonb_typeof', 'jsonb_extract_path', 'jsonb_extract_path_text', 'to_jsonb', 'to_json',
  // set-returning, allowed in FROM or the select list
  'generate_series', 'unnest', 'jsonb_array_elements', 'jsonb_array_elements_text', 'jsonb_each',
  'jsonb_each_text', 'jsonb_object_keys',
]);

/** Types a value may be cast to. No reg* types (they look up the catalog) and no pg_ types. */
const TYPES = new Set([
  'text', 'varchar', 'bpchar', 'char', 'int2', 'int4', 'int8', 'smallint', 'integer', 'int', 'bigint',
  'numeric', 'decimal', 'float4', 'float8', 'real', 'bool', 'boolean', 'date', 'time', 'timetz',
  'timestamp', 'timestamptz', 'interval', 'uuid', 'json', 'jsonb',
]);

const SYSTEM_COLUMNS = new Set(['ctid', 'xmin', 'xmax', 'cmin', 'cmax', 'tableoid', 'oid']);
const TIME_VALUES = new Set(['SVFOP_CURRENT_DATE', 'SVFOP_CURRENT_TIME', 'SVFOP_CURRENT_TIME_N',
  'SVFOP_CURRENT_TIMESTAMP', 'SVFOP_CURRENT_TIMESTAMP_N', 'SVFOP_LOCALTIME', 'SVFOP_LOCALTIME_N',
  'SVFOP_LOCALTIMESTAMP', 'SVFOP_LOCALTIMESTAMP_N']);

/** Node types a read-only SELECT is built from. Any other node is refused. */
const NODES = new Set([
  'SelectStmt', 'ResTarget', 'ColumnRef', 'A_Star', 'A_Const', 'String', 'Integer', 'Float', 'Boolean',
  'BitString', 'A_Expr', 'BoolExpr', 'NullTest', 'BooleanTest', 'CaseExpr', 'CaseWhen', 'CoalesceExpr',
  'MinMaxExpr', 'TypeCast', 'FuncCall', 'SQLValueFunction', 'SubLink', 'RangeVar', 'RangeSubselect',
  'RangeFunction', 'JoinExpr', 'SortBy', 'WindowDef', 'GroupingSet', 'GroupingFunc', 'A_Indirection',
  'A_Indices', 'A_ArrayExpr', 'RowExpr', 'CollateClause', 'List', 'CommonTableExpr',
]);

export type SqlValidation = { ok: true; statement: string } | { ok: false; reason: string };

class Refused extends Error {}
const refuse = (reason: string): never => { throw new Refused(reason); };

const names = (list: unknown): string[] =>
  Array.isArray(list) ? list.map((n: any) => (n?.String?.sval ?? n?.String?.str ?? '')) : [];

/** A name that may carry pg_catalog in front of it: the bare name, or null when it names another schema. */
function catalogName(parts: string[]): string | null {
  if (parts.length === 1) return parts[0];
  if (parts.length === 2 && parts[0] === 'pg_catalog') return parts[1];
  return null;
}

/** A node in libpg-query's JSON is { TypeName: body }; a plain struct (an alias, a type name) is not. */
function nodeType(v: any): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const keys = Object.keys(v);
  return keys.length === 1 && /^[A-Z]/.test(keys[0]) && v[keys[0]] && typeof v[keys[0]] === 'object' ? keys[0] : null;
}

/** CTE names visible where a relation is named, innermost first. */
type Scope = ReadonlySet<string>;

function walk(v: any, scope: Scope): void {
  if (Array.isArray(v)) { for (const x of v) walk(x, scope); return; }
  if (!v || typeof v !== 'object') return;
  const type = nodeType(v);
  if (!type) {
    // A plain struct. Two of them carry a query of their own: a set operation's arms (larg, rarg)
    // are SelectStmts without the wrapper, and a RangeVar can sit bare (INTO's target). Check
    // those as what they are; anything else is walked through.
    if ('limitOption' in v && 'op' in v) return walkSelect(v, scope);
    if ('relname' in v) return checkRelation(v, scope);
    for (const x of Object.values(v)) walk(x, scope);
    return;
  }
  if (!NODES.has(type)) refuse(refusalFor(type));
  const body = v[type];
  switch (type) {
    case 'SelectStmt': return walkSelect(body, scope);
    case 'RangeVar': return checkRelation(body, scope);
    case 'ColumnRef': return checkColumn(body);
    case 'FuncCall': checkFunction(body); break;
    case 'A_Expr': checkOperator(body.name); break;
    case 'SubLink': checkOperator(body.operName); break;    // x = ANY (select ...) names an operator too
    case 'SortBy': checkOperator(body.useOp); break;        // ORDER BY x USING <op>
    case 'TypeCast': checkType(body.typeName); break;
    case 'SQLValueFunction':
      if (!TIME_VALUES.has(body.op)) refuse('Only the date and time values (current_date, now(), ...) can be read here.');
      break;
    case 'RangeFunction':
      if (body.coldeflist) refuse('A column definition list on a function is not allowed.');
      break;
    case 'CollateClause':
      if (catalogName(names(body.collname)) === null) refuse('A collation from another schema is not allowed.');
      break;
    case 'CommonTableExpr': return refuse('A WITH query belongs at the start of a SELECT.');
  }
  for (const x of Object.values(body)) walk(x, scope);
}

function walkSelect(s: any, scope: Scope): void {
  if (s.intoClause) refuse('SELECT INTO writes a table; SQL access is read only.');
  if (s.lockingClause) refuse('Row locks (FOR UPDATE, FOR SHARE) are not allowed; SQL access is read only.');
  let inner = scope;
  const ctes = s.withClause?.ctes;
  if (s.withClause) {
    if (s.withClause.recursive) refuse('WITH RECURSIVE is not allowed.');
    const seen = new Set(scope);
    for (const c of Array.isArray(ctes) ? ctes : []) {
      const cte = c?.CommonTableExpr;
      if (!cte) refuse('Only plain WITH queries are allowed.');
      const name = String(cte.ctename ?? '');
      if (VIEWS.has(name)) refuse(`A WITH query cannot be named "${name}": that is one of the views.`);
      if (cte.search_clause || cte.cycle_clause || cte.aliascolnames && !Array.isArray(cte.aliascolnames)) refuse('Only plain WITH queries are allowed.');
      if (!nodeType(cte.ctequery) || nodeType(cte.ctequery) !== 'SelectStmt') refuse('A WITH query must be a SELECT; SQL access is read only.');
      // A non-recursive WITH query sees the ones before it, not itself.
      walk(cte.ctequery, seen);
      walk(cte.aliascolnames, seen);
      seen.add(name);
    }
    inner = seen;
  }
  for (const [key, x] of Object.entries(s)) {
    if (key === 'withClause') continue;
    if ((key === 'larg' || key === 'rarg') && x) { walkSelect(x, inner); continue; }
    walk(x, inner);
  }
}

function checkRelation(r: any, scope: Scope): void {
  if (r.catalogname) refuse('A database name in front of a table is not allowed.');
  const name = String(r.relname ?? '');
  if (r.schemaname) {
    if (r.schemaname !== SCHEMA) refuse(`SQL access reads only the warehouse views; "${r.schemaname}.${name}" is not one of them.`);
    if (!VIEWS.has(name)) refuse(caseHint(name) ?? `"${SCHEMA}.${name}" is not one of the views: ${SQL_VIEWS.join(', ')}.`);
    return;
  }
  if (scope.has(name) || VIEWS.has(name)) return;
  refuse(caseHint(name) ?? `"${name}" is not one of the views you can read: ${SQL_VIEWS.join(', ')}.`);
}

/** A quoted view name in the wrong case ("Deals") names no view; say how to write it. */
function caseHint(name: string): string | null {
  const lower = name.toLowerCase();
  return lower !== name && VIEWS.has(lower)
    ? `"${name}" is not one of the views you can read. A quoted name matches its exact case: write ${lower}.`
    : null;
}

function checkColumn(c: any): void {
  const fields = Array.isArray(c.fields) ? c.fields : [];
  if (fields.length > 3) refuse('A column name has at most three parts (view.column, or root_sql.view.column).');
  const parts = fields.map((f: any) => (f?.String ? String(f.String.sval ?? '') : null));
  if (fields.length === 3 && parts[0] !== SCHEMA) refuse(`SQL access reads only the warehouse views; "${parts[0]}" is another schema.`);
  const last = parts[parts.length - 1];
  if (last && SYSTEM_COLUMNS.has(last)) refuse(`System columns like ${last} are not available.`);
}

function checkFunction(f: any): void {
  const parts = names(f.funcname);
  const name = catalogName(parts);
  if (name === null) refuse(`The function ${parts.join('.')} is not allowed here; only plain built-in functions are.`);
  if (!FUNCTIONS.has(name as string)) refuse(`The function ${name} is not allowed here. SQL access runs aggregates, window functions and a list of common text, date, number, array and JSON functions.`);
  if (f.func_variadic) refuse('VARIADIC calls are not allowed.');
}

function checkOperator(name: unknown): void {
  if (name == null) return;
  if (catalogName(names(name)) === null) refuse('An operator from another schema is not allowed.');
}

function checkType(t: any): void {
  const parts = names(t?.names);
  const name = catalogName(parts);
  if (name === null || !TYPES.has(name)) refuse(`Casting to ${parts.join('.') || 'that type'} is not allowed.`);
  if (t?.setof || t?.pct_type) refuse('That type is not allowed.');
}

function refusalFor(type: string): string {
  if (/Stmt$/.test(type)) return 'Only a SELECT can run here; SQL access is read only.';
  if (type === 'ParamRef') return 'Parameters ($1) are not supported; write the value into the query.';
  if (type === 'RangeTableSample') return 'TABLESAMPLE is not allowed.';
  if (type === 'NamedArgExpr') return 'Named function arguments are not allowed.';
  return `This query uses something SQL access does not allow (${type}).`;
}

/** The byte range one parsed statement covers, as text. libpg-query reports UTF-8 byte offsets. */
function statementText(query: string, stmt: { stmt_location?: number; stmt_len?: number }): string {
  const bytes = Buffer.from(query, 'utf8');
  const start = stmt.stmt_location ?? 0;
  const end = stmt.stmt_len ? start + stmt.stmt_len : bytes.length;
  return bytes.subarray(start, end).toString('utf8').trim();
}

/**
 * Is this one read-only SELECT over the warehouse views? Returns the statement to run (the parsed
 * statement's own text, without a trailing semicolon) or the reason it was refused, in plain words.
 */
export async function validateReadonlySql(query: unknown): Promise<SqlValidation> {
  if (typeof query !== 'string' || !query.trim()) return { ok: false, reason: 'Write a SELECT query.' };
  if (query.length > 20_000) return { ok: false, reason: 'The query is too long (20,000 characters at most).' };
  if (query.includes('\u0000')) return { ok: false, reason: 'The query contains a NUL character.' };
  let tree: any;
  try {
    tree = await parse(query);
  } catch (e) {
    return { ok: false, reason: `The query does not parse: ${String((e as Error)?.message ?? e)}` };
  }
  const stmts = Array.isArray(tree?.stmts) ? tree.stmts : [];
  if (stmts.length !== 1) return { ok: false, reason: stmts.length ? 'Run one statement at a time.' : 'Write a SELECT query.' };
  const stmt = stmts[0];
  if (nodeType(stmt.stmt) !== 'SelectStmt') return { ok: false, reason: 'Only a SELECT can run here; SQL access is read only.' };
  try {
    walk(stmt.stmt, new Set());
  } catch (e) {
    if (e instanceof Refused) return { ok: false, reason: e.message };
    throw e;
  }
  return { ok: true, statement: statementText(query, stmt) };
}
