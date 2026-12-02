// The research reads what the company already has written down (GET-1518): its repo's markdown and the
// links pasted at "Create your Brain", first, next to the website. A doc that covers a step is the draft.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainOwnSources.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanLinks, linkReadUrl, readLinks, repoDocUrl, repoDocs, ownCovers, ownNote, ownSourcesFor, loadOwnDocs, MAX_LINKS,
  startRun, latestRun, advanceRun, stepPrompt, runSources } from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const long = (s) => `${s} `.repeat(40);

test('pasted links: http(s) only, bare domains get https, duplicates once, never a private address, at most five', () => {
  const r = cleanLinks([' https://www.notion.so/harborline/ICP-abc ', 'docs.google.com/document/d/AbC123/edit', 'https://www.notion.so/harborline/ICP-abc',
    'ftp://x.example/a', 'http://localhost:3000/x', 'http://127.0.0.1/a', 'https://10.0.0.4/a', 'https://192.168.1.2', 'https://169.254.169.254/latest', 'https://[::1]/a', 'https://intranet.local/a', 'not a url at all', '']);
  assert.deepEqual(r.links, ['https://www.notion.so/harborline/ICP-abc', 'https://docs.google.com/document/d/AbC123/edit']);
  assert.equal(r.rejected.length, 9);
  assert.equal(cleanLinks(Array.from({ length: 9 }, (_, i) => `https://fernpoint.example/p${i}`)).links.length, MAX_LINKS);
  assert.deepEqual(cleanLinks(null).links, []);
});

test('a Google doc, deck or sheet is read through its text export; anything else as it is', () => {
  assert.equal(linkReadUrl('https://docs.google.com/document/d/AbC_1-2/edit?usp=sharing'), 'https://docs.google.com/document/d/AbC_1-2/export?format=txt');
  assert.equal(linkReadUrl('https://docs.google.com/presentation/d/Dk9/edit#slide=id.p'), 'https://docs.google.com/presentation/d/Dk9/export?format=txt');
  assert.equal(linkReadUrl('https://docs.google.com/spreadsheets/d/Sh1/edit#gid=0'), 'https://docs.google.com/spreadsheets/d/Sh1/export?format=csv');
  assert.equal(linkReadUrl('https://harborline.notion.site/ICP-123'), 'https://harborline.notion.site/ICP-123');
});

test('links are read as text, cited by the link pasted, with Exa as the fallback for a page that needs a browser', async () => {
  const got = [];
  const get = async (u) => { got.push(u); return u.includes('export?format=txt') ? long('Our ICP is regional carriers.') : u.includes('notion') ? '<html><title>ICP</title><div id="app"></div></html>' : ''; };
  const contents = async (u) => (u.includes('notion') ? { title: 'Harborline ICP', text: long('Fleet managers at regional carriers.') } : null);
  const docs = await readLinks(['https://docs.google.com/document/d/AbC/edit', 'https://harborline.notion.site/ICP-1', 'https://dead.example/x'], { get, contents });
  assert.deepEqual(docs.map(d => d.url), ['https://docs.google.com/document/d/AbC/edit', 'https://harborline.notion.site/ICP-1']);
  assert.equal(docs[1].title, 'Harborline ICP');
  assert.match(docs[0].text, /regional carriers/);
  assert.ok(docs.every(d => d.kind === 'link'));
  assert.ok(got.includes('https://docs.google.com/document/d/AbC/export?format=txt'));
});

test('repo files are cited by their GitHub address, a file name as its title', () => {
  assert.equal(repoDocUrl({ github_repo: 'harborline/gtm', github_branch: 'main' }, 'gtm/ideal customer.md'), 'https://github.com/harborline/gtm/blob/main/gtm/ideal%20customer.md');
  const docs = repoDocs([{ repo_path: 'gtm/icp.md', title: 'ICP', body: '# ICP\nRegional carriers.' }, { repo_path: null, title: 'x', body: 'y' }, { repo_path: 'gtm/empty.md', title: 'E', body: '  ' }],
    { github_repo: 'harborline/gtm', github_branch: 'main' });
  assert.deepEqual(docs, [{ url: 'https://github.com/harborline/gtm/blob/main/gtm/icp.md', title: 'icp.md', text: '# ICP\nRegional carriers.', kind: 'repo', path: 'gtm/icp.md' }]);
});

test('which docs already cover a step: ICP, personas, voice, competitors, positioning', () => {
  const docs = [
    { url: 'u1', title: 'icp.md', text: '# Ideal customer profile' },
    { url: 'u2', title: 'personas.md', text: '# Buyer personas' },
    { url: 'u3', title: 'Brand voice and tone', text: 'We write plainly.' },
    { url: 'u4', title: 'notes.md', text: '# Battlecards\nTallyline is cheaper.' },
    { url: 'u5', title: 'messaging.md', text: '# Messaging' },
  ];
  const c = ownCovers(docs);
  assert.equal(c.icp?.url, 'u1');
  assert.equal(c.personas?.url, 'u2');
  assert.equal(c.voice?.url, 'u3');
  assert.equal(c.competitors?.url, 'u4');
  assert.equal(c.positioning?.url, 'u5');
  assert.equal(ownNote('icp', docs), 'Starting from your icp.md');
  assert.equal(ownNote('voice', docs), 'Starting from your Brand voice and tone');
  assert.equal(ownNote('keywords', docs), null);
  assert.equal(ownNote('icp', []), null);
});

test('a step reads the docs that cover it first, and never more than its budget', () => {
  const docs = [
    { url: 'a', title: 'notes.md', text: 'x'.repeat(9000) },
    { url: 'b', title: 'icp.md', text: '# ICP\n' + 'y'.repeat(9000) },
    { url: 'c', title: 'voice.md', text: 'z'.repeat(100) },
  ];
  const icp = ownSourcesFor('icp', docs, { budget: 10000, perDoc: 6000 });
  assert.equal(icp[0].url, 'b', 'the ICP doc first');
  assert.ok(icp.reduce((n, d) => n + d.text.length, 0) <= 10000);
  assert.ok(icp.every(d => d.text.length <= 6000));
  assert.deepEqual(ownSourcesFor('icp', []), []);
});

test("the prompt puts the company's own docs first and asks to draft from them, citing them", () => {
  const req = stepPrompt('icp', { company: 'Harborline', website: 'harborline.example', site: [{ url: 'https://harborline.example', text: 'Fleet routing.' }],
    own: [{ url: 'https://github.com/harborline/gtm/blob/main/gtm/icp.md', title: 'icp.md', text: 'Regional carriers with 20 to 200 trucks.' }] });
  const user = req.messages[0].content;
  assert.ok(user.indexOf('icp.md') < user.indexOf('SOURCE https://harborline.example'), 'their docs before the website');
  assert.match(user, /THEIR OWN DOCS/);
  assert.match(req.system, /draft from it/i);
  assert.match(req.system, /From <its title>/);
  assert.doesNotMatch(stepPrompt('icp', { site: [{ url: 'https://h.example', text: 'x' }] }).system, /draft from it/i, 'no docs: the prompt is as before');
});

test("a run keeps the links it was started with, and the worker's read of the company's docs includes them and the repo", async () => {
  const db = memDb({
    workspace_context_repos: [{ workspace_id: WS, github_repo: 'harborline/gtm', github_branch: 'main' }],
    workspace_context_files: [
      { id: 'f1', workspace_id: WS, repo_path: 'gtm/icp.md', title: 'ICP', body: long('Regional carriers.'), visibility: 'workspace' },
      { id: 'f2', workspace_id: WS, repo_path: null, path: 'brain/MARKET.md', title: 'Market', body: 'brain file', visibility: 'workspace' },
      { id: 'f3', workspace_id: WS, repo_path: 'gtm/private.md', title: 'Private', body: 'mine', visibility: 'private' },
    ],
  });
  const run = await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits', sources: { links: ['https://fernpoint.example/deck', 'http://localhost/x'] } });
  assert.deepEqual(await runSources(db, run.id), { links: ['https://fernpoint.example/deck'] }, 'only the links that pass');
  const docs = await loadOwnDocs(db, WS, run.id, { get: async () => long('Our pitch deck.'), contents: null });
  assert.deepEqual(docs.map(d => d.url), ['https://github.com/harborline/gtm/blob/main/gtm/icp.md', 'https://fernpoint.example/deck']);
});

test('a run whose company has docs: the steps say they start from them, cite them, and a dead website no longer stops it', async () => {
  const db = memDb();
  await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const own = [{ url: 'https://github.com/harborline/gtm/blob/main/gtm/icp.md', title: 'icp.md', text: '# ICP\nRegional carriers.', kind: 'repo' }];
  const prompts = {};
  const deps = {
    readSite: async () => [], search: null, emails: async () => [], ownDocs: async () => own, judge: async () => null,
    credits: async (req) => {
      prompts[req.feature] = req.messages[0].content;
      if (req.feature === 'brain-setup:icp') return JSON.stringify({ items: [{ section: 'personas', title: 'Fleet manager', sources: [own[0].url], reason: 'From icp.md' }] });
      return '{"items":[]}';
    },
  };
  const ctx = { website: 'harborline.example', company: 'Harborline' };
  const seen = [];
  for (let i = 0; i < 10; i++) {
    const cur = await latestRun(db, WS);
    const r = await advanceRun(db, cur, ctx, deps);
    if (!r) break;
    seen.push(`${r.step}:${r.status}`);
  }
  assert.equal(seen[0], 'company:done', 'the website could not be read, but their docs could');
  assert.ok(seen.includes('icp:done'));
  assert.match(prompts['brain-setup:icp'], /THEIR OWN DOCS/);
  const persona = (db.tables.workspace_context_files ?? []).find(f => f.path === 'brain/personas/fleet-manager.md');
  assert.ok(persona, 'the persona drafted from their doc is written');
});

test('the note a step shows while it reads their docs', async () => {
  const db = memDb();
  await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits' });
  const own = [{ url: 'https://github.com/h/gtm/blob/main/icp.md', title: 'icp.md', text: '# ICP\nx', kind: 'repo' }];
  const notes = [];
  const origMark = db.from.bind(db);
  db.from = (t) => {
    const q = origMark(t);
    if (t !== 'brain_setup_runs') return q;
    const up = q.update;
    q.update = (row) => { for (const s of row.steps ?? []) if (s.status === 'running' && s.note) notes.push(`${s.id}:${s.note}`); return up(row); };
    return q;
  };
  const deps = { readSite: async () => [{ url: 'https://h.example', text: 'x'.repeat(300) }], search: null, emails: async () => [], ownDocs: async () => own,
    credits: async () => '{"items":[]}' };
  let cur = await latestRun(db, WS);
  await advanceRun(db, cur, { website: 'h.example', company: 'H' }, deps);
  cur = await latestRun(db, WS);
  await advanceRun(db, cur, { website: 'h.example', company: 'H' }, deps);
  assert.ok(notes.includes('company:Reading your docs: 1 file'), notes.join(' | '));
  assert.ok(notes.includes('icp:Starting from your icp.md'), notes.join(' | '));
});

// GET-1543: a repo handed over at onboarding is a read-only source. The folders asked for are read,
// subfolders too; the token is used once and never kept; the run keeps only what was read.
import { cleanRepoPaths, pickRepoFiles, repoSourceDocs, MAX_REPO_FILES } from '../dist/brain/index.mjs';

test('repo folders: trimmed, no leading or trailing slash, never ".." or absolute, at most five; none means the whole repo', () => {
  assert.deepEqual(cleanRepoPaths(' /docs/gtm/ , Playbooks,docs/gtm, ../secrets, /, '), ['docs/gtm', 'Playbooks']);
  assert.deepEqual(cleanRepoPaths(['a', 'b', 'c', 'd', 'e', 'f']), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(cleanRepoPaths(''), []);
  assert.deepEqual(cleanRepoPaths(null), []);
});

test('which repo files are read: markdown under the folders, subfolders too, never build or vendor folders, the GTM-looking ones first', () => {
  const tree = [
    { type: 'blob', path: 'README.md', sha: '1' },
    { type: 'blob', path: 'docs/gtm/notes/pricing.md', sha: '2' },
    { type: 'blob', path: 'docs/gtm/icp.md', sha: '3' },
    { type: 'blob', path: 'docs/gtm/logo.png', sha: '4' },
    { type: 'blob', path: 'docs/engineering/setup.md', sha: '5' },
    { type: 'blob', path: 'node_modules/x/README.md', sha: '6' },
    { type: 'tree', path: 'docs/gtm', sha: '7' },
    { type: 'blob', path: 'Playbooks/personas.mdx', sha: '8' },
  ];
  assert.deepEqual(pickRepoFiles(tree, ['docs/gtm', 'Playbooks']).map(f => f.path), ['Playbooks/personas.mdx', 'docs/gtm/icp.md', 'docs/gtm/notes/pricing.md'], 'GTM-named first, then the shallowest');
  assert.deepEqual(pickRepoFiles(tree, []).map(f => f.path), ['Playbooks/personas.mdx', 'docs/gtm/icp.md', 'README.md', 'docs/engineering/setup.md', 'docs/gtm/notes/pricing.md'], 'no folders: the whole repo');
  assert.deepEqual(pickRepoFiles(tree, ['docs/gt']).map(f => f.path), [], 'a folder is matched whole, not as a prefix of a name');
  const many = Array.from({ length: 90 }, (_, i) => ({ type: 'blob', path: `notes/n${i}.md`, sha: String(i) }));
  assert.equal(pickRepoFiles(many, []).length, MAX_REPO_FILES);
});

test('what a run read from its repo becomes docs cited by their GitHub address; nothing else from the run is trusted', () => {
  const docs = repoSourceDocs({ name: 'harborline/gtm', branch: 'main', paths: ['docs'], docs: [
    { path: 'docs/icp.md', text: '# ICP\nRegional carriers.' }, { path: 'docs/empty.md', text: '  ' }, { path: '../x.md', text: 'no' }, { text: 'no path' },
  ] });
  assert.deepEqual(docs, [{ url: 'https://github.com/harborline/gtm/blob/main/docs/icp.md', title: 'icp.md', text: '# ICP\nRegional carriers.', kind: 'repo', path: 'docs/icp.md' }]);
  assert.deepEqual(repoSourceDocs(null), []);
  assert.deepEqual(repoSourceDocs({ docs: [{ path: 'a.md', text: 'x' }] }), [], 'no repo name, no docs');
});

test('a run with its own repo reads that, not the sync connection, and the token is never on the run', async () => {
  const db = memDb();
  await db.from('workspace_context_repos').insert({ workspace_id: WS, github_repo: 'harborline/home', github_branch: 'main' });
  await db.from('workspace_context_files').insert({ workspace_id: WS, repo_path: 'Playbooks/old.md', title: 'old', body: 'Old playbook.', visibility: 'workspace' });
  const run = await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits', sources: {
    repo: { name: 'harborline/gtm', branch: 'main', paths: ['docs'], token: 'github_pat_secret', docs: [{ path: 'docs/icp.md', text: '# ICP\nRegional carriers.' }] },
  } });
  const kept = await runSources(db, run.id);
  assert.equal(kept.repo.name, 'harborline/gtm');
  assert.equal(JSON.stringify(kept).includes('github_pat_secret'), false, 'the token never lands on the run');
  const docs = await loadOwnDocs(db, WS, run.id, { get: async () => '' });
  assert.deepEqual(docs.map(d => d.url), ['https://github.com/harborline/gtm/blob/main/docs/icp.md']);
});

test('a huge file in the tree is never fetched', () => {
  const tree = [{ type: 'blob', path: 'docs/icp.md', sha: '1', size: 4000 }, { type: 'blob', path: 'docs/dump.md', sha: '2', size: 5_000_000 }];
  assert.deepEqual(pickRepoFiles(tree, ['docs']).map(f => f.path), ['docs/icp.md']);
});

test('a second start on an open run keeps what the first one handed over: links then a repo keeps both', async () => {
  const db = memDb();
  await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits', sources: { links: ['https://fernpoint.example/deck'] } });
  await startRun(db, WS, { userId: 'u1', mode: 'server', aiSource: 'credits', sources: { repo: { name: 'harborline/gtm', branch: 'main', paths: [], docs: [{ path: 'icp.md', text: '# ICP' }] } } });
  const run = await latestRun(db, WS);
  const kept = await runSources(db, run.id);
  assert.deepEqual(kept.links, ['https://fernpoint.example/deck']);
  assert.equal(kept.repo?.name, 'harborline/gtm');
});
