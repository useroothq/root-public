// The context library in the open-source build (2026-10-29): no RevBoxes are registered, so no file
// is ever tagged and a 'boxes' file is its creator's alone. Its own process, so the Cloud layer's
// registration (test/cloud/contextLibrary.test.mjs) never reaches it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  listContextLibrary, createContextFile, updateContextFile, deleteContextFile, loadContextFile, listContextVersions, restoreContextVersion,
  withUpdate, withUpdatesKept, UPDATES_HEADING,
} from '../dist/context/library.mjs';

const WS = 'ws-1';
function database() {
  const tables = {
    workspace_members: [{ workspace_id: WS, user_id: 'owner', role: 'owner' }, { workspace_id: WS, user_id: 'member', role: 'member' }],
    workspace_context_files: [], workspace_context_file_versions: [], users: [{ id: 'owner', name: 'Dana Whitfield' }], documents: [],
  };
  let seq = 0;
  class Query {
    constructor(table) { this.table = table; this.filters = []; }
    select() { return this; } order() { return this; } limit() { return this; }
    eq(k, v) { this.filters.push(r => r[k] === v); return this; }
    in(k, vs) { this.filters.push(r => vs.includes(r[k])); return this; }
    insert(v) { this.op = 'insert'; this.value = v; return this; }
    update(v) { this.op = 'update'; this.value = v; return this; }
    delete() { this.op = 'delete'; return this; }
    run(single) {
      if (this.table === 'revbox_context_links' || this.table === 'revboxes') throw new Error(`the open-source build read ${this.table}`);
      const all = (tables[this.table] ??= []);
      let values = all.filter(r => this.filters.every(f => f(r)));
      if (this.op === 'insert') { const row = { id: `${this.table}-${++seq}`, created_at: `t${String(seq).padStart(3, '0')}`, updated_at: `t${String(seq).padStart(3, '0')}`, ...this.value }; all.push(row); values = [row]; }
      if (this.op === 'update') for (const r of values) Object.assign(r, this.value);
      if (this.op === 'delete') tables[this.table] = all.filter(r => !values.includes(r));
      return { data: structuredClone(single ? values[0] ?? null : values), error: null };
    }
    maybeSingle() { return Promise.resolve(this.run(true)); } single() { return this.maybeSingle(); }
    then(res, rej) { return Promise.resolve(this.run(false)).then(res, rej); }
  }
  return { tables, from: t => new Query(t) };
}

test('open source: a private file is its creator\'s, a shared one everyone\'s; no box is ever read', async () => {
  const sb = database();
  const mine = await createContextFile(sb, WS, 'owner', { title: 'Pricing notes', body: 'Seats are never metered.' });
  const shared = await createContextFile(sb, WS, 'owner', { title: 'Voice', body: 'Short sentences.', visibility: 'workspace' });
  assert.deepEqual(mine.boxes, []); assert.equal(mine.hidden_boxes, 0); assert.equal(mine.can_edit, true);
  assert.deepEqual((await listContextLibrary(sb, WS, 'owner')).files.map(f => f.title).sort(), ['Pricing notes', 'Voice']);
  const member = await listContextLibrary(sb, WS, 'member');
  assert.deepEqual(member.files.map(f => f.id), [shared.id]);
  assert.deepEqual(member.boxes, []);
  await assert.rejects(loadContextFile(sb, WS, 'member', mine.id), e => e.status === 404);
});

test('open source: there is no RevBox to tag a file to', async () => {
  const sb = database();
  await assert.rejects(createContextFile(sb, WS, 'owner', { title: 'Plan', body: 'x', revbox_ids: ['box-1'] }), e => e.status === 404 && /RevBox not found/.test(e.message));
  assert.equal(sb.tables.workspace_context_files.length, 0);
  const file = await createContextFile(sb, WS, 'owner', { title: 'Plan', body: 'x' });
  await assert.rejects(updateContextFile(sb, WS, 'owner', file.id, { revbox_ids: ['box-1'] }), e => e.status === 404);
  assert.deepEqual((await updateContextFile(sb, WS, 'owner', file.id, { revbox_ids: [] })).boxes, []);
});

test('open source: versions, restore and delete work without RevBoxes', async () => {
  const sb = database();
  const file = await createContextFile(sb, WS, 'owner', { title: 'ICP draft', body: 'v1', visibility: 'workspace' });
  await updateContextFile(sb, WS, 'owner', file.id, { body: 'v2' });
  const versions = await listContextVersions(sb, WS, 'owner', file.id);
  assert.equal(versions.length, 2);
  const first = versions.find(v => v.body === 'v1');
  assert.equal((await restoreContextVersion(sb, WS, 'owner', file.id, first.id)).body, 'v1');
  await deleteContextFile(sb, WS, 'owner', file.id);
  assert.equal(sb.tables.workspace_context_files.length, 0);
  assert.equal(sb.tables.workspace_context_file_versions.at(-1).changelog, 'Deleted');
});

test('open source: the About us file is one, shared, an admin\'s to choose', async () => {
  const sb = database();
  await assert.rejects(createContextFile(sb, WS, 'member', { title: 'About us', body: 'We sell Lumen.', kind: 'about' }), e => e.status === 403);
  const about = await createContextFile(sb, WS, 'owner', { title: 'About us', body: 'We sell Lumen.', kind: 'about' });
  assert.equal(about.kind, 'about'); assert.equal(about.visibility, 'workspace');
});

test('a workflow adds a dated entry under one heading and leaves the text alone (GET-1132)', () => {
  const once = withUpdate('# Objections\n\nPrice.\n', { date: '2026-11-02', source: 'New objections', text: 'Timing.' });
  assert.ok(once.startsWith('# Objections\n\nPrice.'));
  assert.match(once, /## New from Workflows\n\n### 2026-11-02 · New objections\n\nTiming\./);
  const twice = withUpdate(once, { date: '2026-11-03', source: 'New objections', text: 'Budget.' });
  assert.equal(twice.split(UPDATES_HEADING).length, 2, 'one heading');
  assert.ok(twice.indexOf('Timing.') < twice.indexOf('Budget.'));
});

test('a push keeps what workflows added, unless it already carries it (GET-1132)', () => {
  const current = withUpdate('# Old', { date: '2026-11-02', source: 'R', text: 'Keep me.' });
  assert.match(withUpdatesKept('# New', current), /^# New\n\n## New from Workflows[\s\S]*Keep me\./);
  assert.equal(withUpdatesKept('# New', '# Old'), '# New');
  const carried = `# New\n\n${UPDATES_HEADING}\n\nMine.`;
  assert.equal(withUpdatesKept(carried, current), carried);
});

test('a document written under the old New from RevPlays heading keeps it (GET-1203)', () => {
  const old = '# Objections\n\n## New from RevPlays\n\n### 2026-11-01 · R\n\nTiming.\n';
  const next = withUpdate(old, { date: '2026-11-08', source: 'R', text: 'Budget.' });
  assert.ok(!next.includes(UPDATES_HEADING), 'no second heading');
  assert.ok(next.indexOf('Timing.') < next.indexOf('Budget.'));
  assert.match(withUpdatesKept('# New', old), /^# New\n\n## New from RevPlays[\s\S]*Timing\./);
});
