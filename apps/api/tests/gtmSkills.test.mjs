// GTM job skills (GET-1383): our expertise for the user's agent, one skill per job in three parts, found
// by what the person says, opened with the two modes in front. Since GET-1711 they run only in the user's
// own agent: no skill points at a Play, and the Plays playbooks live apart in src/playbooks.
//
// Run: node --test apps/api/tests/gtmSkills.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSystemSkills, skillText, skillIndex, findSkills, TWO_MODES } from '../src/lib/systemSkills.mjs';
import { loadPlaybooks, playbookBySlug, pickShape, playbookText, checkAgainstPlaybook, playbookFor } from '../src/lib/workflowPlaybooks.mjs';
import { playbookGate } from '../src/routes/v2/revPlays.mjs';
import { stepsIn } from '../src/routes/v2/workflows.mjs';
import { sinceParam, boardDeal } from '../src/routes/api/objections.mjs';

const skills = loadSystemSkills();
const jobs = skills.filter(s => s.job);
const playbooks = loadPlaybooks({ fresh: true });

test('the GTM jobs: each skill has match words and the three parts, in order', () => {
  assert.deepEqual(jobs.map(s => s.slug).sort(), ['build-icp', 'coach-reps-from-calls', 'forecast', 'gtm-audit', 'keep-the-crm-clean', 'objections', 'pipeline-review', 'premeeting-brief', 'quiet-deals', 'win-loss']);
  for (const s of jobs) {
    assert.ok(s.match.length >= 4, `${s.slug}: match words`);
    const at = ['## How to think about it', '## What you can set up', '## How to build each'].map(h => s.body.indexOf(h));
    assert.ok(at.every(i => i > 0), `${s.slug}: three parts`);
    assert.deepEqual([...at].sort((a, b) => a - b), at, `${s.slug}: in order`);
    assert.ok(!/—/.test(s.body + s.description), `${s.slug}: no em dashes`);
    assert.ok(!/Revgraph|Ownable/.test(s.body), `${s.slug}: says Root`);
  }
});

test('the skills never point at a Play; the Plays playbooks live apart, each named after its skill (GET-1711)', () => {
  for (const s of skills) {
    assert.equal(s.workflow, undefined, `${s.slug}: no workflow`);
    assert.doesNotMatch(s.body, /plays \{|slug: "/, `${s.slug}: no playbook`);
  }
  for (const p of playbooks) assert.ok(skills.find(x => x.id === p.skill), `${p.slug} is named after a skill`);
});

test('an opened job skill says the two modes first, and never points at a Play', () => {
  const s = skills.find(x => x.slug === 'objections');
  const text = skillText(s);
  assert.ok(text.startsWith(TWO_MODES));
  assert.match(TWO_MODES, /first run the check under "What this skill needs"/);
  assert.match(TWO_MODES, /suggest two or three of the things below as your own advice, each tied to what you found/);
  assert.match(TWO_MODES, /do exactly that, with no menu/);
  assert.match(TWO_MODES, /in your own host/);
  assert.match(TWO_MODES, /never say "the skill", "the playbook" or "Root recommends"/);
  assert.doesNotMatch(text, /## The workflow|plays \{/, 'no Play');
  // A tool skill is not a job: no modes in front.
  assert.ok(!skillText(skills.find(x => x.slug === 'create-skill')).startsWith(TWO_MODES));
  // The playbook points back at the skill for the thinking.
  assert.match(playbookText(playbookBySlug('objections', playbooks)), /my_desk \{ skill: "system:objections" \}/);
});

test('an agent starting on any GTM topic finds the matching skill', () => {
  const top = (q) => findSkills(q)[0]?.skill.slug ?? null;
  assert.equal(top('help me with objections'), 'objections');
  assert.equal(top('how should we answer the security pushback?'), 'objections');
  assert.equal(top('buyers keep saying it is too expensive'), 'objections');
  assert.equal(top('why do we lose deals'), 'win-loss');
  assert.equal(top('prep me for my meeting with Fernpoint'), 'premeeting-brief');
  assert.equal(top('coach my reps'), 'coach-reps-from-calls');
  assert.equal(top('clean up hubspot'), 'keep-the-crm-clean');
  assert.equal(top('will we hit the number this quarter'), 'forecast');
  assert.equal(top('which deals went quiet'), 'quiet-deals');
  assert.equal(top('who should we sell to'), 'build-icp');
  assert.equal(top('review my pipeline'), 'pipeline-review');
  assert.deepEqual(findSkills('make me a sandwich'), []);
  assert.deepEqual(findSkills(''), []);
  const index = skillIndex();
  assert.ok(index.find(j => j.id === 'system:objections' && j.match.includes('pushback')));
  assert.ok(index.every(j => !('workflow' in j)));
});

test('the Objections playbook maps a request to ONE setup', () => {
  const p = playbookBySlug('objections', playbooks);
  assert.equal(p.prompt, 'Set up my objection workflow in Root');
  assert.equal(pickShape(p, 'Set up my objection workflow in Root').name, 'Objections in the GTM Brain, monthly');
  assert.equal(pickShape(p, 'help me with objections').name, 'Objections in the GTM Brain, monthly');
  assert.equal(pickShape(p, 'build an objection handbook').name, 'Objections in the GTM Brain, monthly');
  assert.equal(pickShape(p, 'I want a live objections dashboard').name, 'Live dashboard');
  assert.equal(pickShape(p, 'add likely objections to my briefs before meetings').name, 'Before every meeting');
  // The GTM Brain's Objections is the one source (GET-1409): the AI step writes there, never a page.
  const page = p.shapes.find(s => s.default);
  const ai = page.steps.find(s => s.type === 'agent');
  assert.equal(ai.brain, 'objections');
  assert.equal(ai.page, undefined, 'no page next to the brain');
  assert.deepEqual(page.steps[0], { id: 'memory', type: 'memory', objections: { since: 'quarter' }, brain: ['objections'] });
  // The brain setting survives the API's step shapes.
  const cfg = stepsIn(page.steps).find(s => s.type === 'agent').config;
  assert.equal(cfg.brain, 'objections');
  assert.equal(cfg.page, undefined);
  assert.doesNotMatch(p.body, /pages: \["objection-playbook"\] \}, then/);
  // An old workflow's page setting still survives, so it keeps running (it writes the brain in the runner).
  assert.deepEqual(stepsIn([{ id: 'x', type: 'agent', prompt: 'Rewrite.', page: { key: 'objection-playbook', title: 'Objection playbook' } }])[0].config.page, { key: 'objection-playbook', title: 'Objection playbook' });
  assert.deepEqual(p.shapes.find(s => s.name === 'Live dashboard').steps, [{ id: 'dashboard', type: 'save_dashboard', template: 'objections' }]);
});

test('existing workflows still pass their playbook check', () => {
  // A brief before meetings without a memory step, as the gallery template makes it, is not refused.
  const gate = playbookGate({ name: 'Brief before meetings', when: 'before_meeting', steps: stepsIn([{ id: 'b', type: 'agent', action: 'premeeting_brief' }]) });
  assert.equal(gate.refuse, null);
  assert.equal(playbookFor({ steps: stepsIn([{ type: 'agent', action: 'premeeting_brief' }]) }, playbooks).slug, 'premeeting-brief');
  // Win/loss is still found by its job and still refuses a setup without its foundation.
  const wl = checkAgainstPlaybook({ when: 'clock', steps: stepsIn([{ type: 'agent', prompt: 'Write the win/loss report' }]) }, playbooks);
  assert.equal(wl.playbook, 'win-loss');
  assert.ok(wl.missing.includes('agent:win_loss_reason'));
});

test("coaching reads the GTM Brain's Objections, not a page", () => {
  const coach = skills.find(x => x.slug === 'coach-reps-from-calls');
  assert.match(coach.body, /brain \{ action: "list", folder: "objections" \}/);
  assert.doesNotMatch(coach.body, /Objection playbook page/);
  const p = playbookBySlug('coach-reps', playbooks);
  const after = p.shapes.find(s => s.default);
  assert.deepEqual(after.steps.find(s => s.type === 'memory').brain, ['objections']);
  assert.match(after.steps.find(s => s.type === 'agent').prompt, /GTM Brain's Objections/);
  const objections = skills.find(x => x.slug === 'objections');
  assert.match(objections.body, /never write objections to a page/);
});

test('the objections route reads a period it knows, and open deals as the board needs them', () => {
  assert.equal(sinceParam('month'), 'month');
  assert.equal(sinceParam('2026-08-01'), '2026-08-01');
  assert.equal(sinceParam('90d'), '90d');
  assert.equal(sinceParam("'; drop table"), 'quarter');
  assert.equal(sinceParam(undefined), 'quarter');
  assert.deepEqual(boardDeal({ id: 'd', name: 'Fernpoint expansion', company_id: 'c', stage: 'Proposal', amount: 4, status: 'open' }),
    { id: 'd', name: 'Fernpoint expansion', account_id: 'c', stage: 'Proposal', amount: 4, last_activity_at: null, health: null });
});
