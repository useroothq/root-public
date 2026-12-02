// Where a fact was said (GET-1147): the memory layer's mention first, then the quote located in
// the call's transcript. The words around it go only to the call's owner or an admin.
//
// Run: cd apps/api && node --test tests/claimContext.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { claimContextRouter, bestMention } from '../src/routes/api/claimContext.mjs';

const WS = 'ws';
const CLAIM = '11111111-1111-4111-8111-111111111111';
const transcript = ['Ren: Thanks.', 'Mira Holt: I can connect you with two CROs', 'in our portfolio.', 'Ren: Great.'].join('\n');

function fakeDb({ mentions = [], owner = 'u-owner' } = {}) {
  return () => ({
    from(table) {
      const q = {
        select() { return q; }, eq() { return q; }, like() { return q; }, is() { return q; }, limit() { return q; },
        maybeSingle: async () => ({
          data: table === 'claims' && !q.doc
            ? { id: CLAIM, entity_id: 'mira', value: { metadata: { quote: 'I can connect you with two CROs in our portfolio', source_ref: 'source://wispr/1', speaker: 'Mira' } } }
            : { entity_id: 'mira', owner },
          error: null,
        }),
        then(resolve) { resolve({ data: table === 'memory_mentions' ? mentions : [], error: null }); },
      };
      // The second claims read is the meeting_notes lookup.
      if (table === 'claims') { fakeDb.n = (fakeDb.n ?? 0) + 1; q.doc = fakeDb.n % 2 === 0; }
      return q;
    },
  });
}

async function call({ viewer, mentions, admin = false }) {
  fakeDb.n = 0;
  const app = express();
  app.use((req, _res, next) => { req.internalUserId = viewer; next(); });
  app.use('/api/claims', claimContextRouter({
    db: fakeDb({ mentions }), auth: (_q, _s, next) => next(), visible: async () => true,
    roles: { member: async () => true, admin: async () => admin },
    readNotes: async () => [{ content: transcript, metadata: { doc_type: 'meeting_notes', source_ref: 'source://wispr/1' } }],
  }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/claims/${CLAIM}/context?workspaceId=${WS}`);
    return { status: r.status, body: await r.json() };
  } finally { await new Promise((r) => server.close(r)); }
}

test("the call's owner sees the lines around the quote, located in its transcript", async () => {
  const { status, body } = await call({ viewer: 'u-owner' });
  assert.equal(status, 200);
  assert.equal(body.line_from, 2);
  assert.equal(body.line_to, 3);
  assert.equal(body.speaker, 'Mira Holt');
  assert.deepEqual(body.around.filter(l => l.hit).map(l => l.n), [2, 3]);
});

test("someone who isn't on the call gets the line range but never the transcript's words", async () => {
  const { body } = await call({ viewer: 'u-other' });
  assert.equal(body.line_from, 2);
  assert.deepEqual(body.around, []);
  assert.equal((await call({ viewer: 'u-other', admin: true })).body.around.length > 0, true, 'an admin may');
});

test("the memory layer's mention wins: its why, speaker and lines, and only a mention this viewer may see", async () => {
  const mentions = [
    { quote: 'two CROs in our portfolio', why: 'Came up when we asked about hiring.', speaker: 'Mira Holt', speaker_uncertain: false, line_start: 41, line_end: 44, visibility: 'personal', owner_user_id: 'u-owner' },
  ];
  const mine = (await call({ viewer: 'u-owner', mentions })).body;
  assert.equal(mine.why, 'Came up when we asked about hiring.');
  assert.equal(mine.line_from, 41);
  const theirs = (await call({ viewer: 'u-other', mentions })).body;
  assert.equal(theirs.why, null, "someone else's personal mention stays theirs");
});

test('bestMention picks the one whose quote overlaps', () => {
  assert.equal(bestMention([{ quote: 'something else' }, { quote: 'two CROs' }], 'I can connect you with two CROs').quote, 'two CROs');
  assert.equal(bestMention([], 'x'), null);
});
