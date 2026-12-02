// Controls on memory and meetings (GET-1390, 2026-11-17): Share meetings opens a person's business
// meetings to the workspace, never a personal or internal call and never one kept private on its card.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/conversationControls.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canReadMeetingRaw, sharedBusinessMeeting, loadSharedMeetingOwners } from '../dist/privacy/messagePrivacy.mjs';
import { scorecardReadable } from '../dist/db/callScorecards.js';
import { conversationClass, memoryVisibilityOf } from '../dist/privacy/memoryVisibility.mjs';
import { fakeDb } from './visibilityFakeDb.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const RHEA = 'u-rhea', THEO = 'u-theo';
const rhea = (shares = []) => ({ userId: RHEA, emails: new Set(['rhea@ours.example']), sharedMeetingOwners: new Set(shares) });
const call = (meta) => ({ owner_user_id: THEO, host_email: 'theo@ours.example', attendee_emails: ['dana@harborline.example'], ...meta });

test('Share meetings on: a teammate opens the owner\'s business meetings', () => {
  assert.equal(canReadMeetingRaw(call({ conversation_class: 'business' }), rhea()), false, 'off by default');
  assert.equal(canReadMeetingRaw(call({ conversation_class: 'business' }), rhea([THEO])), true);
});

test('Share meetings never opens a personal, internal or partner call, nor one kept private on its card', () => {
  for (const cls of ['private', 'partner', null]) assert.equal(canReadMeetingRaw(call({ conversation_class: cls }), rhea([THEO])), false, String(cls));
  assert.equal(canReadMeetingRaw(call({ conversation_class: 'business', visibility: 'personal' }), rhea([THEO])), false);
  assert.equal(sharedBusinessMeeting(call({ conversation_class: 'business' }), null), false);
});

test('who shares is read from the members; a missing column shares nothing', async () => {
  const db = fakeDb({ workspace_members: [{ workspace_id: WS, user_id: THEO, share_meetings: true }, { workspace_id: WS, user_id: RHEA, share_meetings: false }] });
  assert.deepEqual([...await loadSharedMeetingOwners(db, WS)], [THEO]);
  assert.equal((await loadSharedMeetingOwners(null, WS)).size, 0);
});

test('a rep who shares meetings opens their sales scorecards to teammates and team workflows', () => {
  const card = { call_type: 'discovery', rep_user_id: THEO, team_user_ids: [THEO] };
  const member = { workspaceId: WS, viewerUserId: RHEA, viewerScope: 'member' };
  assert.equal(scorecardReadable(card, member), false);
  assert.equal(scorecardReadable(card, member, new Set([THEO])), true);
  assert.equal(scorecardReadable(card, { workspaceId: WS, viewerUserId: null, viewerScope: 'admin', teamOnly: true }, new Set([THEO])), true);
  assert.equal(scorecardReadable({ ...card, call_type: 'internal' }, member, new Set([THEO])), false);
});

test('a personal account keeps everything private, even a sale', () => {
  assert.equal(memoryVisibilityOf(conversationClass({ frameType: 'sale', personalMailbox: true })), 'personal');
});
