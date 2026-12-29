// Complaints by customer (GET-1837): friction and bug points grouped by theme, each with how many
// DISTINCT accounts raised it in the window (default this calendar quarter).
// Run: node --test packages/core/test/complaints.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupComplaints, complaintPeriod, complaintsBoard } from '../dist/services/complaints.mjs';

const NOW = Date.parse('2026-11-20T12:00:00Z');

test('this quarter by default: the calendar quarter so far, and the quarter before it', () => {
  const p = complaintPeriod(undefined, NOW);
  assert.equal(p.from, '2026-10-01T00:00:00.000Z');
  assert.equal(p.before, '2026-07-01T00:00:00.000Z');
  assert.equal(p.label, 'quarter');
  assert.equal(complaintPeriod('month', NOW).from, '2026-11-01T00:00:00.000Z');
  assert.equal(complaintPeriod('year', NOW).from, '2026-01-01T00:00:00.000Z');
  assert.equal(complaintPeriod('30d', NOW).from, new Date(NOW - 30 * 86_400_000).toISOString());
});

test('a theme counts distinct accounts in the window: two people at one company are one customer', () => {
  const points = [
    { id: 'b1', topic: 'Setup', text: 'Setup takes days of manual mapping', tags: ['friction'], source_claim_ids: ['f1', 'f2', 'f3', 'f4'] },
    { id: 'b2', topic: 'Setup', text: 'The importer drops custom fields', tags: ['bug'], source_claim_ids: ['f5'] },
    { id: 'b3', topic: 'Reports', text: 'Exports are slow', tags: ['friction'], source_claim_ids: ['f6', 'f7'] },
  ];
  const fact = (id, entity_id, said_at, quote = null) => [id, { id, entity_id, said_at, quote, source_ref: `call:${id}` }];
  const facts = new Map([
    fact('f1', 'p-harbor-1', '2026-10-01', 'Setup took us three days'),   // a date-only day on the first day counts
    fact('f2', 'p-harbor-2', '2026-10-09T00:00:00Z'),            // same company as f1
    fact('f3', 'co-fernpoint', '2026-11-02T00:00:00Z', 'Mapping fields by hand is slow'),
    fact('f4', 'co-lumen', '2026-08-15T00:00:00Z'),               // last quarter: counts before, not now
    fact('f5', 'co-lumen', '2026-11-10T00:00:00Z'),
    fact('f6', 'co-fernpoint', '2026-06-01T00:00:00Z'),           // older than both windows
    fact('f7', 'co-fernpoint', '2026-07-20T00:00:00Z'),
  ]);
  const company = new Map([['p-harbor-1', 'co-harborline'], ['p-harbor-2', 'co-harborline']]);
  const names = new Map([['co-harborline', 'Harborline'], ['co-fernpoint', 'Fernpoint'], ['co-lumen', 'Lumen Labs']]);
  const out = groupComplaints({ points, facts, companyOf: (id) => company.get(id) ?? id, names, period: complaintPeriod('quarter', NOW) });
  assert.equal(out.length, 1, 'Reports was raised only before this quarter');
  const setup = out[0];
  assert.equal(setup.theme, 'Setup');
  assert.equal(setup.accounts, 3, 'Harborline (two people), Fernpoint, Lumen Labs');
  assert.equal(setup.mentions, 4);
  assert.equal(setup.accounts_before, 1);
  assert.deepEqual(setup.kinds.sort(), ['bug', 'friction']);
  assert.deepEqual(setup.account_names.sort(), ['Fernpoint', 'Harborline', 'Lumen Labs']);
  assert.ok(setup.quotes.length >= 1 && setup.quotes[0].ref);
});

test('the board reads friction and bug points and their facts, and totals distinct accounts', async () => {
  const rows = {
    memory_beliefs: [
      { id: 'b1', workspace_id: 'ws', topic_id: 't1', text: 'Setup is slow', tags: ['friction'], source_claim_ids: ['f1', 'f2'], status: 'current', scope_entity_id: null },
      { id: 'b2', workspace_id: 'ws', topic_id: 't2', text: 'Sync failed twice', tags: ['bug'], source_claim_ids: ['f2'], status: 'current', scope_entity_id: null },
      { id: 'b3', workspace_id: 'ws', topic_id: 't2', text: 'Love the reports', tags: ['praise'], source_claim_ids: ['f1'], status: 'current', scope_entity_id: null },
      // One member's private point: never in the team's counts.
      { id: 'b4', workspace_id: 'ws', topic_id: 't3', text: 'Export is broken', tags: ['bug'], source_claim_ids: ['f1'], status: 'current', scope_entity_id: null, audience: 'personal:u2' },
    ],
    memory_topics: [{ id: 't1', workspace_id: 'ws', name: 'Setup' }, { id: 't2', workspace_id: 'ws', name: 'Sync' }, { id: 't3', workspace_id: 'ws', name: 'Export' }],
    claims: [
      { id: 'f1', workspace_id: 'ws', entity_id: 'co-harborline', valid_from: '2026-10-01T00:00:00+00:00', value: { content: 'setup slow', metadata: { quote: 'it took a week' } } },
      { id: 'f2', workspace_id: 'ws', entity_id: 'co-fernpoint', valid_from: '2026-11-01T00:00:00Z', value: { content: 'sync failed', metadata: {} } },
    ],
    companies: [{ id: 'co-harborline', workspace_id: 'ws', name: 'Harborline' }, { id: 'co-fernpoint', workspace_id: 'ws', name: 'Fernpoint' }],
    contacts: [],
  };
  const db = fakeDb(rows);
  const b = await complaintsBoard(db, 'ws', { now: NOW });
  assert.deepEqual(b.complaints.map(c => [c.theme, c.accounts]).sort(), [['Setup', 2], ['Sync', 1]]);
  assert.equal(b.totals.accounts, 2, 'distinct across themes');
  assert.equal(b.period.label, 'quarter');
});

// GET-1840: facts filed in friction or bug themes group by theme, finer than the topic; a fact in no
// theme keeps its topic. The board reads claim_themes and fact_themes, and names the theme's id.
test('themes feed the board: a topic\'s facts split by theme, unthemed facts keep the topic', async () => {
  const { pointsByTheme } = await import('../dist/services/complaints.mjs');
  const points = [{ id: 'b1', topic: 'Onboarding', text: 'Onboarding is slow and the importer breaks', tags: ['friction'], source_claim_ids: ['f1', 'f2', 'f3'] }];
  const themeOf = new Map([['f1', { id: 'th-setup', name: 'Setup takes longer than promised' }], ['f2', { id: 'th-setup', name: 'Setup takes longer than promised' }]]);
  const split = pointsByTheme(points, themeOf);
  assert.deepEqual(split.map(p => [p.topic, p.theme_id, p.source_claim_ids]), [
    ['Setup takes longer than promised', 'th-setup', ['f1', 'f2']],
    ['Onboarding', null, ['f3']],
  ]);
  assert.equal(pointsByTheme(points, new Map()), points, 'no themes: the points as they were');

  const rows = {
    memory_beliefs: [{ id: 'b1', workspace_id: 'ws', topic_id: 't1', text: 'Onboarding is slow', tags: ['friction'], source_claim_ids: ['f1', 'f2', 'f3'], status: 'current', scope_entity_id: null }],
    memory_topics: [{ id: 't1', workspace_id: 'ws', name: 'Onboarding' }],
    claims: [
      { id: 'f1', workspace_id: 'ws', entity_id: 'co-harborline', valid_from: '2026-10-02T00:00:00Z', value: { metadata: {} } },
      { id: 'f2', workspace_id: 'ws', entity_id: 'co-fernpoint', valid_from: '2026-10-03T00:00:00Z', value: { metadata: {} } },
      { id: 'f3', workspace_id: 'ws', entity_id: 'co-fernpoint', valid_from: '2026-10-04T00:00:00Z', value: { metadata: {} } },
    ],
    claim_themes: [
      { workspace_id: 'ws', claim_id: 'f1', category: 'friction', theme_id: 'th-setup' },
      { workspace_id: 'ws', claim_id: 'f2', category: 'friction', theme_id: 'th-setup' },
      { workspace_id: 'ws', claim_id: 'f2', category: 'pain', theme_id: 'th-pain' },
    ],
    fact_themes: [{ id: 'th-setup', workspace_id: 'ws', name: 'Setup takes longer than promised' }, { id: 'th-pain', workspace_id: 'ws', name: 'A pain theme' }],
    companies: [{ id: 'co-harborline', workspace_id: 'ws', name: 'Harborline' }, { id: 'co-fernpoint', workspace_id: 'ws', name: 'Fernpoint' }],
    contacts: [],
  };
  const db = fakeDb(rows);
  const b = await complaintsBoard(db, 'ws', { now: NOW });
  assert.deepEqual(b.complaints.map(c => [c.theme, c.theme_id ?? null, c.accounts]), [
    ['Setup takes longer than promised', 'th-setup', 2],
    ['Onboarding', null, 1],
  ]);
  assert.equal(b.totals.accounts, 2);
});

// GET-1846: the board counts themed complaint facts directly, so a workspace whose reader files each
// fact under a theme reads the real complaints, not only the Pulse points' topics.
// A fake Supabase that reads JSON paths (value->metadata->>side) and pages. Whole rows come back, so
// every column the board selects is checked against supabase/schema.sql by hand (claims, claim_themes,
// fact_themes, entity_list_rows, companies, contacts, memory_beliefs, memory_topics).
function fakeDb(rows) {
  const col = (r, c) => {
    const parts = String(c).split(/->>?/);
    let v = r[parts[0]];
    for (const p of parts.slice(1)) v = v == null ? undefined : v[p];
    return v === undefined ? null : v;
  };
  return { from: (t) => {
    const fs = [];
    let span = null;
    const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (c, v) => { fs.push(r => col(r, c) === v); return q; },
      is: (c, v) => { fs.push(r => col(r, c) === v); return q; },
      in: (c, vs) => { fs.push(r => vs.includes(col(r, c))); return q; },
      gte: (c, v) => { fs.push(r => col(r, c) != null && String(col(r, c)) >= v); return q; },
      like: (c, p) => { const re = new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/%/g, '.*')}$`); fs.push(r => re.test(String(col(r, c) ?? ''))); return q; },
      contains: (c, vs) => { fs.push(r => vs.every(v => (col(r, c) ?? []).includes(v))); return q; },
      not: (c, op, v) => { fs.push(r => (op === 'is' ? col(r, c) !== v : true)); return q; },
      range: (a, b) => { span = [a, b]; return q; },
      then: (res, rej) => {
        let out = (rows[t] ?? []).filter(r => fs.every(f => f(r)));
        if (span) out = out.slice(span[0], span[1] + 1);
        return Promise.resolve({ data: out, error: null }).then(res, rej);
      },
    };
    return q;
  } };
}

test('themed complaint facts count by theme and distinct customer account; our words and prospects\' pains never count', async () => {
  const fact = (id, entity_id, said, category, content, extra = {}) => ({
    id, workspace_id: 'ws', entity_id, property: `note.${category}`, invalid_at: null, valid_from: said, computed_at: said,
    value: { category, content, metadata: { quote: content, source_ref: `call:${id}`, ...extra } },
  });
  const rows = {
    memory_beliefs: [], memory_topics: [],
    claims: [
      // Two customers, one theme: setup took longer than promised.
      fact('f1', 'p-dana', '2026-10-06T10:00:00Z', 'pain', 'Setup took two weeks longer than promised'),
      fact('f2', 'co-fernpoint', '2026-11-03T10:00:00Z', 'pain', 'The first week of setup was a slog'),
      // A requirement that says something broke: a complaint.
      fact('f3', 'co-fernpoint', '2026-11-04T10:00:00Z', 'requirement', 'The CRM sync stopped silently three times'),
      // A requirement that is only a wish: not a complaint.
      fact('f4', 'co-harborline', '2026-11-05T10:00:00Z', 'requirement', 'They need SSO before the next renewal'),
      // A prospect's pain in the same theme: not a customer, not a complaint.
      fact('f5', 'co-lumen', '2026-11-06T10:00:00Z', 'pain', 'Setup with their current vendor took months'),
      // Our own side, in the same theme: never counts.
      fact('f6', 'co-harborline', '2026-11-07T10:00:00Z', 'pain', 'We promised setup in a week', { side: 'ours' }),
      fact('f8', 'co-harborline', '2026-11-08T10:00:00Z', 'our_reply', 'Told them setup gets faster with the importer'),
      // Last quarter, same theme: counts before, not now.
      fact('f7', 'co-fernpoint', '2026-08-10T10:00:00Z', 'pain', 'Onboarding dragged on'),
    ],
    claim_themes: [
      { workspace_id: 'ws', claim_id: 'f1', category: 'pain', theme_id: 'th-setup', via: 'reader' },
      { workspace_id: 'ws', claim_id: 'f2', category: 'pain', theme_id: 'th-setup', via: 'reader' },
      { workspace_id: 'ws', claim_id: 'f3', category: 'requirement', theme_id: 'th-sync', via: 'reader' },
      { workspace_id: 'ws', claim_id: 'f4', category: 'requirement', theme_id: 'th-sso', via: 'reader' },
      { workspace_id: 'ws', claim_id: 'f5', category: 'pain', theme_id: 'th-setup', via: 'reader' },
      { workspace_id: 'ws', claim_id: 'f6', category: 'pain', theme_id: 'th-setup', via: 'reader' },
      { workspace_id: 'ws', claim_id: 'f8', category: 'friction', theme_id: 'th-setup-friction', via: 'embedding' },
      { workspace_id: 'ws', claim_id: 'f7', category: 'pain', theme_id: 'th-setup', via: 'embedding' },
    ],
    fact_themes: [
      { id: 'th-setup', workspace_id: 'ws', category: 'pain', name: 'Setup takes longer than promised', merged_into: null },
      { id: 'th-setup-friction', workspace_id: 'ws', category: 'friction', name: 'Setup is slow', merged_into: null },
      { id: 'th-sync', workspace_id: 'ws', category: 'requirement', name: 'CRM sync fails silently', merged_into: null },
      { id: 'th-sso', workspace_id: 'ws', category: 'requirement', name: 'SSO', merged_into: null },
    ],
    // Harborline and Fernpoint are customers (a won deal, a customer stage); Lumen Labs is a prospect.
    entity_list_rows: [
      { workspace_id: 'ws', kind: 'account', entity_id: 'co-harborline', won_deals: 1, stage: null, cs: null },
      { workspace_id: 'ws', kind: 'account', entity_id: 'co-fernpoint', won_deals: 0, stage: 'client', cs: null },
      { workspace_id: 'ws', kind: 'account', entity_id: 'co-lumen', won_deals: 0, stage: 'evaluating', cs: null },
    ],
    companies: [
      { id: 'co-harborline', workspace_id: 'ws', name: 'Harborline' },
      { id: 'co-fernpoint', workspace_id: 'ws', name: 'Fernpoint' },
      { id: 'co-lumen', workspace_id: 'ws', name: 'Lumen Labs' },
    ],
    contacts: [{ id: 'p-dana', workspace_id: 'ws', company_id: 'co-harborline' }],
  };
  const b = await complaintsBoard(fakeDb(rows), 'ws', { now: NOW });
  assert.deepEqual(b.complaints.map(c => [c.theme, c.theme_id, c.accounts, c.mentions]), [
    ['Setup takes longer than promised', 'th-setup', 2, 2],
    ['CRM sync fails silently', 'th-sync', 1, 1],
  ]);
  const setup = b.complaints[0];
  assert.deepEqual(setup.account_names.sort(), ['Fernpoint', 'Harborline']);
  assert.equal(setup.accounts_before, 1, 'Fernpoint said it last quarter too');
  assert.deepEqual(setup.quotes.map(q => q.text).sort(), ['Setup took two weeks longer than promised', 'The first week of setup was a slog']);
  assert.ok(setup.quotes.every(q => q.ref?.startsWith('call:')));
  assert.equal(setup.share_of_complaining_accounts_pct, 100);
  assert.deepEqual(b.totals, { themes: 2, accounts: 2, mentions: 3 });
});

test('a customer\'s complaint about our product kept as a claim about us counts under its theme (GET-1859)', async () => {
  const about = (id, company_id, kind, theme_id, extra = {}) => ({ id, workspace_id: 'ws', company_id, contact_id: null, home: 'our_product', kind,
    content: `${kind} said by ${company_id}`, quote: `words of ${id}`, quote_private: false, source_ref: `source://gmail/${id}`, occurred_at: '2026-11-02T10:00:00Z',
    retired_at: null, theme_id, ...extra });
  const rows = {
    memory_beliefs: [], memory_topics: [],
    claims: [{ id: 'f1', workspace_id: 'ws', entity_id: 'co-harborline', property: 'note.pain', invalid_at: null, valid_from: '2026-10-06T10:00:00Z', computed_at: '2026-10-06T10:00:00Z',
      value: { category: 'pain', content: 'Setup took two weeks longer than promised', metadata: { quote: 'two weeks', source_ref: 'call:f1' } } }],
    claim_themes: [{ workspace_id: 'ws', claim_id: 'f1', category: 'pain', theme_id: 'th-setup', via: 'reader' }],
    fact_themes: [
      { id: 'th-setup', workspace_id: 'ws', category: 'concept', name: 'Setup takes longer than promised', merged_into: null },
      { id: 'th-setup-old', workspace_id: 'ws', category: 'concept', name: 'Slow first week', merged_into: 'th-setup' },
      { id: 'th-sync', workspace_id: 'ws', category: 'concept', name: 'CRM sync fails silently', merged_into: null },
    ],
    about_us_claims: [
      // Two more customers on setup, one through a merged theme, one with private words.
      about('a1', 'co-fernpoint', 'setup', 'th-setup-old'),
      about('a2', 'co-pearl', 'friction', 'th-setup', { quote_private: true }),
      // A bug of its own theme.
      about('a3', 'co-fernpoint', 'bug', 'th-sync'),
      // Never counted: a prospect, a wish, no theme yet, retired, last year.
      about('a4', 'co-lumen', 'bug', 'th-sync'),
      about('a5', 'co-harborline', 'feature', 'th-sync'),
      about('a6', 'co-harborline', 'bug', null),
      about('a7', 'co-harborline', 'bug', 'th-sync', { retired_at: '2026-11-10T00:00:00Z' }),
      about('a8', 'co-harborline', 'bug', 'th-sync', { occurred_at: '2025-11-02T10:00:00Z' }),
    ],
    entity_list_rows: [
      { workspace_id: 'ws', kind: 'account', entity_id: 'co-harborline', won_deals: 1, stage: null, cs: null },
      { workspace_id: 'ws', kind: 'account', entity_id: 'co-fernpoint', won_deals: 1, stage: null, cs: null },
      { workspace_id: 'ws', kind: 'account', entity_id: 'co-pearl', won_deals: 0, stage: 'client', cs: null },
      { workspace_id: 'ws', kind: 'account', entity_id: 'co-lumen', won_deals: 0, stage: 'evaluating', cs: null },
    ],
    companies: [
      { id: 'co-harborline', workspace_id: 'ws', name: 'Harborline' }, { id: 'co-fernpoint', workspace_id: 'ws', name: 'Fernpoint' },
      { id: 'co-pearl', workspace_id: 'ws', name: 'Pearl Works' }, { id: 'co-lumen', workspace_id: 'ws', name: 'Lumen Labs' },
    ],
    contacts: [],
  };
  const b = await complaintsBoard(fakeDb(rows), 'ws', { now: NOW });
  assert.deepEqual(b.complaints.map(c => [c.theme, c.theme_id, c.accounts, c.mentions]), [
    ['Setup takes longer than promised', 'th-setup', 3, 3],
    ['CRM sync fails silently', 'th-sync', 1, 1],
  ]);
  assert.deepEqual(b.complaints[0].account_names.sort(), ['Fernpoint', 'Harborline', 'Pearl Works']);
  const texts = b.complaints[0].quotes.map(q => q.text);
  assert.ok(!texts.includes('words of a2'), 'private words stay private');
  assert.deepEqual(b.totals, { themes: 2, accounts: 3, mentions: 4 });
  // A workspace without the column yet reads as before.
  const old = { ...rows, about_us_claims: undefined };
  assert.deepEqual((await complaintsBoard(fakeDb(old), 'ws', { now: NOW })).complaints.map(c => c.accounts), [1]);
});

test('nothing themed: the board reads the Pulse topics exactly as before', async () => {
  const rows = {
    memory_beliefs: [{ id: 'b1', workspace_id: 'ws', topic_id: 't1', text: 'Setup is slow', tags: ['friction'], source_claim_ids: ['f1', 'f2'], status: 'current', scope_entity_id: null }],
    memory_topics: [{ id: 't1', workspace_id: 'ws', name: 'Setup' }],
    claims: [
      { id: 'f1', workspace_id: 'ws', entity_id: 'co-harborline', property: 'note.general', invalid_at: null, valid_from: '2026-10-02T00:00:00Z', value: { category: 'general', content: 'setup slow', metadata: {} } },
      { id: 'f2', workspace_id: 'ws', entity_id: 'co-fernpoint', property: 'note.pain', invalid_at: null, valid_from: '2026-10-03T00:00:00Z', value: { category: 'pain', content: 'setup slow', metadata: {} } },
    ],
    claim_themes: [], fact_themes: [],
    entity_list_rows: [{ workspace_id: 'ws', kind: 'account', entity_id: 'co-fernpoint', won_deals: 2 }],
    companies: [{ id: 'co-harborline', workspace_id: 'ws', name: 'Harborline' }, { id: 'co-fernpoint', workspace_id: 'ws', name: 'Fernpoint' }],
    contacts: [],
  };
  const b = await complaintsBoard(fakeDb(rows), 'ws', { now: NOW });
  assert.deepEqual(b.complaints.map(c => [c.theme, c.theme_id ?? null, c.accounts, c.mentions]), [['Setup', null, 2, 2]]);
  assert.equal(b.totals.accounts, 2);
});

test('a requirement is a complaint only when its words say something broke, and only from a customer', async () => {
  const { isComplaintFact, saysItBroke } = await import('../dist/services/complaints.mjs');
  for (const s of ['The CRM sync stopped silently three times', 'The export breaks on large files', 'Forecast numbers are wrong', 'The importer dropped custom fields', 'Sign-in failed twice this week']) assert.ok(saysItBroke(s), s);
  for (const s of ['They need SSO before the next renewal', 'Wants drag and drop reports', 'A one-stop view of the account', 'The sync must never fail']) assert.ok(!saysItBroke(s), s);
  const req = { category: 'requirement', content: 'The CRM sync stopped silently three times', metadata: {} };
  assert.equal(isComplaintFact({ value: req, customer: true }), true);
  assert.equal(isComplaintFact({ value: req, customer: false }), false, 'a prospect\'s words are not a complaint');
  assert.equal(isComplaintFact({ value: { category: 'pain', content: 'Setup was slow', metadata: { side: 'ours' } }, customer: true }), false);
  assert.equal(isComplaintFact({ value: { category: 'our_reply', content: 'We said setup is faster now' }, tagged: true }), false);
  assert.equal(isComplaintFact({ value: { category: 'general', content: 'The export is slow' }, tagged: true }), true);
  assert.equal(isComplaintFact({ value: { category: 'goal', content: 'Cut setup time' }, customer: true }), false);
});

test('a customer requirement that says it gets in their way is a complaint; a plain wish is not (GET-1890)', async () => {
  const { isComplaintFact, getsInTheWay } = await import('../dist/services/complaints.mjs');
  for (const s of ['Slack posts every task completion; people have started muting the channel', 'The reminders are too chatty', 'Too many emails, the team gave up on them', 'Nobody reads the digest']) assert.ok(getsInTheWay(s), s);
  for (const s of ['Wants drag and drop reports', 'They need SSO before the next renewal', 'Wants Slack to show only exceptions']) assert.ok(!getsInTheWay(s), s);
  const req = (content) => ({ value: { category: 'requirement', content }, customer: true });
  assert.equal(isComplaintFact(req('Slack posts every task completion; people have started muting the channel')), true);
  assert.equal(isComplaintFact(req('Wants drag and drop reports')), false);
  assert.equal(isComplaintFact({ ...req('Slack is too chatty'), customer: false }), false, 'only a customer');
});
