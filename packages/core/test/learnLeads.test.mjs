// The Brain learns from thumbs on Play leads (GET-1519).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLeadRules, leadProposals, leadRulePrompt, leadLine, LEAD_RULES, LEAD_SECTION } from '../dist/brain/learnLeads.mjs';
import { learnFromLeads, icpWithoutLeadSection, overlap } from '../dist/brain/learn.mjs';
import { applyChange, targetOf } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const lead = (name, row = {}, note = null) => ({ name, row: { name, ...row }, note });
const kept = Array.from({ length: 9 }, (_, i) => lead(`Kept ${i}`, { employees: 40, round: 'Series A' }));
const dropped = Array.from({ length: 5 }, (_, i) => lead(`Dropped ${i}`, { employees: 900 }, i === 0 ? 'way too big' : null));
const ids = (side, n) => Array.from({ length: n }, (_, i) => `${side}${i + 1}`);

test('the model names rules; the counting is ours, from the leads it cites', () => {
  const answer = JSON.stringify([
    { kind: 'leave_out', rule: 'Companies with more than 200 employees.', matches: [...ids('D', 4), 'D99', 'K42', 'X1'] },
    { kind: 'nonsense', rule: 'whatever', matches: ['D1'] },
    { kind: 'look_for', rule: '', matches: ['K1'] },
  ]);
  const rules = parseLeadRules(answer, 9, 5);
  assert.equal(rules.length, 1, 'an unknown kind and an empty rule are dropped');
  assert.equal(rules[0].rule, 'Companies with more than 200 employees', 'the trailing full stop goes');
  assert.equal(rules[0].dropped.size, 4, 'D99 is not a lead, K42 is not a lead, X1 is not an id');
  assert.equal(rules[0].kept.size, 0);
  assert.deepEqual(parseLeadRules('no json here', 9, 5), []);
});

test('nothing is learned below the floor of judged leads', () => {
  const rules = parseLeadRules(JSON.stringify([{ kind: 'leave_out', rule: 'Too big', matches: ids('D', 5) }]), 2, 5);
  assert.deepEqual(leadProposals({ kept: kept.slice(0, 2), dropped, rules }), [], '7 judged is under the floor of 10');
});

test('a rule holds when its own side backs it and the other side does not', () => {
  const rules = parseLeadRules(JSON.stringify([
    { kind: 'leave_out', rule: 'More than 200 employees', matches: ids('D', 4) },
    { kind: 'look_for', rule: 'Raised a Series A', matches: ids('K', 6) },
    { kind: 'title', rule: 'Head of Sales Development', matches: ids('K', 2) },
  ]), 9, 5);
  const [p] = leadProposals({ kept, dropped, rules });
  assert.ok(p, 'a proposal is made');
  assert.match(p.body, /- Leave out: More than 200 employees \(4 of 5 you dropped, 0 of 9 you kept\)/);
  assert.match(p.body, /- Look for: Raised a Series A \(6 of 9 you kept, 0 of 5 you dropped\)/);
  assert.doesNotMatch(p.body, /Head of Sales Development/, 'two leads is not enough to call it a rule');
  assert.equal(p.path, 'brain/icp/core.md');
  assert.equal(p.evidence.counts.accounts, 14);
});

test('a "leave out" rule that also matches the leads you kept is not a rule', () => {
  // Matches 4 of 5 dropped, but also 3 of 9 kept (33%): it describes the market, not the misfits.
  const rules = parseLeadRules(JSON.stringify([{ kind: 'leave_out', rule: 'Based in Europe', matches: [...ids('D', 4), ...ids('K', 3)] }]), 9, 5);
  assert.deepEqual(leadProposals({ kept, dropped, rules }), []);
});

test('a rule the ICP already says is not suggested again', () => {
  const rules = parseLeadRules(JSON.stringify([{ kind: 'leave_out', rule: 'agencies and consultancies', matches: ids('D', 4) }]), 9, 5);
  assert.deepEqual(leadProposals({ icp: 'Never a fit: agencies and consultancies.', kept, dropped, rules, overlap }), []);
});

test('the old lead-feedback section does not count as the ICP already saying it', () => {
  // Otherwise every rule it holds is filtered as "already said", and the replacement deletes them.
  const icp = `# ICP\n\nB2B SaaS.\n\n## ${LEAD_SECTION}\n\n- Leave out: More than 200 employees (4 of 5)`;
  const stripped = icpWithoutLeadSection(icp);
  assert.doesNotMatch(stripped, /200 employees/);
  assert.match(stripped, /B2B SaaS/);
  const rules = parseLeadRules(JSON.stringify([{ kind: 'leave_out', rule: 'More than 200 employees', matches: ids('D', 4) }]), 9, 5);
  assert.equal(leadProposals({ icp: stripped, kept, dropped, rules, overlap }).length, 1);
});

test('the suggestion replaces only its own section; the ICP a person wrote is untouched', () => {
  const rules = parseLeadRules(JSON.stringify([{ kind: 'leave_out', rule: 'More than 200 employees', matches: ids('D', 4) }]), 9, 5);
  const [p] = leadProposals({ kept, dropped, rules });
  assert.match(p.body, new RegExp(`^## ${LEAD_SECTION}`), 'nothing above the heading, or it would replace the ICP\'s opening');
  const file = '---\ntitle: Ideal customer profile\n---\n\n# Ideal customer profile\n\nB2B SaaS, 50 to 500 people.\n\n## Never a fit\n\nAgencies.\n';
  const t = targetOf({ section: p.section, title: p.title, path: p.path });
  const once = applyChange(t, file, { body: p.body });
  assert.match(once, /B2B SaaS, 50 to 500 people/);
  assert.match(once, /## Never a fit\n\nAgencies/);
  // A second pass replaces the section rather than stacking a second one.
  const twice = applyChange(t, once, { body: p.body.replace('4 of 5', '5 of 5') });
  assert.equal(twice.split(`## ${LEAD_SECTION}`).length - 1, 1);
  assert.match(twice, /5 of 5/);
});

test('at most five rules, strongest first', () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ kind: 'leave_out', rule: `Trait ${i}`, matches: ids('D', 3 + (i % 3)) }));
  const [p] = leadProposals({ kept, dropped, rules: parseLeadRules(JSON.stringify(many), 9, 5) });
  assert.equal(p.body.split('\n').filter((l) => l.startsWith('- ')).length, LEAD_RULES.max);
  assert.match(p.body.split('\n').find((l) => l.startsWith('- ')), /5 of 5/, 'the rule with the most support leads');
});

test('the model sees each lead and the person\'s own words on a drop', () => {
  assert.match(leadLine(lead('Fernpoint', { employees: 900, fits: true, why_it_fits: 'x', id: 'e9' })), /employees: 900/);
  assert.doesNotMatch(leadLine(lead('Fernpoint', { id: 'e9', fits: true })), /e9|fits/);
  const prompt = leadRulePrompt('B2B SaaS.', kept.slice(0, 1), dropped.slice(0, 1));
  assert.match(prompt, /K1\. /);
  assert.match(prompt, /D1\. .*the person said: "way too big"/);
});

// ── end to end, on the real propose() ────────────────────────────────────

const verdictRows = () => [
  ...kept.map((l, i) => ({ workspace_id: WS, decision_id: `lead:p:k${i}`, entity_id: `k${i}`, category: 'lead_feedback', verdict: 'accepted', payload: { row: l.row }, proposal: `Reach out to ${l.name}`, verdict_at: '2026-11-23T10:00:00Z', updated_at: '2026-11-23T10:00:00Z' })),
  ...dropped.map((l, i) => ({ workspace_id: WS, decision_id: `lead:p:d${i}`, entity_id: `d${i}`, category: 'lead_feedback', verdict: 'rejected', verdict_note: l.note, payload: { row: l.row }, proposal: `Reach out to ${l.name}`, verdict_at: '2026-11-23T10:00:00Z', updated_at: '2026-11-23T10:00:00Z' })),
];
const icpFile = { id: 'f1', workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: Ideal customer profile\n---\n\n# Ideal customer profile\n\nB2B SaaS, 50 to 500 people.\n' };

test('end to end: judged leads become one suggestion in the Brain, the ICP left as written', async () => {
  const db = memDb({ ri_decisions: verdictRows(), workspace_context_files: [icpFile] });
  let calls = 0;
  const ask = async () => { calls++; return JSON.stringify([{ kind: 'leave_out', rule: 'More than 200 employees', matches: ids('D', 5) }]); };
  const r = await learnFromLeads(db, WS, { ask, now: Date.parse('2026-11-23T12:00:00Z') });
  assert.equal(calls, 1);
  assert.equal(r.judged, 14);
  assert.equal(r.proposed, 1);
  const [prop] = db.tables.brain_proposals;
  assert.equal(prop.status, 'proposed', 'a suggestion, never a silent edit');
  assert.equal(prop.origin, 'feedback');
  assert.match(prop.body, /B2B SaaS, 50 to 500 people/);
  assert.match(prop.body, /- Leave out: More than 200 employees \(5 of 5 you dropped, 0 of 9 you kept\)/);
  assert.equal(db.tables.workspace_context_files[0].body, icpFile.body, 'the live ICP is not touched until someone accepts');
});

test('end to end: nothing new since yesterday means no model call at all', async () => {
  const db = memDb({ ri_decisions: verdictRows(), workspace_context_files: [icpFile] });
  let calls = 0;
  const r = await learnFromLeads(db, WS, { ask: async () => { calls++; return '[]'; }, now: Date.parse('2026-11-30T12:00:00Z'), since: Date.parse('2026-11-29T12:00:00Z') });
  assert.equal(calls, 0);
  assert.equal(r.reason, 'nothing_new');
});

test('end to end: below the floor there is no model call and no suggestion', async () => {
  const db = memDb({ ri_decisions: verdictRows().slice(0, 6), workspace_context_files: [icpFile] });
  let calls = 0;
  const r = await learnFromLeads(db, WS, { ask: async () => { calls++; return '[]'; } });
  assert.equal(calls, 0);
  assert.equal(r.reason, 'not_enough');
  assert.equal((db.tables.brain_proposals ?? []).length, 0);
});

test('end to end: a dismissed rule is not suggested again without more leads judged', async () => {
  const db = memDb({ ri_decisions: verdictRows(), workspace_context_files: [icpFile],
    brain_proposals: [{ id: 'old', workspace_id: WS, path: 'brain/icp/core.md', status: 'dismissed', decided_at: '2026-11-22T12:00:00Z', evidence: { counts: { accounts: 14 } } }] });
  const r = await learnFromLeads(db, WS, { ask: async () => JSON.stringify([{ kind: 'leave_out', rule: 'More than 200 employees', matches: ids('D', 5) }]), now: Date.parse('2026-11-23T12:00:00Z') });
  assert.equal(r.skipped, 1, 'Undo holds');
  assert.equal(r.proposed, 0);
});

test('a lead judged twice counts once, as last judged', async () => {
  const rows = verdictRows();
  // The same lead first dropped, then kept: newest wins, so it is one kept lead, not one of each.
  rows.push({ ...rows[9], decision_id: 'lead:p:d0-old', verdict: 'rejected', updated_at: '2026-11-01T10:00:00Z' });
  rows[9] = { ...rows[9], verdict: 'accepted', updated_at: '2026-11-23T11:00:00Z' };
  const { readLeadVerdicts } = await import('../dist/brain/learnLeads.mjs');
  const v = await readLeadVerdicts(memDb({ ri_decisions: rows }), WS);
  assert.equal(v.kept.length + v.dropped.length, 14);
  assert.equal(v.kept.length, 10);
});
