import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeBrainSlug,
  ensureDefaultBrain,
  listWorkspaceBrains,
  resolveBrain,
  createWorkspaceBrain,
  updateWorkspaceBrain,
  deleteWorkspaceBrain,
  classifyBrainForProposal,
  classifyBrainForTheme,
  reassignProposalBrain,
  listFiles,
  getFile,
  writeFile,
  listProposals,
  propose,
} from './index.mjs';

function makeMemoryDb(seed = {}) {
  const tables = {
    brains: [...(seed.brains ?? [])],
    workspace_context_files: [...(seed.workspace_context_files ?? [])],
    workspace_context_file_versions: [...(seed.workspace_context_file_versions ?? [])],
    context_file_links: [...(seed.context_file_links ?? [])],
    brain_proposals: [...(seed.brain_proposals ?? [])],
    workspace_members: [...(seed.workspace_members ?? [{ workspace_id: 'ws-1', user_id: 'u-1', role: 'owner' }])],
    workspaces: [...(seed.workspaces ?? [{ id: 'ws-1', name: 'Root' }])],
    users: [...(seed.users ?? [{ id: 'u-1', name: 'Bennet', email: 'bennet@root.ai' }])],
  };
  let seq = 1;
  const nextId = () => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;

  function applyFilters(rows, filters) {
    return rows.filter((r) => {
      for (const f of filters) {
        if (f.type === 'eq' && r[f.col] !== f.val) return false;
        if (f.type === 'in' && !f.val.includes(r[f.col])) return false;
        if (f.type === 'is') {
          if (f.val === null && r[f.col] != null) return false;
          if (f.val !== null && r[f.col] !== f.val) return false;
        }
        if (f.type === 'not' && f.op === 'is' && f.val === null && r[f.col] == null) return false;
        if (f.type === 'or') {
          const parts = f.expr.split(',').map((s) => s.trim());
          const ok = parts.some((p) => {
            const mEq = p.match(/^([^.]+)\.eq\.(.+)$/);
            if (mEq) return String(r[mEq[1]]) === mEq[2];
            const mIs = p.match(/^([^.]+)\.is\.null$/);
            if (mIs) return r[mIs[1]] == null;
            return false;
          });
          if (!ok) return false;
        }
      }
      return true;
    });
  }

  return {
    tables,
    from(table) {
      const filters = [];
      let op = 'select';
      let payload = null;
      let lim = null;
      const run = () => {
        const list = tables[table] ?? [];
        if (op === 'insert') {
          const items = (Array.isArray(payload) ? payload : [payload]).map((x) => ({
            id: x.id ?? nextId(),
            created_at: x.created_at ?? new Date().toISOString(),
            updated_at: x.updated_at ?? new Date().toISOString(),
            ...x,
          }));
          list.push(...items);
          tables[table] = list;
          return { data: items, error: null };
        }
        if (op === 'update') {
          const matched = applyFilters(list, filters);
          for (const r of matched) Object.assign(r, payload);
          return { data: matched, error: null };
        }
        if (op === 'delete') {
          const matched = new Set(applyFilters(list, filters));
          tables[table] = list.filter((r) => !matched.has(r));
          return { data: [...matched], error: null };
        }
        let res = applyFilters(list, filters);
        if (lim != null) res = res.slice(0, lim);
        return { data: res, error: null };
      };
      const q = {
        select: () => q,
        insert: (p) => { op = 'insert'; payload = p; return q; },
        update: (p) => { op = 'update'; payload = p; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (col, val) => { filters.push({ type: 'eq', col, val }); return q; },
        in: (col, val) => { filters.push({ type: 'in', col, val }); return q; },
        is: (col, val) => { filters.push({ type: 'is', col, val }); return q; },
        not: (col, op2, val) => { filters.push({ type: 'not', col, op: op2, val }); return q; },
        or: (expr) => { filters.push({ type: 'or', expr }); return q; },
        order: () => q,
        limit: (n) => { lim = n; return q; },
        maybeSingle: () => {
          const r = run();
          return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error });
        },
        single: () => {
          const r = run();
          return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error });
        },
        then: (res, rej) => Promise.resolve(run()).then(res, rej),
      };
      return q;
    },
  };
}

test('multi-brain: default creation, secondary creation with shared ICP, strict isolation, and shared edits', async () => {
  assert.equal(normalizeBrainSlug('Dom / Bennet Service!'), 'dom-bennet-service');

  const db = makeMemoryDb();
  const actor = { userId: 'u-1', kind: 'person' };
  const writers = { icp: async () => ({}) };

  // 1. Default brain is created automatically and holds primary files.
  const def = await ensureDefaultBrain(db, 'ws-1');
  assert.ok(def?.id);
  assert.equal(def.is_default, true);

  await writeFile(db, 'ws-1', { path: 'brain/COMPANY.md', text: '# Root Product\nProduct company doc.' }, actor, { writers, brainId: def.id, isDefaultBrain: true });
  await writeFile(db, 'ws-1', { path: 'brain/icp/core.md', text: '# ICP\nSeries A-B B2B SaaS teams.' }, actor, { writers, brainId: def.id, isDefaultBrain: true });

  // 2. Create secondary brain 'dom-bennet' with share_icp=true.
  const service = await createWorkspaceBrain(db, 'ws-1', {
    name: 'Dom/Bennet',
    slug: 'dom-bennet',
    kind: 'service',
    share_icp: true,
    createdBy: 'u-1',
  });
  assert.equal(service.slug, 'dom-bennet');
  assert.equal(service.kind, 'service');
  assert.equal(service.is_default, false);

  await writeFile(db, 'ws-1', { path: 'brain/COMPANY.md', text: '# Dom/Bennet\nAdvisory service doc.' }, actor, { brainId: service.id, isDefaultBrain: false });

  // 3. Strict isolation between primary and secondary brains.
  const primaryFiles = await listFiles(db, 'ws-1', { userId: 'u-1' }, { brainId: def.id, isDefaultBrain: true });
  const serviceFiles = await listFiles(db, 'ws-1', { userId: 'u-1' }, { brainId: service.id, isDefaultBrain: false });
  assert.equal(primaryFiles.find((f) => f.path === 'brain/COMPANY.md')?.content.includes('Root Product'), true);
  assert.equal(serviceFiles.find((f) => f.path === 'brain/COMPANY.md')?.content.includes('Advisory service'), true);

  // 4. Shared ICP in secondary brain reads live from primary brain, and editing it updates primary!
  const sharedIcp = await getFile(db, 'ws-1', 'brain/icp/core.md', { userId: 'u-1' }, { versions: false, brainId: service.id, isDefaultBrain: false });
  assert.ok(sharedIcp?.shared);
  assert.ok(sharedIcp.body.includes('Series A-B B2B SaaS'));

  await writeFile(db, 'ws-1', { path: 'brain/icp/core.md', text: '# ICP\nUpdated shared ICP for both brains.' }, actor, { writers, brainId: service.id, isDefaultBrain: false });
  const primaryIcpAfter = await getFile(db, 'ws-1', 'brain/icp/core.md', { userId: 'u-1' }, { versions: false, brainId: def.id, isDefaultBrain: true });
  assert.ok(primaryIcpAfter.body.includes('Updated shared ICP for both brains'));

  // 5. Proposals are scoped per brain and reflected in listWorkspaceBrains pending counts.
  await propose(db, 'ws-1', { path: 'brain/VOICE.md', replace: '# Service Voice\nDirect.', reason: 'Add service voice' }, actor, { origin: 'person', requireEvidence: false, match: false, brainId: service.id, isDefaultBrain: false });
  const primaryProps = await listProposals(db, 'ws-1', { brainId: def.id, isDefaultBrain: true });
  const serviceProps = await listProposals(db, 'ws-1', { brainId: service.id, isDefaultBrain: false });
  assert.equal(primaryProps.length, 0);
  assert.equal(serviceProps.length, 1);

  const brains = await listWorkspaceBrains(db, 'ws-1');
  assert.equal(brains.length, 2);
  assert.equal(brains.find((b) => b.slug === 'dom-bennet')?.proposed, 1);

  const resolved = await resolveBrain(db, 'ws-1', 'dom-bennet');
  assert.equal(resolved.id, service.id);
});

test('classifyBrainForProposal routes by scope_summary, respects shared ICP, and reassignProposalBrain moves proposals cleanly', async () => {
  const db = makeMemoryDb();
  const actor = { userId: 'u-1', kind: 'person' };
  const def = await ensureDefaultBrain(db, 'ws-1');
  await db.from('brains').update({
    slug: 'root',
    name: 'Root',
    kind: 'product',
    scope_summary: 'Self-serve open-source software, $0/$99/$249 pricing, Voice of Customer, Brain, Feedback Loops, MCP/API',
  }).eq('id', def.id);
  const service = await createWorkspaceBrain(db, 'ws-1', {
    name: 'Dom/Bennet',
    slug: 'dom-bennet',
    kind: 'service',
    scope_summary: 'High-ticket DFY service agency, private server deployment, open-source stack installation like Root & Buzz, retainers',
    createdBy: 'u-1',
  });
  const brains = await listWorkspaceBrains(db, 'ws-1');

  // 1. Deterministic scope_summary routing picks dom-bennet for DFY retainer / private server deployment.
  const svcMatch = await classifyBrainForProposal(
    { title: 'DFY retainer pricing objection', body: 'Buyer asked about private server deployment and retainers.' },
    brains,
  );
  assert.equal(svcMatch.slug, 'dom-bennet');

  // 2. Product software / MCP pricing routes to root.
  const prodMatch = await classifyBrainForProposal(
    { title: 'MCP API self-serve tier', body: 'Prospect evaluated self-serve open-source software and MCP/API.' },
    brains,
  );
  assert.equal(prodMatch.slug, 'root');

  // 3. Shared icp/core.md always routes to primary/default brain even if text mentions agency.
  const icpMatch = await classifyBrainForProposal(
    { path: 'brain/icp/core.md', title: 'ICP update', body: 'Private server deployment retainer' },
    brains,
  );
  assert.equal(icpMatch.slug, 'root');

  // 4. LLM classifyFn takes precedence when provided.
  const llmMatch = await classifyBrainForProposal(
    { title: 'Ambiguous note', body: 'General call summary' },
    brains,
    { classifyFn: async () => '{"brain":"dom-bennet"}' },
  );
  assert.equal(llmMatch.slug, 'dom-bennet');

  // 5. Reassign a pending proposal from root -> dom-bennet.
  const propRes = await propose(
    db, 'ws-1',
    { path: 'brain/objections/retainer-cost.md', replace: '# Retainer cost\nToo expensive.', reason: 'Call objection' },
    actor,
    { origin: 'person', requireEvidence: false, match: false, brainId: def.id, isDefaultBrain: true },
  );
  assert.ok(propRes.proposal?.id);
  const moved = await reassignProposalBrain(db, 'ws-1', propRes.proposal.id, 'dom-bennet');
  assert.equal(moved.brain.slug, 'dom-bennet');
  assert.equal(moved.proposal.brain_id, service.id);
  assert.equal((await listProposals(db, 'ws-1', { brainId: def.id, isDefaultBrain: true })).length, 0);
  assert.equal((await listProposals(db, 'ws-1', { brainId: service.id, isDefaultBrain: false })).length, 1);

  // 6. Voice theme auto-classification routes service model -> dom-bennet, product adoption -> root.
  const svcTheme = classifyBrainForTheme({ title: 'Service model', summary: 'Clients asking about DFY agency retainers and private server deployment.' }, brains);
  assert.equal(svcTheme.brain?.slug, 'dom-bennet');
  const prodTheme = classifyBrainForTheme({ title: 'Low product adoption', summary: 'Self-serve onboarding and Voice of Customer feedback loops.' }, brains);
  assert.equal(prodTheme.brain?.slug, 'root');
});

test('multi-brain: updateWorkspaceBrain renames brains and deleteWorkspaceBrain deletes secondary brains only', async () => {
  const db = makeMemoryDb();
  const def = await ensureDefaultBrain(db, 'ws-1');
  const service = await createWorkspaceBrain(db, 'ws-1', {
    name: 'Dom/Bennet',
    slug: 'dom-bennet',
    kind: 'service',
    createdBy: 'u-1',
  });

  // Rename default brain
  const renamedDefault = await updateWorkspaceBrain(db, 'ws-1', def.slug, { name: 'Root Product' });
  assert.equal(renamedDefault.name, 'Root Product');
  assert.equal(renamedDefault.is_default, true);

  // Rename secondary brain
  const renamedSecondary = await updateWorkspaceBrain(db, 'ws-1', 'dom-bennet', { name: 'Advisory', kind: 'brand' });
  assert.equal(renamedSecondary.name, 'Advisory');
  assert.equal(renamedSecondary.kind, 'brand');

  // Blank name rejected
  await assert.rejects(
    () => updateWorkspaceBrain(db, 'ws-1', 'dom-bennet', { name: '   ' }),
    (err) => err.code === 'brain_name_required' && err.status === 400,
  );

  // Refuses to delete default brain
  await assert.rejects(
    () => deleteWorkspaceBrain(db, 'ws-1', def.slug),
    (err) => err.code === 'cannot_delete_default_brain' && err.status === 400,
  );

  // Deletes secondary brain
  const deleted = await deleteWorkspaceBrain(db, 'ws-1', service.slug);
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.slug, 'dom-bennet');

  const remaining = await listWorkspaceBrains(db, 'ws-1');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].name, 'Root Product');
});
