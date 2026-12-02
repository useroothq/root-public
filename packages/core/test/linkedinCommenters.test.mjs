// GET-1556: LinkedIn commenters are judged on who they are. Each one's job and company are looked up,
// and the ICP check treats what it can't know as neutral, never as a reason to reject.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDataStep, icpPrompt } from '../dist/services/dataSteps.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ENV = { APIFY_TOKEN: 'a', BLITZ_API_KEY: 'b' };
const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
const comments = [
  { actor: { name: 'Ada Founder', position: 'Founder @ Harborline | outbound for MSPs', linkedinUrl: 'https://www.linkedin.com/in/ada' }, commentary: 'Great post', postUrl: 'https://www.linkedin.com/posts/x' },
  { actor: { name: 'Ben Unknown', position: 'Thinking about GTM', linkedinUrl: 'https://www.linkedin.com/in/ben' }, commentary: 'Agreed', postUrl: 'https://www.linkedin.com/posts/x' },
];
function world() {
  const calls = [];
  const fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({ url, body });
    if (url.includes('apify')) return ok(comments);
    if (url.includes('/v2/enrichment/person')) return ok(body.person_linkedin_url.endsWith('/ada')
      ? { found: true, person: { location: { country_code: 'us' }, experiences: [{ job_is_current: true, job_title: 'Founder & CEO', company_name: 'Harborline', company_linkedin_url: 'https://www.linkedin.com/company/harborline' }] } }
      : { found: false });
    if (url.includes('/v2/enrichment/company')) return ok({ company: { employees_on_linkedin: 14, size: '11-50', hq: { country_code: 'US' }, industry: 'Marketing Services', domain: 'harborline.example' } });
    return ok({});
  };
  return { fetch, calls };
}

test('each commenter is looked up: job, company, and the company\'s size, country and industry', async () => {
  const { fetch } = world();
  const r = await runDataStep({ id: 'people', type: 'linkedin_engagers', config: { posts: ['https://www.linkedin.com/posts/x'], max: 10 } },
    { supabase: memDb({ data_credit_usage: [] }), workspaceId: WS, ctx: {}, env: ENV, fetch });
  const ada = r.rows.find((x) => x.name === 'Ada Founder');
  assert.deepEqual([ada.title, ada.company, ada.employees, ada.hq_country, ada.industry, ada.domain], ['Founder & CEO', 'Harborline', 14, 'US', 'Marketing Services', 'harborline.example']);
  assert.equal(ada.comment, 'Great post', 'what they said is kept');
  const ben = r.rows.find((x) => x.name === 'Ben Unknown');
  assert.equal(ben.company, undefined, 'not found: left as it came');
  assert.match(r.detail, /Found 2 people, 1 with their company looked up/);
});

test('lookup: false skips it', async () => {
  const { fetch, calls } = world();
  await runDataStep({ id: 'people', type: 'linkedin_engagers', config: { posts: ['https://www.linkedin.com/posts/x'], lookup: false } },
    { supabase: memDb({ data_credit_usage: [] }), workspaceId: WS, ctx: {}, env: ENV, fetch });
  assert.ok(!calls.some((c) => c.url.includes('blitz')));
});

test('the ICP check reads the headline as evidence and never rejects for a fact it can\'t know', () => {
  const p = icpPrompt('GTM agencies in the US, 5 to 80 people.', [{ name: 'Ada', headline: 'Founder @ an outbound agency' }]);
  assert.match(p, /headline is evidence of their role and company/);
  assert.match(p, /counts neither way: say it is unknown in the line, never reject for it alone/);
  assert.doesNotMatch(p, /If too little is known, say what is missing and answer fits false/);
});
