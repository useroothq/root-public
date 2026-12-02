// GET-1553: a segment's buyers drive who the people search looks for. At a founder-led company the
// founder buys; at a mid-market one a VP Sales does. The company row's segment decides the tier order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, peopleTiers } from '../dist/services/dataSteps.mjs';
import { targetOf, applyChange } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ENV = { APIFY_TOKEN: 'a', EXA_API_KEY: 'e', BLITZ_API_KEY: 'b' };
const persona = (title, titles) => { const t = targetOf({ section: 'personas', title }); return { id: `p-${title}`, workspace_id: WS, path: t.path, body: applyChange(t, '', { title, fields: { titles } }) }; };
const file = (id, path, body) => ({ id, workspace_id: WS, path, body });
const segment = (slug, title, buyers) => file(slug, `brain/icp/${slug}.md`,
  `---\ntitle: ${title}\n---\n\n# ${title}\n\n## Headcount\n\n${slug.replace(/^\D+/, '')}\n\n${buyers ? `## Buyers\n\n${buyers.map((b) => `- ${b}`).join('\n')}\n\n` : ''}Who we sell to.\n`);
const brain = () => memDb({ data_credit_usage: [], workspace_context_files: [
  persona('Founder who still sells', ['Founder', 'CEO']),
  persona('VP Sales', ['VP Sales', 'Head of Sales']),
  persona('RevOps lead', ['RevOps Manager']),
  file('c', 'brain/icp/core.md', '---\ntitle: ICP\n---\n\n# ICP\n\nManaged IT service providers.\n'),
  segment('founder-led-5-20', 'Founder-led (5-20)', ['Founder', 'Owner']),
  segment('mid-market-20-80', 'Mid-market (20-80)', ['VP Sales', 'RevOps', 'GTM engineer']),
  segment('enterprise-500', 'Enterprise (500+)', null),
] });
const company = (name, seg) => ({ name, domain: `${name.toLowerCase()}.example`, company_linkedin_url: `https://www.linkedin.com/company/${name.toLowerCase()}`, ...(seg ? { segment: seg } : {}) });
const person = (name, title, icp) => ({ icp, person: { full_name: name, linkedin_url: `https://www.linkedin.com/in/${name.toLowerCase().replace(/ /g, '-')}`, experiences: [{ job_is_current: true, job_title: title }] } });

async function run(rows, answer = () => []) {
  const calls = [];
  const fetch = async (url, init) => { const body = JSON.parse(init.body); calls.push({ url, body }); return { ok: true, status: 200, text: async () => JSON.stringify({ results: answer(body) }) }; };
  const r = await runDataStep({ id: 'people', type: 'find_people', config: { titles: ['CRO'], max: 1 } },
    { supabase: brain(), workspaceId: WS, ctx: { test: true }, env: ENV, fetch, extraVars: { 'rows.last': JSON.stringify(rows) } });
  const cascades = Object.fromEntries(calls.filter((c) => c.url.includes('waterfall')).map((c) => [c.body.company_linkedin_url.split('/').pop(), c.body.cascade.map((t) => t.include_title)]));
  return { r, cascades };
}
const at = (cascade, title) => cascade.findIndex((t) => t.includes(title));

test('a mid-market company: the VP Sales tier comes before the founder tier', async () => {
  const { cascades } = await run([company('Fernpoint', 'Mid-market (20-80)')]);
  const c = cascades.fernpoint;
  assert.deepEqual(c[0], ['CRO'], 'what the Play asked for, still first');
  assert.ok(at(c, 'VP Sales') > 0 && at(c, 'VP Sales') < at(c, 'Founder'), 'the segment\'s buyer before the founder');
  assert.ok(at(c, 'RevOps Manager') < at(c, 'Founder'), 'a buyer named loosely ("RevOps") finds its persona');
  assert.ok(at(c, 'GTM engineer') > 0 && at(c, 'GTM engineer') < at(c, 'Founder'), 'a buyer with no persona is asked for as a title');
  assert.ok(at(c, 'Founder') > 0, 'the other personas stay as the last fallback');
});

test('a founder-led company: the founder tier comes before the VP Sales tier', async () => {
  const { cascades } = await run([company('Harborline', 'founder-led-5-20')]);
  const c = cascades.harborline;
  assert.ok(at(c, 'Founder') > 0 && at(c, 'Founder') < at(c, 'VP Sales'));
  assert.ok(at(c, 'Owner') < at(c, 'VP Sales'), 'an unmatched buyer is its own tier, in the segment\'s order');
});

test('no segment on the row, or a segment without buyers: the tiers are as before', async () => {
  const { cascades } = await run([company('Lumen'), company('Corvid', 'Enterprise (500+)')]);
  const plain = [['CRO'], ['Founder', 'CEO'], ['RevOps Manager'], ['VP Sales', 'Head of Sales']];
  assert.deepEqual(cascades.lumen.slice().sort(), plain.slice().sort());
  assert.deepEqual(cascades.lumen, cascades.corvid);
});

test('each person says which tier found them and carries the company\'s segment', async () => {
  const { r } = await run([company('Fernpoint', 'Mid-market (20-80)'), company('Lumen')],
    (body) => [person(`Pat ${body.company_linkedin_url.split('/').pop()}`, 'VP Sales', body.cascade.findIndex((t) => t.include_title.includes('VP Sales')) + 1)]);
  const fern = r.rows.find((p) => p.name === 'Pat fernpoint');
  assert.equal(fern.found_as, 'VP Sales');
  assert.equal(fern.segment, 'Mid-market (20-80)');
  const lumen = r.rows.find((p) => p.name === 'Pat lumen');
  assert.equal(lumen.found_as, 'VP Sales', 'per company: a different cascade maps to the right tier name');
  assert.equal(lumen.segment, undefined);
});

test('peopleTiers is pure: the asked titles, then the segment\'s buyers, then the rest', () => {
  const personas = [{ persona: 'Founder who still sells', titles: ['Founder', 'CEO'] }, { persona: 'VP Sales', titles: ['VP Sales', 'Head of Sales'] }];
  const seg = { fields: { buyers: ['VP Sales', 'Head of Marketing'] } };
  assert.deepEqual(peopleTiers(['VP Sales'], personas, seg).map((t) => t.label), ['Asked titles', 'VP Sales', 'Head of Marketing', 'Founder who still sells']);
  assert.deepEqual(peopleTiers(['CRO'], personas, null).map((t) => t.label), ['Asked titles', 'Founder who still sells', 'VP Sales']);
  assert.deepEqual(peopleTiers(['CRO'], personas, seg, { fallback: false }).map((t) => t.label), ['Asked titles']);
});
