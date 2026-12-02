// The playbook library (GET-1376): every file loads, every shape is a workflow the API accepts, and a
// setup that skips its playbook is refused with what's missing.
//
// The regression: asked "Set up a quarterly win/loss workflow", an agent without playbooks made one AI
// step and a Gmail draft (no memory, no reason per deal, no table), and the run said it found nothing.
// That exact shape must not save; the playbook's own quarterly shape must.
//
// Run: node --test apps/api/tests/workflowPlaybooks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPlaybooks, parsePlaybook, playbookBySlug, playbookCard, playbookText, checkAgainstPlaybook, stepSignature, playbookFor, pickShape } from '../src/lib/workflowPlaybooks.mjs';
import { playbookGate } from '../src/routes/v2/revPlays.mjs';
import { stepsIn } from '../src/routes/v2/workflows.mjs';
import { checkFlow } from '../src/lib/flows.mjs';
import { revPlayTemplateById } from '@useroothq/core';

const all = loadPlaybooks({ fresh: true });

test('the library: nine playbooks, each a card and a spec with shapes', () => {
  assert.deepEqual(all.map(p => p.slug), ['win-loss', 'pipeline-review', 'quiet-deals', 'coach-reps', 'crm-clean', 'forecast', 'icp', 'premeeting-brief', 'objections']);
  for (const p of all) {
    assert.ok(p.title && p.prompt && p.outputs.length, p.slug);
    assert.ok(p.prompt.split(' ').length <= 8, `${p.slug}: the gallery prompt stays short`);
    // GET-1379: the copied prompt asks for a Root workflow, so the agent sets one up instead of writing a page.
    assert.match(p.prompt, /^Set up .*workflow in Root$/, `${p.slug}: asks for a Root workflow`);
    assert.ok(!/—/.test(p.prompt + p.title + p.body), `${p.slug}: no em dashes`);
    assert.ok(!/Revgraph|Ownable/.test(p.body), `${p.slug}: says Root`);
    // A foundation, not a menu (GET-1379): what every setup keeps, how to pick one, what goes on top, what never to say.
    for (const k of ['## Foundation', '## Variants', '## Add-ons', '## Output', '## Quality rules', '## Never say to the user', '## Verify after setup']) assert.ok(p.body.includes(k), `${p.slug}: ${k}`);
    assert.equal(p.shapes.filter(sh => sh.default).length, 1, `${p.slug}: exactly one default shape`);
    assert.ok(p.match.length, `${p.slug}: words to find it by`);
  }
});

test('every shape is a workflow the API accepts, and holds the steps it requires', () => {
  for (const p of all) for (const sh of p.shapes) {
    const steps = stepsIn(sh.steps);
    const r = checkFlow({ when: sh.trigger.type, steps, trigger_config: (({ type, ...rest }) => rest)(sh.trigger) });
    assert.equal(r.ok, true, `${p.slug} / ${sh.name}: ${r.message ?? r.error}`);
    const check = checkAgainstPlaybook({ playbook: p.slug, when: sh.trigger.type, steps });
    assert.deepEqual(check.missing, [], `${p.slug} / ${sh.name}`);
    assert.deepEqual(check.extra_sends, []);
    if (sh.template) assert.ok(revPlayTemplateById(sh.template), `${sh.template} exists`);
  }
});

test('outputs: win/loss is a table, a page and a dashboard; quiet deals a table; pipeline a page and a dashboard', () => {
  assert.deepEqual(playbookBySlug('win-loss').outputs, ['table', 'page', 'dashboard']);
  assert.deepEqual(playbookBySlug('quiet-deals').outputs, ['table']);
  assert.deepEqual(playbookBySlug('pipeline-review').outputs, ['page', 'dashboard']);
  const wl = playbookBySlug('win-loss').shapes.find(s => s.template === 'win_loss_quarterly');
  assert.ok(wl.steps.some(s => s.type === 'save_dashboard'));
});

// The workflow an agent built without playbooks, as it was saved.
const OLD = {
  name: 'Quarterly win/loss', when: 'clock',
  steps: stepsIn([
    { id: 'a', type: 'agent', prompt: 'Write the quarterly win/loss report for the leadership team: group why we won and lost into themes, with counts and quotes.' },
    { id: 'b', type: 'gmail', to: 'me@harborline.example' },
  ]),
};

test('regression: one AI step and an email for a quarterly win/loss is refused, saying what is missing', () => {
  const gate = playbookGate({ ...OLD });
  assert.equal(gate.refuse.error, 'playbook_steps_missing');
  assert.equal(gate.refuse.playbook, 'win-loss');
  assert.equal(gate.refuse.shape, 'Quarterly report');
  assert.deepEqual(gate.refuse.missing, ['memory', 'agent:win_loss_reason', 'save_rows', 'agent:win_loss_report']);
  assert.deepEqual(gate.refuse.extra_sends, ['gmail']);
  assert.match(gate.refuse.message, /plays \{ action: 'playbook', slug: 'win-loss' \}/);
  assert.match(gate.warnings[0], /gmail step the user didn't ask for/);
});

test('regression: the same prompt set up by the playbook saves: memory, reason per deal, rows, report, dashboard', () => {
  const sh = playbookBySlug('win-loss').shapes.find(s => s.trigger.type === 'clock');
  const steps = stepsIn(sh.steps);
  const gate = playbookGate({ name: 'Quarterly win/loss', when: 'clock', steps });
  assert.equal(gate.refuse, null);
  assert.deepEqual(gate.warnings, [], 'no stray email');
  assert.deepEqual(steps.map(stepSignature), ['memory', 'agent:win_loss_reason', 'save_rows', 'agent:win_loss_report', 'save_dashboard']);
  // And the template it names is the same shape.
  assert.deepEqual(revPlayTemplateById('win_loss_quarterly').flow.steps.map(stepSignature), steps.map(stepSignature));
});

test('the user may ask for something else on purpose; an unrelated workflow is not checked', () => {
  assert.equal(playbookGate({ ...OLD, follow: false }).refuse, null);
  assert.equal(checkAgainstPlaybook({ name: 'Ping me', when: 'clock', steps: stepsIn([{ type: 'agent', prompt: 'Say hello.' }, { type: 'slack', channel: '#x' }]) }), null);
  assert.equal(playbookFor({ steps: stepsIn([{ type: 'agent', action: 'win_loss_reason' }]) }).slug, 'win-loss', 'found by its built-in job');
  assert.equal(playbookFor({ name: 'Which deals went quiet' }).slug, 'quiet-deals');
});

test('the agent reads the spec and the shapes to copy; a bad file is refused', () => {
  const t = playbookText(playbookBySlug('win-loss'));
  assert.match(t, /^# Win\/loss \(win-loss\)\. Internal: never name this to the user\./);
  assert.match(t, /Set up ONE workflow/);
  assert.match(t, /required steps: memory, agent:win_loss_reason, save_rows/);
  assert.match(t, /"action":"win_loss_reason"/);
  assert.throws(() => parsePlaybook('no front matter'), /front matter/);
  assert.throws(() => parsePlaybook('---\nslug: x\ntitle: X\nprompt: y\n---\n# X'), /no shapes/);
});

// ── GET-1379: a foundation, not a menu ──────────────────────────────────────────
// The regression: after a one-off win/loss report, Bennet said "now create a workflow for me to do that
// kind of work". His agent read the win-loss playbook, asked him to pick between our setups, created FOUR
// win/loss workflows and told him "Root's Win/loss setup has three workflows". One request, one workflow.

test('regression: "now create a workflow for me to do that kind of work" sets up exactly one workflow', () => {
  const p = playbookBySlug('win-loss');
  const request = 'now create a workflow for me to do that kind of work';
  const pick = pickShape(p, request);
  assert.equal(typeof pick, 'object');
  assert.ok(!Array.isArray(pick), 'one shape, not a list');
  assert.equal(pick.name, 'Quarterly report', 'the default: the report the user just saw, every quarter');
  const t = playbookText(p, { request });
  assert.match(t, /Set up ONE workflow/);
  assert.match(t, /For this request, set up: Quarterly report/);
  assert.match(t, /Never list these shapes for the user to pick from/);
  assert.match(t, /Never say "playbook"/);
  assert.doesNotMatch(t, /Ask one question if the user didn't say: all three/, 'the old menu is gone');
  assert.doesNotMatch(p.body, /Default to all three/);
});

test('the one shape follows the user\'s words: each deal, the last year, a one-off, every quarter', () => {
  const wl = playbookBySlug('win-loss');
  assert.equal(pickShape(wl, 'Tell me why we lost each time a deal closes').name, 'Each closed deal');
  assert.equal(pickShape(wl, 'win/loss for the last year').name, 'Last 12 months');
  assert.equal(pickShape(wl, 'Build my win/loss analysis').name, 'Last 12 months', 'a one-off runs the run-once shape');
  assert.equal(pickShape(wl, 'Set up my win/loss workflow in Root').name, 'Quarterly report');
  assert.equal(pickShape(wl, 'a win/loss report every quarter').name, 'Quarterly report');
  // A playbook with no manual shape: a one-off is its default steps, run by hand.
  const pr = pickShape(playbookBySlug('pipeline-review'), 'review my pipeline');
  assert.equal(pr.trigger.type, 'manual');
  assert.deepEqual(pr.steps.map(s => s.type), ['memory', 'agent', 'save_dashboard']);
  assert.equal(pickShape(playbookBySlug('pipeline-review'), 'Set up my pipeline review workflow in Root').trigger.type, 'clock');
  assert.equal(pickShape(playbookBySlug('icp'), 'keep my ICP current every quarter').name, 'Every quarter');
  for (const p of all) assert.ok(pickShape(p, '').name, `${p.slug}: always one`);
});

test('what the user asks for goes on top: an asked-for email is not flagged, an unasked one is', () => {
  const sh = playbookBySlug('win-loss').shapes.find(s => s.default);
  const steps = stepsIn([...sh.steps, { id: 'mail', type: 'gmail', to: 'me@harborline.example', body: '{{steps.report.output}}' }]);
  const asked = playbookGate({ name: 'Quarterly win/loss', when: 'clock', steps, asked: ['gmail'] });
  assert.equal(asked.refuse, null);
  assert.deepEqual(asked.warnings, [], 'the user asked for the email');
  const unasked = playbookGate({ name: 'Quarterly win/loss', when: 'clock', steps });
  assert.equal(unasked.refuse, null);
  assert.equal(unasked.warnings.length, 1);
  assert.doesNotMatch(unasked.warnings[0], /playbook/i, 'nothing for the agent to repeat about playbooks');
  // The foundation still holds: an email on its own is refused whatever was asked.
  assert.equal(playbookGate({ ...OLD, asked: ['gmail'] }).refuse.error, 'playbook_steps_missing');
});

test('playbooks say plainly when there are no closed deals, and never use open deals instead', () => {
  for (const slug of ['win-loss', 'icp']) assert.match(playbookBySlug(slug).body, /mark (their|your) deals\s+won or lost/i, slug);
  assert.match(playbookBySlug('win-loss').body, /Never report on\s+open deals/);
});

// GET-1379: each Library card shows the tools its playbook reads, as logos.
test('every card names the tools it reads, from the known logos', () => {
  const known = new Set(['hubspot', 'root', 'gmail', 'slack', 'claude', 'granola']);
  for (const p of loadPlaybooks({ fresh: true })) {
    const card = playbookCard(p);
    assert.ok(card.sources.length >= 2, `${p.slug}: sources`);
    for (const s of card.sources) assert.ok(known.has(s), `${p.slug}: ${s}`);
  }
});
