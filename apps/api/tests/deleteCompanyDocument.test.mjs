// Deleting a pushed document (GET-1181): an operator's agent can take out what it put in. The last
// text stays as a version, and a workflow that kept it current stops.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL ??= 'http://localhost'; process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test';
const { deleteCompanyDocument } = await import('../src/routes/v2/companyDocuments.mjs');

function db(seed = {}) {
  const tables = { agent_routines: [], workspace_context_files: [], workspace_context_file_versions: [], workspace_change_log: [], ...structuredClone(seed) };
  class Q {
    constructor(t) { this.t = t; this.f = []; }
    select() { return this; } order() { return this; } limit() { return this; }
    eq(k, v) { this.f.push(r => r[k] === v); return this; }
    in(k, vs) { this.f.push(r => vs.includes(r[k])); return this; }
    is(k, v) { this.f.push(r => (r[k] ?? null) === v); return this; }
    insert(v) { this.op = 'insert'; this.v = v; return this; }
    update(v) { this.op = 'update'; this.v = v; return this; }
    delete() { this.op = 'delete'; return this; }
    run(one) {
      const all = (tables[this.t] ??= []);
      let rows = all.filter(r => this.f.every(f => f(r)));
      if (this.op === 'insert') { const r = { id: `${this.t}-${all.length + 1}`, ...[].concat(this.v)[0] }; all.push(r); rows = [r]; }
      if (this.op === 'update') rows.forEach(r => Object.assign(r, this.v));
      if (this.op === 'delete') tables[this.t] = all.filter(r => !rows.includes(r));
      return { data: structuredClone(one ? rows[0] ?? null : rows), error: null };
    }
    maybeSingle() { return Promise.resolve(this.run(true)); } single() { return this.maybeSingle(); }
    then(a, b) { return Promise.resolve(this.run(false)).then(a, b); }
  }
  return { tables, from: t => new Q(t) };
}

const WS = 'ws1';
const doc = { id: 'f1', workspace_id: WS, title: 'Objection playbook', folder: 'Playbooks', body: '# Objection playbook\n', visibility: 'workspace', created_by: 'op', kind: 'reference', updated_at: '2026-11-06T00:00:00Z' };
const seed = () => db({
  workspace_members: [{ workspace_id: WS, user_id: 'op', role: 'admin' }, { workspace_id: WS, user_id: 'rep', role: 'member' }],
  workspace_context_files: [doc],
  agent_routines: [{ id: 'rp1', workspace_id: WS, enabled: true, steps: [{ type: 'agent', config: {} }, { type: 'document', config: { document_id: 'f1', mode: 'keep_current', how: 'h' } }] }],
});

test('an admin deletes a document: it is gone, its last text is a version, the workflow keeping it is off', async () => {
  const sb = seed();
  const out = await deleteCompanyDocument(sb, { ws: WS, userId: 'op', admin: true, id: 'f1' });
  assert.deepEqual(out, { deleted: true, id: 'f1', title: 'Objection playbook', rev_play_switched_off: 'rp1' });
  assert.equal(sb.tables.workspace_context_files.length, 0);
  assert.equal(sb.tables.workspace_context_file_versions[0].changelog, 'Deleted');
  assert.equal(sb.tables.workspace_context_file_versions[0].body, '# Objection playbook\n');
  assert.equal(sb.tables.agent_routines[0].enabled, false);
});

test('a document this person cannot see is a 404, and nothing changes', async () => {
  const sb = seed();
  await assert.rejects(deleteCompanyDocument(sb, { ws: WS, userId: 'op', admin: true, id: 'nope' }), e => e.status === 404);
  assert.equal(sb.tables.workspace_context_files.length, 1);
  assert.equal(sb.tables.agent_routines[0].enabled, true);
});

test('a document with no workflow deletes without one', async () => {
  const sb = seed();
  sb.tables.agent_routines = [];
  const out = await deleteCompanyDocument(sb, { ws: WS, userId: 'op', admin: true, id: 'f1' });
  assert.equal(out.rev_play_switched_off, undefined);
  assert.equal(sb.tables.workspace_context_files.length, 0);
});

test('a member deletes their own private page, and nothing shared (GET-1252)', async () => {
  const sb = seed();
  sb.tables.workspace_context_files.push({ id: 'mine', workspace_id: WS, title: 'My voice', folder: 'Notes', body: 'x', visibility: 'boxes', created_by: 'rep', kind: 'reference', updated_at: '1' });
  await assert.rejects(deleteCompanyDocument(sb, { ws: WS, userId: 'rep', admin: false, id: 'f1' }), e => e.status === 403);
  assert.equal(sb.tables.workspace_context_files.length, 2, 'the shared page stays');
  const out = await deleteCompanyDocument(sb, { ws: WS, userId: 'rep', admin: false, id: 'mine' });
  assert.equal(out.deleted, true);
  assert.deepEqual(sb.tables.workspace_context_files.map(f => f.id), ['f1']);
});
