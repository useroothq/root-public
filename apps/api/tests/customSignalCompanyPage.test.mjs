// Custom signals judge against the Company page (GET-1174): a rule about "our thesis" means nothing
// without it. The fact's context is evidence too, and a quote from it counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCustomSignal } from '@useroothq/core/features';

const claim = { value: { content: 'Built an RMS on an open-source CRM', metadata: { context: 'He did not need to build it from scratch because the CRM has all that stuff.' } } };
const definition = { rule: 'Anything that supports or cuts against our thesis', examples: [] };

test('the Company page goes in as who_we_are, and the context is evidence', async () => {
  let sent = null;
  const generate = async (req) => { sent = req; return { content: [{ type: 'text', text: JSON.stringify({ matched: true, quote: 'did not need to build it from scratch' }) }] }; };
  const out = await classifyCustomSignal(definition, claim, { gate: async () => {}, generate, meter: async () => {}, aboutUs: 'Our thesis: teams want a platform to build on.' });
  const body = JSON.parse(sent.messages[0].content);
  assert.equal(body.who_we_are, 'Our thesis: teams want a platform to build on.');
  assert.match(sent.system, /who_we_are describes our own company/);
  assert.deepEqual(out, { quote: 'did not need to build it from scratch' });
});

test('without a Company page nothing about it is sent', async () => {
  let sent = null;
  const generate = async (req) => { sent = req; return { content: [{ type: 'text', text: '{"matched":false,"quote":""}' }] }; };
  assert.equal(await classifyCustomSignal(definition, claim, { gate: async () => {}, generate, meter: async () => {} }), null);
  assert.equal('who_we_are' in JSON.parse(sent.messages[0].content), false);
  assert.doesNotMatch(sent.system, /who_we_are/);
});
