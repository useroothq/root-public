// An account with only a domain still needs a name a person reads (GET-1174): brightwakeai.com is
// "Brightwake AI", not "—" and not the domain twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameFromDomain } from '../src/lib/accountName.mjs';

test('the name is the domain\'s own label, readable', () => {
  assert.equal(nameFromDomain('brightwakeai.com'), 'Brightwake AI');
  assert.equal(nameFromDomain('genesy.ai'), 'Genesy');
  assert.equal(nameFromDomain('prospera-ai.com'), 'Prospera AI');
  assert.equal(nameFromDomain('fernpointcap.co.uk'), 'Fernpointcap');
  assert.equal(nameFromDomain('rev-box.com'), 'Rev Box');
  assert.equal(nameFromDomain('www.vanta.com'), 'Vanta');
  assert.equal(nameFromDomain('https://meadowflow.com/about'), 'Meadowflow');
  assert.equal(nameFromDomain('fernpoint-inc.com'), 'Fernpoint Inc');
  assert.equal(nameFromDomain('4xgtm.com'), '4xgtm');
  assert.equal(nameFromDomain('growthalliance.io'), 'Growthalliance');
  assert.equal(nameFromDomain('calendar.luma-mail.com'), 'Luma Mail');
  // "try", "get", "use" in front of a product's domain are not its name.
  assert.equal(nameFromDomain('trysignalbase.com'), 'Signalbase');
  assert.equal(nameFromDomain('getstuffdigital.co'), 'Stuffdigital');
  assert.equal(nameFromDomain('usehero.com'), 'Hero');
  assert.equal(nameFromDomain('getty.com'), 'Getty');
});

test('no name from nothing, or from an email provider', () => {
  assert.equal(nameFromDomain(''), null);
  assert.equal(nameFromDomain(null), null);
  assert.equal(nameFromDomain('gmail.com'), null);
  assert.equal(nameFromDomain('t-online.de'), null);
  assert.equal(nameFromDomain('localhost'), null);
});

test('a subdomain that is someone else takes no name from its parent (GET-1752)', () => {
  assert.equal(nameFromDomain('harborline.bench.useroothq.com'), null);
  assert.equal(nameFromDomain('fernpoint.example.com'), null);
  // Mail and calendar hosts are the parent's own.
  assert.equal(nameFromDomain('mail.fernpoint.com'), 'Fernpoint');
  assert.equal(nameFromDomain('www.fernpoint.co.uk'), 'Fernpoint');
});
