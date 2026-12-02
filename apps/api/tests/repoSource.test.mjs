// A repo handed over at onboarding (GET-1543) is read once, read-only: the folders asked for, subfolders
// too, markdown only. Nothing is written to GitHub, and what comes back carries no token.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { readRepoSource } = await import('../src/lib/repoSource.mjs');

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
function github(files, { status = 200 } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', auth: init.headers?.Authorization ?? init.headers?.authorization ?? null });
    const u = new URL(String(url));
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (status !== 200) return { ok: false, status, json: async () => ({}) };
    if (/^\/repos\/[^/]+\/[^/]+$/.test(u.pathname)) return ok({ default_branch: 'main', full_name: 'harborline/gtm' });
    if (u.pathname.endsWith('/branches/main')) return ok({ commit: { commit: { tree: { sha: 'root' } } } });
    if (u.pathname.includes('/git/trees/')) return ok({ tree: Object.keys(files).map((p, i) => ({ type: 'blob', path: p, sha: `s${i}` })) });
    const m = /\/git\/blobs\/s(\d+)$/.exec(u.pathname);
    if (m) return ok({ content: b64(Object.values(files)[Number(m[1])]) });
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return calls;
}

test('reads the markdown under the folders asked for, never writes, and returns no token', async () => {
  const calls = github({ 'docs/gtm/icp.md': '# ICP\nRegional carriers.', 'docs/gtm/deep/voice.md': '# Voice\nPlain.', 'docs/eng/setup.md': '# Setup', 'logo.png': 'x' });
  const r = await readRepoSource('github_pat_secret', { repo: 'https://github.com/harborline/gtm', paths: 'docs/gtm' });
  assert.equal(r.name, 'harborline/gtm');
  assert.equal(r.branch, 'main');
  assert.deepEqual(r.paths, ['docs/gtm']);
  assert.deepEqual(r.docs.map(d => d.path).sort(), ['docs/gtm/deep/voice.md', 'docs/gtm/icp.md']);
  assert.equal(r.docs.find(d => d.path === 'docs/gtm/icp.md').text, '# ICP\nRegional carriers.');
  assert.ok(calls.every(c => c.method === 'GET'), 'read-only: only GETs');
  assert.equal(JSON.stringify(r).includes('github_pat_secret'), false);
});

test('a bad repo name, an unknown repo or a rejected token says so plainly', async () => {
  github({});
  await assert.rejects(readRepoSource('t', { repo: 'not a repo' }), /owner\/name/);
  github({}, { status: 404 });
  await assert.rejects(readRepoSource('t', { repo: 'harborline/gtm' }), /not found/i);
  github({}, { status: 401 });
  await assert.rejects(readRepoSource('t', { repo: 'harborline/gtm' }), /Contents: read/);
  await assert.rejects(readRepoSource('', { repo: 'harborline/gtm' }), /token/i);
});

test('an empty folder or a repo without markdown reads as nothing found, not an error', async () => {
  github({ 'src/index.ts': 'x' });
  const r = await readRepoSource('t', { repo: 'harborline/gtm', paths: [] });
  assert.deepEqual(r.docs, []);
});

test('a repo name never walks out of /repos: "." and ".." are refused', async () => {
  const { repoName } = await import('../src/lib/repoSource.mjs');
  assert.equal(repoName('../..'), null);
  assert.equal(repoName('harborline/..'), null);
  assert.equal(repoName('./gtm'), null);
  assert.equal(repoName('harborline/gtm.v2'), 'harborline/gtm.v2');
});
