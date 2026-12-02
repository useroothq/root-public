// Account and person summaries (GET-1255): what they are written from, and which accounts the
// restart-proof catch-up picks up.
//
// Run: node --test apps/worker/tests/summaryInputs.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isSummaryFact, summaryFacts, teamPulse, factLine, contactSummaryPrompt, accountsBehind, PRODUCT_REQUEST_RULE,
} from '../src/signals/summaryInputs.mjs';
import { accountsNeedingSummary } from '../src/signals/companySummary.mjs';

const fact = (over = {}) => ({
  content: 'Wants follow-ups logged in HubSpot', category: 'goal', source: 'signal_extraction',
  intel: true, metadata: {}, said_at: '2026-11-01T10:00:00Z', ...over,
});

test('every writer counts: a meeting reader\'s, an agent\'s and a person\'s facts are summary facts', () => {
  for (const source of ['signal_extraction', 'fellow', 'agent', 'manual', 'fireflies']) {
    assert.equal(isSummaryFact(fact({ source })), true, source);
  }
});

test('bookkeeping is not a fact: documents, non-intel notes, empty content', () => {
  assert.equal(isSummaryFact(fact({ metadata: { doc_type: 'meeting_notes' } })), false);
  assert.equal(isSummaryFact(fact({ intel: false })), false);
  assert.equal(isSummaryFact(fact({ content: '   ' })), false);
});

test('facts come newest first, capped', () => {
  const out = summaryFacts([
    fact({ content: 'old', said_at: '2026-09-01T00:00:00Z' }),
    fact({ content: 'new', said_at: '2026-11-05T00:00:00Z' }),
    fact({ content: 'mid', said_at: '2026-10-01T00:00:00Z' }),
  ], 2);
  assert.deepEqual(out.map(f => f.content), ['new', 'mid']);
});

test('a fact line carries its category, its date and who said it', () => {
  const line = factLine(fact({ metadata: { voiced_by_contact_id: 'p1' } }), new Map([['p1', 'Rowan Hale']]));
  assert.match(line, /^- \[goal\] Wants follow-ups logged in HubSpot \(said by Rowan Hale\) \(Nov 1, 2026\)$/);
});

test('the person prompt states the stage, title and company, so the model does not guess them', () => {
  const p = contactSummaryPrompt({ name: 'Rowan Hale', title: 'CTO', company: 'Harborline', stage: 'negotiation', facts: [fact()] });
  assert.match(p, /Known: Rowan Hale is CTO at Harborline\. Pipeline stage: negotiation\./);
  assert.match(p, /take the stage and the relationship as given/);
  assert.ok(p.includes(PRODUCT_REQUEST_RULE), 'a request about our product is named as a request');
  assert.match(p, /Stored facts, newest first:\n- \[goal\]/);
});

test('the person summary is a portrait, read from their pulse, never a count of meetings (GET-1281)', () => {
  const p = contactSummaryPrompt({ name: 'Rowan Hale', us: 'Harborline', pulse: [{ topic: 'Work status', text: 'On a visa until June' }], actLines: '- Rowan Hale sent — email (Nov 3)' });
  assert.match(p, /portrait of Rowan Hale for anyone at Harborline/);
  assert.match(p, /never list or count meetings/);
  assert.match(p, /What we know about Rowan Hale, by topic:\n- Work status: On a visa until June/);
  assert.match(p, /Recent activity \(for the last sentence only\)/);
});

test('someone off the sales track is never given a stage', () => {
  const p = contactSummaryPrompt({ name: 'Avery Lund', stage: 'discovery', offSale: { label: 'an investor' } });
  assert.doesNotMatch(p, /Pipeline stage/);
  assert.match(p, /Avery Lund is an investor to us, not a buyer/);
});

test('catch-up: an account with no summary, or one older than its newest fact, is behind', () => {
  const rows = [
    { workspace_id: 'w', entity_id: 'p1', computed_at: '2026-11-05T00:00:00Z' },   // person at c1
    { workspace_id: 'w', entity_id: 'c2', computed_at: '2026-11-04T00:00:00Z' },   // on the company
    { workspace_id: 'w', entity_id: 'p3', computed_at: '2026-11-03T00:00:00Z' },   // person at c3
    { workspace_id: 'w', entity_id: 'p9', computed_at: '2026-11-03T00:00:00Z' },   // no company: skipped
  ];
  const out = accountsBehind(rows, {
    companyOf: new Map([['p1', 'c1'], ['p3', 'c3']]),
    companyIds: new Set(['c2']),
    summaryAt: new Map([['c1', '2026-11-01T00:00:00Z'], ['c3', '2026-11-06T00:00:00Z']]),
  });
  assert.deepEqual(out.map(a => a.companyId), ['c1', 'c2'], 'c1 is stale, c2 has none, c3 is current');
});

test('catch-up reads live note facts in the window, and their accounts\' summary times', async () => {
  const seen = [];
  const answer = {
    claims_notes: [{ workspace_id: 'w', entity_id: 'p1', computed_at: '2026-11-05T00:00:00Z' }],
    companies: [],
    contacts: [{ id: 'p1', company_id: 'c1' }],
    claims_summary: [],
  };
  const sb = {
    from(table) {
      const q = { table, filters: [] };
      const b = {
        select: () => b,
        like: (c, v) => { q.filters.push(['like', c, v]); return b; },
        is: (c, v) => { q.filters.push(['is', c, v]); return b; },
        gte: (c, v) => { q.filters.push(['gte', c, v]); return b; },
        in: (c, v) => { q.filters.push(['in', c, v]); return b; },
        eq: (c, v) => { q.filters.push(['eq', c, v]); return b; },
        not: () => b, limit: () => b,
        then: (ok) => {
          seen.push(q);
          const key = table === 'claims'
            ? (q.filters.some(([op, c]) => op === 'like' && c === 'property') ? 'claims_notes' : 'claims_summary')
            : table;
          return Promise.resolve({ data: answer[key] ?? [], error: null }).then(ok);
        },
      };
      return b;
    },
  };
  const out = await accountsNeedingSummary(sb, '2026-10-28T00:00:00Z');
  assert.deepEqual(out.map(a => a.companyId), ['c1']);
  const notes = seen.find(q => q.table === 'claims' && q.filters.some(([op]) => op === 'like'));
  assert.ok(notes.filters.some(([op, c, v]) => op === 'is' && c === 'invalid_at' && v === null), 'live facts only');
  assert.ok(notes.filters.some(([op, c, v]) => op === 'gte' && c === 'computed_at' && v === '2026-10-28T00:00:00Z'));
});

test('a Pulse point built on a personal call stays out of the team-read summary (GET-1282)', () => {
  const b = (text, ids) => ({ text, source_claim_ids: ids, memory_topics: { name: 'T' } });
  const out = teamPulse([b('shared point', ['a']), b('mixed point', ['a', 'p']), b('personal point', ['p']), b('gone point', ['x'])],
    new Set(['a', 'p']), new Set(['p']));
  assert.deepEqual(out.map(p => p.text), ['shared point']);
});

test('a teammate is written as one of us, never as a buyer (GET-1282)', () => {
  const p = contactSummaryPrompt({ name: 'Rhea Sethi', stage: 'discovery', offSale: { label: 'Teammate', team: true }, us: 'Root' });
  assert.match(p, /on Root's own team/);
  assert.match(p, /someone who wants to join/);
  assert.doesNotMatch(p, /Pipeline stage/);
});

// GET-1316: a transcript heard "YHA" for Fernpointcap and the summary kept it. The summary is told the
// spellings we keep, and that a misheard one is the company under Known.
test('the summary is given the names as we spell them, once each', async () => {
  const { contactSummaryPrompt, spellings } = await import('../src/signals/summaryInputs.mjs');
  assert.deepEqual(spellings(['Harborline', ' harborline ', 'Fernpoint', null, 'X', 'Rowan Pike']), ['Harborline', 'Fernpoint', 'Rowan Pike']);
  const p = contactSummaryPrompt({ name: 'Rowan Pike', title: 'Partner', company: 'Harborline', names: ['Harborline', 'Fernpoint'] });
  assert.match(p, /mishear names\. Spell people and companies as they are written here: Harborline, Fernpoint\./);
  assert.match(p, /Known: Rowan Pike is Partner at Harborline\./);
  assert.doesNotMatch(contactSummaryPrompt({ name: 'Rowan Pike' }), /mishear/);
});
