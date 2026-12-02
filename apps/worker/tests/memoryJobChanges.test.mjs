// GET-1359: a call says someone left. The topics run that reads the fact files it as a dated change on
// the person, in the same model call that gives the fact its topic. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryTopics } from '@useroothq/core';
import { fakeDb } from './fakeDb.mjs';

const WS = 'ws-1';

function seed({ visibility = null } = {}) {
  return {
    claims: [{
      id: 'f1', workspace_id: WS, entity_id: 'p-rhea', property: 'note.1', invalid_at: null, valid_from: '2026-11-14T09:00:00Z', computed_at: '2026-11-14T09:05:00Z',
      value: { content: 'Rhea Calder is leaving Harborline at the end of the month; she will stay on as an advisor.', metadata: { speaker: 'Rhea Calder', ...(visibility ? { visibility, owner_user_id: 'u-2' } : {}) } },
    }],
    contacts: [{ id: 'p-rhea', workspace_id: WS, first_name: 'Rhea', last_name: 'Calder', email: 'rhea@harborline.example' }],
    companies: [{ id: 'c-harbor', workspace_id: WS, name: 'Harborline', domain: 'harborline.example' }],
    workspaces: [{ id: WS, name: 'Lumen' }],
    memory_topics: [{ id: 't-harbor', workspace_id: WS, name: 'Harborline', kind: 'shared', grp: 'Clients', summary: { now: 'x' }, summary_at: '2026-11-13T00:00:00Z' }],
  };
}

function asker(calls) {
  return async (prompt, feature) => {
    calls.push(feature);
    if (feature === 'memory-topics-assign') {
      return JSON.stringify({ facts: [{ n: 1, about: 'self', topics: ['Team'],
        job: { person: 'Rhea Calder', change: 'left', company: 'Harborline', to: null, role: 'co-founder', was: null } }],
      new_topics: [{ name: 'Team', description: 'Who is on the team', kind: 'shared', group: 'Team' }] });
    }
    if (feature === 'memory-topics-consolidate') return JSON.stringify({ creates: [{ text: 'Rhea Calder is leaving Harborline.', source_fact_ids: ['f1'] }], updates: [], merges: [] });
    return null;
  };
}

test('a fact that someone left is filed on the person, with no extra model call', async () => {
  const db = fakeDb(seed());
  const calls = [];
  const counts = await memoryTopics.consolidateRecord(db, WS, 'p-rhea', { ask: asker(calls) });
  assert.equal(counts.job_changes, 1);
  assert.deepEqual(calls, ['memory-topics-assign', 'memory-topics-consolidate']);
  const [a] = db.tables.entity_affiliations;
  assert.equal(a.person_entity_id, 'p-rhea');
  assert.equal(a.company_entity_id, 'c-harbor');
  assert.equal(a.change, 'left');
  assert.equal(a.status, 'former');
  assert.equal(a.role, 'co-founder');
  assert.equal(a.said_at, '2026-11-14T09:00:00Z');
  assert.equal(a.source_claim_id, 'f1');
  assert.equal(a.visibility, 'shared');
  // The belief still moves the normal way.
  assert.equal(db.tables.memory_beliefs.length, 1);
  // The page named after the company is rewritten next time it is opened, knowing who left.
  assert.equal(db.tables.memory_topics.find(t => t.id === 't-harbor').summary_at, null);
});

test('a change heard on a private call stays private to its owner', async () => {
  const db = fakeDb(seed({ visibility: 'personal' }));
  await memoryTopics.consolidateRecord(db, WS, 'p-rhea', { ask: asker([]) });
  const [a] = db.tables.entity_affiliations;
  assert.equal(a.visibility, 'personal');
  assert.equal(a.owner_user_id, 'u-2');
  // A private change never shapes a shared page.
  assert.equal(db.tables.memory_topics.find(t => t.id === 't-harbor').summary_at, '2026-11-13T00:00:00Z');
});
