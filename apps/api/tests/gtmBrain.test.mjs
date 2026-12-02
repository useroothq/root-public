// The GTM Brain's routes (GET-1400): /api/brain for the app (members read, a member's edit is a
// suggestion, an admin writes, members accept and dismiss) and /v2/gtm-brain for agents (evidence
// required on a proposal, role rules per action).
//
// Run: cd apps/api && node --test tests/gtmBrain.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { memDb } from './memDb.mjs';
import { brainRouter } from '../src/routes/api/brain.mjs';
import { brainRights, seatRole, kickSetupRun } from '../src/lib/gtmBrain.mjs';

const WS = '00000000-0000-4000-8000-0000000000aa';
const seed = () => ({ workspace_members: [
  { workspace_id: WS, user_id: 'u-admin', role: 'owner' },
  { workspace_id: WS, user_id: 'u-member', role: 'member' },
  { workspace_id: WS, user_id: 'u-viewer', role: 'viewer' },
] });

async function withApp(db, fn) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.internalUserId = req.headers['x-user'] ?? null; next(); });
  app.use('/api/brain', brainRouter({ db: () => db, auth: (_q, _s, next) => next() }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/brain`;
  const call = async (user, method, path, body) => {
    const sep = path.includes('?') ? '&' : '?';
    const r = await fetch(`${base}${path}${sep}workspaceId=${WS}`, { method, headers: { 'content-type': 'application/json', 'x-user': user }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };
  try { return await fn(call); } finally { await new Promise((r) => server.close(r)); }
}

test('rights by seat: owner and founder are admins', () => {
  assert.equal(seatRole('founder'), 'admin');
  assert.deepEqual(brainRights('member'), { read: true, propose: true, decide: true, write: false });
  assert.deepEqual(brainRights('viewer'), { read: true, propose: false, decide: false, write: false });
  assert.equal(brainRights('owner').write, true);
});

test('the page: folders with counts; an admin writes a file, a member suggests a diff, a viewer only reads', async () => {
  const db = memDb({ ...seed(), workspaces: [{ id: WS, name: 'Root' }], users: [{ id: 'u-member', name: 'Mira Holt' }] });
  await withApp(db, async (call) => {
    const out = await call('u-member', 'GET', '/');
    assert.equal(out.status, 200);
    assert.deepEqual(out.body.folders.map((f) => f.key), ['icp', 'personas', 'products', 'pillars', 'competitors', 'objections', 'signals']);
    assert.ok(Array.isArray(out.body.files) && Array.isArray(out.body.links), 'the top files and the links between files come with it');
    assert.equal(out.body.root, 'brain/BRAIN.md');
    assert.equal(out.body.personal, 'brain/people/mira-holt.md', 'each member gets their own instructions');
    assert.equal(out.body.rights.write, false);
    assert.equal((await call('stranger', 'GET', '/')).status, 403);

    const text = '# RevOps leader\n\nOwns the CRM. Raises [price](../objections/price.md).\n';
    const added = await call('u-admin', 'PUT', '/file', { path: 'brain/personas/revops-leader.md', text });
    assert.equal(added.status, 200);
    assert.equal(added.body.file.version, 1);
    assert.deepEqual(added.body.file.links.map((l) => [l.path, l.exists]), [['brain/objections/price.md', false]]);
    await call('u-admin', 'PUT', '/file', { path: 'brain/objections/price.md', text: '# Price per seat\n' });
    const price = await call('u-viewer', 'GET', '/file?path=brain/objections/price.md');
    assert.deepEqual(price.body.file.backlinks.map((b) => b.path), ['brain/personas/revops-leader.md']);

    const suggested = await call('u-member', 'PUT', '/file', { path: 'brain/personas/revops-leader.md', text: text.replace('Owns the CRM.', 'Owns the CRM and the forecast.') });
    assert.equal(suggested.status, 202, 'a member edit is a suggestion');
    assert.equal(suggested.body.proposal.kind, 'update');
    assert.deepEqual(suggested.body.proposal.diff.filter((d) => d.op !== '=' && d.op !== '…').map((d) => d.op + d.text),
      ['-Owns the CRM. Raises [price](../objections/price.md).', '+Owns the CRM and the forecast. Raises [price](../objections/price.md).']);
    const file = await call('u-member', 'GET', '/file?path=brain/personas/revops-leader.md');
    assert.match(file.body.file.content, /Owns the CRM\. /, 'the file is unchanged until someone accepts');
    assert.equal(file.body.file.proposals.length, 1);

    assert.equal((await call('u-viewer', 'PUT', '/file', { path: 'brain/personas/revops-leader.md', text: 'x' })).status, 403);
    assert.equal((await call('u-viewer', 'POST', `/proposals/${suggested.body.proposal.id}/accept`)).status, 403);
    assert.equal((await call('u-member', 'DELETE', '/file?path=brain/personas/revops-leader.md')).status, 403);
    assert.equal((await call('u-member', 'POST', '/file/move', { from: 'brain/objections/price.md', to: 'brain/objections/pricing.md' })).status, 403);

    const ok = await call('u-member', 'POST', `/proposals/${suggested.body.proposal.id}/accept`);
    assert.equal(ok.status, 200);
    const after = await call('u-member', 'GET', '/file?path=brain/personas/revops-leader.md');
    assert.equal(after.body.file.version, 2);
    assert.match(after.body.file.content, /and the forecast/);
    assert.equal((await call('u-member', 'POST', `/proposals/${suggested.body.proposal.id}/dismiss`)).status, 409);

    const moved = await call('u-admin', 'POST', '/file/move', { from: 'brain/objections/price.md', to: 'brain/objections/per-seat-pricing.md' });
    assert.equal(moved.body.links_fixed, 1);
    assert.match((await call('u-viewer', 'GET', '/file?path=brain/personas/revops-leader.md')).body.file.content, /per-seat-pricing\.md/);

    const found = await call('u-viewer', 'GET', '/search?q=forecast');
    assert.equal(found.body.results.length, 1);
    assert.equal((await call('u-member', 'GET', '/files?folder=nope')).status, 404);
    const recent = await call('u-viewer', 'GET', '/recent');
    assert.ok(recent.body.recent.some((r) => /^Accepted/.test(r.note ?? '')));
    const log = await call('u-viewer', 'GET', '/changelog?limit=50');
    assert.equal(log.status, 200);
    assert.ok(log.body.changes.length > 0 && log.body.changes.every((c) => c.path.startsWith('brain/') && c.path !== 'brain/BRAIN.md' && typeof c.added === 'number'), 'brain files only, with their lines (GET-1423)');

    // Your own instructions: yours to write, nobody else's to read.
    assert.equal((await call('u-member', 'PUT', '/file', { path: 'brain/people/mira-holt.md', text: '# Mine\n\nCall me Mira.\n' })).status, 200);
    assert.equal((await call('u-admin', 'GET', '/file?path=brain/people/mira-holt.md')).status, 404);
    assert.equal((await call('u-admin', 'PUT', '/file', { path: 'brain/people/mira-holt.md', text: 'x' })).status, 404);
  });
});

// PR 2: the research setup from the app.
test('setup: a member starts the server run once; the steps show; a viewer cannot start it', async () => {
  const db = memDb({ ...seed(), workspaces: [{ id: WS, name: 'Harborline', website: 'https://www.harborline.example/', workflow_ai_source: 'credits' }] });
  await withApp(db, async (call) => {
    const before = await call('u-viewer', 'GET', '/setup');
    assert.equal(before.status, 200);
    assert.equal(before.body.run, null);
    assert.equal(before.body.steps.length, 7);
    assert.equal(before.body.website, 'harborline.example');
    assert.equal(before.body.ai_source, 'credits');
    assert.equal((await call('u-viewer', 'POST', '/setup', {})).status, 403);
    const started = await call('u-member', 'POST', '/setup', {});
    assert.equal(started.status, 202);
    assert.equal(started.body.run.mode, 'server');
    assert.equal(started.body.run.status, 'queued');
    const again = await call('u-admin', 'POST', '/setup', {});
    assert.equal(again.body.run.id, started.body.run.id, 'one open run');
    const skipped = await call('u-member', 'POST', '/setup/steps/keywords', { status: 'skipped' });
    assert.equal(skipped.body.steps.find((x) => x.id === 'keywords').status, 'skipped');
    assert.equal((await call('u-member', 'POST', '/setup/steps/keywords', { status: 'nope' })).status, 400);
  });
});

test('setup with what the company already wrote down: the links go on the run, and the state shows them and the repo (GET-1518)', async () => {
  const db = memDb({ ...seed(), workspaces: [{ id: WS, name: 'Harborline', website: 'harborline.example' }],
    workspace_context_repos: [{ workspace_id: WS, github_repo: 'harborline/gtm', github_branch: 'main' }] });
  await withApp(db, async (call) => {
    assert.deepEqual((await call('u-member', 'GET', '/setup')).body.sources, { repo: 'harborline/gtm', links: [] });
    const started = await call('u-admin', 'POST', '/setup', { links: ['https://harborline.notion.site/ICP', 'http://localhost/x', 'docs.google.com/document/d/Ab1/edit'] });
    assert.equal(started.status, 202);
    assert.deepEqual(started.body.sources, { repo: 'harborline/gtm', links: ['https://harborline.notion.site/ICP', 'https://docs.google.com/document/d/Ab1/edit'] });
  });
});

// PR 3: check for updates now, from the app.
test('learn: a member runs the learning loops now; a viewer cannot', async () => {
  const WSC = WS;
  const fact = (id, entity, name, quote) => ({ id, workspace_id: WSC, entity_id: entity, property: `note.${id}`, invalid_at: null, computed_at: new Date().toISOString(), valid_from: new Date().toISOString(),
    value: { category: 'competitor', label: name, content: `Named ${name}`, metadata: { entity: name, quote, speaker: 'Dana Whitlow', engine: 'v2', frame_type: 'sale', conversation_class: 'business', visibility: 'shared', source_ref: `source://granola/${id}` } } });
  const db = memDb({ ...seed(), workspaces: [{ id: WS, name: 'Root' }],
    companies: [{ id: 'co-h', workspace_id: WS, name: 'Harborline' }, { id: 'co-f', workspace_id: WS, name: 'Fernpoint' }],
    contacts: [{ id: 'p-h', workspace_id: WS, company_id: 'co-h' }, { id: 'p-f', workspace_id: WS, company_id: 'co-f' }],
    claims: [fact('c1', 'p-h', 'Tallyline', 'We use Tallyline today.'), fact('c2', 'p-f', 'Tallyline', 'Tallyline was on our list.')] });
  await withApp(db, async (call) => {
    assert.equal((await call('u-viewer', 'POST', '/learn', {})).status, 403);
    const r = await call('u-member', 'POST', '/learn', {});
    assert.equal(r.status, 200);
    // Competitors from calls are written, not suggested (GET-1477): a version by Root, no open suggestion.
    assert.equal(r.body.by.competitors, 1);
    assert.equal(r.body.logged, 1);
    assert.equal(r.body.proposed, 0, 'nothing left open to accept');
    const written = db.tables.brain_proposals.find((p) => p.title === 'Tallyline');
    assert.deepEqual([written?.status, written?.origin, written?.path], ['accepted', 'memory', 'brain/competitors/tallyline.md']);
    const file = await call('u-member', 'GET', '/file?path=brain/competitors/tallyline.md');
    assert.equal(file.status, 200);
    assert.match(file.body.file.body ?? file.body.file.text ?? '', /# Tallyline/);
  });
});

// GET-1425: a file that is only a suggestion opens on it; accepting it works (no file id into the old
// item_id); open setup suggestions are accepted on the first read of the brain.
test('a suggestion-only file opens pending and accepts; setup suggestions are accepted on the overview read', async () => {
  const { gtmBrain } = await import('@useroothq/core');
  const db = memDb({ ...seed(), workspaces: [{ id: WS, name: 'Root' }], users: [{ id: 'u-member', name: 'Mira Holt' }] });
  await gtmBrain.migrateBrain(db, WS);
  const src = { sources: [{ url: 'https://harborline.example', title: 'Site' }] };
  const loop = (await gtmBrain.propose(db, WS, { section: 'competitors', title: 'Tallyline', evidence: src }, { userId: 'u-member', kind: 'agent' }, { origin: 'memory' })).proposal;
  await gtmBrain.propose(db, WS, { path: 'brain/VALUE-PROP.md', title: 'Value prop', body: 'Fewer empty miles.', evidence: src }, { userId: 'u-member', kind: 'agent' }, { origin: 'setup' });
  await withApp(db, async (call) => {
    const pending = await call('u-member', 'GET', '/file?path=brain/competitors/tallyline.md');
    assert.equal(pending.status, 200, 'not a 404: the page shows the suggestion');
    assert.deepEqual([pending.body.file.pending, pending.body.file.id, pending.body.file.proposals.length], [true, null, 1]);
    assert.equal((await call('u-member', 'GET', '/file?path=brain/competitors/nobody.md')).status, 404);

    const out = await call('u-member', 'GET', '/');
    assert.deepEqual(out.body.proposals.map((p) => p.origin), ['memory'], 'the setup suggestion was accepted on the read');
    assert.equal(out.body.files.find((f) => f.path === 'brain/VALUE-PROP.md').pending, undefined);
    assert.equal(out.body.folders.find((f) => f.key === 'competitors').files[0].pending, true);

    const ok = await call('u-member', 'POST', `/proposals/${loop.id}/accept`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.proposal.item_id, null);
    const file = await call('u-member', 'GET', '/file?path=brain/competitors/tallyline.md');
    assert.equal(file.body.file.pending, undefined);
    assert.ok(file.body.file.id);
  });
});

test('a new research run is kicked on the worker at once; without a worker URL or secret nothing is sent (GET-1508)', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, secret: init.headers['x-worker-secret'], body: JSON.parse(init.body) }); return { ok: true }; };
  assert.equal(await kickSetupRun('run1', { env: { ROOT_WORKER_URL: 'http://worker:3001/', WORKER_SECRET: 's' }, fetchImpl }), true);
  assert.deepEqual(sent, [{ url: 'http://worker:3001/internal/brain-setup/kick', secret: 's', body: { runId: 'run1' } }]);
  assert.equal(await kickSetupRun('run1', { env: { WORKER_SECRET: 's' }, fetchImpl }), false);
  assert.equal(await kickSetupRun('run1', { env: { ROOT_WORKER_URL: 'http://worker:3001' }, fetchImpl }), false);
  assert.equal(await kickSetupRun(null, { env: { ROOT_WORKER_URL: 'http://worker:3001', WORKER_SECRET: 's' }, fetchImpl }), false);
  assert.equal(sent.length, 1);
  // A worker that is down never fails the request: the 15 second pass picks the run up.
  assert.equal(await kickSetupRun('run1', { env: { ROOT_WORKER_URL: 'http://worker:3001', WORKER_SECRET: 's' }, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }), false);
});

// GET-1494: the daily pass handed its lead learner nowhere, so thumbs on Play leads never reached it.
test('the daily learning pass runs the lead learner it is given', async () => {
  const { gtmBrain } = await import('@useroothq/core');
  const db = memDb({ ...seed(), workspaces: [{ id: WS, name: 'Root' }] });
  const seen = [];
  const r = await gtmBrain.learnFromMemory(db, WS, { deals: false, icpModel: null, leadLearner: async (_db, ws, opts) => { seen.push([ws, typeof opts.since]); return { proposed: 0 }; } });
  assert.deepEqual(seen, [[WS, 'number']]);
  assert.deepEqual(r.leads, { proposed: 0 });
});
