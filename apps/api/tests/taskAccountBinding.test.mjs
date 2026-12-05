import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bindAccount, taskProvenance, ownerLabel } from '../src/routes/api/tasks.mjs';

// Which account a task belongs to. Pure: no DB.
//
// The bug this protects against is counter-intuitive, so it is worth stating plainly. The worklist
// groups tasks by `company`, and the old code read the `company` CLAIM to fill it. A person has
// that claim. A COMPANY entity does not — its name lives in `name` — so every task filed on the
// account itself came back with a null company and fell into one shared, unclickable "No account"
// card. On one large workspace that was about one open task in seven, and every one was a meeting commitment, which
// GET-357 says belong on the company. The tasks bound most CORRECTLY were the ones shown worst.

test('a task on a company entity names that company — this is the whole bug', () => {
  const bound = bindAccount({
    entityId: 'e-calder',
    entityType: 'company',
    claims: { name: 'Calder Ridge RV' },
  });
  assert.equal(bound.company, 'Calder Ridge RV', 'not null — this is what the worklist groups on');
  assert.equal(bound.company_id, 'e-calder', 'and the card can link to it');
  assert.equal(bound.account, null, 'there is no person here, and pretending otherwise invents one');
});

test('a task on a person names the person and their company', () => {
  const bound = bindAccount({
    entityId: 'e-wilfred',
    entityType: 'person',
    claims: { first_name: 'Wilfred', last_name: 'Annesley', company: 'Calder Ridge RV' },
    companyId: 'e-calder',
  });
  assert.deepEqual(bound, { account: 'Wilfred Annesley', company: 'Calder Ridge RV', company_id: 'e-calder' });
});

test('a company that merely repeats the person is dropped, not shown twice', () => {
  // A bad enrichment claim. "Jordan Lee · Jordan Lee" is that bug showing through.
  const bound = bindAccount({
    entityId: 'e-jordan',
    entityType: 'person',
    claims: { name: 'Jordan Lee', company: '  jordan lee ' },
  });
  assert.equal(bound.account, 'Jordan Lee');
  assert.equal(bound.company, null);
});

test('a person with no company is unbound, and says so by leaving it null', () => {
  const bound = bindAccount({ entityId: 'e-x', entityType: 'person', claims: { first_name: 'Tobiah' } });
  assert.deepEqual(bound, { account: 'Tobiah', company: null, company_id: null });
});

test('an entity we know nothing about does not throw', () => {
  for (const claims of [null, undefined, {}]) {
    const bound = bindAccount({ entityId: 'e-x', entityType: undefined, claims });
    assert.deepEqual(bound, { account: null, company: null, company_id: null });
  }
});

test('a company with no name claim still binds its id, so the row is not orphaned', () => {
  const bound = bindAccount({ entityId: 'e-nameless', entityType: 'company', claims: {} });
  assert.equal(bound.company, null);
  assert.equal(bound.company_id, 'e-nameless');
});

// ── provenance ────────────────────────────────────────────────────────────────
//
// The quote is the answer to "where is this task coming from". It has been written by every
// extractor since the beginning and read by nothing, which is why a task on screen was a bare
// sentence you had to take on faith.

test('the quote comes through, trimmed', () => {
  const p = taskProvenance({ quote: '  Please provide the five-digit ledger account code.  ' });
  assert.equal(p.quote, 'Please provide the five-digit ledger account code.');
});

test('an empty or whitespace quote is null, not an empty blockquote on the page', () => {
  for (const q of ['', '   ', null, undefined, 42, {}]) {
    assert.equal(taskProvenance({ quote: q }).quote, null, JSON.stringify(q));
  }
});

test('stated_by only ever says us or them', () => {
  assert.equal(taskProvenance({ stated_by: 'us' }).stated_by, 'us');
  assert.equal(taskProvenance({ stated_by: 'them' }).stated_by, 'them');
  // Who SAID it is not who OWES it, and a half-answer here would read as the latter.
  for (const s of ['user', 'prospect', 'US', '', null, undefined, 1]) {
    assert.equal(taskProvenance({ stated_by: s }).stated_by, null, JSON.stringify(s));
  }
});

test('a task written before any of this still answers, with nulls', () => {
  // Older meeting tasks carry no source_ref at all. They must degrade, not throw.
  for (const v of [{}, null, undefined]) {
    const { awaiting_them, ...rest } = taskProvenance(v);
    // awaiting_them is a yes/no (a chase, GET-425): an old task is simply not one.
    assert.equal(awaiting_them, false, JSON.stringify(v));
    assert.equal(Object.values(rest).every(x => x === null), true, JSON.stringify(v));
    assert.deepEqual(Object.keys(rest).sort(), [
      'asked_by', 'deal_id', 'deal_link', 'description', 'for_entity_id', 'for_name', 'occurred_at',
      'owed_by', 'quote', 'source_ref', 'source_title', 'source_url', 'stated_by',
    ]);
  }
});

// ── write-side provenance (GET-400) ───────────────────────────────────────────
//
// The extractor stamps where a task came from and who it is for; the reader passes it through off
// the row it already read, and never substitutes. In particular `occurred_at` is when it was SAID:
// the claim's computed_at is when we extracted it, a different fact, and the worklist sorting on
// it is exactly why the two must not be confused.

test('the stamped provenance comes through as written', () => {
  const p = taskProvenance({
    description: ' Ambrose wants the Bureau Link FX signup steps. ', for_name: 'Ambrose Quell', for_entity_id: 'e-ambrose',
    asked_by: 'Ambrose', source_title: 'Larkfield Toyota | review', source_url: 'https://x.fellow.app/meetings/tEsTmEeT01',
    occurred_at: '2026-06-03T16:00:00.000Z', deal_id: 'd-1', deal_link: 'only_open_deal',
  });
  assert.equal(p.description, 'Ambrose wants the Bureau Link FX signup steps.');
  assert.equal(p.for_name, 'Ambrose Quell');
  assert.equal(p.for_entity_id, 'e-ambrose');
  assert.equal(p.asked_by, 'Ambrose');
  assert.equal(p.source_title, 'Larkfield Toyota | review');
  assert.equal(p.source_url, 'https://x.fellow.app/meetings/tEsTmEeT01');
  assert.equal(p.occurred_at, '2026-06-03T16:00:00.000Z');
  assert.equal(p.deal_id, 'd-1');
  assert.equal(p.deal_link, 'only_open_deal');
});

test('a deal link is one of the two ways a task reaches a deal, or nothing', () => {
  assert.equal(taskProvenance({ deal_link: 'filed' }).deal_link, 'filed');
  for (const x of ['guessed', '', null, 1]) assert.equal(taskProvenance({ deal_link: x }).deal_link, null, JSON.stringify(x));
});

// ── the owner's name ──────────────────────────────────────────────────────────
//
// "Marisol to send…" over "unassigned" was the reader ignoring marisol@harborline.example on the row.

test('a seat name wins, then the recorded name, then the address made readable', () => {
  assert.equal(ownerLabel({ seatName: 'Marisol T.', ownerName: 'Marisol Tennant', ownerEmail: 'marisol@harborline.example' }), 'Marisol T.');
  assert.equal(ownerLabel({ ownerName: 'Marisol Tennant', ownerEmail: 'marisol@harborline.example' }), 'Marisol Tennant');
  assert.equal(ownerLabel({ ownerEmail: 'marisol@harborline.example' }), 'Marisol');
  assert.equal(ownerLabel({ ownerEmail: 'odile.brenner@harborline.example' }), 'Odile Brenner');
  assert.equal(ownerLabel({}), null, 'nothing known stays unassigned — never invented');
});

// ── the claim scan ────────────────────────────────────────────────────────────
//
// Structural, because the query needs a live database to run. What it pins is the one property of
// the scan that is invisible in review and expensive in production: a prefix LIKE cannot use
// `claims_ws_property_live`, so it degrades to a sequential scan over every claim in the table.
// Measured on prod: 540ms and 20,196 buffers as a LIKE, 59ms and 793 as a range (GET-396).

test('the action-item scan is a prefix LIKE, never a collation-dependent range (GET-1798)', async () => {
  const src = await readFile(new URL('../src/routes/api/tasks.mjs', import.meta.url), 'utf8');
  const code = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  // The range matched nothing on a database collated en_US.utf8; claims_ws_property_pattern indexes the LIKE.
  assert.ok(/\.like\(\s*['"]property['"]/.test(code), 'tasks are found by prefix');
  assert.ok(!/\.lt\(\s*['"]property['"]/.test(code), 'no half-open range on property');
});

test('the range covers exactly the action_item. prefix', () => {
  // '/' is the byte immediately after '.', so nothing else can fall inside.
  assert.equal('action_item/'.charCodeAt(11), 'action_item.'.charCodeAt(11) + 1);
  for (const p of ['action_item.gmail_x_0', 'action_item.meeting_y_2', 'action_item.']) {
    assert.ok(p >= 'action_item.' && p < 'action_item/', p);
  }
  for (const p of ['action_item', 'action_items.x', 'note.abc', 'company']) {
    assert.ok(!(p >= 'action_item.' && p < 'action_item/'), p);
  }
});
