// GET-286: a transcript belongs to the people who were in the call. The claims drawn out of it
// belong to the company — those are not gated here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canReadMeetingRaw } from '@useroothq/core';

const rep = { userId: 'u-rhea', emails: new Set(['rhea@harborline.example']), isAdmin: false };
const other = { userId: 'u-mel', emails: new Set(['ines@harborline.example']), isAdmin: false };
const admin = { userId: 'u-rowan', emails: new Set(['rowan@harborline.example']), isAdmin: true };

test('the host reads their own call, a colleague does not', () => {
  const meta = { owner_user_id: 'u-rhea', host_email: 'rhea@harborline.example' };
  assert.equal(canReadMeetingRaw(meta, rep), true);
  assert.equal(canReadMeetingRaw(meta, other), false, "a colleague's call is not yours to read");
  // Personal is private (GET-1143): an admin runs the workspace, not a teammate's calls.
  assert.equal(canReadMeetingRaw(meta, admin), false, "an admin does not read a teammate's call");
});

test('the host is known by email even before they hold a seat', () => {
  // What a company note-taker files: the host email is on the call, the seat is not yet.
  const meta = { owner_user_id: null, host_email: 'rhea@harborline.example' };
  assert.equal(canReadMeetingRaw(meta, rep), true);
  assert.equal(canReadMeetingRaw(meta, other, { open: false }), false);
});

test('a call nobody has claimed follows the Raw data setting, not the Accounts dial (GET-1269)', () => {
  const meta = { owner_user_id: null, host_email: null };
  assert.equal(canReadMeetingRaw(meta, other, { open: true }), false, 'an open account book does not open transcripts');
  assert.equal(canReadMeetingRaw(meta, other, { open: false }), false);
  const opened = { ...other, contentOpen: { personal: new Set() } };
  assert.equal(canReadMeetingRaw({ ...meta, conversation_class: 'business' }, opened, { entityId: 'e-company' }), true, '"Everyone with access" opens a business call');
  // GET-1435: only a business call. A partner, internal or unclassed call stays closed to non-participants.
  assert.equal(canReadMeetingRaw({ ...meta, conversation_class: 'partner' }, opened, { entityId: 'e-company' }), false);
  assert.equal(canReadMeetingRaw(meta, opened, { entityId: 'e-company' }), false, 'a call we cannot class stays closed');
});

test('an attendee reads the call they were in', () => {
  const meta = { owner_user_id: 'u-rhea', attendee_emails: ['ines@harborline.example'] };
  assert.equal(canReadMeetingRaw(meta, other), true);
});

test('a system job reads everything', () => {
  assert.equal(canReadMeetingRaw({ owner_user_id: 'u-rhea' }, null), true);
});
