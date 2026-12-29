import test from 'node:test';
import assert from 'node:assert/strict';
import { pricedEstimate, validQuote, historyAction, historySelection, currentEstimateState, clearEstimateCache } from '../src/lib/importEstimate.mjs';

const stats={emails:25,threads:10,meetings:2,events:7,bookings:3,people:9,conversations:0,unavailable:[]};
test('list price uses threads and meeting units, never fills missing counts with zero',()=>{
  assert.equal(pricedEstimate(stats).usd,0.05);
  for (const key of Object.keys(stats)) assert.equal(pricedEstimate({...stats,[key]:undefined}),null,key);
  for (const value of [-1, NaN, Infinity, null, '1']) assert.equal(pricedEstimate({...stats,meetings:value}),null);
  assert.equal(pricedEstimate({...stats,unavailable:['gmail_oauth']}),null);
});
test('confirmation is bound to an unexpired server estimate, settings, connections and price',()=>{
  const scope={signature:'A',ids:['one']};
  const quote={scope,id:'token',expires_at:'2027-01-01',estimate:pricedEstimate(stats)};
  const now=Date.parse('2026-12-13');
  assert.ok(validQuote(quote,'token',scope,now));
  assert.ok(!validQuote(quote,'token',scope,Date.parse('2027-01-01')));
  assert.ok(!validQuote(quote,'token',{...scope,signature:'B'},now));
  assert.ok(!validQuote(quote,'token',{...scope,ids:['two']},now));
  assert.ok(!validQuote(quote,'other',scope,now));
  assert.ok(!validQuote({...quote,estimate:{...stats,usd:0}},'token',scope,now));
});
test('a client cannot supply counts or start a job without a stored quote',async()=>{
  const tables={workspace_members:{role:'owner'},workflow_provider_connections:[{id:'c',owner_user_id:'u',provider:{name:'gmail_oauth'}}]};
  const db={from(t){return {select(){return this},eq(){return this},match(){return this},maybeSingle(){return {data:tables[t]}},order(){return Object.assign(this,{data:tables[t]})},range(){return {data:[]}}}}};
  await assert.rejects(historyAction(db,'w','u','start','invented'),/Estimate again/);
  tables.workspace_members=null;
  await assert.rejects(historyAction(db,'w','u','estimate'),/membership/);
});

test('later tools share the first approved date, with a calendar-year floor and no completed mail replay', async () => {
  const jobs = [];
  const db = {from(){return this},select(){return this},eq(){return this},order(){return this},range(){return {data:jobs}}};
  const sources = ['gmail_oauth','granola','slack_personal'].map(name=>({id:name,provider:{name},owner_user_id:'u'}));
  const at = (day, policy={}) => historySelection(db,'ws','u',true,policy,sources,new Date(day));
  assert.equal((await at('2026-12-13')).window.start,'2026-06-13');
  jobs.push({status:'done',ids:['gmail_oauth'],start:'2026-06-13',end:'2026-12-13'});
  const next = await at('2027-01-13');
  assert.equal(next.window.start,'2026-06-13');
  assert.deepEqual(next.selected.map(c=>c.id),['granola','slack_personal']);
  assert.equal((await at('2027-08-31')).window.start,'2026-08-31');
  assert.equal((await at('2027-08-31')).window.readFrom,'2026-06-13');
  assert.equal((await at('2027-01-13',{read_from:'2026-05-01'})).selected.length,3);
  jobs[0].failed=['gmail'];
  assert.deepEqual((await at('2027-01-13',{meetings:false})).selected.map(c=>c.id),['gmail_oauth','slack_personal']);
});

test('slow estimates return status=estimating asynchronously, deduplicate, and populate currentEstimateState when done', async () => {
  clearEstimateCache();
  process.env.ROOT_WORKER_URL = 'http://worker.internal';
  process.env.WORKER_SECRET = 'test-secret';
  const stored = { history_quotes: null };
  const tables = {
    workspace_members: { role: 'owner' },
    import_history_settings: null,
    workflow_provider_connections: [{ id: 'c1', owner_user_id: 'u1', provider: { name: 'gmail_oauth' } }],
    relationship_imports: null,
  };
  const db = {
    from(t) {
      return {
        select() { return this; },
        eq() { return this; },
        match() { return this; },
        maybeSingle() { return { data: t === 'history_quotes' ? stored.history_quotes : tables[t] }; },
        order() { return Object.assign(this, { data: tables[t] }); },
        range() { return { data: [] }; },
        upsert(row) { if (t === 'history_quotes') stored.history_quotes = row; return { data: row, error: null }; },
      };
    },
  };

  let release;
  let fetchCalls = 0;
  const slowFetch = () => {
    fetchCalls++;
    return new Promise((resolve) => {
      release = () => resolve({ ok: true, json: async () => stats });
    });
  };

  const first = await historyAction(db, 'w-async', 'u1', 'estimate', undefined, { waitMs: 10, fetchImpl: slowFetch });
  assert.equal(first.status, 'estimating');
  assert.equal(fetchCalls, 1);

  // Calling estimate again while running reuses the in-flight worker call.
  const second = await historyAction(db, 'w-async', 'u1', 'estimate', undefined, { waitMs: 10, fetchImpl: slowFetch });
  assert.equal(second.status, 'estimating');
  assert.equal(fetchCalls, 1);

  // Polling state while running reports estimating: true.
  const mid = await currentEstimateState(db, 'w-async', 'u1');
  assert.equal(mid.estimating, true);
  assert.equal(mid.quote, null);

  // Once the background worker resolves, polling returns the cached quote.
  release();
  await new Promise(r => setTimeout(r, 20));
  const done = await currentEstimateState(db, 'w-async', 'u1');
  assert.equal(done.estimating, false);
  assert.equal(done.estimateError, null);
  assert.equal(done.quote?.estimate?.usd, 0.05);
  clearEstimateCache();
});
