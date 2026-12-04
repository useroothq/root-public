// Company Brain's deals (GET-1087): the company's deals only, read from the company view, while
// Home's board keeps reading every row. The rule itself lives in the view's SQL.
//
// Run: node --test apps/api/tests/companyDeals.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqlStatement } from '../../../scripts/lib/schema-sql.mjs';
import { listDealRows } from '../src/lib/listRows.mjs';

function recorder() {
  const tables = [];
  const q = {
    select() { return q; }, eq() { return q; }, or() { return q; }, in() { return q; }, is() { return q; },
    gte() { return q; }, lt() { return q; }, order() { return q; }, range() { return q; }, limit() { return q; },
    then(res) { return Promise.resolve({ data: [], error: null }).then(res); },
  };
  return { tables, from(name) { tables.push(name); return q; } };
}

test('Company Brain reads the company view, Home reads every deal', async () => {
  const company = recorder();
  await listDealRows(company, 'w', { company: true });
  assert.ok(company.tables.includes('company_list_rows'));
  const home = recorder();
  await listDealRows(home, 'w', {});
  assert.ok(!home.tables.includes('company_list_rows'));
});

test('the view takes a deal by its own CRM link or by its account being the company\'s', () => {
  const sql = sqlStatement('CREATE VIEW public.company_list_rows ');
  assert.match(sql, /\(kind = 'deal'::text\) AND \(company_id IS NOT NULL\)/);
  assert.match(sql, /i\.entity_id = r\.company_id/);
  assert.match(sql, /c\.entity_id = r\.company_id/);
  assert.match(sql, /\^\(deal_\)\?\(hubspot\|salesforce\|pipedrive\|attio\)/);
});
