// GET-1299: a Pulse point goes to Linear once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendPointToLinear, issueInput, pointUrl } from '../src/lib/pulseLinear.mjs';

const point = { id: 'b1', topic_id: 't1', topic: 'HubSpot write-backs', text: 'Wants tasks with meeting agendas written into HubSpot', tags: ['feature_ask'],
  from: [{ id: 'p1', name: 'Devin Hale' }], sources: [{ id: 'f1', content: 'Make HubSpot the place the team works', quote: 'we live in HubSpot', said_at: '2026-09-17' }] };

test('the issue names the kind and topic, and carries who asked and their words', () => {
  const i = issueInput({ teamId: 'T', url: pointUrl('https://app.x/', 't1', 'b1'), ...point });
  assert.equal(i.title, 'Feature ask · HubSpot write-backs: Wants tasks with meeting agendas written into HubSpot');
  assert.match(i.description, /From: Devin Hale/);
  assert.match(i.description, /2026-09-17: Make HubSpot the place the team works\n  > we live in HubSpot/);
  assert.match(i.description, /\[Open in Root\]\(https:\/\/app\.x\/memory\?topic=t1&point=b1\)/);
});

test('a second send returns the issue the first one filed', async () => {
  const calls = [];
  const gql = async (q, v) => { calls.push(q.match(/(query|mutation) (\w+)/)[2]); return q.includes('AttachmentsForUrl') ? { attachmentsForURL: { nodes: [{ issue: { id: 'i', identifier: 'GET-9', url: 'u' } }] } } : {}; };
  const out = await sendPointToLinear(point, { gql, teamId: 'T', appUrl: 'https://app.x' });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { created: false, issue: { id: 'i', identifier: 'GET-9', url: 'u' } });
  assert.deepEqual(calls, ['AttachmentsForUrl']);
});

test('a first send files the issue and links the point to it', async () => {
  const calls = [];
  const gql = async (q, v) => { calls.push([q.match(/(query|mutation) (\w+)/)[2], v]);
    if (q.includes('AttachmentsForUrl')) return { attachmentsForURL: { nodes: [] } };
    if (q.includes('IssueCreate')) return { issueCreate: { success: true, issue: { id: 'i2', identifier: 'GET-10', url: 'u2' } } };
    return { attachmentCreate: { success: true } }; };
  const out = await sendPointToLinear(point, { gql, teamId: 'T', appUrl: 'https://app.x' });
  assert.equal(out.status, 201);
  assert.equal(out.body.issue.identifier, 'GET-10');
  assert.deepEqual(calls.map(c => c[0]), ['AttachmentsForUrl', 'IssueCreate', 'AttachmentCreate']);
  assert.equal(calls[2][1].input.url, 'https://app.x/memory?topic=t1&point=b1');
});

test('only a feature ask, bug or friction goes to Linear', async () => {
  const out = await sendPointToLinear({ ...point, tags: ['decision'] }, { gql: async () => { throw new Error('no call'); }, teamId: 'T', appUrl: 'x' });
  assert.equal(out.status, 400);
});
