import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedStart, allowedConnections, historyStart, importPolicy } from '../src/services/importPolicy.mjs';
import { countRelationships } from '../src/workers/relationshipImports.mjs';
import { backfillComposioConnection } from '../src/services/composioBackfill.mjs';

test('six calendar months, end of month, shorter custom window', () => {
  const now = new Date('2028-08-31T10:11:00Z');
  assert.equal(historyStart({}, now), Date.parse('2028-02-29'));
  assert.equal(historyStart({read_from:'2026-01-01'}, now), Date.parse('2027-08-31'));
  assert.equal(historyStart({read_from:'2028-04-01'}, now), Date.parse('2028-04-01'));
});
test('disabling sources removes every scan credential, leaves CRM alone', () => {
  const conns = Object.fromEntries('gmail_oauth gmail_mailboxes smtp fireflies fathom granola wispr cal_com calendly linkedin hubspot'.split(' ').map(k => [k,true]));
  assert.deepEqual(allowedConnections(conns, {}), conns);
  assert.deepEqual(allowedConnections(conns, {mail:false,meetings:false,scheduling:false,communication:false}), {hubspot:true});
});
test('direct Google backfill respects opt-outs before contacting Google and fails closed on lookup errors', async () => {
  const db = {from(){return this},select(){return this},eq(){return this},maybeSingle(){return {data:{mail:false,calendar:false}}}};
  for (const name of ['gmail_oauth','google_calendar']) {
    assert.equal((await backfillComposioConnection(db, {composio_connection_id:'test', workflow_providers:{name}})).skipped, 'history_disabled');
  }
  db.maybeSingle = () => ({error:Error('offline')});
  await assert.rejects(importPolicy(db,'ws'), /offline/);
});
test('private import paginates, deduplicates, drops content and stops on opt-out', async () => {
  const conns = ['gmail_oauth','google_calendar'].map(name => ({account_email:'me@example.org',workflow_providers:{name}}));
  const client = () => ({tools:{execute:async (slug,{arguments:a}) => {
    if (slug.startsWith('GMAIL')) {
      assert.equal(a.include_payload,false);
      return {data:{messages:[{to:'Me <me@example.org>, A@foo.com',cc:'b@foo.com',body:'secret'}],nextPageToken:a.page_token ? null : 'more'}};
    }
    assert.match(a.timeMin,/^2021-12-13/);
    return {data:{items:[{id:'e',attendees:[{email:'a@foo.com'}]}]}};
  }}});
  const now = new Date('2026-12-13');
  assert.deepEqual(await countRelationships(conns,client,()=>true,now),{contacts:2,meetings:1});
  assert.equal(await countRelationships(conns,client,()=>false,now),null);
});

test('Google estimates count each thread once and reject incomplete provider responses', async()=>{
  const {googleCounts}=await import('../src/services/historyEstimate.mjs');
  const conn={workflow_providers:{name:'gmail_oauth'},account_email:'me@example.org'};
  const client={tools:{execute:async (name,{arguments:a})=>{
    assert.equal(a.include_payload,false);
    return {data:{messages:[{sender:'a@example.org',threadId:'t',to:'me@example.org'}],nextPageToken:a.page_token ? null : 'p'}};
  }}};
  const result=await googleCounts(client,conn,'2026-06-13','2026-12-13');
  assert.equal(result.emails,2);
  assert.equal(result.threads,1);
  assert.equal(result.people.size,1);
  for (const response of [{successful:false},{data:{}},{data:{messages:[],unreadable:1}}]) {
    await assert.rejects(googleCounts({tools:{execute:async()=>response}},conn,'2026-06-13','2026-12-13'));
  }
  // Massive Composio mailbox: stops after 2 pages and scales cleanly using resultSizeEstimate.
  let pages = 0;
  const hugeClient = { tools: { execute: async () => {
    pages++;
    return { data: {
      resultSizeEstimate: 50000,
      messages: Array.from({ length: 100 }, (_, i) => ({ sender: 'a@example.org', threadId: `p${pages}-t${Math.floor(i / 2)}`, to: 'me@example.org' })),
      nextPageToken: `p${pages}`,
    } };
  } } };
  const huge = await googleCounts(hugeClient, { ...conn, managed_by: 'composio' }, '2026-06-13', '2026-12-13');
  assert.equal(pages, 2);
  assert.equal(huge.emails, 50000);
  assert.equal(huge.threads, 25000);
  assert.equal(huge.sampled, true);
});

test('queued imports retain the quoted dates and respect stricter settings', () => {
  const quote = {start:'2026-06-13T00:00:00Z',end:'2027-01-13T15:00:00Z'};
  assert.equal(approvedStart({},quote), Date.parse('2026-06-13'));
  assert.equal(approvedStart({read_from:'2026-09-01'},quote), Date.parse('2026-09-01'));
  assert.equal(approvedStart({}, {...quote,end:'2028-02-29'}), Date.parse('2027-02-28'));
  assert.throws(() => approvedStart({}, {...quote,start:'bad'}));
});
