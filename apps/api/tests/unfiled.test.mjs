// People and companies we only heard about (GET-1172): one row per name, generic words left out,
// a draft from what was said. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNameLike, draftFor, groupUnfiled } from '../src/lib/unfiled.mjs';

test('names are kept; generic words, pairs and lowercase phrases are not', () => {
  for (const n of ['Marek', 'Ilse Varga', 'YHA', 'Northwind Labs', 'brightloom.io']) assert.equal(isNameLike(n), true, n);
  for (const n of ['friend', 'lawyers', 'girlfriend and her family', 'X and Y', 'the client team', 'someone']) assert.equal(isNameLike(n), false, n);
  // A description the reader wrote in place of a name (GET-1174): not a record.
  for (const n of ['Prospect (unnamed)', 'Investment firm (16 people)', 'Prospect', 'Lead']) assert.equal(isNameLike(n), false, n);
});

test('a draft takes the name apart, and a title and company when a mention says them', () => {
  assert.deepEqual(draftFor({ kind: 'person', name: 'Ilse Varga', whys: ['Founder of Northwind Labs who warned about the deal'] }),
    { first_name: 'Ilse', last_name: 'Varga', title: 'Founder', company: 'Northwind Labs', email: '' });
  assert.deepEqual(draftFor({ kind: 'person', name: 'Marek', whys: ['Refuses to issue the paperwork'] }),
    { first_name: 'Marek', last_name: '', title: '', company: '', email: '' });
  assert.deepEqual(draftFor({ kind: 'company', name: 'brightloom.io' }), { name: 'Brightloom', domain: 'brightloom.io' });
});

test('one row per name and kind, most mentioned first; dismissed, jokes and linked ones left out', () => {
  const m = (id, spoken_name, extra = {}) => ({ id, spoken_name, mention_kind: 'person', tier: 'unresolved', resolved_entity_id: null, standing: 'first_hand', method: 'none', source_kind: 'meeting', source_id: `s${id}`, said_at: `2026-11-0${id}`, why: `why ${id}`, quote: `quote ${id}`, ...extra });
  const groups = groupUnfiled([
    m('1', 'Marek'), m('2', 'Marek'), m('3', 'Ilse Varga'), m('4', 'friend'),
    m('5', 'Tomas', { standing: 'joke' }), m('6', 'Petra', { method: 'not_linkable' }), m('7', 'Ana', { tier: 'linked', resolved_entity_id: 'x' }),
  ]);
  assert.deepEqual(groups.map(g => [g.name, g.count, g.sources]), [['Marek', 2, 2], ['Ilse Varga', 1, 1]]);
  assert.deepEqual(groups[0].mention_ids, ['1', '2']);
});

test('possessives, roles and lowercase descriptions are not names', () => {
  for (const n of ["Bennet's girlfriend", "Pia's CPA", 'Immigration lawyer', 'International student advisor', "Pia's father's firm", 'Pia Mentors'])
    assert.equal(isNameLike(n), false, n);
  for (const n of ['Ludwig van Beethoven', 'Brandes International GmbH', 'Day AI']) assert.equal(isNameLike(n), true, n);
});

test('who it might be: same name, nearly the same, or a mis-heard start', async () => {
  const { candidatesFor } = await import('../src/lib/unfiled.mjs');
  const records = [
    { id: 'a', kind: 'person', name: 'Kormakur Arthursson' }, { id: 'b', kind: 'person', name: 'Marek Holm' },
    { id: 'c', kind: 'person', name: 'Marika Lund' }, { id: 'd', kind: 'company', name: 'Hbrandes' },
  ];
  assert.deepEqual(candidatesFor({ name: 'Marek', kind: 'person' }, records).map(c => [c.id, c.why]), [['b', 'same first name']]);
  assert.equal(candidatesFor({ name: 'Coor', kind: 'person' }, records)[0]?.id, 'a');
  assert.equal(candidatesFor({ name: 'Brandes', kind: 'company' }, records)[0]?.id, 'd');
});

test('a sound-alike needs the same first two letters: Coor is Kormakur, Cole is not Pia', async () => {
  const { candidatesFor } = await import('../src/lib/unfiled.mjs');
  const records = [{ id: 'a', kind: 'person', name: 'Kormakur Arthursson' }, { id: 'b', kind: 'person', name: 'Pia Nordeng' }, { id: 'c', kind: 'person', name: 'Sigurdur Ari' }];
  assert.equal(candidatesFor({ name: 'Coor', kind: 'person' }, records)[0]?.id, 'a');
  assert.deepEqual(candidatesFor({ name: 'Cole', kind: 'person' }, records), []);
  assert.deepEqual(candidatesFor({ name: 'Sagar', kind: 'person' }, records), []);
});

test('search finds an account by the start of its domain, starts first', async () => {
  const { rankRecords } = await import('../src/lib/unfiled.mjs');
  const records = [
    { id: 'a', kind: 'company', name: 'tripletrunk.com', domain: 'tripletrunk.com' },
    { id: 'b', kind: 'company', name: 'ivyentrepreneurs.com', domain: 'ivyentrepreneurs.com' },
    { id: 'c', kind: 'company', name: 'Northwind Ivy Labs', domain: null },
  ];
  assert.deepEqual(rankRecords(records, 'ivyent').map(r => r.id), ['b']);
  assert.deepEqual(rankRecords(records, 'ivy').map(r => r.id), ['b', 'c']);
  assert.deepEqual(rankRecords(records, 'https://ivyentrepreneurs.com').map(r => r.id), ['b']);
});

test('context picks the right one of two people with one first name', async () => {
  const { candidatesFor } = await import('../src/lib/unfiled.mjs');
  const records = [
    { id: 'v', kind: 'person', name: 'Marek Voss', company: 'rev-box.com' },
    { id: 'g', kind: 'person', name: 'Marek Gray', company: 'Northwind' },
  ];
  const c = candidatesFor({ name: 'Marek', kind: 'person', whys: ["Northwind's CRO asking for a contract"] }, records);
  assert.equal(c[0].id, 'g');
  assert.match(c[0].why, /works at Northwind/);
});
