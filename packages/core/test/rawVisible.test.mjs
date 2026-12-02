// Leak-test for the per-member privacy chokepoint (PRIVACY_MODEL.md §7).
// Every leak-critical reader either calls rawVisible or mirrors its exact
// predicate at the DB level (owner_user_id IS NULL OR owner_user_id = viewer).
// So proving rawVisible's matrix + that the DB predicate matches it is the proof.
//
// Run: node --test packages/core/test/rawVisible.test.mjs  (after building core)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rawVisible } from '../dist/db/readContext.js';

const A = 'user-A';
const B = 'user-B';
const admin = { workspaceId: 'w', viewerUserId: 'owner', viewerScope: 'admin' };
const memberA = { workspaceId: 'w', viewerUserId: A, viewerScope: 'member' };

// Personal is private (GET-1143): an admin reads their own and the shared rows, never a teammate's.
test('an admin sees their own and shared raw, not a teammate\'s', () => {
  assert.equal(rawVisible('owner', admin), true);
  assert.equal(rawVisible(A, admin), false);
  assert.equal(rawVisible(B, admin), false);
  assert.equal(rawVisible(null, admin), true);
});

test('the system (no reader named, admin scope) sees all raw', () => {
  const system = { workspaceId: 'w', viewerUserId: null, viewerScope: 'admin' };
  assert.equal(rawVisible(A, system), true);
  assert.equal(rawVisible(null, system), true);
});

test('member sees their own raw', () => {
  assert.equal(rawVisible(A, memberA), true);
});

test('member sees shared (null-owner) raw', () => {
  assert.equal(rawVisible(null, memberA), true);
  assert.equal(rawVisible(undefined, memberA), true);
});

test('member CANNOT see another rep\'s raw — the core leak guard', () => {
  assert.equal(rawVisible(B, memberA), false);
});

test('no ctx sees nothing: a system caller says so with systemReadContext (GET-1060)', () => {
  assert.equal(rawVisible(A, undefined), false);
  assert.equal(rawVisible(B, undefined), false);
});

test('DB predicate matches rawVisible for member scope', () => {
  // The readers filter with `.or(owner_user_id.is.null, owner_user_id.eq.<viewer>)`.
  // Model it and assert it agrees with rawVisible on every owner value.
  const dbPredicate = (owner, viewer) => owner == null || owner === viewer;
  for (const owner of [A, B, null, undefined]) {
    assert.equal(
      dbPredicate(owner ?? null, A),
      rawVisible(owner, memberA),
      `mismatch for owner=${owner}`,
    );
  }
});

test('the visible_observations() backstop predicate matches rawVisible (Phase 4.1)', () => {
  // The SECURITY DEFINER function enforces, in the DB, the exact rawVisible rule:
  //   (p_viewer_is_admin OR owner_user_id IS NULL OR owner_user_id = p_viewer_user_id)
  // This is the backstop for the "reader forgot the filter" leak. Model that WHERE clause
  // and prove it agrees with rawVisible for BOTH scopes across every owner value — the same
  // invariant the live prod check confirmed (admin sees all; a member sees shared + own only).
  const backstop = (owner, viewerUserId, isAdmin) =>
    isAdmin || owner == null || owner === viewerUserId;
  // A named reader passes p_viewer_is_admin = false, whatever their role (GET-1143).
  const cases = [
    { ctx: admin, isAdmin: false, viewer: admin.viewerUserId },
    { ctx: memberA, isAdmin: false, viewer: A },
  ];
  for (const { ctx, isAdmin, viewer } of cases) {
    for (const owner of [A, B, null]) {
      assert.equal(
        backstop(owner, viewer, isAdmin),
        rawVisible(owner, ctx),
        `backstop mismatch: owner=${owner} scope=${ctx.viewerScope}`,
      );
    }
  }
});
