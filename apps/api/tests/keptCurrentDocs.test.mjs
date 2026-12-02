// Kept-current documents (GET-1176): an operator's agent pushes a document with a brief, and Root
// rewrites it on every event it listens to, ranked in code.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { writeUpPrompt, normalizeBrief, rankSections, parseRewrite, rewriteRefusal, rewriteDocument, keptCurrentStep, totalCount, keepCurrentPrompt } = await import('@useroothq/core');
const { signalCatalog } = await import('@useroothq/core/features');
const { routineForBrief, setKeptCurrent, keptCurrentByDocument, briefOut } = await import('../src/lib/keptCurrentDocs.mjs');

const catalog = signalCatalog({ custom: [{ id: 'd1', key: 'pricing_pushback', name: 'Pricing pushback', rule: 'x', active: true }] });
const keys = new Set([...catalog.builtin, ...catalog.custom].map(e => e.key));
const known = (k) => keys.has(k);

// ── the brief ─────────────────────────────────────────────────────────────────
test('the brief maps the words an agent uses to catalog keys', () => {
  const b = normalizeBrief({ on: ['objection_raised', 'deal_won', 'deal lost'], how: 'One section per objection, most common on top.' }, known);
  assert.deepEqual(b.on, ['signal.objection_raised', 'deal.won', 'deal.lost']);
  assert.equal(b.rank, true, '"most common on top" asks for a ranked document');
});

test('deal_closed is both won and lost; a custom signal key passes as it is', () => {
  const b = normalizeBrief({ on: ['deal_closed', 'custom.pricing_pushback'], how: 'Why we win and lose.' }, known);
  assert.deepEqual(b.on, ['deal.won', 'deal.lost', 'custom.pricing_pushback']);
  assert.equal(b.rank, false);
});

test('a brief with no events, no how, or an unknown event is refused in words', () => {
  assert.match(normalizeBrief({ on: [], how: 'x' }, known).error, /at least one event/);
  assert.match(normalizeBrief({ on: ['deal_won'] }, known).error, /how/);
  assert.match(normalizeBrief({ on: ['moon_landing'], how: 'x' }, known).error, /Unknown event: moon_landing/);
  assert.equal(normalizeBrief(undefined, known), null);
});

// ── ranking is code, not the model ────────────────────────────────────────────
const doc = `# Objection playbook

How to use this.

## Security review
<!-- count: 2 -->
- Acme, Brightlist

## Price vs Gong
<!-- count: 5 -->
- Acme, Corvid, Dune

## Timing
<!-- count: 2 -->
- Elm

## Changelog
- started
`;

test('counted sections go most-heard first; a tie keeps its order; uncounted sections stay last', () => {
  const out = rankSections(doc);
  const heads = out.match(/^## .+$/gm);
  assert.deepEqual(heads, ['## Price vs Gong', '## Security review', '## Timing', '## Changelog']);
  assert.ok(out.startsWith('# Objection playbook\n\nHow to use this.'), 'the title and intro stay on top');
  assert.equal(totalCount(out), 9);
});

test('a "## " inside a code fence is not a section', () => {
  const body = '# T\n\n## A\n<!-- count: 1 -->\n```\n## not a heading\n```\n\n## B\n<!-- count: 3 -->\n';
  assert.deepEqual(rankSections(body).match(/^## [AB]$/gm), ['## B', '## A']);
});

// ── the model's reply ─────────────────────────────────────────────────────────
test('the reply is a change line and the whole document; NOTHING_NEW is nothing', () => {
  assert.deepEqual(parseRewrite('CHANGE: +1 price (Acme)\n\n# Objection playbook\n\nx'), { changelog: '+1 price (Acme)', body: '# Objection playbook\n\nx\n' });
  assert.deepEqual(parseRewrite('NOTHING_NEW'), { nothing: true });
  assert.deepEqual(parseRewrite('CHANGE: none\n\nNOTHING_NEW'), { nothing: true });
  assert.equal(parseRewrite('CHANGE: x\n\n```markdown\n# T\n\nbody\n```').body, '# T\n\nbody\n');
  assert.deepEqual(parseRewrite(''), { error: 'no_answer' });
});

test('a rewrite that loses the document, its title or its counts is not saved', () => {
  const long = `# Objection playbook\n\n${'- a line that matters\n'.repeat(120)}`;
  assert.equal(rewriteRefusal(long, '# Objection playbook\n\nshort'), 'dropped_too_much');
  assert.equal(rewriteRefusal(doc, doc.replace('# Objection playbook', '# Something else')), 'lost_title');
  assert.equal(rewriteRefusal(doc, doc.replace('count: 5', 'count: 1'), { rank: true }), 'lost_counts');
  assert.equal(rewriteRefusal(doc, doc.replace('count: 5', 'count: 6'), { rank: true }), null);
});

test('the prompt asks for counts only on a ranked document, and frames the event as data', () => {
  const ranked = keepCurrentPrompt({ title: 'T', body: doc, how: 'h', rank: true, event: 'Acme said too expensive' });
  assert.match(ranked.system, /<!-- count: N -->/);
  assert.match(ranked.user, /<event>\nAcme said too expensive\n<\/event>/);
  assert.doesNotMatch(keepCurrentPrompt({ title: 'T', body: doc, how: 'h', rank: false, event: 'e' }).system, /count: N/);
});

// ── the workflow a brief becomes ───────────────────────────────────────────────
const file = { id: 'f1', title: 'Objection playbook', visibility: 'workspace' };
const brief = normalizeBrief({ on: ['objection_raised', 'deal_won', 'deal_lost'], how: 'Most common on top.' }, known);

test('one workflow: the first signal is the trigger, the rest ride in also; AI step, then keep current', () => {
  const r = routineForBrief({ file, brief, catalog });
  assert.equal(r.when, 'account_signal');
  assert.deepEqual(r.trigger_config.signals, ['objection_raised']);
  assert.deepEqual(r.trigger_config.also, [{ kind: 'deal_closed_won', config: {} }, { kind: 'deal_closed_lost', config: {} }]);
  assert.deepEqual(r.trigger_config.signal_keys, ['signal.objection_raised', 'deal.won', 'deal.lost']);
  assert.deepEqual(r.steps.map(s => s.type), ['agent', 'document']);
  assert.deepEqual(r.steps[1].config, { document_id: 'f1', title: 'Objection playbook', mode: 'keep_current', how: 'Most common on top.', rank: true });
  assert.equal(keptCurrentStep(r).config.document_id, 'f1');
});

test('signals lead whatever order the agent lists them in: one Signals trigger, deals ride along (GET-1178)', () => {
  // The order the first real push used.
  const b = normalizeBrief({ on: ['deal_won', 'deal_lost', 'objection_raised', 'objection_resolved', 'competitor_mentioned'], how: 'Most common on top.' }, known);
  const r = routineForBrief({ file, brief: b, catalog });
  assert.equal(r.when, 'account_signal');
  assert.deepEqual(r.trigger_config.signals, ['objection_raised', 'objection_resolved', 'competitor_mentioned']);
  assert.deepEqual(r.trigger_config.also, [{ kind: 'deal_closed_won', config: {} }, { kind: 'deal_closed_lost', config: {} }]);
  assert.deepEqual(r.trigger_config.signal_keys, ['signal.objection_raised', 'signal.objection_resolved', 'signal.competitor_mentioned', 'deal.won', 'deal.lost']);
});

test('no signals: the first event leads, as before', () => {
  const r = routineForBrief({ file, brief: normalizeBrief({ on: ['deal_won', 'deal_lost'], how: 'Why we win and lose.' }, known), catalog });
  assert.equal(r.when, 'deal_closed_won');
  assert.deepEqual(r.trigger_config.also, [{ kind: 'deal_closed_lost', config: {} }]);
});

test('the AI step is told what to capture for each event it listens to, not one line', () => {
  const b = normalizeBrief({ on: ['objection_raised', 'deal_lost', 'custom.pricing_pushback'], how: 'One section per objection, most common on top.' }, known);
  const prompt = routineForBrief({ file, brief: b, catalog }).steps[0].config.prompt;
  assert.match(prompt, /You feed the document "Objection playbook"\. It is kept as: One section per objection, most common on top\./);
  assert.match(prompt, /- When an objection is raised: the objection in the buyer's own words \(quoted\)/);
  assert.match(prompt, /- When a deal is lost: why it was lost/);
  assert.match(prompt, /- When "Pricing pushback" lands:/);
  assert.match(prompt, /NOTHING_NEW/);
});

// A small PostgREST-like fake.
function db(seed = {}) {
  const tables = { agent_routines: [], workspace_context_files: [], workspace_context_file_versions: [], ...structuredClone(seed) };
  class Q {
    constructor(t) { this.t = t; this.f = []; }
    select() { return this; } order() { return this; } limit() { return this; }
    eq(k, v) { this.f.push(r => r[k] === v); return this; }
    in(k, vs) { this.f.push(r => vs.includes(r[k])); return this; }
    is(k, v) { this.f.push(r => (r[k] ?? null) === v); return this; }
    neq(k, v) { this.f.push(r => r[k] !== v); return this; }
    or() { return this; }
    insert(v) { this.op = 'insert'; this.v = v; return this; }
    update(v) { this.op = 'update'; this.v = v; return this; }
    run(one) {
      const all = (tables[this.t] ??= []);
      let rows = all.filter(r => this.f.every(f => f(r)));
      if (this.op === 'insert') { const r = { id: `${this.t}-${all.length + 1}`, created_at: new Date().toISOString(), ...this.v }; all.push(r); rows = [r]; }
      if (this.op === 'update') rows.forEach(r => Object.assign(r, this.v));
      return { data: structuredClone(one ? rows[0] ?? null : rows), error: null };
    }
    maybeSingle() { return Promise.resolve(this.run(true)); } single() { return this.maybeSingle(); }
    then(a, b) { return Promise.resolve(this.run(false)).then(a, b); }
  }
  return { tables, from: t => new Q(t) };
}
const plan = { id: 'enterprise', features: {} };

test('setting a brief creates one shared workflow; pushing it again updates the same one; false switches it off', async () => {
  const sb = db();
  const a = await setKeptCurrent(sb, { ws: 'ws1', userId: 'op', file, brief, plan, catalog });
  assert.equal(a.created, true, JSON.stringify(a));
  assert.equal(sb.tables.agent_routines.length, 1);
  const row = sb.tables.agent_routines[0];
  assert.equal(row.trigger_kind, 'account_signal');
  assert.equal(row.enabled, true);
  assert.equal(row.visibility, undefined, 'shared: the column default');

  const again = await setKeptCurrent(sb, { ws: 'ws1', userId: 'op', file, brief: { ...brief, how: 'New words.' }, plan, catalog });
  assert.equal(again.created, false);
  assert.equal(sb.tables.agent_routines.length, 1);
  assert.equal(keptCurrentStep(sb.tables.agent_routines[0]).config.how, 'New words.');

  const link = (await keptCurrentByDocument(sb, 'ws1')).get('f1');
  assert.deepEqual(briefOut(link, catalog).on_labels, ['Objection raised', 'Deal won', 'Deal lost']);

  const off = await setKeptCurrent(sb, { ws: 'ws1', userId: 'op', file, brief: false, plan, catalog });
  assert.equal(off.off, true);
  assert.equal(sb.tables.agent_routines[0].enabled, false);
});

test('a private document is never kept current', async () => {
  const r = await setKeptCurrent(db(), { ws: 'ws1', userId: 'op', file: { ...file, visibility: 'boxes' }, brief, plan, catalog });
  assert.equal(r.status, 400);
});

// ── the rewrite itself ────────────────────────────────────────────────────────
test('a rewrite is a new version by Root with the change line; nothing new saves nothing', async () => {
  const sb = db({ workspace_context_files: [{ id: 'f1', workspace_id: 'ws1', title: 'Objection playbook', body: doc, visibility: 'workspace', updated_at: '2026-11-01T00:00:00Z' }] });
  const none = await rewriteDocument(sb, 'ws1', { fileId: 'f1', source: 'Keep it current', rewrite: async () => null });
  assert.equal(none.changed, false);
  assert.equal(sb.tables.workspace_context_file_versions.length, 0);

  const next = rankSections(doc.replace('count: 2 -->\n- Acme, Brightlist', 'count: 6 -->\n- Acme, Brightlist, Fig'));
  const out = await rewriteDocument(sb, 'ws1', { fileId: 'f1', source: 'Keep it current', rewrite: async () => ({ body: next, changelog: '+4 security' }) });
  assert.equal(out.changed, true);
  assert.equal(sb.tables.workspace_context_files[0].body, next);
  assert.match(sb.tables.workspace_context_files[0].body, /^# Objection playbook[\s\S]*## Security review[\s\S]*## Price vs Gong/);
  assert.equal(sb.tables.workspace_context_file_versions.length, 1);
  assert.equal(sb.tables.workspace_context_file_versions[0].changelog, '+4 security');
});

// ── one run of the step, with the model stubbed ───────────────────────────────
const { keepDocumentCurrent, describeDone } = await import('@useroothq/core');
const seeded = () => db({ workspace_context_files: [{ id: 'f1', workspace_id: 'ws1', title: 'Objection playbook', body: doc, visibility: 'workspace', updated_at: '2026-11-01T00:00:00Z' }] });

test('an objection lands: the model bumps a count, and the code puts that section on top', async () => {
  const sb = seeded();
  let asked = null;
  const reply = `CHANGE: +1 security (Fig); now #1\n\n${doc.replace('## Security review\n<!-- count: 2 -->\n- Acme, Brightlist', '## Security review\n<!-- count: 6 -->\n- Acme, Brightlist, Fig')}`;
  const out = await keepDocumentCurrent(sb, 'ws1', {
    fileId: 'f1', how: 'One section per objection, most common on top.', rank: true, source: 'Keep Objection playbook current',
    event: 'Fig (CISO): "We need SOC 2 before legal."', generate: async (req) => { asked = req; return { model: 'm', content: [{ type: 'text', text: reply }] }; },
  });
  assert.equal(out.changed, true, JSON.stringify(out));
  assert.match(asked.messages[0].content, /We need SOC 2 before legal/);
  const heads = sb.tables.workspace_context_files[0].body.match(/^## .+$/gm);
  assert.deepEqual(heads, ['## Security review', '## Price vs Gong', '## Timing', '## Changelog'], 'the model left the order alone; code ranked it');
  assert.equal(sb.tables.workspace_context_file_versions[0].changelog, '+1 security (Fig); now #1 · Keep Objection playbook current');
});

test('a model that drops the document or its counts saves nothing, and the run says why', async () => {
  const sb = seeded();
  const out = await keepDocumentCurrent(sb, 'ws1', {
    fileId: 'f1', how: 'h', rank: true, source: 's', event: 'e',
    generate: async () => ({ model: 'm', content: [{ type: 'text', text: `CHANGE: oops\n\n${doc.replace('count: 5', 'count: 0')}` }] }),
  });
  assert.deepEqual(out, { refused: 'lost_counts' });
  assert.equal(sb.tables.workspace_context_files[0].body, doc);
  assert.equal(sb.tables.workspace_context_file_versions.length, 0);
});

test('nothing new for the document: no version, no change', async () => {
  const sb = seeded();
  const out = await keepDocumentCurrent(sb, 'ws1', { fileId: 'f1', how: 'h', rank: true, source: 's', event: 'e', generate: async () => ({ content: [{ type: 'text', text: 'NOTHING_NEW' }] }) });
  assert.equal(out.changed, false);
  assert.equal(sb.tables.workspace_context_file_versions.length, 0);
});

test('the run log says what happened in words', () => {
  assert.equal(describeDone('document_kept:Objection playbook'), 'Kept Objection playbook current');
});

test('the rewrite is billed to the workspace like every AI step (automation-handoff)', async () => {
  const { registerStepHandler } = await import('@useroothq/core');
  const meters = [];
  registerStepHandler('meter', async (m) => { meters.push(m); });
  const sb = seeded();
  await keepDocumentCurrent(sb, 'ws1', { fileId: 'f1', how: 'h', rank: false, source: 's', event: 'e', runId: 'r1',
    generate: async () => ({ model: 'claude-sonnet-5', usage: { input_tokens: 900, output_tokens: 400 }, content: [{ type: 'text', text: `CHANGE: x\n\n${doc}\n- more` }] }) });
  await new Promise(r => setImmediate(r));
  assert.equal(meters.length, 1);
  assert.equal(meters[0].feature, 'automation-handoff');
  assert.equal(meters[0].workspaceId, 'ws1');
  assert.deepEqual(meters[0].usage, { input_tokens: 900, output_tokens: 400 });
});

test('the Wiki shows what writes to each page: live first, personal workflows only to their owner (GET-1184)', async () => {
  const { writersByPage, triggerLabels } = await import('../src/lib/keptCurrentDocs.mjs');
  const { signalCatalog } = await import('@useroothq/core/features');
  const catalog = signalCatalog({ custom: [] });
  const live = { id: 'r1', name: 'Keep Objections current', enabled: true, visibility: 'shared', user_id: 'a', last_run_at: '2026-11-06T10:00:00Z',
    trigger_kind: 'account_signal', trigger_config: { signals: ['objection_raised'], also: [{ kind: 'deal_closed_won', config: {} }] },
    steps: [{ type: 'agent', config: {} }, { type: 'document', config: { document_id: 'p1', mode: 'keep_current' } }] };
  const adds = { id: 'r2', name: 'Win notes', enabled: false, visibility: 'shared', user_id: 'a', trigger_kind: 'deal_closed_won', trigger_config: {},
    steps: [{ type: 'document', config: { document_id: 'p1' } }] };
  const mine = { id: 'r3', name: 'Mine', enabled: true, visibility: 'personal', user_id: 'b', trigger_kind: 'call_ended', trigger_config: {},
    steps: [{ type: 'document', config: { document_id: 'p2' } }] };
  const labels = triggerLabels(live, catalog);
  assert.ok(labels.includes('Deal won') && labels.length === 2, labels.join());
  const forA = writersByPage([adds, live, mine], { viewerId: 'a', catalog });
  assert.deepEqual(forA.get('p1').map(w => [w.id, w.mode, w.enabled]), [['r1', 'live', true], ['r2', 'adds', false]]);
  assert.equal(forA.get('p1')[0].last_run_at, '2026-11-06T10:00:00Z');
  assert.equal(forA.has('p2'), false, 'someone else\'s personal workflow');
  assert.deepEqual(writersByPage([mine], { viewerId: 'b', catalog }).get('p2')[0].on, ['Meeting done']);
});
