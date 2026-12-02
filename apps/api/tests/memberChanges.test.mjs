// GET-1359: what changes when someone leaves. A "This changed" note becomes a fact said now by the
// person; a task whose owner left says so; a company lists its former people apart; removing a member
// disconnects their own mail. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeNoteParams, addChangeNote } from '../src/lib/changeNote.mjs';
import { flagOwnerLeft, splitFormer, departedOwners, personAffiliations } from '../src/lib/affiliationsRead.mjs';
import { disconnectMemberSources } from '../src/lib/memberSources.mjs';

const WS = 'ws-1';

// A small client: eq / in / is filters, select, delete().select(), then.
function fakeDb(tables) {
  const from = (name) => {
    const f = [];
    let del = false;
    const q = {
      select() { return q; }, eq(c, v) { f.push(r => r[c] === v); return q; }, is(c, v) { f.push(r => (r[c] ?? null) === v); return q; },
      in(c, vs) { f.push(r => vs.includes(r[c])); return q; }, like() { return q; }, limit() { return q; }, delete() { del = true; return q; },
      then(res) {
        const hit = (tables[name] ?? []).filter(r => f.every(fn => fn(r)));
        if (del) tables[name] = (tables[name] ?? []).filter(r => !hit.includes(r));
        return Promise.resolve({ data: hit, error: null }).then(res);
      },
    };
    return q;
  };
  return { tables, from };
}

test('a change note is a fact said now by the person, on our side, in the topic\'s context', () => {
  const p = changeNoteParams({ text: '  Registered as a C corp on Nov 20 ', user: { id: 'u-1', name: 'Mara Lind' }, entityId: 'ws-entity',
    topic: { id: 't-1', name: 'Lumen' }, visibility: 'shared', now: '2026-11-15T10:00:00Z' });
  assert.equal(p.content, 'Registered as a C corp on Nov 20');
  assert.equal(p.saidAt, '2026-11-15T10:00:00Z');
  assert.equal(p.source, 'note');
  assert.deepEqual([p.metadata.source_kind, p.metadata.speaker, p.metadata.side, p.metadata.author_user_id, p.metadata.visibility], ['note', 'Mara Lind', 'ours', 'u-1', 'shared']);
  assert.match(p.metadata.context, /topic "Lumen"/);
  assert.equal(p.metadata.owner_user_id, undefined);
  const mine = changeNoteParams({ text: 'x', user: { id: 'u-1' }, entityId: 'p-1', visibility: 'personal' });
  assert.deepEqual([mine.metadata.visibility, mine.metadata.owner_user_id], ['personal', 'u-1']);
});

test('a note on a topic is filed on the workspace; on a record, with the record\'s visibility', async () => {
  const saved = [];
  const deps = { save: async (_db, ws, params) => { saved.push({ ws, params }); return { id: 'n-1' }; }, workspaceEntity: async () => 'ws-entity' };
  const onTopic = await addChangeNote({}, WS, { text: 'New pricing page is live', user: { id: 'u-1' }, topic: { id: 't-1', name: 'Website' } }, { ...deps, visibility: async () => 'shared' });
  assert.equal(onTopic.entityId, 'ws-entity');
  assert.equal(saved[0].params.entityId, 'ws-entity');
  const onRecord = await addChangeNote({}, WS, { text: 'Moved to Fernpoint', user: { id: 'u-1' }, entityId: 'p-1' },
    { ...deps, visibility: async (_db, _ws, { entityId, asked }) => (asked ?? (entityId === 'p-1' ? 'personal' : 'shared')) });
  assert.equal(onRecord.entityId, 'p-1');
  assert.equal(onRecord.visibility, 'personal');
  assert.equal(saved[1].params.metadata.owner_user_id, 'u-1');
});

const leftRow = (o) => ({ id: o.id, workspace_id: WS, person_entity_id: o.person, company_entity_id: 'c-harbor', company_name: 'Harborline', company_key: 'harborline',
  change: 'left', status: 'former', role: 'co-founder', previous_role: null, said_at: '2026-11-14T09:00:00Z', source_claim_id: o.fact, source_kind: 'fact',
  visibility: o.visibility ?? 'shared', owner_user_id: o.owner ?? null, archived_at: null, created_at: '2026-11-14T09:00:00Z' });

test('a task whose owner left is flagged, by address or full name; nothing is reassigned', async () => {
  const db = fakeDb({
    entity_affiliations: [leftRow({ id: 'a1', person: 'p-rhea', fact: 'f1' }), leftRow({ id: 'a2', person: 'p-tomas', fact: 'f2', visibility: 'personal', owner: 'u-2' })],
    contacts: [{ id: 'p-rhea', workspace_id: WS, first_name: 'Rhea', last_name: 'Calder', email: 'rhea@harborline.example' },
      { id: 'p-tomas', workspace_id: WS, first_name: 'Tomas', last_name: 'Vire', email: 'tomas@harborline.example' }],
  });
  const gone = await departedOwners(db, WS, { viewerUserId: 'u-1', viewerScope: 'member' });
  const byMail = flagOwnerLeft({ owner_email: 'Rhea@Harborline.example', owner_name: 'Rhea', assignee: { id: 'person:rhea' } }, gone);
  assert.equal(byMail.owner_left, true);
  assert.equal(byMail.owner_left_at, '2026-11-14T09:00:00Z');
  assert.deepEqual(byMail.assignee, { id: 'person:rhea' });
  assert.equal(flagOwnerLeft({ owner_name: 'Rhea Calder' }, gone).owner_left, true);
  assert.equal(flagOwnerLeft({ owner_name: 'Rhea' }, gone).owner_left, false);              // a first name is not enough
  assert.equal(flagOwnerLeft({ owner_email: 'tomas@harborline.example' }, gone).owner_left, false); // u-1 may not see that private change
  const theirs = await departedOwners(db, WS, { viewerUserId: 'u-2', viewerScope: 'member' });
  assert.equal(flagOwnerLeft({ owner_email: 'tomas@harborline.example' }, theirs).owner_left, true);
});

test('a company lists its former people apart, newest first', () => {
  const people = [{ id: 'p-rhea', name: 'Rhea Calder' }, { id: 'p-iris', name: 'Iris Noor' }];
  const former = new Map([['p-rhea', { role: 'co-founder', ended_at: '2026-11-14', label: 'Former co-founder · left Nov 2026', source: { fact_id: 'f1' } }],
    ['p-old', { role: null, ended_at: '2025-01-02', label: 'Left Harborline · Jan 2025', source: null }]]);
  const out = splitFormer(people, former, new Map([['p-old', 'Owen Pell']]));
  assert.deepEqual(out.current.map(p => p.id), ['p-iris']);
  assert.deepEqual(out.former.map(p => [p.id, p.name, p.status, p.left_at]), [['p-rhea', 'Rhea Calder', 'former', '2026-11-14'], ['p-old', 'Owen Pell', 'former', '2025-01-02']]);
});

test('a person\'s record returns current and former links with the fact behind them', async () => {
  const db = fakeDb({
    entity_affiliations: [leftRow({ id: 'a1', person: 'p-rhea', fact: 'f1' })],
    claims: [{ id: 'f1', workspace_id: WS, entity_id: 'p-rhea', invalid_at: null, valid_from: '2026-11-14T09:00:00Z',
      value: { content: 'Rhea is leaving Harborline.', metadata: { source_title: 'Weekly sync', source_ref: 'meeting:1' } } }],
  });
  const out = await personAffiliations(db, WS, 'p-rhea', { viewerUserId: 'u-1', viewerScope: 'member' });
  assert.deepEqual(out.current, []);
  assert.equal(out.former[0].label, 'Former co-founder · left Nov 2026');
  assert.deepEqual([out.former[0].source.fact_id, out.former[0].source.source_title], ['f1', 'Weekly sync']);
});

test('removing a member disconnects their own mail, calendar and note-taker, and their runners; the team\'s CRM stays', async () => {
  const db = fakeDb({
    workflow_provider_connections: [
      { id: 'gm', workspace_id: WS, owner_user_id: 'u-2', provider: { name: 'gmail_oauth', category: 'email' } },
      { id: 'cal', workspace_id: WS, owner_user_id: 'u-2', provider: { name: 'google_calendar', category: 'calendar' } },
      { id: 'nt', workspace_id: WS, owner_user_id: 'u-2', provider: { name: 'granola', category: 'meetings' } },
      { id: 'crm', workspace_id: WS, owner_user_id: 'u-2', provider: { name: 'hubspot', category: 'crm' } },
      { id: 'mine', workspace_id: WS, owner_user_id: 'u-1', provider: { name: 'gmail_oauth', category: 'email' } },
      { id: 'other-ws', workspace_id: 'ws-2', owner_user_id: 'u-2', provider: { name: 'gmail_oauth', category: 'email' } },
    ],
    own_model_runners: [{ id: 'r1', workspace_id: WS, user_id: 'u-2' }, { id: 'r2', workspace_id: WS, user_id: 'u-1' }, { id: 'r3', workspace_id: 'ws-2', user_id: 'u-2' }],
  });
  const gone = [];
  const disconnect = async ({ connectionId, via }) => { gone.push([connectionId, via]); if (connectionId === 'cal') throw new Error('composio down'); };
  const out = await disconnectMemberSources(db, 'u-2', { workspaceIds: [WS], deps: { disconnect } });
  assert.deepEqual(gone.map(g => g[0]).sort(), ['cal', 'gm', 'nt']);
  assert.ok(gone.every(g => g[1] === 'member_removed'));
  assert.deepEqual(out, { disconnected: 2, kept: 1, runners: 1, failed: 1 });
  assert.deepEqual(db.tables.own_model_runners.map(r => r.id), ['r2', 'r3']);
});

test('the member routes call it', async () => {
  const { readFile } = await import('node:fs/promises');
  const ws = await readFile(new URL('../src/routes/api/workspaces.mjs', import.meta.url), 'utf8');
  assert.match(ws, /disconnectMemberSources\(supabase, userId, \{ workspaceIds: \[workspaceId\]/);
  const team = await readFile(new URL('../src/lib/teamMembership.mjs', import.meta.url), 'utf8');
  assert.match(team, /disconnectMemberSources\(supabase, userId, \{ workspaceIds, actor \}\)/);
});
