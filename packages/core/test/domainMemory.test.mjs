// GET-1923: company domain memory under brain/domains/<id>/ (state.md, decisions.md, hearing.md)
// and one-read-per-domain via readDomainMemory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  DOMAINS_DIR,
  DOMAIN_MEMORY_SLOTS,
  domainMemoryPath,
  domainMemoryPaths,
  parseDomainMemoryPath,
  domainMemoryTemplate,
  readDomainMemory,
} from '../dist/brain/domains.mjs';
import { REVOPS_DOMAIN_IDS } from '../dist/revopsDomains.mjs';
import { gtmBrain } from '../dist/index.js';

test('every RevOps domain gets three standard memory paths', () => {
  assert.equal(DOMAINS_DIR, 'brain/domains');
  assert.deepEqual(DOMAIN_MEMORY_SLOTS.map(s => s.key), ['state', 'decisions', 'hearing']);
  for (const id of REVOPS_DOMAIN_IDS) {
    const paths = domainMemoryPaths(id);
    assert.deepEqual(paths, {
      state: `brain/domains/${id}/state.md`,
      decisions: `brain/domains/${id}/decisions.md`,
      hearing: `brain/domains/${id}/hearing.md`,
    });
    for (const slot of ['state', 'decisions', 'hearing']) {
      assert.equal(domainMemoryPath(id, slot), paths[slot]);
      assert.deepEqual(parseDomainMemoryPath(paths[slot]), { domainId: id, slot });
    }
  }
  assert.equal(domainMemoryPaths('unknown'), null);
  assert.equal(domainMemoryPath('pipeline', 'unknown'), null);
  assert.equal(parseDomainMemoryPath('brain/domains/unknown/state.md'), null);
  assert.equal(parseDomainMemoryPath('brain/TARGETS.md'), null);
});

test('templates respect each domain fed_by evidence rule and invent nothing', () => {
  const crmHearing = domainMemoryTemplate('crm-data', 'hearing');
  assert.match(crmHearing, /own-company only/);
  const icpHearing = domainMemoryTemplate('icp', 'hearing');
  assert.match(icpHearing, /buyer evidence/);
  const pipeDecisions = domainMemoryTemplate('pipeline', 'decisions');
  assert.match(pipeDecisions, /\| Date \| Decision \| Confirmed by \| Why \| Check back \|/);
  assert.equal(domainMemoryTemplate('not-a-domain', 'state'), null);
});

test('readDomainMemory returns all three slots, templates for missing ones, and one readable digest', async () => {
  const store = {
    'brain/domains/pipeline/state.md': {
      path: 'brain/domains/pipeline/state.md',
      body: '# Pipeline and deals: Where we stand\n\nHygiene score 78/100 on 2026-12-15.',
      version: 2,
      updated_at: '2026-12-15T10:00:00Z',
    },
  };
  const res = await readDomainMemory({}, 'ws', 'pipeline', { loadFile: async (p) => store[p] ?? null });
  assert.equal(res.domain.id, 'pipeline');
  assert.equal(res.domain.fed_by, 'both');
  assert.deepEqual(res.summary, { populated_slots: 1, total_slots: 3, last_updated: '2026-12-15' });
  assert.equal(res.memory.state.exists, true);
  assert.equal(res.memory.state.version, 2);
  assert.equal(res.memory.state.template, undefined);
  assert.equal(res.memory.decisions.exists, false);
  assert.match(res.memory.decisions.template, /domain: pipeline/);
  assert.equal(res.memory.hearing.exists, false);
  assert.match(res.text, /# Domain: Pipeline and deals \(pipeline\)/);
  assert.match(res.text, /Hygiene score 78\/100/);
  assert.match(res.text, /Not written yet\. Propose this file at brain\/domains\/pipeline\/decisions\.md/);
});

test('readDomainMemory returns null for an unknown domain id and is re-exported on gtmBrain', async () => {
  assert.equal(await readDomainMemory({}, 'ws', 'nope'), null);
  assert.equal(typeof gtmBrain.readDomainMemory, 'function');
  assert.equal(typeof gtmBrain.domainMemoryPaths, 'function');
});

test('readDomainMemory default DB query uses only columns in supabase/schema.sql and skips archived front matter', async () => {
  const schemaPath = fileURLToPath(new URL('../../../supabase/schema.sql', import.meta.url));
  const schema = readFileSync(schemaPath, 'utf8');
  const tableMatch = /CREATE TABLE public\.workspace_context_files \(([\s\S]*?)\n\);/.exec(schema);
  assert.ok(tableMatch, 'workspace_context_files table found in schema.sql');
  const validCols = new Set(
    tableMatch[1].split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('CONSTRAINT')).map(l => l.split(/\s+/)[0]),
  );

  const selectedCols = [];
  const filteredCols = [];
  const fakeDb = {
    from(table) {
      assert.equal(table, 'workspace_context_files');
      let targetPath = null;
      const chain = {
        select(cols) { selectedCols.push(...cols.split(',').map(c => c.trim())); return chain; },
        eq(col, val) { filteredCols.push(col); if (col === 'path') targetPath = val; return chain; },
        is(col) { filteredCols.push(col); return chain; },
        limit() { return chain; },
        async maybeSingle() {
          if (targetPath === 'brain/domains/pipeline/state.md') {
            return { data: { path: targetPath, body: '---\ntitle: Pipeline\nstatus: archived\n---\nOld state\n', updated_at: '2026-12-10T00:00:00Z' }, error: null };
          }
          if (targetPath === 'brain/domains/pipeline/decisions.md') {
            return { data: { path: targetPath, body: '---\ntitle: Decisions\n---\n| 2026-12-15 | 3x coverage | Dana | Baseline | 2027-01-15 |\n', updated_at: '2026-12-15T00:00:00Z' }, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
  };

  const res = await readDomainMemory(fakeDb, 'ws-1', 'pipeline');
  for (const col of [...selectedCols, ...filteredCols]) {
    assert.ok(validCols.has(col), `column "${col}" must exist on workspace_context_files in schema.sql`);
  }
  assert.equal(res.memory.state.exists, false, 'archived front matter is treated as not written');
  assert.equal(res.memory.decisions.exists, true);
  assert.equal(res.summary.populated_slots, 1);
});

test('propose accepts a confirmed-by note on domain memory paths while still requiring evidence elsewhere', async () => {
  const inserted = [];
  const fakeDb = {
    from(table) {
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        not() { return chain; },
        order() { return chain; },
        limit() { return Promise.resolve({ data: [], error: null }); },
        insert(row) {
          inserted.push({ table, row });
          return { select: () => Promise.resolve({ data: [{ id: 'prop-1', ...row }], error: null }) };
        },
      };
      return chain;
    },
  };

  const ok = await gtmBrain.propose(
    fakeDb,
    'ws-1',
    {
      path: 'brain/domains/pipeline/decisions.md',
      replace: '---\ntitle: "Pipeline: What we decided"\n---\n| 2026-12-15 | 3x coverage | Dana | Confirmed in review | 2027-03-01 |\n',
      evidence: { note: 'Confirmed by Dana Whitlow in weekly pipeline review' },
      reason: 'Record confirmed coverage decision',
    },
    { userId: 'u-1', kind: 'agent' },
    { match: false },
  );
  assert.equal(ok.proposal.path, 'brain/domains/pipeline/decisions.md');
  assert.equal(inserted.length, 1);

  await assert.rejects(
    () => gtmBrain.propose(
      fakeDb,
      'ws-1',
      {
        path: 'brain/competitors/rival.md',
        replace: '# Rival\n',
        evidence: { note: 'Internal note only' },
      },
      { userId: 'u-1', kind: 'agent' },
      { match: false },
    ),
    /evidence_required/,
  );
});

test('domainHearingProposals routes recurring claims via CLAIM_CATEGORY_DOMAINS and strictly enforces fed_by', () => {
  assert.equal(gtmBrain.domainAcceptsSource('icp', 'buyers'), true);
  assert.equal(gtmBrain.domainAcceptsSource('icp', 'own_company'), false);
  assert.equal(gtmBrain.domainAcceptsSource('forecasting', 'buyers'), false);
  assert.equal(gtmBrain.domainAcceptsSource('forecasting', 'own_company'), true);
  assert.equal(gtmBrain.domainAcceptsSource('pipeline', 'buyers'), true);
  assert.equal(gtmBrain.domainAcceptsSource('pipeline', 'own_company'), true);
  assert.equal(gtmBrain.LOGGED_SECTIONS.has('domains'), false, 'domain memory updates stay proposals for human review');

  const buyer = [
    { id: 'b1', entity_id: 'a1', category: 'timeline', label: 'Board sign-off pushes close into next quarter', text: 'Board sign-off pushes close into next quarter', quote: 'Our board only approves new tools at the start of the quarter', speaker: 'Mina Park', source_ref: 'source://call/1', said_at: '2026-12-10T10:00:00Z', metadata: {} },
    { id: 'b2', entity_id: 'a2', category: 'timeline', label: 'Board sign-off pushes close into next quarter', text: 'Board sign-off delays Q4 start', quote: 'Finance needs board sign-off before we can sign', speaker: 'Leo Grant', source_ref: 'source://call/2', said_at: '2026-12-12T10:00:00Z', metadata: {} },
  ];
  const ours = [
    { id: 'o1', entity_id: 'a1', category: 'our_commitment', label: 'Send mutual action plan within 24 hours', text: 'Send mutual action plan within 24 hours', quote: 'I will send the mutual action plan tomorrow morning', speaker: 'Dana Whitlow', source_ref: 'source://call/1', said_at: '2026-12-10T10:05:00Z', metadata: {} },
    { id: 'o2', entity_id: 'a2', category: 'our_commitment', label: 'Send mutual action plan within 24 hours', text: 'Send mutual action plan after discovery', quote: 'We will share the mutual action plan by Friday', speaker: 'Dana Whitlow', source_ref: 'source://call/2', said_at: '2026-12-12T10:05:00Z', metadata: {} },
    { id: 'o3', entity_id: 'a1', category: 'our_reply', label: 'Price match offer', text: 'Price match offer', source_ref: 'source://call/1', said_at: '2026-12-10T10:06:00Z', metadata: {} },
    { id: 'o4', entity_id: 'a2', category: 'our_reply', label: 'Price match offer', text: 'Price match offer', source_ref: 'source://call/2', said_at: '2026-12-12T10:06:00Z', metadata: {} },
  ];
  const accountOf = (f) => ({ a1: 'Harborline', a2: 'Fernpoint' }[f.entity_id]);

  const proposals = gtmBrain.domainHearingProposals({ buyer, ours, accountOf });
  const paths = proposals.map(p => p.path).sort();

  assert.ok(paths.includes('brain/domains/pipeline/hearing.md'), 'pipeline (both) accepts buyer timeline and internal our_commitment');
  assert.ok(paths.includes('brain/domains/ownership/hearing.md'), 'ownership (own_company) accepts internal our_commitment');
  assert.ok(!paths.includes('brain/domains/forecasting/hearing.md'), 'forecasting (own_company) must NOT accept buyer timeline claims');
  assert.ok(!paths.includes('brain/domains/win-loss/hearing.md'), 'win-loss (buyers) must NOT accept internal our_reply claims');

  // Verify additive section_append preserves concurrent edits and stamps updated: front matter.
  const pipeProp = proposals.find(p => p.path === 'brain/domains/pipeline/hearing.md');
  assert.equal(pipeProp.replace, undefined, 'uses additive section_append, not destructive replace');
  const target = gtmBrain.targetOf({ path: pipeProp.path });
  const concurrentBase = [
    '---',
    'title: "Pipeline and deals: What we\'re hearing"',
    'domain: pipeline',
    'slot: hearing',
    '---',
    '',
    '# Pipeline and deals: What we\'re hearing',
    '',
    '## Themes',
    '',
    '- **Manual note** (kept by user)',
    '',
    '## Related',
    '',
    '- [Targets](../../TARGETS.md)',
    '',
  ].join('\n');
  const merged = gtmBrain.applyChange(target, concurrentBase, pipeProp, { at: new Date('2026-12-18T00:00:00Z'), origin: 'memory' });
  assert.match(merged, /updated: 2026-12-18/);
  assert.match(merged, /- \*\*Manual note\*\* \(kept by user\)/, 'concurrent user edit in ## Themes is preserved');
  assert.match(merged, /## Related\n\n- \[Targets\]/, 'trailing ## Related section stays intact');
  assert.ok(merged.indexOf('Board sign-off') < merged.indexOf('## Related'), 'new theme lands inside ## Themes, before ## Related');

  // Re-running with the rendered text already present produces 0 duplicate proposals.
  const existingTextByPath = new Map(proposals.map(p => [p.path, gtmBrain.applyChange(gtmBrain.targetOf({ path: p.path }), '', p, { at: new Date('2026-12-18T00:00:00Z'), origin: 'memory' })]));
  assert.deepEqual(gtmBrain.domainHearingProposals({ buyer, ours, existingTextByPath, accountOf }), []);

  // Competitor (auto-logged in brain/competitors/) and general (catch-all) are skipped; unresolved UUIDs never leak into evidence.accounts.
  const noisy = [
    { id: 'c1', entity_id: 'uuid-1', category: 'competitor', label: 'Tallyline', text: 'Tallyline', source_ref: 'source://call/1', said_at: '2026-12-10T10:00:00Z', metadata: {} },
    { id: 'c2', entity_id: 'uuid-2', category: 'competitor', label: 'Tallyline', text: 'Tallyline', source_ref: 'source://call/2', said_at: '2026-12-11T10:00:00Z', metadata: {} },
    { id: 'g1', entity_id: 'uuid-1', category: 'general', label: 'General note', text: 'General note', source_ref: 'source://call/1', said_at: '2026-12-10T10:00:00Z', metadata: {} },
    { id: 'g2', entity_id: 'uuid-2', category: 'general', label: 'General note', text: 'General note', source_ref: 'source://call/2', said_at: '2026-12-11T10:00:00Z', metadata: {} },
  ];
  assert.deepEqual(gtmBrain.domainHearingProposals({ buyer: noisy, ours: [], accountOf: () => null }), []);
  const unmapped = gtmBrain.domainHearingProposals({ buyer, ours: [], accountOf: () => null });
  assert.equal(unmapped[0].evidence.accounts, undefined, 'raw entity_id UUIDs never leak into evidence.accounts');

  // Archived hearing.md files are skipped.
  const archivedMap = new Map([['brain/domains/ownership/hearing.md', '---\ntitle: Ownership\nstatus: archived\n---\n']]);
  const withArchived = gtmBrain.domainHearingProposals({ buyer, ours, existingTextByPath: archivedMap, accountOf });
  assert.ok(!withArchived.some(p => p.path === 'brain/domains/ownership/hearing.md'));
});
