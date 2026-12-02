import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeCallbackUrl } from '../src/lib/connectCallback.mjs';

test('a new-tab connect ends on our own /connected.html, on the calling origin only (GET-1350)', () => {
  const app = 'https://app.example.test';
  assert.equal(safeCallbackUrl(`${app}/connected.html`, app), `${app}/connected.html`);
  assert.equal(safeCallbackUrl(`${app}/connected.html?x=1`, app), `${app}/connected.html`, 'no query passes through');
  assert.equal(safeCallbackUrl('https://evil.example/connected.html', app), null, 'another origin is dropped');
  assert.equal(safeCallbackUrl(`${app}/settings`, app), null, 'any other page is dropped');
  assert.equal(safeCallbackUrl(`${app}/connected.html`, null), null, 'no origin, no callback');
  assert.equal(safeCallbackUrl('http://app.example.test/connected.html', 'http://app.example.test'), null, 'plain http only on localhost');
  assert.equal(safeCallbackUrl('http://localhost:3030/connected.html', 'http://localhost:3030'), 'http://localhost:3030/connected.html');
  assert.equal(safeCallbackUrl('not a url', app), null);
});
