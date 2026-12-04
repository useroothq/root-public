// GET-1042: the after-call follow-up reads what the workspace has learned for the account (the
// Intelligence files, as a draft) and the card keeps which points its email was shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { followUpIntelligence } from '../src/workers/followUpBuilder.mjs';

const TEXT = '## Intelligence\n\n### Objection playbook — Security review\n\nSend the SOC 2 report first. [objections:b1a2b3c4]';

test('the follow-up reads the account\'s Intelligence as a draft and keeps the points it was shown', async () => {
  const seen = [];
  const read = async (_sb, ws, opts) => { seen.push({ ws, ...opts }); return { text: TEXT, used: [] }; };
  const out = await followUpIntelligence({}, 'ws', 'acct-quillmere', { read });
  assert.deepEqual(seen.map((s) => [s.ws, s.companyId, s.purpose]), [['ws', 'acct-quillmere', 'draft']]);
  assert.equal(out.text, TEXT);
  assert.deepEqual(out.refs, ['objections:b1a2b3c4']);
});

test('none, or a reader that fails: null, and the card reads as before', async () => {
  assert.equal(await followUpIntelligence({}, 'ws', 'a', { read: async () => null }), null);
  assert.equal(await followUpIntelligence({}, 'ws', 'a', { read: async () => { throw new Error('down'); } }), null);
});
