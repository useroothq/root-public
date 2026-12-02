// Sign-in never stores Clerk's default silhouette as someone's photo (GET-1209): it hid their
// character everywhere a teammate shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGenericAvatarUrl, signInPicture } from '../src/lib/genericAvatar.mjs';

const CLERK_DEFAULT = 'https://img.clerk.com/eyJ0eXBlIjoiZGVmYXVsdCIsImlpZCI6Imluc18yYWJjIiwicmlkIjoidXNlcl8yeHl6IiwiaW5pdGlhbHMiOiJCRyJ9';
const CLERK_PHOTO = 'https://img.clerk.com/eyJ0eXBlIjoicHJveHkiLCJzcmMiOiJodHRwczovL2ltYWdlcy5jbGVyay5kZXYvb2F1dGhfZ29vZ2xlL2ltZ18yYWJjIn0';

test('Clerk default and Gravatar blank are generic; real photos are not', () => {
  assert.ok(isGenericAvatarUrl(CLERK_DEFAULT));
  assert.ok(isGenericAvatarUrl('https://www.gravatar.com/avatar/00000000000000000000000000000000?d=mp'));
  assert.ok(!isGenericAvatarUrl(CLERK_PHOTO));
  assert.ok(!isGenericAvatarUrl('https://lh3.googleusercontent.com/a/abc=s96-c'));
  assert.ok(!isGenericAvatarUrl('character:wink-teal'));
  assert.ok(!isGenericAvatarUrl(null));
  assert.ok(!isGenericAvatarUrl('https://img.clerk.com/%%%'));
});

test('signInPicture keeps a real photo and drops a placeholder', () => {
  assert.equal(signInPicture(CLERK_DEFAULT), null);
  assert.equal(signInPicture(CLERK_PHOTO), CLERK_PHOTO);
  assert.equal(signInPicture(''), null);
  assert.equal(signInPicture(undefined), null);
});
