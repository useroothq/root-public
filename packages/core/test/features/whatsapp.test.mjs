// A teammate's own WhatsApp (GET-1354): only 1:1 chats with one known, external person are filed,
// privately, and the webhook and the history read file each message once.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/features/whatsapp.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  whatsappPhone, isOneToOneChat, phoneVariants, personByPhone, whatsappMessageText,
  fileWhatsAppMessage, handleWhatsAppWebhook, backfillWhatsApp,
} from '../../dist/features/index.js';
import { isPrivateMessageType } from '../../dist/index.js';

// A claims table with phone numbers on people, as the contacts view's writes store them (jsonb strings).
function db(phones = {}) {
  return {
    from(table) {
      const filters = {};
      const q = {
        select() { return q; },
        eq(col, val) { filters[col] = val; return q; },
        in(col, vals) { filters[col] = vals; return q; },
        is() { return q; },
        limit() { return q; },
        then(resolve) {
          if (table !== 'claims') return resolve({ data: [], error: null });
          const want = JSON.parse(filters.value);
          const data = Object.entries(phones).filter(([, p]) => p === want).map(([entity_id]) => ({ entity_id }));
          return resolve({ data, error: null });
        },
      };
      return q;
    },
  };
}

const logged = () => {
  const rows = [];
  return { rows, logActivity: async (_db, row) => { rows.push(row); return { id: 'x' }; } };
};
const external = { isEntityInternal: async () => false };

test('a person id gives a number; groups, lists, channels and hidden numbers give none', () => {
  assert.equal(whatsappPhone('33612345678@s.whatsapp.net'), '+33612345678');
  assert.equal(whatsappPhone('14155550123@c.us'), '+14155550123');
  assert.equal(whatsappPhone('33612345678:12@s.whatsapp.net'), '+33612345678');
  assert.equal(whatsappPhone('120363025246125486@g.us'), null);
  assert.equal(whatsappPhone('status@broadcast'), null);
  assert.equal(whatsappPhone('120363170000000000@newsletter'), null);
  assert.equal(whatsappPhone('204570009876543@lid'), null);
  assert.equal(whatsappPhone(''), null);
  assert.deepEqual(phoneVariants('+33612345678'), ['+33612345678', '33612345678']);
});

test('a chat is 1:1 unless Unipile or its ids or its people say group', () => {
  assert.equal(isOneToOneChat({ provider_id: '33612345678@s.whatsapp.net' }), true);
  assert.equal(isOneToOneChat({ provider_id: '120363025246125486@g.us' }), false);
  assert.equal(isOneToOneChat({ is_group: true }), false);
  assert.equal(isOneToOneChat({ attendees: [{}, {}, {}] }), false);
  assert.equal(isOneToOneChat({ attendees: [{}, {}] }), true);
});

test('a number held by two people matches neither', async () => {
  assert.equal(await personByPhone(db({ p1: '+33612345678' }), 'ws', '+33612345678'), 'p1');
  assert.equal(await personByPhone(db({ p1: '33612345678' }), 'ws', '+33612345678'), 'p1');
  assert.equal(await personByPhone(db({ p1: '+33612345678', p2: '33612345678' }), 'ws', '+33612345678'), null);
  assert.equal(await personByPhone(db({}), 'ws', '+33612345678'), null);
});

test('a message is filed on the matched person, private to the member, never on a teammate or a stranger', async () => {
  const l = logged();
  const base = { workspaceId: 'ws', ownerUserId: 'member', accountId: 'acc', chatId: 'c1', messageId: 'm1', isOutbound: false, occurredAt: '2026-11-14T10:00:00Z', text: 'Can we start Monday?' };
  const r = await fileWhatsAppMessage(db({ p1: '+33612345678' }), { ...base, otherId: '33612345678@s.whatsapp.net' }, { ...l, ...external });
  assert.deepEqual(r, { filed: true, entityId: 'p1' });
  assert.equal(l.rows[0].type, 'whatsapp_message');
  assert.equal(l.rows[0].source, 'whatsapp');
  assert.equal(l.rows[0].ownerUserId, 'member');
  assert.equal(l.rows[0].externalId, 'wa_m1');
  assert.equal(l.rows[0].rawData.is_outbound, false);
  assert.ok(isPrivateMessageType('interaction.whatsapp_message'));

  assert.deepEqual(await fileWhatsAppMessage(db({}), { ...base, otherId: '33612345678@s.whatsapp.net' }, { ...l, ...external }), { skipped: 'no_match' });
  assert.deepEqual(await fileWhatsAppMessage(db({ p1: '+33612345678' }), { ...base, otherId: '33612345678@s.whatsapp.net' },
    { ...l, isEntityInternal: async () => true }), { skipped: 'teammate' });
  assert.deepEqual(await fileWhatsAppMessage(db({}), { ...base, otherId: '204570009876543@lid' }, { ...l, ...external }), { skipped: 'no_phone' });
  assert.equal(l.rows.length, 1);
});

test('the webhook files the other person: the sender when received, the attendee when sent', async () => {
  const conn = { connectionByAccount: async () => ({ workspace_id: 'ws', owner_user_id: 'member' }) };
  const phones = db({ p1: '+33612345678' });
  const received = {
    event: 'message_received', account_type: 'WHATSAPP', account_id: 'acc', chat_id: 'c1', message_id: 'm1', timestamp: '2026-11-14T10:00:00Z',
    account_info: { user_id: '4915112345678@s.whatsapp.net' }, message: 'Hi',
    sender: { attendee_provider_id: '33612345678@s.whatsapp.net' },
    attendees: [{ attendee_provider_id: '33612345678@s.whatsapp.net' }, { attendee_provider_id: '4915112345678@s.whatsapp.net' }],
  };
  let l = logged();
  assert.equal((await handleWhatsAppWebhook(phones, received, { ...conn, ...l, ...external })).filed, true);
  assert.equal(l.rows[0].rawData.is_outbound, false);

  const sent = { ...received, message_id: 'm2', sender: { attendee_provider_id: '4915112345678@s.whatsapp.net' } };
  l = logged();
  assert.equal((await handleWhatsAppWebhook(phones, sent, { ...conn, ...l, ...external })).filed, true);
  assert.equal(l.rows[0].rawData.is_outbound, true);
  assert.equal(l.rows[0].contactId, 'p1');

  l = logged();
  const group = { ...received, attendees: [{}, {}, {}] };
  assert.equal((await handleWhatsAppWebhook(phones, group, { ...conn, ...l, ...external })).skipped, 'group');
  assert.equal((await handleWhatsAppWebhook(phones, { ...received, account_type: 'LINKEDIN' }, { ...conn, ...l })).skipped, 'not_whatsapp');
  assert.equal((await handleWhatsAppWebhook(phones, received, { ...conn, ...l, workspaceId: 'other' })).skipped, 'other_workspace');
  assert.equal((await handleWhatsAppWebhook(phones, received, { connectionByAccount: async () => null, ...l })).skipped, 'no_connection');
  assert.equal(l.rows.length, 0);
});

test('the history read opens only chats with a known person, and files by the id the webhook uses', async () => {
  const opened = [];
  const api = {
    async get(path) {
      if (path === '/chats') return { items: [
        { id: 'c1', attendee_provider_id: '33612345678@s.whatsapp.net', provider_id: '33612345678@s.whatsapp.net' },
        { id: 'c2', attendee_provider_id: '4930111111@s.whatsapp.net', provider_id: '4930111111@s.whatsapp.net' },
        { id: 'c3', provider_id: '120363025246125486@g.us' },
      ], cursor: null };
      opened.push(path);
      return { items: [
        { id: 'm1', text: 'Hello', is_sender: 0, timestamp: '2026-11-10T09:00:00Z' },
        { id: 'm2', text: '', attachments: [{ type: 'audio' }], is_sender: 1, timestamp: '2026-11-10T09:05:00Z' },
      ], cursor: null };
    },
  };
  const l = logged();
  const stats = await backfillWhatsApp(db({ p1: '+33612345678' }), { workspaceId: 'ws', ownerUserId: 'member', accountId: 'acc', now: Date.parse('2026-11-14T00:00:00Z') }, { api, ...l, ...external });
  assert.deepEqual(stats, { chats: 3, read: 1, filed: 2 });
  assert.deepEqual(opened, ['/chats/c1/messages']);
  assert.deepEqual(l.rows.map((r) => r.externalId), ['wa_m1', 'wa_m2']);
  assert.equal(l.rows[1].description, '[Voice note]');
  assert.equal(whatsappMessageText({ text: '  ' }), '');
});
