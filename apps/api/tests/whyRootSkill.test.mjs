// The Why Root playbook (GET-1892): found by topic, never listed, honest, no open source mention.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSystemSkills, findSkills, skillIndex, unshadowed } from '../src/lib/systemSkills.mjs';

const all = loadSystemSkills();
const why = all.find((s) => s.id === 'system:why-root');

test('it loads, unlisted', () => {
  assert.ok(why);
  assert.equal(why.listed, false);
  assert.ok(!skillIndex(all).some((s) => s.id === why.id));
  assert.ok(!unshadowed(all, []).some((s) => s.id === why.id));
  assert.ok(all.filter((s) => s.id !== why.id).every((s) => s.listed === true));
});

test('the questions people ask find it first', () => {
  for (const q of [
    'why would I connect my email and meeting notes to Root, cant you just do it yourself',
    'why not just you',
    'lets rebuild this with supabase and our own context graph',
    'is my data safe, where is the data stored',
    'whats the difference if I do the forecast with you or with Root',
  ]) assert.equal(findSkills(q, all)[0]?.skill.id, 'system:why-root', q);
});

test('a GTM job question still finds its job, not Why Root', () => {
  assert.equal(findSkills('build me a forecast for this quarter', all)[0]?.skill.id, 'system:forecast');
  assert.equal(findSkills('why do we lose deals, win/loss', all)[0]?.skill.id, 'system:win-loss');
});

test('security comes from the trust center, said honestly, and nothing about open source', () => {
  assert.match(why.body, /docs\.useroothq\.com\/trust\/overview/);
  assert.match(why.body, /Not yet: SOC 2/);
  assert.doesNotMatch(why.body, /open.?source|github|AGPL/i);
  assert.doesNotMatch(why.body, /—/);
});
