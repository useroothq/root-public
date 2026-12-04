// The context library's files (GET-875, GET-1036, GET-1038, GET-1044): one ICP file, one About us
// file, owner-or-admin rules, versions and the learned block. Moved from test/features when RevBoxes
// went (GET-1763); the RevBox tag tests went with them.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/contextLibraryFiles.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  listContextLibrary, createContextFile, updateContextFile, deleteContextFile,
  workspaceIcpContext, workspaceAboutContext, scorecardSeedText,
  listContextVersions, restoreContextVersion, recordContextVersion,
} from '../dist/context/library.mjs';

const WS = 'ws-1';
// A small PostgREST-like fake. `missing` tables answer 42P01 like an unmigrated database.
function database(seed = {}, { missing = [] } = {}) {
  const tables = {
    workspace_members: [{ workspace_id: WS, user_id: 'owner', role: 'owner' }, { workspace_id: WS, user_id: 'member', role: 'member' }, { workspace_id: WS, user_id: 'admin', role: 'admin' }],
    workspace_context_files: [], documents: [],
    ...seed,
  };
  let seq = 0;
  class Query {
    constructor(table) { this.table = table; this.filters = []; }
    select() { return this; } order() { return this; } limit() { return this; } neq(k, v) { this.filters.push(r => r[k] !== v); return this; }
    eq(k, v) { this.filters.push(r => r[k] === v); return this; }
    in(k, vs) { this.filters.push(r => vs.includes(r[k])); return this; }
    insert(v) { this.op = 'insert'; this.value = v; return this; }
    update(v) { this.op = 'update'; this.value = v; return this; }
    delete() { this.op = 'delete'; return this; }
    run(single) {
      if (missing.includes(this.table)) return { data: null, error: { code: '42P01', message: `relation "public.${this.table}" does not exist` } };
      const all = (tables[this.table] ??= []);
      let values = all.filter(r => this.filters.every(f => f(r)));
      const once = ['icp', 'about'].includes(this.value?.kind) ? this.value.kind : null;   // one ICP, one About us file
      if (this.op === 'insert' && this.table === 'workspace_context_files' && once && all.some(r => r.kind === once && r.workspace_id === this.value.workspace_id)) return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "workspace_context_files_one_${once}"` } };
      if (this.op === 'insert') { const row = structuredClone({ id: `${this.table}-${++seq}`, created_at: `t${String(seq).padStart(3, '0')}`, updated_at: `t${String(seq).padStart(3, '0')}`, ...this.value }); all.push(row); values = [row]; }
      if (this.op === 'update') {
        if (this.table === 'workspace_context_files' && once && all.some(r => r.kind === once && r.workspace_id === WS && !values.includes(r))) return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "workspace_context_files_one_${once}"` } };
        for (const r of values) Object.assign(r, structuredClone(this.value));
      }
      if (this.op === 'delete') tables[this.table] = all.filter(r => !values.includes(r));
      return { data: structuredClone(single ? values[0] ?? null : values), error: null };
    }
    maybeSingle() { return Promise.resolve(this.run(true)); } single() { return this.maybeSingle(); }
    then(res, rej) { return Promise.resolve(this.run(false)).then(res, rej); }
  }
  return { tables, from: t => new Query(t) };
}

test('one ICP file per workspace, chosen by an owner or admin, always shared with the workspace', async () => {
  const sb = database();
  const a = await createContextFile(sb, WS, 'owner', { title: 'ICP', body: 'B2B SaaS, 100-1000 staff.' });
  const b = await createContextFile(sb, WS, 'admin', { title: 'Other ICP', body: 'Agencies.' });
  await assert.rejects(updateContextFile(sb, WS, 'member', a.id, { kind: 'icp' }), e => e.status === 404 || e.status === 403);
  const marked = await updateContextFile(sb, WS, 'owner', a.id, { kind: 'icp' });
  assert.equal(marked.kind, 'icp'); assert.equal(marked.visibility, 'workspace');
  await assert.rejects(updateContextFile(sb, WS, 'admin', b.id, { kind: 'icp' }), e => e.status === 409);
  await assert.rejects(updateContextFile(sb, WS, 'owner', a.id, { visibility: 'boxes' }), e => e.status === 400);
  await assert.rejects(createContextFile(sb, WS, 'member', { title: 'Mine', body: 'x', kind: 'icp' }), e => e.status === 403);
  // Everyone in the workspace now sees it.
  assert.ok((await listContextLibrary(sb, WS, 'member')).files.some(f => f.id === a.id && f.kind === 'icp'));
  // Unmark, then the other one can be marked.
  await updateContextFile(sb, WS, 'owner', a.id, { kind: 'reference' });
  assert.equal((await updateContextFile(sb, WS, 'admin', b.id, { kind: 'icp' })).kind, 'icp');
  // A non-admin can still switch their own file between reference and instructions.
  const own = await createContextFile(sb, WS, 'member', { title: 'Tone', body: 'x' });
  assert.equal((await updateContextFile(sb, WS, 'member', own.id, { kind: 'instructions' })).kind, 'instructions');
});

test('the ICP file is what the scorecard is built from', async () => {
  const sb = database({ documents: [{ id: 'doc-icp', workspace_id: WS, title: 'ICP doc', body_md: 'Logistics firms, 200+ staff.', status: 'live' }] });
  assert.equal(await workspaceIcpContext(sb, WS), null);
  const notes = [{ category: 'ICP', content: 'Old ICP prose.' }, { category: 'general', content: 'Older ICP note.', metadata: { category_raw: 'ICP' } }, { category: 'Market', content: 'EU only.' }];
  assert.equal(scorecardSeedText(notes, null), '[ICP] Old ICP prose.\n[general] Older ICP note.\n[Market] EU only.');
  const f = await createContextFile(sb, WS, 'owner', { title: 'ICP', body: 'B2B SaaS, RevOps owner, HubSpot.', kind: 'icp' });
  const icp = await workspaceIcpContext(sb, WS);
  assert.equal(icp.id, f.id); assert.equal(icp.text, 'B2B SaaS, RevOps owner, HubSpot.');
  assert.equal(scorecardSeedText(notes, icp), '[ICP] B2B SaaS, RevOps owner, HubSpot.\n[Market] EU only.');
  // Editing the ICP file changes what the next build reads.
  await updateContextFile(sb, WS, 'owner', f.id, { body: 'Fintech only.' });
  assert.equal((await workspaceIcpContext(sb, WS)).text, 'Fintech only.');
  // A linked document as the ICP: its current text.
  await updateContextFile(sb, WS, 'owner', f.id, { kind: 'reference' });
  await createContextFile(sb, WS, 'owner', { title: 'ICP doc', document_id: 'doc-icp', kind: 'icp' });
  assert.equal((await workspaceIcpContext(sb, WS)).text, 'Logistics firms, 200+ staff.');
  // Before the migration: no ICP file, scoring reads the notes as before.
  assert.equal(await workspaceIcpContext(database({}, { missing: ['workspace_context_files'] }), WS), null);
});

test('only an owner or admin changes or deletes the ICP file, even its creator', async () => {
  const sb = database();
  const f = await createContextFile(sb, WS, 'member', { title: 'ICP', body: 'v1', visibility: 'workspace' });
  await updateContextFile(sb, WS, 'admin', f.id, { kind: 'icp' });
  await assert.rejects(updateContextFile(sb, WS, 'member', f.id, { body: 'v2' }), e => e.status === 403);
  await assert.rejects(updateContextFile(sb, WS, 'member', f.id, { title: 'x' }), e => e.status === 403);
  await assert.rejects(deleteContextFile(sb, WS, 'member', f.id), e => e.status === 403);
  assert.equal((await listContextLibrary(sb, WS, 'member')).files.find(x => x.id === f.id).can_edit, false);
  assert.equal((await updateContextFile(sb, WS, 'admin', f.id, { body: 'v2' })).body, 'v2');
});

test('creating a second ICP file is refused before anything is written', async () => {
  const sb = database();
  await createContextFile(sb, WS, 'owner', { title: 'ICP', body: 'a', kind: 'icp' });
  const files = sb.tables.workspace_context_files.length;
  await assert.rejects(createContextFile(sb, WS, 'owner', { title: 'ICP 2', body: 'b', kind: 'icp' }), e => e.status === 409);
  assert.equal(sb.tables.workspace_context_files.length, files, 'no orphan file');
});

test('unmarking the ICP file restores the visibility it had before', async () => {
  const sb = database();
  const f = await createContextFile(sb, WS, 'owner', { title: 'ICP', body: 'a' });
  assert.equal(f.visibility, 'boxes');
  assert.equal((await updateContextFile(sb, WS, 'owner', f.id, { kind: 'icp' })).visibility, 'workspace');
  const off = await updateContextFile(sb, WS, 'owner', f.id, { kind: 'reference' });
  assert.equal(off.visibility, 'boxes');
  assert.ok(!(await listContextLibrary(sb, WS, 'member')).files.some(x => x.id === f.id));
  // A file that was already workspace-wide stays so.
  const w = await createContextFile(sb, WS, 'owner', { title: 'W', body: 'a', visibility: 'workspace' });
  await updateContextFile(sb, WS, 'owner', w.id, { kind: 'icp' });
  assert.equal((await updateContextFile(sb, WS, 'owner', w.id, { kind: 'instructions' })).visibility, 'workspace');
});

test('one About us file per workspace, chosen by an owner or admin, shared, and read as text', async () => {
  const sb = database();
  const a = await createContextFile(sb, WS, 'owner', { title: 'About Lanternly', body: 'The account record for agents: MCP, API, a phone app.' });
  const b = await createContextFile(sb, WS, 'admin', { title: 'Other about', body: 'x' });
  await assert.rejects(createContextFile(sb, WS, 'member', { title: 'Mine', body: 'x', kind: 'about' }), e => e.status === 403);
  const marked = await updateContextFile(sb, WS, 'owner', a.id, { kind: 'about' });
  assert.equal(marked.kind, 'about'); assert.equal(marked.visibility, 'workspace');
  await assert.rejects(updateContextFile(sb, WS, 'admin', b.id, { kind: 'about' }), e => e.status === 409 && /About us/.test(e.message));
  await assert.rejects(updateContextFile(sb, WS, 'owner', a.id, { visibility: 'boxes' }), e => e.status === 400);
  assert.deepEqual((await workspaceAboutContext(sb, WS))?.text, 'The account record for agents: MCP, API, a phone app.');
  assert.equal(await workspaceIcpContext(sb, WS), null, 'the About file is not the ICP');
  // The ICP file can be another one at the same time.
  assert.equal((await updateContextFile(sb, WS, 'admin', b.id, { kind: 'icp' })).kind, 'icp');
  // Unmarking puts back the visibility it had.
  assert.equal((await updateContextFile(sb, WS, 'owner', a.id, { kind: 'reference' })).visibility, 'boxes');
  assert.equal(await workspaceAboutContext(sb, WS), null);
});

test('only an owner or admin changes or deletes the About us file, even its creator', async () => {
  const sb = database();
  const f = await createContextFile(sb, WS, 'member', { title: 'About', body: 'x', visibility: 'workspace' });
  await updateContextFile(sb, WS, 'owner', f.id, { kind: 'about' });
  await assert.rejects(updateContextFile(sb, WS, 'member', f.id, { body: 'y' }), e => e.status === 403);
  await assert.rejects(deleteContextFile(sb, WS, 'member', f.id), e => e.status === 403);
});

test('a file keeps a version for each change, newest first, with who wrote it and why', async () => {
  const sb = database({ users: [{ id: 'owner', name: 'Olive Owner' }] });
  const f = await createContextFile(sb, WS, 'owner', { title: 'Win/loss', body: 'v1', visibility: 'workspace' });
  await updateContextFile(sb, WS, 'owner', f.id, { body: 'v2', changelog: '+2 losses to Brightlist, price' });
  await updateContextFile(sb, WS, 'owner', f.id, { kind: 'about' });
  await recordContextVersion(sb, WS, { ...f, body: 'v3' }, { kind: 'root', changelog: '+1 win, came for the API' });
  const vs = await listContextVersions(sb, WS, 'member', f.id);
  assert.equal(vs.length, 4);
  const byNote = Object.fromEntries(vs.map(v => [v.changelog, v]));
  assert.equal(byNote.Created.body, 'v1');
  assert.equal(byNote['+2 losses to Brightlist, price'].body, 'v2');
  assert.equal(byNote['+2 losses to Brightlist, price'].author, 'Olive Owner');
  assert.equal(byNote['Marked as About us'].kind, 'about');
  assert.equal(byNote['+1 win, came for the API'].author, 'Root');
});

test('a version records based_on when given, and is still kept when the column is not there yet', async () => {
  const sb = database();
  await recordContextVersion(sb, WS, { id: 'f1', title: 'Win/loss', kind: 'reference', body: 'v1' }, { kind: 'root', changelog: '+1 point under Why we lose', basedOn: { deals: ['d1'] } });
  assert.deepEqual(sb.tables.workspace_context_file_versions[0].based_on, { deals: ['d1'] });
  await recordContextVersion(sb, WS, { id: 'f1', title: 'Win/loss', kind: 'reference', body: 'v2' }, { kind: 'person' });
  assert.equal('based_on' in sb.tables.workspace_context_file_versions[1], false, 'only sent when there is one');
  const old = database();
  const from = old.from;
  old.from = (t) => { const q = from(t); const insert = q.insert.bind(q); q.insert = (v) => ('based_on' in v ? Object.assign(q, { run: () => ({ data: null, error: { code: 'PGRST204', message: "Could not find the 'based_on' column of 'workspace_context_file_versions' in the schema cache" } }) }) : insert(v)); return q; };
  await recordContextVersion(old, WS, { id: 'f1', title: 'Win/loss', kind: 'reference', body: 'v1' }, { kind: 'root', changelog: 'x', basedOn: { claims: ['c1'] } });
  assert.equal(old.tables.workspace_context_file_versions.length, 1);
  assert.equal(old.tables.workspace_context_file_versions[0].body, 'v1');
});

test('restoring a version is a new version, so the text it replaces is kept', async () => {
  const sb = database();
  const f = await createContextFile(sb, WS, 'owner', { title: 'Battlecard', body: 'old', visibility: 'workspace' });
  await updateContextFile(sb, WS, 'owner', f.id, { body: 'new' });
  const first = (await listContextVersions(sb, WS, 'owner', f.id)).find(v => v.changelog === 'Created');
  const back = await restoreContextVersion(sb, WS, 'owner', f.id, first.id);
  assert.equal(back.body, 'old');
  const vs = await listContextVersions(sb, WS, 'owner', f.id);
  assert.equal(vs.length, 3);
  assert.ok(vs.some(v => v.body === 'new'), 'the replaced text is still a version');
  assert.ok(vs.some(v => /^Restored the version of /.test(v.changelog ?? '')));
});

test('a deleted file keeps its last text as a version; a change note over 200 characters is refused', async () => {
  const sb = database();
  const f = await createContextFile(sb, WS, 'owner', { title: 'Old notes', body: 'keep me' });
  await assert.rejects(updateContextFile(sb, WS, 'owner', f.id, { body: 'x', changelog: 'y'.repeat(201) }), e => e.status === 400);
  await deleteContextFile(sb, WS, 'owner', f.id);
  const kept = sb.tables.workspace_context_file_versions.filter(v => v.file_id === f.id);
  assert.ok(kept.some(v => v.changelog === 'Deleted' && v.body === 'keep me'));
});

test('the learned block is kept out of the ICP text, and replaced in place', async () => {
  const { withoutLearnedBlock, withLearnedBlock, learnedBlockOf } = await import('../dist/context/library.mjs');
  const block = '<!-- root:icp start -->\n## What predicts a win\n- Uses a CRM  +12\n<!-- root:icp end -->';
  const file = withLearnedBlock('# ICP\n\nFintech only.\n', block);
  assert.equal(file, `# ICP\n\nFintech only.\n\n${block}\n`);
  assert.equal(withoutLearnedBlock(file), '# ICP\n\nFintech only.');
  assert.equal(learnedBlockOf(file), block);
  const again = withLearnedBlock(file.replace('Fintech only.', 'Fintech only.\n\nMore after.') + '\nTail.\n', block.replace('+12', '+15'));
  assert.equal(again.match(/root:icp start/g).length, 1);
  assert.match(again, /\+15/);
  assert.match(again, /Tail\./);
});
