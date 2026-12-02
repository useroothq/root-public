// Message content setting (GET-1254). Settings › General › Permissions can open message and call
// content on company records to everyone with account access. Personal records, personal calls and
// workspace keys stay closed, and so does any row whose record is unknown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_CONTENT_VIEWER } from '../dist/db/readContext.js';
import {
  canReadMessage, canReadMeetingRaw, contentOpenOn, loadMessageViewer, forgetMessageViewers, TEAM_VIEWER,
} from '../dist/privacy/messagePrivacy.mjs';
import { getObservations } from '../dist/db/observations.js';

const COMPANY = 'ent-harborline';
const PERSONAL = 'ent-avery-friend';

const closed = { userId: 'u-theo', emails: new Set(['theo@bramwell.example']) };
const open = { ...closed, contentOpen: { personal: new Set([PERSONAL]) } };

const averyEmail = (entity_id) => ({
  entity_id,
  property: 'interaction.email_sent', owner_user_id: 'u-avery',
  value: { description: 'Pricing for the pilot', summary: 'Pricing for the pilot' },
  raw: { from: 'avery@bramwell.example', to: ['rowan@harborline.example'] },
});

test('participants only (the default): a teammate does not read the email', () => {
  assert.equal(canReadMessage(averyEmail(COMPANY), closed), false);
});

test('opened: a teammate reads the email on a company record', () => {
  assert.equal(canReadMessage(averyEmail(COMPANY), open), true);
});

test('opened: a personal record stays private', () => {
  assert.equal(canReadMessage(averyEmail(PERSONAL), open), false);
});

test('opened: a row with no record stays private', () => {
  assert.equal(canReadMessage({ ...averyEmail(COMPANY), entity_id: undefined }, open), false);
  assert.equal(contentOpenOn(open, null), false);
});

test('opened: a workspace key and the team viewer still read nothing owned', () => {
  const key = { userId: NO_CONTENT_VIEWER, emails: new Set(), contentOpen: { personal: new Set() } };
  assert.equal(canReadMessage(averyEmail(COMPANY), key), false);
  assert.equal(canReadMessage(averyEmail(COMPANY), TEAM_VIEWER), false);
});

test('calls: opened on a company record, never a personal call or a personal record', () => {
  // A business call (GET-1435: only the workspace's calls open; a partner or private one is tested in
  // rawReadConversationClass.test.mjs).
  const meta = { owner_user_id: 'u-avery', host_email: 'avery@bramwell.example', conversation_class: 'business' };
  assert.equal(canReadMeetingRaw(meta, closed, { entityId: COMPANY }), false);
  assert.equal(canReadMeetingRaw(meta, open, { entityId: COMPANY }), true);
  assert.equal(canReadMeetingRaw({ ...meta, visibility: 'personal' }, open, { entityId: COMPANY }), false);
  assert.equal(canReadMeetingRaw(meta, open, { entityId: PERSONAL }), false);
  assert.equal(canReadMeetingRaw(meta, open), false, 'no record given: closed');
});

// A stub client: workspaces answers the setting, private_entity_ids the personal records.
function stub({ setting = 'participants', personal = [], fail = false, partnerCalls = false } = {}) {
  const rpcCalls = [];
  const sb = {
    rpcCalls,
    from(table) {
      const q = {
        select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q,
        maybeSingle: async () => (fail ? { data: null, error: { message: 'down' } }
          : table === 'workspaces' ? { data: { message_content_visibility: setting, partner_calls_business: partnerCalls }, error: null } : { data: null, error: null }),
        then: (res) => res({ data: [], error: null }),
      };
      return q;
    },
    rpc(name, args) {
      rpcCalls.push({ name, args });
      if (name === 'private_entity_ids') return Promise.resolve({ data: personal.map((entity_id) => ({ entity_id, kind: 'person' })), error: null });
      return Promise.resolve({ data: [], error: null });
    },
  };
  return sb;
}

test('the viewer carries the setting only when the workspace opened content', async () => {
  forgetMessageViewers();
  const a = await loadMessageViewer(stub(), 'w-closed', 'u-theo');
  assert.equal(a.contentOpen, undefined);
  const b = await loadMessageViewer(stub({ setting: 'account', personal: [PERSONAL] }), 'w-open', 'u-theo');
  assert.ok(b.contentOpen);
  assert.equal(b.contentOpen.personal.has(PERSONAL), true);
  const c = await loadMessageViewer(stub({ fail: true }), 'w-down', 'u-theo');
  assert.equal(c.contentOpen, undefined, 'an unreadable setting keeps content closed');
  const d = await loadMessageViewer(stub({ setting: 'account' }), 'w-open-key', NO_CONTENT_VIEWER);
  assert.equal(d.contentOpen, undefined, 'a workspace key is never opened');
});

test('getObservations asks the database to open content only on an opened company record', async () => {
  forgetMessageViewers();
  const sb = stub({ setting: 'account', personal: [PERSONAL] });
  const ctx = { workspaceId: 'w-obs', viewerUserId: 'u-theo', viewerScope: 'member' };
  await getObservations(sb, 'w-obs', COMPANY, {}, ctx);
  await getObservations(sb, 'w-obs', PERSONAL, {}, ctx);
  const calls = sb.rpcCalls.filter((c) => c.name === 'visible_observations_v2');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args.p_content_open, true);
  assert.equal(calls[1].args.p_content_open, undefined);
  assert.equal(calls[0].args.p_viewer_user_id, 'u-theo', 'the viewer is still named');
});

test('the opened viewer carries "Partner calls count as business" (GET-1435)', async () => {
  forgetMessageViewers();
  const off = await loadMessageViewer(stub({ setting: 'account' }), 'w-partner-off', 'u-theo');
  assert.equal(off.contentOpen.partnerIsBusiness, false);
  const on = await loadMessageViewer(stub({ setting: 'account', partnerCalls: true }), 'w-partner-on', 'u-theo');
  assert.equal(on.contentOpen.partnerIsBusiness, true);
  const partner = { owner_user_id: 'u-avery', conversation_class: 'partner' };
  assert.equal(canReadMeetingRaw(partner, off, { entityId: COMPANY }), false);
  assert.equal(canReadMeetingRaw(partner, on, { entityId: COMPANY }), true);
});
