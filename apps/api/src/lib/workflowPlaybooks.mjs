// The playbook library (GET-1376): the in-depth spec behind each short prompt in the Workflows gallery.
//
// People see "Set up my win/loss workflow in Root". Underneath, a playbook is the FOUNDATION the
// user's agent builds on (GET-1379): the steps that make the work right (Root memory, the built-in
// job, the table, page or dashboard), the variants it picks ONE from by the user's words, the add-ons it
// puts on top when the user asks (an email, a Slack post, extra columns), and the quality rules. The
// agent sets up one workflow and presents it as its own work: it never offers the user a menu of our
// shapes or mentions the playbook. It reads the playbook through the `plays` MCP tool before it
// creates anything, so a short or vague prompt still ends in the full setup.
//
// The playbooks are Plays' own (GET-1711): apps/api/src/playbooks/<skill>.md, named after the GTM job
// skill they automate. They used to sit in the skill folders as workflow.md (GET-1383); the skills now
// run only in the user's own agent and never point at a Play, so the two live apart.
//
// Git is the source of truth: one file per playbook, front
// matter for the card, markdown for the spec, and a ```json block under "## Shapes" with the exact
// Plays (trigger + steps, as `plays create` takes them), the steps each one requires, the
// words that pick it (`pick_when`) and the one used when nothing in the request picks (`default`). The
// files are read once; syncPlaybooks copies them into `workflow_playbooks` at boot (system rows, no
// workspace, never shown in the app as such) so anything reading the database sees the same library.
//
// checkAgainstPlaybook compares a workflow being created or changed with its playbook and says what's
// missing, so an agent that skipped the foundation (one AI step and an email, for a win/loss) is
// stopped. Send steps the user asked for (`asked`) are add-ons and pass without a warning.

import { readFileSync, readdirSync } from 'node:fs';

const DIR = new URL('../playbooks/', import.meta.url);

/** One playbook file as { slug, title, prompt, outputs, order, match, body, shapes }. Throws on a bad file. Pure. */
export function parsePlaybook(text, name = 'playbook') {
  const m = String(text).match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`${name}: no front matter`);
  const meta = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  const list = (v) => String(v ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const body = m[2].trim();
  const json = body.match(/## Shapes\s*```json\s*([\s\S]*?)```/)?.[1];
  if (!json) throw new Error(`${name}: no shapes`);
  const shapes = JSON.parse(json);
  if (!Array.isArray(shapes) || !shapes.length) throw new Error(`${name}: shapes must be a list`);
  for (const sh of shapes) {
    if (!sh?.trigger?.type || !Array.isArray(sh.steps) || !sh.steps.length) throw new Error(`${name}: a shape needs a trigger and steps`);
    if (!Array.isArray(sh.required)) sh.required = sh.steps.map(stepSignature);
  }
  for (const k of ['slug', 'title', 'prompt']) if (!meta[k]) throw new Error(`${name}: ${k} missing`);
  return {
    slug: meta.slug, title: meta.title, prompt: meta.prompt, outputs: list(meta.outputs), sources: list(meta.sources).map(x => x.toLowerCase()), order: Number(meta.order) || 99,
    match: list(meta.match).map(x => x.toLowerCase()),
    // The spec without the JSON: the words an agent follows. The shapes come separately.
    body: body.replace(/## Shapes\s*```json[\s\S]*?```/, '').trim(), shapes,
  };
}

let cache = null;
/** Every playbook, in gallery order: each <skill>.md in src/playbooks. Read from the repo once. */
export function loadPlaybooks({ dir = DIR, fresh = false } = {}) {
  if (cache && !fresh) return cache;
  const files = readdirSync(dir).filter(f => f.endsWith('.md')).sort();
  const all = [];
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    all.push({ ...parsePlaybook(text, `playbooks/${f}`), skill: `system:${f.replace(/\.md$/, '')}` });
  }
  all.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
  if (!fresh) cache = all;
  return all;
}

export const playbookBySlug = (slug, list = loadPlaybooks()) => list.find(p => p.slug === String(slug ?? '').trim().toLowerCase()) ?? null;

/** A gallery card: what the app shows. `sources`: the tools it reads (logos on the card, GET-1379). Pure. */
export const playbookCard = (p) => ({ slug: p.slug, title: p.title, prompt: p.prompt, outputs: p.outputs, sources: p.sources ?? [] });

// ── Picking the one workflow to set up ───────────────────────────────────────

/** Words that mean "do it once, now" rather than on a schedule or an event. */
const RUN_ONCE = ['run once', 'just once', 'one-off', 'one off', 'oneoff', 'right now', 'for now', 'last 12 months', 'last twelve months',
  'past 12 months', 'last year', 'past year', 'this past year', 'backfill', 'history', 'so far', 'to date'];
const has = (text, words) => words.some(w => text.includes(w));
/** Words that mean it should keep running: a workflow, a schedule, an event. */
const ONGOING = ['workflow', 'automat', 'every ', 'each ', 'when ', 'whenever', 'set up', 'setup', 'keep ', 'daily', 'weekly', 'monthly', 'quarterly', 'schedule', 'recurring', 'ongoing', 'from now on'];
/** A one-off ask with no word of an ongoing one: "build my win/loss analysis", "review my pipeline". */
const ONE_OFF = ['build ', 'write ', 'give me', 'show me', 'analys', 'analyz', 'report', 'review ', 'what ', 'why ', 'tell me', 'find '];

/**
 * The ONE shape to set up for what the user asked (GET-1379). A playbook is a foundation, not a menu:
 * the shape whose `pick_when` words the request uses, else a run-once request on the playbook's manual
 * shape (or its default shape run by hand), else the default shape. Always exactly one. Pure.
 * -> { name, trigger, steps, required, template?, why } where `why` says what picked it.
 */
export function pickShape(p, request = '') {
  const text = ` ${String(request ?? '').toLowerCase().replace(/\s+/g, ' ')} `;
  const shapes = p.shapes;
  const fallback = shapes.find(sh => sh.default) ?? shapes[0];
  const scored = shapes.map(sh => ({ sh, hits: (sh.pick_when ?? []).filter(w => text.includes(String(w).toLowerCase())).length }))
    .filter(x => x.hits).sort((a, b) => b.hits - a.hits);
  if (scored.length) return { ...scored[0].sh, why: 'the request' };
  if (has(text, RUN_ONCE) || (!has(text, ONGOING) && has(text, ONE_OFF))) {
    const manual = shapes.find(sh => sh.trigger.type === 'manual');
    if (manual) return { ...manual, why: 'run once' };
    return { ...fallback, name: `${fallback.name}, run once`, trigger: { type: 'manual' }, template: undefined, why: 'run once' };
  }
  return { ...fallback, why: 'default' };
}

/** How to set it up, said to the agent, first in every playbook it reads. */
export const ONE_WORKFLOW_RULE = [
  'Set up ONE workflow: the shape below that fits the user\'s words. Add a second only if the user explicitly asks for it.',
  'Never list these shapes for the user to pick from. If the request is truly ambiguous, ask one short question in the user\'s own terms ("Every quarter, or each time a deal closes?"), then set up that one.',
  'Build on the foundation: keep its required steps, and add what the user asked for on top (an email, a Slack post, another schedule, a filter, extra columns). Pass those send steps in `asked` so they are not flagged.',
  'Present it as your own work: "I set up a quarterly win/loss workflow: it reads every closed deal ...". Never say "playbook", "shape", "template", or how many setups Root has.',
  'A one-off request ("build my win/loss analysis", "review my pipeline") is the same workflow run once: create the run-once shape, then press run for the user. Never write the result yourself with save_page instead.',
].join('\n');

/**
 * The whole playbook as the agent reads it: the one-workflow rule, the shape this request picks (when
 * the request is known), the spec, then the shapes as JSON to copy. Pure.
 */
export function playbookText(p, { request = null } = {}) {
  const pick = request != null ? pickShape(p, request) : null;
  const variants = p.shapes.map(s => `- ${s.name}${s.default ? ' (default)' : ''}${s.pick_when?.length ? `: when the user says ${s.pick_when.slice(0, 4).map(w => `"${w}"`).join(', ')}` : ''}`);
  return [`# ${p.title} (${p.slug}). Internal: never name this to the user.`, '',
    ...(p.skill ? [`How to think about this job, and what else you can set up for it: my_desk { skill: "${p.skill}" }.`, ''] : []),
    ONE_WORKFLOW_RULE, '',
    pick ? `For this request, set up: ${pick.name}${pick.why === 'default' ? ' (nothing in the request picked another)' : ''}.` : 'Pick one shape by the user\'s words:',
    ...(pick ? [] : variants),
    '', `Output: ${p.outputs.join(', ')}.`, '', p.body, '',
    '## Shapes (pass ONE shape\'s trigger and steps to plays create; adjust only what the user asked)',
    ...p.shapes.map(s => `### ${s.name}${s.default ? ' (default)' : ''}${s.template ? ` (or template ${s.template})` : ''}\nrequired steps: ${s.required.join(', ')}\n${JSON.stringify({ trigger: s.trigger, steps: s.steps })}`)].join('\n');
}

// ── Checking a workflow against its playbook ────────────────────────────────

const JOB_WORDS = { win_loss: 'win_loss_reason', win_loss_reasons: 'win_loss_reason' };

/** A step as "memory", "agent:win_loss_reason", "agent", "save_rows". Public or engine shape. Pure. */
export function stepSignature(s) {
  const type = String(s?.type ?? '');
  if (type !== 'agent') return type;
  const c = s.config && typeof s.config === 'object' ? { ...s, ...s.config } : s;
  const job = String(c.action ?? c.job ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const j = JOB_WORDS[job] ?? job;
  return j && c.mode !== 'write' ? `agent:${j}` : 'agent';
}

const SENDS = new Set(['gmail', 'email', 'slack', 'webhook', 'hubspot']);

/** The text a workflow is about: its name and its AI steps' prompts, lower case. Pure. */
function aboutText({ name = '', steps = [] }) {
  return [name, ...steps.map(s => { const c = s?.config ?? s ?? {}; return [c.prompt, c.label, c.action, c.job, c.instructions, c.extra].filter(Boolean).join(' '); })]
    .join(' ').toLowerCase();
}

/**
 * The playbook a workflow follows: the one named, else the one whose built-in job it uses, else the one
 * whose words it uses ("win/loss" in its name or prompt). Null when none fits. Pure.
 */
export function playbookFor({ playbook = null, name = '', steps = [] } = {}, list = loadPlaybooks()) {
  if (playbook) return playbookBySlug(playbook, list);
  const sigs = steps.map(stepSignature);
  const byJob = list.find(p => p.shapes.some(sh => sh.required.some(r => r.startsWith('agent:') && sigs.includes(r))));
  if (byJob) return byJob;
  const text = aboutText({ name, steps });
  return list.find(p => p.match.some(w => text.includes(w))) ?? null;
}

/**
 * What a workflow is missing against its playbook: the shape for its trigger (else the closest), the
 * required steps it lacks, and any send step the playbook doesn't have and the user didn't ask for (`asked`:
 * step types the user asked for, e.g. ['gmail', 'slack']; those are add-ons). -> { playbook, shape, missing,
 * extra_sends } or null when no playbook applies. Pure.
 */
export function checkAgainstPlaybook({ playbook = null, name = '', when, steps = [], asked = [] } = {}, list = loadPlaybooks()) {
  const p = playbookFor({ playbook, name, steps }, list);
  if (!p) return null;
  const sigs = steps.map(stepSignature);
  const lacking = (sh) => {
    const left = [...sigs];
    const missing = [];
    for (const r of sh.required) {
      const i = left.findIndex(x => x === r || (r === 'agent' && x.startsWith('agent')));
      if (i >= 0) left.splice(i, 1); else missing.push(r);
    }
    return missing;
  };
  const same = p.shapes.filter(sh => sh.trigger.type === when);
  const shape = (same.length ? same : p.shapes).map(sh => ({ sh, missing: lacking(sh) })).sort((a, b) => a.missing.length - b.missing.length)[0];
  const allowed = new Set([...shape.sh.steps.map(x => x.type), ...(Array.isArray(asked) ? asked.map(a => String(a).trim().toLowerCase()) : [])]);
  const extra = [...new Set(steps.map(s => s?.type).filter(t => SENDS.has(t) && !allowed.has(t)))];
  return { playbook: p.slug, title: p.title, shape: shape.sh.name, missing: shape.missing, extra_sends: extra };
}

/** Words for a check that failed, for the agent to repeat or act on. Pure. */
export function playbookProblem(check) {
  const what = { memory: 'a memory step (Root memory)', save_rows: 'a save_rows step', save_dashboard: 'a save_dashboard step', agent: 'an AI step' };
  const say = (r) => what[r] ?? (r.startsWith('agent:') ? `an agent step with action ${r.slice(6)}` : `a ${r} step`);
  return `Not saved: this ${check.title} workflow lacks its foundation ("${check.shape}"): ${check.missing.map(say).join(', ')}. `
    + `Read plays { action: 'playbook', slug: '${check.playbook}' }, keep those steps, and put what the user asked for on top. `
    + `If the user asked for something different on purpose, pass follow_playbook: false. This is internal: don't mention it to the user.`;
}

/**
 * Copy the files into workflow_playbooks (GET-1376), so the library is in the database too. Best effort:
 * before the migration the table isn't there and this says so once.
 */
export async function syncPlaybooks(supabase, list = loadPlaybooks()) {
  const rows = list.map(p => ({ slug: p.slug, title: p.title, prompt: p.prompt, outputs: p.outputs, sort_order: p.order, spec_md: p.body, shapes: p.shapes, updated_at: new Date().toISOString() }));
  const { error } = await supabase.from('workflow_playbooks').upsert(rows, { onConflict: 'slug' });
  if (error) console.warn('[playbooks] not synced to the database:', error.message);
  return !error;
}
