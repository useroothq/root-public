// The RevOps skills tell an agent which tool to call and with what (GET-1745). A skill that names
// an argument the tool does not take, a value its enum refuses or a find filter the list does not
// honour sends the agent into an error halfway through the job. This reads every `tool { ... }`
// call and every `find` filter written in apps/api/src/systemSkills and checks it against the
// schemas the server actually registers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, buildFindQuery } from '../src/server.js';

const here = dirname(fileURLToPath(import.meta.url));
const SKILLS = join(here, '..', '..', 'api', 'src', 'systemSkills');

const tools = createServer({ toolset: 'all' })._registeredTools;
const names = Object.keys(tools);

function markdownFiles(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? markdownFiles(p) : p.endsWith('.md') ? [p] : [];
  });
}

/** Split "a: 1, b: { c, d }, e" at the commas outside brackets and quotes. */
function topLevelParts(body) {
  const parts = [];
  let depth = 0, quote = null, cur = '';
  for (const ch of body) {
    if (quote) { if (ch === quote) quote = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    if ('{['.includes(ch)) depth++;
    if ('}]'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

const unwrap = (z) => { let d = z?._def; while (d?.innerType) d = d.innerType._def; return d; };
const enumValues = (d) => (d?.values ? (Array.isArray(d.values) ? d.values : Object.values(d.values)) : null);

const files = markdownFiles(SKILLS);
const CALL = new RegExp('`(' + names.join('|') + ')\\s*\\{([^`]*)\\}`', 'g');

test('the skills are found', () => {
  assert.ok(files.length >= 11, `expected the RevOps skills under ${SKILLS}`);
});

test('every tool call in a skill uses arguments and values the tool takes', () => {
  const problems = [];
  let calls = 0;
  for (const file of files) {
    const where = relative(SKILLS, file);
    for (const [, tool, body] of readFileSync(file, 'utf8').matchAll(CALL)) {
      calls++;
      const shape = tools[tool].inputSchema.shape;
      for (const part of topLevelParts(body)) {
        if (part === '...' || part === '') continue;
        const m = /^[a-z_]+$/.test(part) ? [part, part, ''] : part.match(/^"?([a-z_]+)"?\s*:\s*([\s\S]*)$/);
        if (!m) { problems.push(`${where}: ${tool} { ${body.trim()} } cannot be read`); continue; }
        const [, key, value] = m;
        if (!shape[key]) { problems.push(`${where}: ${tool} has no argument "${key}"`); continue; }
        const def = unwrap(shape[key]);
        const literal = value.trim().match(/^"([^"<]+)"$/);
        const allowed = enumValues(def);
        if (literal && allowed && !allowed.includes(literal[1])) {
          problems.push(`${where}: ${tool}.${key} = "${literal[1]}" is not one of ${allowed.join(', ')}`);
        }
      }
    }
  }
  assert.ok(calls > 50, `only ${calls} tool calls found: the pattern stopped matching`);
  assert.deepEqual(problems, []);
});

test('every find call in a skill passes the find tool\'s own filter check', () => {
  const problems = [];
  let finds = 0;
  // `find { kind: "deals" }` with `filters: { status: "open", ... }` (and an optional `sort: "..."`).
  const FIND = /`find \{ kind: "(people|accounts|deals)" \}`(?: and)? with `filters: \{([^`]*)\}`(?: and `sort: "([a-z_]+)"`)?/g;
  for (const file of files) {
    const where = relative(SKILLS, file);
    for (const [, kind, body, sort] of readFileSync(file, 'utf8').matchAll(FIND)) {
      finds++;
      const filters = {};
      for (const part of topLevelParts(body)) {
        const [key, raw = ''] = part.split(/:\s*/);
        const v = raw.trim();
        filters[key.trim()] = v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) ? Number(v) : v.replace(/^"|"$/g, '') || 'x';
      }
      // A placeholder like <days left> stands for a number.
      if (typeof filters.closing_within_days === 'string') filters.closing_within_days = 30;
      const out = buildFindQuery({ kind, filters, sort });
      if (out.error) problems.push(`${where}: find ${kind} ${JSON.stringify(filters)}: ${out.error}`);
    }
  }
  assert.ok(finds > 10, `only ${finds} find calls found: the pattern stopped matching`);
  assert.deepEqual(problems, []);
});
