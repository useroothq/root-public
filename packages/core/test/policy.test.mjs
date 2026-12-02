// The policy module (GET-1060, GET-1111): who a request is, what their role may do, and what they
// may see. Everything here fails closed.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/policy.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  can, toolsFor, effectiveRole, principalFromReq, systemPrincipal, visibleSet, workspaceIsOpen,
  entityVisibleToMember, viewerVisibleAccountSet, getVisibilityScope,
  readContextFromReq, systemReadContext, teamReadContext, ownerScoped, rawVisible, factVisible, claimVisible, filterClaimsForViewer, inBook,
} from '../dist/policy/index.js';

const person = (role, capability = 'read_write') => ({ kind: 'person', workspaceId: 'ws', userId: 'u', role, capability });

test('each role gets what the table gives it, and owner counts as admin', () => {
  assert.equal(can(person('viewer'), 'context.use'), true);
  assert.equal(can(person('viewer'), 'record.use'), false);
  assert.equal(can(person('member'), 'record.use'), true);
  assert.equal(can(person('member'), 'set_icp.use'), false);
  assert.equal(can(person('admin'), 'set_icp.use'), true);
  assert.equal(can(person('owner'), 'set_icp.use'), true);
});

test('a tool that reads and writes has a rule for each', () => {
  assert.equal(can(person('viewer'), 'rules.read'), true);
  assert.equal(can(person('member'), 'rules.write'), true);
  assert.equal(can(person('viewer'), 'rules.write'), false);
  assert.equal(can(person('member'), 'webhooks.write'), false);
  assert.equal(can(person('admin'), 'webhooks.write'), true);
  assert.equal(can(person('viewer'), 'tasks.write'), false);
  assert.equal(can(person('member'), 'tasks.write'), true);
});

test('a read-only key is never more than a viewer, whoever holds it', () => {
  assert.equal(effectiveRole(person('owner', 'read_only')), 'viewer');
  assert.equal(can(person('owner', 'read_only'), 'set_icp.use'), false);
  assert.equal(can(person('owner', 'read_only'), 'rules.read'), true);
});

test('anything the table does not name is refused', () => {
  for (const action of ['nope.use', 'rules.delete', 'rules', '', 'constructor.use', 'rules.constructor', 'rules.read.extra']) {
    assert.equal(can(person('owner'), action), false, action);
  }
  assert.equal(can(null, 'whoami.use'), false);
  assert.equal(can(person('founder'), 'whoami.use'), false);
  assert.equal(can(person(null), 'whoami.use'), false);
});

test('toolsFor leaves out what a role can do nothing with, and keeps tools with a read', () => {
  const viewer = toolsFor(person('viewer'));
  assert.ok(viewer.includes('rules') && viewer.includes('tasks') && viewer.includes('score'));
  assert.ok(!viewer.includes('record') && !viewer.includes('set_icp'));
  const member = toolsFor(person('member'));
  assert.ok(member.includes('record') && !member.includes('set_icp'));
  assert.ok(toolsFor(person('admin')).includes('set_icp'));
  assert.deepEqual(toolsFor(null), []);
});

test('a request resolves to one principal, whichever way it came in', () => {
  assert.deepEqual(
    principalFromReq({ workspaceId: 'ws', memberUserId: 'u', workspaceRole: 'member', viewerScope: 'member' }),
    { kind: 'person', workspaceId: 'ws', userId: 'u', role: 'member', capability: 'read_write' });
  assert.deepEqual(
    principalFromReq({ workspaceId: 'ws', isApiKeyAuth: true, noContent: true, viewerScope: 'admin', keyCapability: 'read_only', memberUserId: 'x' }),
    { kind: 'workspace_key', workspaceId: 'ws', userId: null, role: 'admin', capability: 'read_only' });
  assert.equal(principalFromReq({ workspaceId: 'ws', isApiKeyAuth: true, isOAuth: true, memberUserId: 'u', workspaceRole: 'viewer', viewerScope: 'member' }).kind, 'oauth_app');
});

test('an admin holding a member-scoped key acts as a member', () => {
  const p = principalFromReq({ workspaceId: 'ws', isApiKeyAuth: true, memberUserId: 'u', workspaceRole: 'admin', viewerScope: 'member' });
  assert.equal(p.role, 'member');
  assert.equal(can(p, 'set_icp.use'), false);
});

test('a request with no role has none', () => {
  assert.equal(principalFromReq({ workspaceId: 'ws', memberUserId: 'u' }).role, null);
  assert.deepEqual(toolsFor(principalFromReq({})), []);
});

test('a request never becomes the system', () => {
  assert.notEqual(principalFromReq({ kind: 'system', workspaceId: 'ws' }).kind, 'system');
  assert.equal(can(systemPrincipal('ws'), 'set_icp.use'), true);
});

// ── visibility ─────────────────────────────────────────────────────────────────────────────────
function db({ workspace, error = null, claims = [], contacts = [], members = [] }) {
  return {
    from(table) {
      const rows = table === 'claims' ? claims : table === 'contacts' ? contacts : table === 'workspace_members' ? members : [];
      const b = {
        select() { return b; }, eq() { return b; }, is() { return b; }, in() { return b; }, not() { return b; }, limit() { return b; }, order() { return b; },
        maybeSingle: async () => (table === 'workspaces' ? { data: workspace, error } : { data: rows[0] ?? null, error: null }),
        then: (ok) => ok({ data: rows, error: null }),
      };
      return b;
    },
  };
}
const closed = { open_account_visibility: false };
const open = { open_account_visibility: null };

test('a workspace is open only when it says so; a missing row is closed, a failed read is neither', async () => {
  assert.equal(await workspaceIsOpen(db({ workspace: open }), 'ws'), true);
  assert.equal(await workspaceIsOpen(db({ workspace: closed }), 'ws'), false);
  assert.equal(await workspaceIsOpen(db({ workspace: null }), 'ws'), false);
  await assert.rejects(workspaceIsOpen(db({ workspace: open, error: { message: 'down' } }), 'ws'), (e) => e.code === 'access_unavailable' && e.status === 503);
});

test('no viewer on a closed workspace sees nothing, not everything', async () => {
  const sb = db({ workspace: closed });
  assert.equal(await entityVisibleToMember(sb, 'ws', null, 'acct'), false);
  const set = await viewerVisibleAccountSet(sb, 'ws', null);
  assert.equal(set.unrestricted, false);
  assert.equal(set.ids.size, 0);
  assert.equal((await getVisibilityScope(sb, 'ws', { viewerScope: 'member' })).restrict, true);
});

test('no viewer on an open workspace still reads it, and an admin always does', async () => {
  assert.equal(await entityVisibleToMember(db({ workspace: open }), 'ws', null, 'acct'), true);
  assert.equal(await entityVisibleToMember(db({ workspace: closed }), 'ws', null, 'acct', { isAdmin: true }), true);
});

test('a route with no scope on the request reads the role instead of assuming one', async () => {
  const admin = db({ workspace: closed, members: [{ role: 'owner' }] });
  assert.equal((await getVisibilityScope(admin, 'ws', { internalUserId: 'u' })).restrict, false);
  const member = db({ workspace: closed, members: [{ role: 'member' }] });
  assert.equal((await getVisibilityScope(member, 'ws', { internalUserId: 'u' })).restrict, true);
  const stranger = db({ workspace: closed });
  assert.equal((await getVisibilityScope(stranger, 'ws', { internalUserId: 'u' })).restrict, true);
});

test('visibleSet: empty for nobody, whole for the system, the book for a member', async () => {
  const empty = await visibleSet(db({ workspace: open }), null);
  assert.deepEqual([empty.unrestricted, empty.ids.size], [false, 0]);
  assert.equal((await visibleSet(db({ workspace: closed }), systemPrincipal('ws'))).unrestricted, true);
  const sb = db({ workspace: closed, claims: [{ entity_id: 'p1', value: { primary: 'u' } }], contacts: [{ company_id: 'c1' }] });
  const book = await visibleSet(sb, person('member'));
  assert.deepEqual([...book.ids].sort(), ['c1', 'p1']);
  assert.equal((await visibleSet(sb, person('admin'))).unrestricted, true);
});

// ── the read context ───────────────────────────────────────────────────────────────────────────
test('a request that never read the dial counts as closed', () => {
  assert.equal(readContextFromReq({ workspaceId: 'ws', memberUserId: 'u', viewerScope: 'member' }).openVisibility, false);
  assert.equal(readContextFromReq({ workspaceId: 'ws', memberUserId: 'u', viewerScope: 'member', openVisibility: true }).openVisibility, true);
});

test('no context sees no private row; the system says so out loud', () => {
  assert.equal(rawVisible('someone', undefined), false);
  assert.equal(rawVisible(null, undefined), false);
  assert.equal(rawVisible('someone', systemReadContext('ws')), true);
});

test('no context sees no claim', () => {
  const claim = { entity_id: 'a' };
  assert.equal(claimVisible(claim, undefined, new Set(['a'])), false);
  assert.deepEqual(filterClaimsForViewer([claim], undefined, new Set(['a'])), []);
  assert.equal(claimVisible(claim, systemReadContext('ws'), null), true);
});

test('a team read leaves out a rep\'s private document, and keeps what is unowned', () => {
  const team = teamReadContext('ws');
  assert.equal(rawVisible('rep', team), false);
  assert.equal(rawVisible(null, team), true);
  assert.equal(ownerScoped(team), true);
  assert.equal(rawVisible('rep', { ...team, viewerUserId: 'rep' }), true, 'a draft for its sender keeps their own');
});

test('inBook: no book reads everything, a row on no account stays, anything else must be in it', () => {
  assert.equal(inBook(null, 'a'), true);
  assert.equal(inBook(new Set(['a']), 'a'), true);
  assert.equal(inBook(new Set(['a']), 'b'), false);
  assert.equal(inBook(new Set(), null), true);
});

test('the brain page takes an admin, as it does in the app', () => {
  assert.equal(can(person('member'), 'write_brain.use'), false);
  assert.equal(can(person('admin'), 'write_brain.use'), true);
});

// A fact from a call that was not about a sale (a friend, the team, family: frame personal/internal)
// is its owner's alone (GET-1174). Every other fact is shared as before.
test('factVisible: a personal fact is its owner\'s alone; a shared one is everyone\'s', () => {
  const mine = { visibility: 'personal', owner_user_id: 'u1' };
  const member = (id, scope = 'member') => ({ workspaceId: 'ws', viewerUserId: id, viewerScope: scope });
  assert.equal(factVisible(mine, member('u1')), true);
  assert.equal(factVisible(mine, member('u2')), false);
  assert.equal(factVisible(mine, member('u2', 'admin')), false, 'an admin does not read a teammate\'s personal facts');
  assert.equal(factVisible(mine, teamReadContext('ws')), false, 'never in what the team reads');
  assert.equal(factVisible(mine, systemReadContext('ws')), true, 'the system still reads it');
  assert.equal(factVisible(mine, undefined), true, 'no context: the system, as before');
  assert.equal(factVisible({ visibility: 'shared', owner_user_id: 'u1' }, member('u2')), true);
  assert.equal(factVisible({}, member('u2')), true);
  assert.equal(factVisible(null, member('u2')), true);
});
