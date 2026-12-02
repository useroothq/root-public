// Email and Phone fields (GET-1217): an email is checked on save, a phone number is stored one way so
// it reads one way everywhere. Invented numbers and .example domains only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEmail, checkPhone } from '../dist/services/contactFields.mjs';
import { checkAiValue } from '../dist/services/aiFields.mjs';

test('an email is trimmed, its domain lowercased, and a mailto: prefix dropped', () => {
  assert.deepEqual(checkEmail('  Mara.Fenwick@Northwind.EXAMPLE '), { value: 'Mara.Fenwick@northwind.example' });
  assert.deepEqual(checkEmail('mailto:theo+crm@fernpoint.example'), { value: 'theo+crm@fernpoint.example' });
  assert.deepEqual(checkEmail('ops@mail.harborline.co.example'), { value: 'ops@mail.harborline.co.example' });
});

test('a malformed email is refused', () => {
  for (const bad of ['mara', 'mara@', '@northwind.example', 'mara@northwind', 'mara@@northwind.example',
    'mara fenwick@northwind.example', 'mara@north wind.example', 'mara@northwind..example', 'mara@.northwind.example',
    'mara@northwind.example.', 'mara@-northwind.example', '.mara@northwind.example', 'ma..ra@northwind.example',
    'mara@northwind.e', `${'a'.repeat(65)}@northwind.example`]) {
    assert.deepEqual(checkEmail(bad), { error: 'not_an_email' }, bad);
  }
});

test('a phone number is stored as + and digits when it has a country, digits when it has none', () => {
  assert.deepEqual(checkPhone('+1 (415) 555-0123'), { value: '+14155550123' });
  assert.deepEqual(checkPhone('0049 30 1234 5678'), { value: '+493012345678' });
  assert.deepEqual(checkPhone('+44 20 7946 0958'), { value: '+442079460958' });
  assert.deepEqual(checkPhone('(415) 555-0123'), { value: '+14155550123' }, 'ten digits in the North American shape');
  assert.deepEqual(checkPhone('1-415-555-0123'), { value: '+14155550123' });
  assert.deepEqual(checkPhone('030 1234 5678'), { value: '03012345678' }, 'a national number keeps its leading 0');
  assert.deepEqual(checkPhone('tel:+14155550123'), { value: '+14155550123' });
  assert.deepEqual(checkPhone('+1 415 555 0123 ext. 42'), { value: '+14155550123;ext=42' });
  assert.deepEqual(checkPhone('+1.415.555.0123 x7'), { value: '+14155550123;ext=7' });
});

test('something that is not a phone number is refused', () => {
  for (const bad of ['call me', '12345', '+1 415 555 0123 4567 890', 'abc-defg', '415-555-01a3', '+', '++14155550123', '1+415']) {
    assert.deepEqual(checkPhone(bad), { error: 'not_a_phone' }, bad);
  }
});

test('the AI fills email and phone fields with the same checks', () => {
  assert.deepEqual(checkAiValue({ type: 'email' }, 'Theo@Fernpoint.example'), { value: 'Theo@fernpoint.example' });
  assert.equal(checkAiValue({ type: 'email' }, 'theo at fernpoint').error, 'not_an_email');
  assert.deepEqual(checkAiValue({ type: 'phone' }, '+1 415 555 0123'), { value: '+14155550123' });
  assert.equal(checkAiValue({ type: 'phone' }, 'ask reception').error, 'not_a_phone');
});
