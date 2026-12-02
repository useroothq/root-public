import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSlackIdentity } from '../../dist/features/slackIdentity.mjs';

function world() {
  const ids = new Map([['email:dana@buyer.example', 'person'], ['domain:buyer.example', 'buyer']]);
  const people = new Map([['person', { id: 'person', fields: { first_name: 'Dana', last_name: 'Reyes', job_title: 'CTO' }, companyIds: ['buyer'] }]]);
  const domains = new Map([['buyer', ['buyer.example']]]);
  const writes = [], observations = [], reviews = [];
  let sequence = 0;
  const deps = {
    resolve: async (db, ws, ident) => { assert.equal(ws, 'workspace'); return ids.get(`${ident.kind}:${ident.value}`) || null; },
    entity: async (db, ws, type, identifiers) => {
      const existing = identifiers.map(i => ids.get(`${i.kind}:${i.value}`)).find(Boolean);
      if (existing) return existing;
      const id = `created-${++sequence}`; writes.push(['entity', type, id]);
      for (const i of identifiers) ids.set(`${i.kind}:${i.value}`, id);
      if (type === 'person') people.set(id, { id, fields: {}, companyIds: [] });
      else domains.set(id, identifiers.filter(i => i.kind === 'domain').map(i => i.value));
      return id;
    },
    readPerson: async (db, ws, id) => people.get(id) || null,
    companyDomains: async (db, ws, id) => domains.get(id) || [],
    companyCandidates: async () => [],
    attach: async (db, ws, id, kind, value) => {
      const key = `${kind}:${value}`, existing = ids.get(key);
      if (existing && existing !== id) return false;
      ids.set(key, id); writes.push(['identifier', key, id]); return true;
    },
    observe: async (db, observation) => {
      observations.push(observation); writes.push(['observation', observation.property]);
      const person = people.get(observation.entityId); if (person) person.fields[observation.property] = observation.value;
    },
    derive: async () => {},
    link: async (db, ws, id, companyId) => { people.get(id).companyIds.push(companyId); writes.push(['employment', id, companyId]); },
    persist: async (db, row) => { reviews.push(row); writes.push(['resolution', row.status]); },
  };
  return { deps, ids, people, domains, writes, observations, reviews };
}
const context = { internalEmails: new Set(['morgan@seller.example']), ownDomains: new Set(['seller.example']) };
const user = (email = 'dana@buyer.example', extra = {}) => ({ id: 'U1', real_name: 'Dana Reyes', profile: { email, title: 'CEO' }, ...extra });
const input = (u = user(), extra = {}) => ({ db: {}, workspaceId: 'workspace', teamId: 'T1', user: u, context, ...extra });

test('exact email resolves the existing person and account without changing a known title', async () => {
  const w = world(), out = await resolveSlackIdentity(input(), w.deps);
  assert.equal(out.contactId, 'person'); assert.equal(out.companyId, 'buyer');
  assert.equal(out.side, 'external'); assert.equal(out.reason, 'email_identifier');
  assert.equal(w.ids.get('slack_user:T1:U1'), 'person');
  assert.equal(w.writes.some(w => w[0] === 'entity'), false);
  assert.equal(w.observations.length, 0);
  assert.equal(w.reviews[0].details.profileTitle, 'CEO');
});

test('teammates and unseated own-domain employees never become customers', async () => {
  for (const email of ['morgan@seller.example', 'unseated@seller.example']) {
    const w = world(), out = await resolveSlackIdentity(input(user(email)), w.deps);
    assert.equal(out.side, 'internal');
    assert.equal(w.writes.some(w => ['entity', 'identifier'].includes(w[0])), false);
  }
});

test('new work-email participant creates one person at the existing company with sourced title', async () => {
  const w = world(), data = input(user('alex@buyer.example', { real_name: 'Alex Rivera' }));
  const out = await resolveSlackIdentity(data, w.deps);
  assert.equal(out.companyId, 'buyer'); assert.equal(out.side, 'external');
  assert.deepEqual(w.writes.filter(w => w[0] === 'entity').map(w => w[1]), ['person']);
  const title = w.observations.find(o => o.property === 'job_title');
  assert.equal(title.value, 'CEO'); assert.equal(title.source, 'slack_identity');
  assert.equal(title.sourceRef, 'source://slack-profile/T1:U1');
  assert.equal(w.observations.some(o => /buying_role|authority/.test(o.property)), false);
  const again = await resolveSlackIdentity(data, w.deps);
  assert.equal(again.contactId, out.contactId);
  assert.equal(w.writes.filter(w => w[0] === 'entity').length, 1);
});

test('new company domain uses canonical company and person creation without any name-based merge', async () => {
  const w = world(), out = await resolveSlackIdentity(input(user('alex@newbuyer.example')), w.deps);
  assert.equal(out.side, 'external');
  assert.deepEqual(w.writes.filter(w => w[0] === 'entity').map(w => w[1]), ['person', 'company']);
  assert.equal(w.ids.get('domain:newbuyer.example'), out.companyId);
  assert.equal(w.observations.find(o => o.property === 'domain').value, 'newbuyer.example');
});

test('hidden email, personal-mailbox employer and unknown own domains remain unresolved without blocking setup', async () => {
  for (const data of [input(user(undefined, { profile: {} })), input(user('alex@gmail.com')),
    input(user('alex@newbuyer.example'), { context: { internalEmails: new Set(), ownDomains: new Set() } })]) {
    const w = world(), out = await resolveSlackIdentity(data, w.deps);
    assert.equal(out.side, 'unknown'); assert.equal(w.reviews[0].status, 'unknown');
    assert.equal(w.writes.some(w => w[0] === 'entity'), false);
  }
});

test('confirmed stable Slack identity works when email becomes hidden', async () => {
  const w = world(); w.ids.set('slack_user:T1:U1', 'person');
  const out = await resolveSlackIdentity(input(user(undefined, { profile: {} })), w.deps);
  assert.equal(out.side, 'external'); assert.equal(out.contactId, 'person');
});

test('conflicting email, employer, internal flag and possible domain aliases never merge automatically', async () => {
  const cases = [
    { prep: w => w.ids.set('slack_user:T1:U1', 'other-person'), email: 'dana@buyer.example', side: 'unknown' },
    { prep: w => w.people.get('person').fields.is_internal = true, email: 'dana@buyer.example', side: 'internal' },
    { prep: w => w.deps.companyCandidates = async () => [{ id: 'buyer', name: 'Buyer' }], email: 'alex@buyer-other.example', side: 'unknown' },
    { prep: w => { w.ids.set('slack_user:T1:U1', 'person'); }, email: 'dana@another.example', side: 'unknown' },
    { prep: w => w.domains.set('buyer', ['seller.example']), email: 'dana@buyer.example', side: 'internal' },
  ];
  for (const c of cases) {
    const w = world(); c.prep(w);
    const out = await resolveSlackIdentity(input(user(c.email)), w.deps);
    assert.equal(out.side, c.side); assert.equal(w.writes.some(w => w[0] === 'entity'), false);
  }
});

test('dry-run identities make no entity, identifier, profile, relationship or queue writes', async () => {
  for (const email of ['dana@buyer.example', 'alex@buyer.example', 'alex@newbuyer.example', 'alex@gmail.com']) {
    const w = world(); await resolveSlackIdentity(input(user(email), { dryRun: true }), w.deps);
    assert.deepEqual(w.writes, []);
  }
});

test('bots cannot become customer evidence even when their email matches', async () => {
  const w = world(), out = await resolveSlackIdentity(input(user('dana@buyer.example', { is_bot: true })), w.deps);
  assert.equal(out.side, 'unknown'); assert.equal(w.writes.some(w => w[0] === 'entity'), false);
});

test('same Slack user ID in another installation does not reuse the first installation binding', async () => {
  const w = world(); w.ids.set('slack_user:T1:U1', 'person');
  const out = await resolveSlackIdentity(input(user(undefined, { profile: {} }), { teamId: 'T2' }), w.deps);
  assert.equal(out.side, 'unknown'); assert.equal(out.reason, 'email_hidden');
});


test('a unique work-domain match disambiguates multiple existing affiliations without deleting them', async () => {
  const w = world(); w.people.get('person').companyIds.push('second');
  const out = await resolveSlackIdentity(input(), w.deps);
  assert.equal(out.side, 'external'); assert.equal(out.companyId, 'buyer');
  assert.deepEqual(w.people.get('person').companyIds, ['buyer', 'second']);
  w.ids.set('email:dana@gmail.com', 'person');
  const personal = await resolveSlackIdentity(input(user('dana@gmail.com')), w.deps);
  assert.equal(personal.side, 'unknown'); assert.equal(personal.reason, 'multiple_employers');
});

test('own-domain context uses the declared workspace company, not a single contractor seat domain', async () => {
  const { slackIdentityContext } = await import('../../dist/features/slackIdentity.mjs');
  const tables = { workspace_members: [{ user_id: 'seat', users: { email: 'consultant@client.example' } }],
    workflow_provider_connections: [], workspace_linkedin_connections: [], workspace_own_domains: [],
    workspaces: [{ website: 'https://www.seller.example/team' }] };
  const db = { from(table) {
    const q = { then: fn => Promise.resolve({ data: tables[table] || [], error: null }).then(fn) };
    for (const op of ['select', 'eq']) q[op] = () => q;
    return q;
  } };
  const result = await slackIdentityContext(db, 'workspace');
  assert.equal(result.ownDomains.has('seller.example'), true);
  assert.equal(result.ownDomains.has('client.example'), false);
  assert.equal(result.internalEmails.has('consultant@client.example'), true);
});

test('their own Slack photo is saved as their photo, even when one is on file; the Slack default is not (GET-1010)', async () => {
  const url = 'https://avatars.slack-edge.com/2026-01-01/123_abc_512.jpg';
  const w = world();
  w.people.get('person').fields.photo_url = 'https://media.licdn.com/dms/image/x?e=1750000000&t=y';
  await resolveSlackIdentity(input(user('dana@buyer.example', { profile: { email: 'dana@buyer.example', title: 'CEO', is_custom_image: true, image_512: url } })), w.deps);
  const photo = w.observations.find(o => o.property === 'photo_url');
  assert.equal(photo?.value, url);
  assert.equal(photo.source, 'slack_identity');
  const d = world();
  await resolveSlackIdentity(input(user('dana@buyer.example', { profile: { email: 'dana@buyer.example', is_custom_image: false, image_512: url } })), d.deps);
  assert.equal(d.observations.some(o => o.property === 'photo_url'), false);
});
