// GET-1236: option colours and a currency per field, kept in the field's config. Existing fields
// (string-array options, no config) read as before.
//
// Run: node --test apps/api/tests/fieldStyle.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TAG_COLORS, normalizeField, fieldPatch, mergeFields, objectList, normalizeCurrency,
} from '../src/lib/fieldRegistry.mjs';

test('a currency is a real ISO 4217 code, upper-cased', () => {
  assert.equal(normalizeCurrency('eur'), 'EUR');
  assert.equal(normalizeCurrency('CHF'), 'CHF');
  assert.equal(normalizeCurrency('EURO'), null);
  assert.equal(normalizeCurrency('XYZ'), null);
  assert.equal(normalizeCurrency(null), null);
});

test('a select keeps its options as strings and its colours in config; options may come as { label, color }', () => {
  const { field } = normalizeField({ object: 'company', label: 'Source', type: 'select', options: ['Harborline', { label: 'Website', color: 'blue' }], option_colors: { Harborline: 'red' } });
  assert.deepEqual(field.options, ['Harborline', 'Website']);
  assert.deepEqual(field.config, { option_colors: { Harborline: 'red', Website: 'blue' } });
  // No colours: no config, so the field is stored exactly as before.
  const plain = normalizeField({ object: 'company', label: 'Tier', type: 'select', options: ['A', 'B'] }).field;
  assert.equal(plain.config, undefined);
});

test('a colour outside the palette, or for an option the field lacks, is refused', () => {
  assert.equal(normalizeField({ object: 'company', label: 'S', type: 'select', options: ['A'], option_colors: { A: 'magenta' } }).error, 'bad_color');
  assert.equal(normalizeField({ object: 'company', label: 'S', type: 'select', options: ['A'], option_colors: { B: 'red' } }).error, 'not_an_option');
  assert.equal(normalizeField({ object: 'company', label: 'S', type: 'select', options: [{ label: 'A', color: 'neon' }] }).error, 'bad_color');
  assert.deepEqual(TAG_COLORS, ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']);
});

test('a currency field takes its currency; none keeps today\'s USD; a bad code is refused', () => {
  assert.deepEqual(normalizeField({ object: 'deal', label: 'Fee', type: 'currency', currency: 'eur' }).field.config, { currency: 'EUR' });
  assert.equal(normalizeField({ object: 'deal', label: 'Fee', type: 'currency' }).field.config, undefined);
  assert.equal(normalizeField({ object: 'deal', label: 'Fee', type: 'currency', currency: 'euros' }).error, 'bad_currency');
  // A currency on a field that isn't money is ignored, not stored.
  assert.equal(normalizeField({ object: 'deal', label: 'Note', type: 'text', currency: 'EUR' }).field.config, undefined);
});

test('a patch sets colours (null takes one back to automatic), renamed options drop their old colours', () => {
  const current = { type: 'select', options: ['A', 'B'], config: { option_colors: { A: 'red', B: 'blue' } } };
  assert.deepEqual(fieldPatch({ option_colors: { B: 'green', A: null } }, current).patch.config, { option_colors: { B: 'green' } });
  assert.deepEqual(fieldPatch({ options: ['A', 'C'] }, current).patch, { options: ['A', 'C'], config: { option_colors: { A: 'red' } } });
  assert.deepEqual(fieldPatch({ options: [{ label: 'A' }, { label: 'D', color: 'pink' }] }, current).patch.config, { option_colors: { A: 'red', D: 'pink' } });
  assert.equal(fieldPatch({ option_colors: { A: 'nope' } }, current).error, 'bad_color');
  assert.equal(fieldPatch({ option_colors: { Z: 'red' } }, current).error, 'not_an_option');
  // Nothing about colours: config untouched.
  assert.equal(fieldPatch({ label: 'X' }, current).patch.config, undefined);
});

test('a patch sets a currency field\'s currency and keeps the rest of its config', () => {
  const current = { type: 'currency', config: { other: 1 } };
  assert.deepEqual(fieldPatch({ currency: 'gbp' }, current).patch.config, { other: 1, currency: 'GBP' });
  assert.equal(fieldPatch({ currency: 'pounds' }, current).error, 'bad_currency');
  assert.equal(fieldPatch({ currency: 'GBP' }, { type: 'number' }).patch.config, undefined);
});

test('the field list carries the colours and the currency; an old field reads as before', () => {
  const rows = [
    { object: 'company', key: 'source', label: 'Source', type: 'select', options: ['A'], config: { option_colors: { A: 'red' } } },
    { object: 'company', key: 'fee', label: 'Fee', type: 'currency', config: { currency: 'EUR' } },
    { object: 'company', key: 'tier', label: 'Tier', type: 'select', options: ['X'], config: {} },
  ];
  const fields = mergeFields('company', rows);
  assert.deepEqual(fields.find(f => f.key === 'source').config, { option_colors: { A: 'red' } });
  assert.deepEqual(fields.find(f => f.key === 'fee').config, { currency: 'EUR' });
  assert.equal('config' in fields.find(f => f.key === 'tier'), false);
});

test('a rollup or lookup of a currency field keeps its currency, a lookup of a select its colours', () => {
  const objects = [{ key: 'product', label: 'Product', plural: 'Products' }];
  const rows = [
    { object: 'product', key: 'price', label: 'Price', type: 'currency', config: { currency: 'CHF' } },
    { object: 'product', key: 'kind', label: 'Kind', type: 'select', options: ['A'], config: { option_colors: { A: 'teal' } } },
    { object: 'company', key: 'total', label: 'Total', type: 'rollup', config: { link: 'l', dir: 'in', to: 'product', field: 'price', fn: 'sum', result_type: 'currency' } },
    { object: 'company', key: 'kinds', label: 'Kinds', type: 'lookup', config: { link: 'l', dir: 'in', to: 'product', field: 'kind', result_type: 'select', options: ['A'] } },
    { object: 'company', key: 'n', label: 'N', type: 'rollup', config: { link: 'l', dir: 'in', to: 'product', field: null, fn: 'count', result_type: 'number' } },
  ];
  const company = objectList(objects, rows).find(o => o.key === 'company').fields;
  assert.equal(company.find(f => f.key === 'total').config.currency, 'CHF');
  assert.deepEqual(company.find(f => f.key === 'kinds').config.option_colors, { A: 'teal' });
  assert.equal(company.find(f => f.key === 'n').config.currency, undefined);
});
