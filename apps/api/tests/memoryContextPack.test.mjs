// A call's context pack (GET-1147 / GET-1152): who we are (our company and domains, our seats with
// every address they use and the names they are heard as, our misheard names) and one profile line per
// outside participant, from what is on file. Never someone else's personal record; never a model call.
// Invented names, fake PostgREST.
//
// Run: cd apps/api && node --test tests/memoryContextPack.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';

const { db } = await import('./fakeRestTables.mjs');
const { getSupabaseClient, contextPackForCall, forgetPrivateIds } = await import('@useroothq/core');

const WS = '11111111-1111-4111-8111-111111111111';
const SELF = '30000000-0000-4000-8000-000000000030';
const ME = '55555555-5555-4555-8555-555555555555';
const MATE = '66666666-6666-4666-8666-666666666666';
const ME_E = 'e0000000-0000-4000-8000-0000000000e1';     // my internal record
const MATE_E = 'e0000000-0000-4000-8000-0000000000e2';
const FERN = 'a0000000-0000-4000-8000-00000000000f';
const THEO = 'd0000000-0000-4000-8000-0000000000e0';
const NELL = 'd0000000-0000-4000-8000-0000000000e3';     // found by address only
const SECRET = 'd0000000-0000-4000-8000-0000000000ff';   // the teammate's personal contact

let reads = 0;
beforeEach(() => {
  forgetPrivateIds();
  db.rpc.private_entity_ids = ({ p_viewer }) => (p_viewer === ME ? [{ entity_id: SECRET, kind: 'person' }] : []);
  db.tables = {
    workspaces: [{ id: WS, name: 'Lumen' }],
    workspace_members: [
      { workspace_id: WS, user_id: ME, role: 'owner', users: { name: 'Avery Holt', email: 'avery@lumen.example' } },
      { workspace_id: WS, user_id: MATE, role: 'member', users: { name: 'Kit Moreau', email: 'kit@lumen.example' } },
    ],
    workflow_provider_connections: [{ workspace_id: WS, owner_user_id: MATE, account_email: 'kit.moreau@mail.example' }],
    workspace_linkedin_connections: [],
    workspace_own_domains: [{ workspace_id: WS, domain: 'lumen.example' }],
    entities: [{ id: SELF, workspace_id: WS, type: 'workspace' }],
    claims: [
      { id: 't1', workspace_id: WS, entity_id: ME_E, property: 'team_user_id', value: ME, invalid_at: null },
      { id: 't2', workspace_id: WS, entity_id: MATE_E, property: 'team_user_id', value: MATE, invalid_at: null },
      { id: 's1', workspace_id: WS, entity_id: THEO, property: 'pipeline_stage', value: 'evaluating', invalid_at: null },
      { id: 'n1', workspace_id: WS, entity_id: FERN, property: 'note.1', value: { content: 'Fernway is based in London' }, invalid_at: null },
    ],
    entity_aliases: [
      { workspace_id: WS, entity_id: SELF, spoken: 'Loomen', normalized: 'loomen' },
      { workspace_id: WS, entity_id: MATE_E, spoken: 'Kitt', normalized: 'kitt' },
      { workspace_id: WS, entity_id: ME_E, spoken: 'Avry', normalized: 'avry' },
    ],
    entity_identifiers: [{ workspace_id: WS, entity_id: NELL, kind: 'email', value: 'nell@harborline.example' }],
    companies: [{ id: FERN, workspace_id: WS, name: 'Fernway' }],
    contacts: [
      { id: THEO, workspace_id: WS, first_name: 'Theo', last_name: 'Lind', job_title: 'CEO', company: 'Fernway', company_id: FERN, city: 'London' },
      { id: NELL, workspace_id: WS, first_name: 'Nell', last_name: 'Ward', job_title: 'CRO', company: 'Harborline' },
      { id: SECRET, workspace_id: WS, first_name: 'Zzsecret', last_name: 'Person', company: 'Zzsecretcorp' },
      { id: ME_E, workspace_id: WS, first_name: 'Avery', last_name: 'Holt' },
    ],
    memory_mentions: [],
    relationships: [],
  };
});

test('the pack: our company, our seats with every address and alias, our misheard names, and the people', async () => {
  const pack = await contextPackForCall(getSupabaseClient(), WS, {
    ownerUserId: ME, ourNames: ['Lumin'],
    participants: [{ contactId: THEO, name: 'Theo Lind' }, { email: 'Nell@Harborline.example', name: 'Nell' }, { contactId: SECRET }, { contactId: ME_E }],
  });
  assert.equal(pack.owner.name, 'Avery Holt');
  assert.deepEqual(pack.owner.aliases, ['Avry']);
  assert.deepEqual(pack.owner.businesses, [{ company: 'Lumen', domains: ['lumen.example'], role: 'owner', colleagues: ['Kit Moreau'], confirmed: true }]);
  assert.deepEqual(pack.owner.teammates.find(t => t.name === 'Kit Moreau'), { name: 'Kit Moreau', emails: ['kit@lumen.example', 'kit.moreau@mail.example'], aliases: ['Kitt'] });
  assert.deepEqual(pack.owner.ourNames, ['Lumen', 'Loomen', 'Lumin']);
  // One line each: name, title, company, city, what they are to us. Never the teammate's personal
  // contact, never one of us.
  assert.deepEqual(pack.people.map(p => p.contactId), [THEO, NELL]);
  assert.equal(pack.people[0].line, 'person · Theo Lind · CEO · Fernway · London · prospect in evaluation');
  assert.match(pack.people[1].line, /Nell Ward · CRO · Harborline/);
  assert.ok(!JSON.stringify(pack).includes('Zzsecret'));
});

test('the teammate, to whom the record is not hidden, gets its line', async () => {
  const pack = await contextPackForCall(getSupabaseClient(), WS, { ownerUserId: MATE, participants: [{ contactId: SECRET }] });
  assert.equal(pack.people.length, 1);
  assert.equal(pack.owner.businesses[0].role, 'member');
});

test('cheap: a fixed number of reads, whatever the number of participants', async () => {
  const realFetch = globalThis.fetch;
  const count = async (n) => {
    reads = 0;
    forgetPrivateIds();
    globalThis.fetch = async (u, i) => { if (String(u).startsWith('http://fake-supabase.test')) reads++; return realFetch(u, i); };
    try {
      await contextPackForCall(getSupabaseClient(), WS, { ownerUserId: ME, participants: Array.from({ length: n }, (_, k) => ({ contactId: k % 2 ? THEO : NELL, email: `p${k}@x.example` })) });
    } finally { globalThis.fetch = realFetch; }
    return reads;
  };
  assert.equal(await count(2), await count(20));
});
