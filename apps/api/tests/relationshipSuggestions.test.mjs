// Relationship suggestions (GET-1174): a fact on one record that names another, in words that say
// what they are to each other, is offered for confirmation. Nothing is saved until someone confirms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestRelationships, relationshipCue } from '../src/lib/network.mjs';

const people = [
  { id: 'pia', kind: 'person', name: 'Pia Nordeng' },
  { id: 'rhea', kind: 'person', name: 'Rhea Sethi' },
  { id: 'tom', kind: 'person', name: 'Tom Graham' },
  { id: 'rare', kind: 'company', name: 'Rarecraft' },
];

test('relationshipCue reads the relationship a sentence names, and nothing from plain talk', () => {
  assert.equal(relationshipCue('Tom is the co-founder of Edda with Kormakur'), 'co-founder');
  assert.equal(relationshipCue('Pia advises Rhea on the US structure'), 'advisor');
  assert.equal(relationshipCue('Introduced by Soren at the fair'), 'introduced by');
  assert.equal(relationshipCue('His girlfriend works in marketing'), 'family');
  assert.equal(relationshipCue('Invested in two AI startups last year'), 'investor');
  assert.equal(relationshipCue('Wants a demo next week'), null);
  assert.equal(relationshipCue('Partnership terms are still open'), 'partner');
});

test('a fact naming another record with a cue becomes a suggestion, once per pair and type', () => {
  const facts = [
    { id: 'f1', entity_id: 'pia', content: 'Pia advises Rhea on the US structure', context: null, quote: 'I can advise you', title: 'Call', at: '2026-11-01' },
    { id: 'f2', entity_id: 'pia', content: 'Pia has been advising Rhea for months', context: null, quote: null, title: 'Call 2', at: '2026-11-03' },
    { id: 'f3', entity_id: 'tom', content: 'Tom wants a demo with Rhea', context: null, quote: null, title: null, at: null },
  ];
  const links = [{ claim_id: 'f1', entity_id: 'rhea' }, { claim_id: 'f2', entity_id: 'rhea' }, { claim_id: 'f3', entity_id: 'rhea' }];
  const out = suggestRelationships({ facts, links, records: people, existing: [] });
  assert.equal(out.length, 1);
  assert.deepEqual({ from: out[0].from, to: out[0].to, type: out[0].type }, { from: 'pia', to: 'rhea', type: 'advisor' });
  assert.equal(out[0].evidence.length, 2, 'both facts back it');
  assert.equal(out[0].evidence[0].id, 'f2', 'newest first');
});

test('a pair already related, or turned down, in either direction, is not suggested again', () => {
  const facts = [{ id: 'f1', entity_id: 'pia', content: 'Pia advises Rhea', context: null, quote: null, title: null, at: null }];
  const links = [{ claim_id: 'f1', entity_id: 'rhea' }];
  assert.equal(suggestRelationships({ facts, links, records: people, existing: [{ from_entity_id: 'rhea', to_entity_id: 'pia', type: 'rel:advisor' }] }).length, 0);
  // Another type between the same two is still offered.
  assert.equal(suggestRelationships({ facts, links, records: people, existing: [{ from_entity_id: 'pia', to_entity_id: 'rhea', type: 'rel:friend' }] }).length, 1);
});

test('employer only between a person and an account; family and friend only between people', () => {
  const facts = [
    { id: 'f1', entity_id: 'pia', content: 'Pia worked at Rarecraft before', context: null, quote: null, title: null, at: null },
    { id: 'f2', entity_id: 'rare', content: 'Rarecraft is family run by Pia', context: null, quote: null, title: null, at: null },
  ];
  const links = [{ claim_id: 'f1', entity_id: 'rare' }, { claim_id: 'f2', entity_id: 'pia' }];
  const out = suggestRelationships({ facts, links, records: people, existing: [] });
  assert.deepEqual(out.map(s => s.type), ['employer']);
});

test('records the network leaves out (the workspace members) are never suggested', () => {
  const facts = [{ id: 'f1', entity_id: 'pia', content: 'Pia is friends with Bennet', context: null, quote: null, title: null, at: null }];
  const links = [{ claim_id: 'f1', entity_id: 'bennet' }];
  assert.equal(suggestRelationships({ facts, links, records: people, existing: [] }).length, 0);
});

// Seen on real calls (names changed): the cue and the other name must be in the same clause, close
// together, in the fact itself. A cue elsewhere in the sentence, or only in its context, says nothing
// about the two of them.
test('the cue must sit next to the other name, in the same clause of the fact itself', () => {
  const recs = [
    { id: 'a', kind: 'person', name: 'Ann Park' }, { id: 'c', kind: 'person', name: 'Cara Lund' },
    { id: 'r', kind: 'person', name: 'Rob Tan' }, { id: 'm', kind: 'person', name: 'Max Vik' },
  ];
  const facts = [
    { id: 'g1', entity_id: 'a', content: 'Wants to stay in the US because his girlfriend lives there', context: 'Cara offered help', quote: null, title: null, at: null },
    { id: 'g2', entity_id: 'a', content: "Prefers Max as board director over Cara's LLC; lawyer advised same", context: null, quote: null, title: null, at: null },
    { id: 'g3', entity_id: 'm', content: "Plans to decide whether to join Rob's team", context: 'Rob is a co-founder elsewhere', quote: null, title: null, at: null },
    { id: 'g4', entity_id: 'r', content: 'Rob was introduced by Max at the fair', context: null, quote: null, title: null, at: null },
  ];
  const links = [
    { claim_id: 'g1', entity_id: 'c' }, { claim_id: 'g2', entity_id: 'c' }, { claim_id: 'g2', entity_id: 'm' },
    { claim_id: 'g3', entity_id: 'r' }, { claim_id: 'g4', entity_id: 'm', spoken: 'Max' },
  ];
  const out = suggestRelationships({ facts, links, records: recs, existing: [] });
  assert.deepEqual(out.map(s => `${s.from}>${s.type}>${s.to}`), ['r>introduced by>m']);
});

test('who is whose: the name before the cue is the one the cue is about', () => {
  const recs = [{ id: 'a', kind: 'person', name: 'Ann Park' }, { id: 'c', kind: 'person', name: 'Cara Lund' }];
  const facts = [{ id: 'h1', entity_id: 'a', content: 'Considers giving Cara 5% advisory shares alongside the founders', context: null, quote: null, title: null, at: null }];
  const out = suggestRelationships({ facts, links: [{ claim_id: 'h1', entity_id: 'c', spoken: 'Cara' }], records: recs, existing: [] });
  assert.deepEqual(out.map(s => `${s.from}>${s.type}>${s.to}`), ['c>advisor>a'], 'Cara is Ann\'s advisor');
});
