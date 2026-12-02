// Every detail read writes to the Views log (GET-1220), and a new one can't be missed by default.
//
// The files below are the ones that open a record, a document, a page or a call. Every GET they
// serve that names one thing (a `:param` in its path, or listed here) is either LOGGED, and its
// handler calls logView, or NOT_LOGGED with the reason. A new detail route in one of these files
// fails until it is put in one list or the other. The in-app agent's read tools are checked the
// same way against AGENT_VIEW_TOOLS.
//
// Run: cd apps/api && node --test tests/viewLogCoverage.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_VIEW_TOOLS } from '../src/lib/viewLog.mjs';

const src = new URL('../src', import.meta.url).pathname;

// file → the GET paths whose handler must call logView.
const LOGGED = {
  'routes/api/companies.mjs': ['/:id/activity-and-memory', '/:id/graph', '/:id/detail', '/:id/deals/:dealId'],
  'routes/api/contacts.mjs': ['/:id'],
  'routes/v2/accounts.mjs': ['/:id'],
  'routes/v2/people.mjs': ['/:id'],
  'routes/v2/companyDocuments.mjs': ['/:id'],
  'routes/v2/documents.mjs': ['/:id'],
  'routes/api/fields.mjs': ['/records/:object', '/history/:id', '/notes/:id', '/calls/:id'],
  'routes/api/context.mjs': ['/library'],
  'cloud/routes/api/brains.mjs': ['/:slug/page'],
  'cloud/routes/v2/brains.mjs': ['/:slug/page', '/page'],
  'cloud/routes/api/meetings.mjs': ['/detail'],
  'cloud/routes/api/meetingBot.mjs': ['/calls/:id/transcript'],
};

// file → path → why opening it is not a view of its own.
const NOT_LOGGED = {
  'routes/api/companies.mjs': {
    '/deal-home/:dealId': 'resolves where a deal lives; the page it lands on reads /:id/deals/:dealId, which logs',
    '/:id/signals': 'a panel of the account page; the account open is logged by /:id/detail',
    '/:id/intel-timeline': 'a panel of the account page',
    '/:id/account-health': 'a panel of the account page',
    '/:id/account-health-trend': 'a panel of the account page',
    '/:id/deals': 'the Deals tab list of an account already logged as opened',
  },
  'routes/api/contacts.mjs': { '/enrich-progress/:jobId': 'a job, not a record', '/:id/emails': 'the edit dialog on the person page; the record open is logged by /:id' },
  'routes/v2/accounts.mjs': {
    '/:id/outlook': 'a derived forecast number, not the record',
    '/:id/signals': 'what changed lately; the record read is /:id',
  },
  'routes/api/fields.mjs': {
    '/targets/:object': 'the picker for a link field: names only, a list for choosing',
    '/views/:object': 'saved table views, not records',
  },
  'routes/api/context.mjs': { '/files/:fileId/versions': 'version metadata; the page itself comes with /library' },
  'cloud/routes/api/brains.mjs': {
    '/:slug': 'the brain index (page names), not a page',
    '/:slug/search': 'a search, not an open',
  },
  'cloud/routes/v2/brains.mjs': {
    '/:slug': 'the brain index (page names), not a page',
    '/:slug/search': 'a search, not an open',
  },
};

const read = (file) => readFileSync(join(src, file), 'utf8');
const GET = /\b\w*[rR]outer\.get\(\s*'([^']+)'([^\n]*)/g;
const NEXT_ROUTE = /\n\s*(?:\w*[rR]outer\.(?:get|post|put|patch|delete|use)\(|const \w+ = wrap\()/g;

/** The text of the handler for `path` in `text`: inline after the route, or the named const it points at. */
function handlerOf(text, path) {
  const at = text.indexOf(`.get('${path}'`);
  if (at === -1) return null;
  const line = text.slice(at, text.indexOf('\n', at));
  const named = /,\s*(\w+)\);\s*$/.exec(line);
  const start = named ? text.indexOf(`const ${named[1]} =`) : at;
  if (start === -1) return null;
  NEXT_ROUTE.lastIndex = start + 1;
  const next = NEXT_ROUTE.exec(text);
  return text.slice(start, next ? next.index : text.length);
}

test('every logged detail read calls logView', () => {
  for (const [file, paths] of Object.entries(LOGGED)) {
    const text = read(file);
    for (const path of paths) {
      const body = handlerOf(text, path);
      assert.ok(body, `${file}: no GET ${path}`);
      assert.match(body, /\blogView\(/, `${file}: GET ${path} opens something and doesn't log it (GET-1220)`);
    }
  }
});

test('a detail GET in these files is logged or says why not', () => {
  for (const file of Object.keys(LOGGED)) {
    const text = read(file);
    for (const [, path] of text.matchAll(GET)) {
      const detail = path.includes(':') || LOGGED[file].includes(path);
      if (!detail) continue;
      const known = LOGGED[file].includes(path) || Object.hasOwn(NOT_LOGGED[file] ?? {}, path);
      assert.ok(known, `${file}: GET ${path} reads one thing. Log it with logView (LOGGED) or say why not (NOT_LOGGED).`);
    }
  }
});

test('every NOT_LOGGED route still exists, so the list stays honest', () => {
  for (const [file, paths] of Object.entries(NOT_LOGGED)) {
    const text = read(file);
    for (const path of Object.keys(paths)) assert.ok(text.includes(`.get('${path}'`), `${file}: GET ${path} is gone; drop it from NOT_LOGGED`);
  }
});

test("the in-app agent logs its reads: every logged tool exists, and executeTool calls the logger", () => {
  const agent = read('cloud/lib/playgroundAgent.mjs');
  for (const tool of AGENT_VIEW_TOOLS) assert.ok(agent.includes(`case '${tool}'`), `agent has no tool ${tool}`);
  const exec = agent.slice(agent.indexOf('export async function executeTool('), agent.indexOf('async function executeToolInner('));
  assert.match(exec, /logAgentToolViews\(/, 'executeTool must log what its read tools opened');
});
