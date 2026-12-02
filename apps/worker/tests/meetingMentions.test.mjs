// An internal call's mentions into memory (GET-1152): grounded, resolved with one judge call, written
// personal to the call's owner, never as a new record. Teammates are never scope, candidates or
// mentions; someone else's personal records (and their companies' names) never reach the judge; the
// per-call rewrite always replaces, and a confirmed link carries forward. Invented names; a fake
// judge, no model.
//
// Run: node --test apps/worker/tests/meetingMentions.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { forgetPrivateIds, confirmMention, rejectMention, MemoryConfirmError } from '@useroothq/core';
import { fakeDb } from './fakeDb.mjs';
import { writeMeetingMentions, ownNamesFor } from '../src/memory/meetingMentions.mjs';

const WS = '00000000-0000-4000-8000-000000000001';
const OWNER = '00000000-0000-4000-8000-0000000000aa';
const MATE = '00000000-0000-4000-8000-0000000000bb';

beforeEach(() => forgetPrivateIds());

const seed = () => ({
  workspaces: [{ id: WS, name: 'Lumen', open_account_visibility: null }],
  entities: [
    { id: 'self', workspace_id: WS, type: 'workspace' },
    { id: 'c-harbor', workspace_id: WS, type: 'company' }, { id: 'c-fern', workspace_id: WS, type: 'company' },
    { id: 'c-hidden', workspace_id: WS, type: 'company' },
    { id: 'p-thea', workspace_id: WS, type: 'person' }, { id: 'p-avery', workspace_id: WS, type: 'person' },
    { id: 'p-marlo', workspace_id: WS, type: 'person' }, { id: 'p-wren', workspace_id: WS, type: 'person' },
  ],
  entity_aliases: [{ workspace_id: WS, entity_id: 'self', spoken: 'Lumin Labs', normalized: 'lumin labs', sound_key: 'lmn lps', scope_entity_id: null, source: 'confirmed' }],
  companies: [
    { id: 'c-harbor', workspace_id: WS, name: 'Harborline', location: 'Leeds, UK', industry: 'Freight', domain: 'harborline.example' },
    { id: 'c-fern', workspace_id: WS, name: 'Fernpoint', location: 'London, UK', industry: 'Logistics', domain: 'fernpoint.example' },
    { id: 'c-hidden', workspace_id: WS, name: 'Glassmere Secretco', location: 'Oslo', industry: 'Shipping', domain: 'glassmere.example' },
  ],
  contacts: [
    { id: 'p-thea', workspace_id: WS, first_name: 'Thea', last_name: 'Rask', job_title: 'CRO', company: 'Harborline', company_id: 'c-harbor' },
    { id: 'p-avery', workspace_id: WS, first_name: 'Avery', last_name: 'Castellan', job_title: 'Founder', company: 'Lumen', company_id: null },
    // A teammate's personal contact, and an unowned person at a teammate's personal company.
    { id: 'p-marlo', workspace_id: WS, first_name: 'Marlo', last_name: 'Vance', job_title: 'CFO', company: 'Glassmere Secretco', company_id: 'c-hidden' },
    { id: 'p-wren', workspace_id: WS, first_name: 'Wren', last_name: 'Halloway', job_title: 'Buyer', company: 'Glassmere Secretco', company_id: 'c-hidden' },
  ],
  claims: [{ workspace_id: WS, entity_id: 'p-avery', property: 'is_internal', value: true, invalid_at: null }],
  memory_mentions: [],
});

/** replace_memory_mentions, as the migrations compute it (2026_11_03_memory_functions.sql, _memory_reject.sql). */
function replaceMentions({ p_workspace, p_source_kind, p_source_id, p_rows }, tables) {
  const all = (tables.memory_mentions ??= []);
  const mine = (r) => r.workspace_id === p_workspace && r.source_kind === p_source_kind && r.source_id === p_source_id;
  const key = (r) => `${r.spoken_name.toLowerCase()}|${r.mention_kind}`;
  const confirmed = new Map(all.filter(r => mine(r) && r.method === 'confirmed' && r.resolved_entity_id).map(r => [key(r), r.resolved_entity_id]));
  const rejected = new Map();
  for (const r of all.filter(mine)) for (const id of r.rejected_entity_ids ?? []) rejected.set(key(r), [...new Set([...(rejected.get(key(r)) ?? []), id])]);
  tables.memory_mentions = all.filter(r => !mine(r));
  for (const r of p_rows ?? []) {
    const keep = !['joke', 'hypothetical', 'agenda'].includes(r.standing) ? confirmed.get(key(r)) : null;
    const no = rejected.get(key(r)) ?? [];
    const turnedDown = !!r.resolved_entity_id && no.includes(r.resolved_entity_id);
    tables.memory_mentions.push({ id: `mm-${tables.memory_mentions.length + 1}`, ...r, workspace_id: p_workspace, source_kind: p_source_kind, source_id: p_source_id,
      rejected_entity_ids: no,
      ...(keep ? { resolved_entity_id: keep, tier: 'linked', method: 'confirmed', confidence: 1 }
        : turnedDown ? { resolved_entity_id: null, tier: 'unresolved', method: 'rejected', confidence: null } : {}) });
  }
  return (p_rows ?? []).length;
}
/** private_entity_ids: the teammate's personal person and company are hidden from the owner. */
const privateIds = ({ p_viewer }) => (p_viewer === MATE ? [] : [{ entity_id: 'p-marlo', kind: 'person' }, { entity_id: 'c-hidden', kind: 'account' }]);
const db = () => fakeDb(seed(), { rpc: { replace_memory_mentions: replaceMentions, private_entity_ids: privateIds } });

const transcript = [
  'Avery: Harborline wants the pilot extended through December.',
  'Theo: Tia, their CRO, wants the renewal draft before the board meets.',
  'Avery: Fernpoint runs the same setup, ask them for a reference.',
  'Theo: And Lumin Labs needs a new landing page, separate topic.',
  'Avery: Marlo Vance and Wren from the buying side both called.',
].join('\n');

const m = (name, kind, quote, extra = {}) => ({ name, kind, quote, why: 'x', share: 'main', speaker: 'Avery', standing: 'first_hand', ...extra });
const summary = { mentions: [
  m('Harborline', 'company', 'Harborline wants the pilot extended through December'),
  m('Tia', 'person', 'Tia, their CRO, wants the renewal draft', { speaker: 'Theo' }),
  m('Fernpoint', 'company', 'Fernpoint runs the same setup, ask them for a reference', { share: 'aside' }),
  m('Lumin Labs', 'company', 'Lumin Labs needs a new landing page', { share: 'aside', standing: 'plan' }),
] };

const dataLines = (prompt) => {
  const lines = prompt.split('\n');
  return lines.slice(lines.indexOf('<<<DATA') + 1, lines.indexOf('DATA>>>')).map(l => JSON.parse(l));
};
/** Picks by the candidate's name, with the given evidence, read off the DATA block like a model would. */
function judgeBy(names) {
  const calls = [];
  const fn = async (prompt) => {
    calls.push(prompt);
    const answers = [];
    for (const it of dataLines(prompt).filter(x => x.mention)) {
      const want = names[it.said_as];
      const c = want && it.candidates.find(c => c.record.split(' · ')[1].replace(/ \(aka .*$/, '') === want[0]);
      if (c) answers.push({ mention: it.mention, pick: c.key, evidence: want[1], confidence: 0.92 });
    }
    return JSON.stringify({ answers });
  };
  fn.calls = calls;
  return fn;
}
const JUDGE = { Harborline: ['Harborline', 'Harborline wants'], Tia: ['Thea Rask', 'Tia, their CRO'], Fernpoint: ['Fernpoint', 'Fernpoint runs'] };

test('a co-founder call names two accounts and a person: each lands on its record, personal to the owner', async () => {
  const d = db();
  const judge = judgeBy(JUDGE);
  const r = await writeMeetingMentions({
    supabase: d, workspaceId: WS, summary, transcript, title: 'Co-founder sync', occurredAt: '2026-11-02T10:00:00Z',
    sourceRef: 'source://wispr/n1', documentId: 'doc-1', ownerUserId: OWNER, teamEntityIds: ['p-avery'], teamNames: ['Avery Castellan', 'Theo Bramwell'], judge,
  });
  assert.equal(judge.calls.length, 1, 'one judge call for the whole call');
  assert.deepEqual(r.ownNameDropped, ['Lumin Labs']);
  assert.equal(r.written, 3);
  const rows = d.tables.memory_mentions;
  const on = (name) => rows.find(x => x.spoken_name === name);
  assert.deepEqual([on('Harborline').resolved_entity_id, on('Harborline').share, on('Harborline').tier], ['c-harbor', 'main', 'linked']);
  assert.deepEqual([on('Fernpoint').resolved_entity_id, on('Fernpoint').share, on('Fernpoint').line_start], ['c-fern', 'aside', 3]);
  // Harborline is plainly what the call is about, so its CRO is in scope and the misheard name links.
  assert.deepEqual([on('Tia').resolved_entity_id, on('Tia').tier], ['p-thea', 'linked']);
  for (const row of rows) {
    assert.deepEqual([row.visibility, row.owner_user_id, row.source_kind, row.channel, row.document_id, row.said_at],
      ['personal', OWNER, 'meeting', 'call', 'doc-1', '2026-11-02T10:00:00Z']);
  }
  // No record was made for anything.
  assert.equal(d.writes.filter(w => ['contacts', 'companies', 'entities'].includes(w.table)).length, 0);
});

test('teammates are never scope, never a candidate and never a mention', async () => {
  const d = db();
  const judge = judgeBy({ 'Avery Castellan': ['Avery Castellan', 'Avery: Harborline'] });
  const r = await writeMeetingMentions({ supabase: d, workspaceId: WS, transcript, sourceRef: 'source://wispr/n2', ownerUserId: OWNER,
    // Even passed as a participant, a record marked internal stays out.
    participantIds: ['p-avery'], teamNames: ['Theo Bramwell'], judge,
    summary: { mentions: [m('Theo', 'person', 'And Lumin Labs needs a new landing page'), m('Avery Castellan', 'person', null)] } });
  assert.deepEqual(r.ownNameDropped, ['Theo']);
  // "Avery Castellan" is not a team name here, but the record is internal: no candidate, no judge call.
  assert.equal(judge.calls.length, 0);
  assert.deepEqual(d.tables.memory_mentions.map(x => [x.spoken_name, x.tier, x.resolved_entity_id]), [['Avery Castellan', 'unresolved', null]]);
});

test('someone else\'s personal records never reach the judge, nor their company\'s name', async () => {
  const d = db();
  const judge = judgeBy({});
  await writeMeetingMentions({ supabase: d, workspaceId: WS, transcript, sourceRef: 'source://wispr/n3', ownerUserId: OWNER, judge,
    summary: { mentions: [m('Marlo Vance', 'person', 'Marlo Vance and Wren from the buying side'), m('Wren', 'person', 'Marlo Vance and Wren from the buying side')] } });
  assert.equal(judge.calls.length, 1);
  const prompt = judge.calls[0];
  assert.doesNotMatch(prompt, /"record":"person · Marlo Vance/, 'the hidden person is never a candidate');
  assert.match(prompt, /Wren Halloway/, 'the unowned person is');
  assert.doesNotMatch(prompt, /Glassmere|Secretco/, 'their hidden company is blanked');
  // The teammate who owns them still sees them.
  forgetPrivateIds();
  const j2 = judgeBy({});
  await writeMeetingMentions({ supabase: db(), workspaceId: WS, transcript, sourceRef: 'source://wispr/n3', ownerUserId: MATE, judge: j2,
    summary: { mentions: [m('Marlo Vance', 'person', 'Marlo Vance and Wren from the buying side')] } });
  assert.match(j2.calls[0], /Marlo Vance · CFO · Glassmere Secretco/);
});

test('a re-read replaces the call\'s mentions; a re-read with none clears them', async () => {
  const d = db();
  const args = { supabase: d, workspaceId: WS, summary, transcript, sourceRef: 'source://wispr/n1', ownerUserId: OWNER, teamEntityIds: ['p-avery'], judge: judgeBy(JUDGE) };
  await writeMeetingMentions(args);
  await writeMeetingMentions(args);
  assert.equal(d.tables.memory_mentions.length, 3);
  const r = await writeMeetingMentions({ ...args, summary: { mentions: [] } });
  assert.equal(r.written, 0);
  assert.equal(d.tables.memory_mentions.length, 0, 'stale rows are deleted');
  assert.ok(d.writes.filter(w => w.rpc === 'replace_memory_mentions').every(w => w.args.p_source_id === 'source://wispr/n1'));
});

test('a confirmed link carries forward when the call is read again', async () => {
  const d = db();
  const args = { supabase: d, workspaceId: WS, transcript, sourceRef: 'source://wispr/n4', ownerUserId: OWNER, judge: async () => '{"answers":[]}',
    summary: { mentions: [m('Tia', 'person', 'Tia, their CRO, wants the renewal draft')] } };
  await writeMeetingMentions(args);
  const [row] = d.tables.memory_mentions;
  assert.equal(row.tier, 'unresolved');
  await confirmMention(d, WS, { mentionId: row.id, entityId: 'p-thea', kind: 'person', userId: OWNER, scopeEntityId: 'c-harbor' });
  assert.deepEqual([d.tables.memory_mentions[0].tier, d.tables.memory_mentions[0].method], ['linked', 'confirmed']);
  await writeMeetingMentions(args);
  assert.deepEqual(d.tables.memory_mentions.map(x => [x.resolved_entity_id, x.tier, x.method]), [['p-thea', 'linked', 'confirmed']]);
  assert.ok(d.tables.entity_aliases.some(a => a.entity_id === 'p-thea' && a.spoken === 'Tia' && a.scope_entity_id === 'c-harbor'));
});

test('Not them: the call read again does not link the same record, and no alias is learned', async () => {
  const d = db();
  const judge = judgeBy(JUDGE);
  const args = { supabase: d, workspaceId: WS, summary, transcript, sourceRef: 'source://wispr/n5', ownerUserId: OWNER, teamEntityIds: ['p-avery'], judge };
  await writeMeetingMentions(args);
  const tia = () => d.tables.memory_mentions.find(x => x.spoken_name === 'Tia');
  assert.deepEqual([tia().resolved_entity_id, tia().tier], ['p-thea', 'linked']);
  const aliasesBefore = (d.tables.entity_aliases ?? []).length;
  await assert.rejects(rejectMention(d, WS, { mentionId: tia().id, userId: MATE }), (e) => e instanceof MemoryConfirmError && e.code === 'not_your_mention');
  await rejectMention(d, WS, { mentionId: tia().id, userId: OWNER });
  assert.deepEqual([tia().resolved_entity_id, tia().tier, tia().method, tia().rejected_entity_ids], [null, 'unresolved', 'rejected', ['p-thea']]);
  // The judge picks Thea again on the re-read: the row stays unresolved.
  await writeMeetingMentions(args);
  assert.equal(judge.calls.length, 2);
  assert.deepEqual([tia().resolved_entity_id, tia().tier, tia().method], [null, 'unresolved', 'rejected']);
  // The other mentions of the call are untouched, and nothing was learned.
  assert.equal(d.tables.memory_mentions.find(x => x.spoken_name === 'Harborline').resolved_entity_id, 'c-harbor');
  assert.equal((d.tables.entity_aliases ?? []).length, aliasesBefore);
});

test('confirmMention with no scope given scopes the alias to the person\'s company', async () => {
  const d = db();
  d.tables.relationships = [{ workspace_id: WS, from_entity_id: 'p-thea', to_entity_id: 'c-harbor', type: 'works_at', valid_to: null }];
  d.tables.memory_mentions.push({ id: 'mm-s', workspace_id: WS, owner_user_id: OWNER, mention_kind: 'person', standing: 'first_hand', spoken_name: 'Tia',
    tier: 'unresolved', source_kind: 'meeting', source_id: 'source://wispr/n6' });
  const { alias } = await confirmMention(d, WS, { mentionId: 'mm-s', entityId: 'p-thea', kind: 'person', userId: OWNER });
  assert.equal(alias.scope_entity_id, 'c-harbor');
});

test('confirmMention: only the owner, only the same kind, only a record they may open, never a joke', async () => {
  const d = db();
  d.tables.memory_mentions.push(
    { id: 'mm-a', workspace_id: WS, owner_user_id: OWNER, mention_kind: 'person', standing: 'first_hand', spoken_name: 'Tia', tier: 'unresolved' },
    { id: 'mm-j', workspace_id: WS, owner_user_id: OWNER, mention_kind: 'person', standing: 'joke', spoken_name: 'Tia', tier: 'unresolved' },
  );
  const refused = async (input, code) => {
    await assert.rejects(confirmMention(d, WS, { kind: 'person', userId: OWNER, ...input }), (e) => e instanceof MemoryConfirmError && e.code === code);
  };
  await refused({ mentionId: 'mm-a', entityId: 'p-thea', userId: MATE }, 'not_your_mention');
  await refused({ mentionId: 'mm-j', entityId: 'p-thea' }, 'not_linkable');
  await refused({ mentionId: 'mm-a', entityId: 'c-harbor', kind: 'company' }, 'kind_mismatch');
  await refused({ mentionId: 'mm-a', entityId: 'c-harbor' }, 'kind_mismatch');
  await refused({ mentionId: 'mm-a', entityId: 'p-marlo' }, 'record_not_visible');
  await refused({ mentionId: 'nope', entityId: 'p-thea' }, 'mention_not_found');
  assert.equal(d.tables.memory_mentions.find(x => x.id === 'mm-a').tier, 'unresolved');
  assert.equal((d.tables.entity_aliases ?? []).filter(a => a.entity_id !== 'self').length, 0, 'no alias learned from a refused confirmation');
});

test('our own names are the workspace name plus the aliases on the workspace record', async () => {
  assert.deepEqual(await ownNamesFor(db(), WS), ['Lumen', 'Lumin Labs']);
});
