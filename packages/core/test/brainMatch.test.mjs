// The GTM Brain matches by meaning and merges near-duplicates (GET-1429): matching decisions on fixture
// pairs (same / different, by name, by meaning, by the judge), the loop and an agent adding to an
// existing file instead of creating one, Tidy up's groups on a fixture folder, and accepting a merge
// (the merged text, links rewritten, the old files archived with their versions, all or nothing).
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brainMatch.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  writeFile, getFile, listFiles, propose, decideProposal, listProposals, versionsOf, migrateBrain, applyDirect,
  findMatch, matchEntry, candidateEntry, addToMatch, configureBrainMatch, parseJudge, MATCH,
  objectionProposals, combineGroups, tidyBrain, clusterFolder, parseTidy, groupsOf, mergeClusterText, proposeMerge, matchNewFile, readFile, BRAIN_PATH,
} from '../dist/brain/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws1';
const ME = { userId: 'u1', kind: 'person' };
const seats = () => ({ workspaces: [{ id: WS, name: 'Root' }], workspace_members: [{ workspace_id: WS, user_id: 'u1', role: 'owner' }], users: [{ id: 'u1', name: 'Dana Whitlow' }] });

// A tiny embedding: one axis per idea, so meaning is what decides, not shared words.
const AXES = [
  /claude|copilot|chatgpt|llm|tools we have|search(es)? (our )?files|build it ourselves|point .* at/i,
  /privacy|private|inbox|my emails|gdpr/i,
  /\b(price|pricing|expensive|cost|budget|fees?)\b/i,
  /proof|case study|testimonial|reference customer/i,
  /hubspot/i,
  /founder|ceo|co-founder/i,
];
const vec = (t) => { const v = AXES.map(r => (r.test(t) ? 1 : 0)); v.push(0.15); const n = Math.hypot(...v); return v.map(x => x / n); };
const fakeEmbed = async (texts) => texts.map(vec);

beforeEach(() => configureBrainMatch({ embed: fakeEmbed, judge: null }));

const file = (path, title, body = '', meta = '') => ({ path, text: `---\nsection: ${path.split('/')[1]}\ntitle: ${title}\nstatus: hypothesis\n${meta}---\n\n# ${title}\n\n${body}\n` });
const QUOTE = (text, label = 'Dana Whitlow, call, 4 Nov') => ({ quotes: [{ text, label }], counts: { calls: 1, accounts: 1 } });

async function brainWith(files) {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  for (const f of files) await writeFile(db, WS, { path: f.path, text: f.text }, ME);
  return db;
}

// ── Matching decisions ──────────────────────────────────────────────────────

const OBJ = [
  matchEntry({ path: 'brain/objections/tools-we-have.md', id: 'a', body: file('brain/objections/tools-we-have.md', 'We can do this with tools we have', 'Buyers think Claude or Copilot over their files is enough.\n\n## What they say\n\n- "Why can\'t you just point Claude to it?" A prospect (call, 12 Nov 2026)').text }),
  matchEntry({ path: 'brain/objections/data-privacy.md', id: 'b', body: file('brain/objections/data-privacy.md', 'Data privacy', 'Prospects do not want their inbox in a shared brain.').text }),
  matchEntry({ path: 'brain/objections/price.md', id: 'c', body: file('brain/objections/price.md', 'Price', 'Too expensive for a small team.', 'raised: 4\n').text }),
];
const cand = (title, extra = {}) => candidateEntry({ title, ...extra }, `brain/objections/new-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`);

test('matching: the same name or a phrasing the file lists is the same file, nothing asked', async () => {
  assert.equal((await findMatch(cand('Price'), OBJ)).entry.path, 'brain/objections/price.md');
  const m = await findMatch(cand("Why can't you just point Claude to it?"), OBJ);
  assert.equal(m.entry.path, 'brain/objections/tools-we-have.md');
  assert.equal(m.how, 'phrasing');
});

test('matching: other words, the same meaning (embeddings at the threshold) is the same; another worry is not', async () => {
  const same = await findMatch(cand('Copilot already searches our files'), OBJ);
  assert.equal(same.entry.path, 'brain/objections/tools-we-have.md');
  assert.equal(same.how, 'meaning');
  assert.ok(same.score >= MATCH.same);
  assert.equal((await findMatch(cand('Email privacy'), OBJ)).entry.path, 'brain/objections/data-privacy.md');
  assert.equal(await findMatch(cand('No proof or case study'), OBJ), null, 'nothing like it: a new file');
  assert.equal(await findMatch(cand('Hard to get budget approval'), [OBJ[0], OBJ[1]]), null, 'price is not privacy');
});

test('matching: a borderline case goes to the judge; only a confident "same" counts, otherwise a new file', async () => {
  // Half one idea, half another: cosine between maybe and same.
  const c = cand('Copilot could read our inbox');
  const sure = await findMatch(c, OBJ, { judge: async () => '{"match": 2, "confidence": 0.86, "theme": "Data privacy", "why": "who reads the inbox"}' });
  assert.equal(sure.entry.path, 'brain/objections/data-privacy.md');
  assert.equal(sure.how, 'judge');
  assert.equal(await findMatch(c, OBJ, { judge: async () => '{"match": 2, "confidence": 0.4}' }), null, 'not sure enough');
  assert.equal(await findMatch(c, OBJ, { judge: async () => '{"match": null, "confidence": 0.9}' }), null, 'judged different');
  let asked = 0;
  await findMatch(cand('No proof or case study'), OBJ, { judge: async () => { asked++; return '{"match":1,"confidence":1}'; } });
  assert.equal(asked, 0, 'nothing close: the judge is never asked');
  assert.deepEqual(parseJudge('noise {"match": 9, "confidence": 2}', 3), { pick: null, confidence: 1, theme: null, why: null });
});

test('matching: competitors by brand and alias, personas by role', async () => {
  const comps = [matchEntry({ path: 'brain/competitors/hubspot.md', body: file('brain/competitors/hubspot.md', 'HubSpot', 'The CRM.\n\n## Also called\n\n- HubSpot Sales Hub (calls, 4 Nov 2026)').text })];
  const c = (t) => candidateEntry({ title: t }, `brain/competitors/new-${t.toLowerCase().replace(/\s+/g, '-')}.md`);
  assert.equal((await findMatch(c('Hubspot'), comps)).how, 'name');
  assert.equal((await findMatch(c('HubSpot Sales Hub'), comps)).how, 'name');
  assert.equal((await findMatch(c('HubSpot CRM'), comps)).how, 'meaning');
  assert.equal(await findMatch(c('Gong'), comps), null);
  const personas = [matchEntry({ path: 'brain/personas/founder.md', body: file('brain/personas/founder.md', 'Founder', 'Runs founder-led sales.\n\n## Titles\n\n- Founder\n- CEO').text })];
  assert.equal((await findMatch(candidateEntry({ title: 'Founder or GTM engineer' }, 'brain/personas/founder-or-gtm-engineer.md'), personas)).entry.path, 'brain/personas/founder.md');
});

test('adding to a match: the phrasing under What they say, counts added once, an answer only where there is none', () => {
  const price = OBJ[2];
  const add = addToMatch({ section: 'objections', title: 'Too expensive per seat', fields: { raised: 3, response: 'Show the per-team plan' }, evidence: QUOTE('Per seat this gets expensive fast for us') }, price, { how: 'meaning' });
  assert.equal(add.item_id, 'c');
  assert.equal(add.title, 'Price');
  assert.equal(add.body, null);
  assert.equal(add.fields.raised, 7, '4 already + 3 new');
  assert.equal(add.fields.response, 'Show the per-team plan', 'the file had no answer');
  assert.match(add.fields.phrasings[0], /^"Per seat this gets expensive fast for us" Dana Whitlow, call, 4 Nov$/);
  assert.match(add.reason, /Same objection as "Price"/);
  const again = addToMatch({ title: 'Price', fields: { raised: 5 } }, price, { how: 'name' });
  assert.equal(again.fields.raised, 5, 'the same phrasing again: the larger count, not added twice');
  assert.equal(again.fields.phrasings, undefined);
});

// ── The loop and agents add to an existing file ─────────────────────────────

test('an agent proposing a new objection that is an existing one adds to that file: no new file', async () => {
  const db = await brainWith([file('brain/objections/tools-we-have.md', 'We can do this with tools we have', 'Buyers think Claude or Copilot over their files is enough.', 'raised: 2\n')]);
  const r = await propose(db, WS, { section: 'objections', title: 'Copilot already searches our files', body: 'A prospect asked why not Copilot.', fields: { raised: 1 }, evidence: QUOTE('My Copilot can search the files already') }, { userId: 'u1', kind: 'agent' });
  assert.equal(r.proposal.path, 'brain/objections/tools-we-have.md');
  assert.equal(r.matched.how, 'meaning');
  assert.equal(r.proposal.kind, 'update');
  const next = readFile(r.proposal.path, r.proposal.body);
  assert.equal(next.title, 'We can do this with tools we have');
  assert.equal(next.fields.raised, 3);
  assert.ok(next.fields.phrasings.some(p => p.includes('My Copilot can search the files already')));
  assert.match(r.proposal.body, /## What they say\n\n- "My Copilot can search the files already" Dana Whitlow, call, 4 Nov \(agent, /);
  assert.equal((await listFiles(db, WS)).filter(f => f.folder === 'objections').length, 1);
  // A new idea is still a new file.
  const n = await propose(db, WS, { section: 'objections', title: 'No proof yet', evidence: QUOTE('Who else uses this today?') }, { userId: 'u1', kind: 'agent' });
  assert.equal(n.proposal.path, 'brain/objections/no-proof-yet.md');
  assert.equal(n.matched, undefined);
  // A second new one that is the same as that suggestion goes onto it.
  const m = await propose(db, WS, { section: 'objections', title: 'No case study or testimonial', evidence: QUOTE('Do you have a reference customer?') }, { userId: 'u1', kind: 'agent' });
  assert.equal(m.proposal.path, 'brain/objections/no-proof-yet.md');
  assert.equal(m.merged, true);
});

test('an admin agent writing an item directly adds to the match too; match: false opts out', async () => {
  const db = await brainWith([file('brain/competitors/hubspot.md', 'HubSpot', 'The CRM most buyers use.', 'mentions: 3\n')]);
  const r = await applyDirect(db, WS, { section: 'competitors', title: 'HubSpot CRM', fields: { mentions: 2 }, evidence: QUOTE('We live in HubSpot CRM') }, { userId: 'u1', kind: 'agent' }, { origin: 'agent' });
  assert.equal(r.file.path, 'brain/competitors/hubspot.md');
  assert.equal(r.file.fields.mentions, 5);
  assert.deepEqual((await listFiles(db, WS)).filter(f => f.folder === 'competitors').map(f => f.path), ['brain/competitors/hubspot.md']);
  const none = await matchNewFile(db, WS, { section: 'competitors', title: 'HubSpot CRM', match: false });
  assert.equal(none.match, null);
});

test('the loop: board groups that are one objection add up on the existing file, with the new phrasing', () => {
  const items = [{ id: 'f1', section: 'objections', key: 'tools-we-have', path: 'brain/objections/tools-we-have.md', title: 'We can do this with tools we have', fields: { raised: 2 }, status: 'live' }];
  const groups = [
    { objection: 'Why not just point Claude at our files', said: 3, accounts: 2, trend: 'new', quotes: [{ text: 'Why can we not just point Claude at it', who: 'Dana Whitlow', said_at: '2026-11-12', account: 'Harborline' }] },
    { objection: 'Copilot already searches our files', said: 2, accounts: 1, trend: 'rising', quotes: [{ text: 'My Copilot searches the files', who: 'Leo Brandt', said_at: '2026-11-06', account: 'Fernpoint' }] },
  ];
  const sameAs = new Map(groups.map(g => [g.objection, items[0]]));
  const combined = combineGroups(groups, (t) => sameAs.get(t) ?? null);
  assert.equal(combined.length, 1);
  assert.equal(combined[0].said, 5);
  assert.equal(combined[0].trend, 'rising');
  const out = objectionProposals({ groups, items, matchOf: (t) => sameAs.get(t) ?? null });
  assert.equal(out.length, 1, 'one suggestion on the existing file, no new file');
  assert.equal(out[0].item_id, 'f1');
  assert.equal(out[0].fields.raised, 5);
  assert.equal(out[0].fields.phrasings.length, 2);
  assert.match(out[0].fields.phrasings[0], /^"Why can we not just point Claude at it"/);
  // Without the match, the same groups would have been two new files.
  assert.equal(objectionProposals({ groups, items: [] }).filter(p => !p.item_id).length, 1, 'only the two-account group is new without a match');
});

// ── Tidy up ─────────────────────────────────────────────────────────────────

const FIXTURE = [
  file('brain/objections/why-not-just-claude.md', 'Why not just point Claude at our files', 'Prospects ask why not point Claude at their own data.\n\n## What they say\n\n- "Why can\'t you just point Claude to it?" A prospect (call, 12 Nov 2026)\n- "We feed projects into Claude by hand" A prospect (call, 12 Nov 2026)\n\n## Related\n\n- [Microsoft Copilot](../competitors/copilot.md)', 'raised: 3\n'),
  file('brain/objections/copilot-already-searches-files.md', 'Copilot already searches our files', 'A prospect asked how this differs from Copilot.\n\n## What they say\n\n- "My Copilot can search the files" A prospect (call, 6 Nov 2026)\n\n## The answer that worked\n\n- Pair, do not compete (call, 6 Nov 2026)\n\n## Related\n\n- [Microsoft Copilot](../competitors/copilot.md)\n- [Why not just point Claude at our files](why-not-just-claude.md)', 'raised: 1\n'),
  file('brain/objections/email-privacy.md', 'Email privacy', 'Prospects do not want their inbox in a shared brain.'),
  file('brain/objections/maintenance-pricing.md', 'Maintenance pricing', 'A customer rejects a value-priced monthly fee.'),
  file('brain/competitors/copilot.md', 'Microsoft Copilot', 'Microsoft assistant.\n\n## Related\n\n- [Copilot already searches our files](../objections/copilot-already-searches-files.md)\n- [Why not just point Claude at our files](../objections/why-not-just-claude.md)'),
];

test('tidy: groups by meaning per folder, never across folders, named by the judge\'s theme; a preview suggests nothing', async () => {
  const db = await brainWith(FIXTURE);
  const judge = async ({ prompt }) => {
    assert.match(prompt, /Pairs that look close/);
    return '{"groups":[{"files":[1,4],"title":"We can do this with tools we have","confidence":0.9,"why":"one answer handles both"},{"files":[2,3],"title":"Money","confidence":0.3}]}';
  };
  const r = await tidyBrain(db, WS, ME, { preview: true, judge, folders: ['objections', 'competitors'] });
  const obj = r.folders.find(f => f.folder === 'objections');
  assert.equal(obj.groups.length, 1);
  assert.equal(obj.groups[0].title, 'We can do this with tools we have');
  assert.equal(obj.groups[0].target, 'brain/objections/why-not-just-claude.md', 'the one with the most behind it is kept');
  assert.deepEqual(obj.groups[0].sources, ['brain/objections/copilot-already-searches-files.md']);
  assert.equal(obj.rejected.length, 1, 'a group the judge is not sure of is listed, not suggested');
  assert.equal(r.suggested, 0);
  assert.equal((await listProposals(db, WS)).length, 0);
  assert.ok(r.related.some(x => x.a === 'brain/competitors/copilot.md' && x.linked), 'the competitor and its objection are related, not merged');
  // No judge: only the sure pairs (meaning at the threshold) group.
  const plain = await clusterFolder('objections', (await listFiles(db, WS)).filter(f => f.folder === 'objections').map(f => matchEntry({ path: f.path, body: f.body })), { judge: null });
  assert.deepEqual(plain.groups.map(g => g.files.map(e => e.path).sort()), [['brain/objections/copilot-already-searches-files.md', 'brain/objections/why-not-just-claude.md']]);
  assert.deepEqual(groupsOf(4, [[0, 1], [1, 2]]), [[0, 1, 2]]);
  assert.equal(parseTidy('{"groups":[{"files":[1,1]}]}', 3).length, 0);
});

test('merge: accepting writes the merged file at the theme path, rewrites every link, archives the others with their versions', async () => {
  const db = await brainWith(FIXTURE);
  const r = await tidyBrain(db, WS, ME, { folders: ['objections'], judge: async () => '{"groups":[{"files":[1,4],"title":"We can do this with tools we have","confidence":0.9}]}' });
  assert.equal(r.suggested, 1);
  const [p] = await listProposals(db, WS);
  assert.equal(p.path, 'brain/objections/why-not-just-claude.md');
  assert.deepEqual(p.fields.merge.sources, ['brain/objections/copilot-already-searches-files.md']);
  assert.equal(p.fields.merge.into, 'brain/objections/we-can-do-this-with-tools-we-have.md');
  const srcVersions = (await versionsOf(db, WS, (await getFile(db, WS, 'brain/objections/copilot-already-searches-files.md')).id)).length;

  const done = await decideProposal(db, WS, p.id, 'accept', ME);
  assert.equal(done.proposal.status, 'accepted');
  const merged = await getFile(db, WS, 'brain/objections/we-can-do-this-with-tools-we-have.md');
  assert.equal(merged.title, 'We can do this with tools we have');
  assert.equal(merged.fields.raised, 4, '3 + 1');
  for (const s of ['Why can\'t you just point Claude to it?', 'My Copilot can search the files', 'Pair, do not compete', 'Why not just point Claude at our files', 'Copilot already searches our files']) assert.ok(merged.body.includes(s), s);
  assert.ok(!merged.links.some(l => l.path.includes('copilot-already') || l.path.includes('why-not-just')), 'no links between the merged files');
  assert.ok(merged.links.some(l => l.path === 'brain/competitors/copilot.md'));
  assert.ok(merged.versions.length >= 2, 'the target keeps its history');
  assert.equal(await getFile(db, WS, 'brain/objections/why-not-just-claude.md'), null, 'moved to the theme path');
  // The source: archived, kept, its versions kept.
  const src = await getFile(db, WS, 'brain/objections/copilot-already-searches-files.md');
  assert.equal(src.status, 'archived');
  assert.ok(src.versions.length > srcVersions);
  assert.match(src.versions[0].changelog, /Merged into objections\/we-can-do-this-with-tools-we-have\.md/);
  assert.deepEqual((await listFiles(db, WS)).filter(f => f.folder === 'objections').map(f => f.path).sort(),
    ['brain/objections/email-privacy.md', 'brain/objections/maintenance-pricing.md', 'brain/objections/we-can-do-this-with-tools-we-have.md']);
  // The competitor that linked both now links the merged file once.
  const comp = await getFile(db, WS, 'brain/competitors/copilot.md');
  const rel = comp.content.split('## Related')[1];
  assert.equal((rel.match(/we-can-do-this-with-tools-we-have\.md/g) ?? []).length, 1);
  assert.ok(!/copilot-already|why-not-just/.test(comp.content));
  assert.deepEqual(merged.backlinks.map(b => b.path), ['brain/competitors/copilot.md']);
  assert.ok(!(await getFile(db, WS, BRAIN_PATH)).content.includes('copilot-already-searches-files.md'), 'off the map');
});

test('merge: all or nothing, a failure puts every file back and the suggestion stays open', async () => {
  const base = await brainWith(FIXTURE);
  const { proposal } = await proposeMerge(base, WS, { folder: 'objections', target: 'brain/objections/why-not-just-claude.md', sources: ['brain/objections/copilot-already-searches-files.md'], title: 'We can do this with tools we have' }, ME);
  const before = new Map(base.tables.workspace_context_files.map(r => [r.id, { path: r.path, body: r.body }]));
  // Fail on the archive of the merged file.
  const db = { ...base, from(t) {
    const q = base.from(t);
    if (t !== 'workspace_context_files') return q;
    const update = q.update;
    q.update = (row) => { if (String(row?.body ?? '').includes('status: archived')) throw new Error('boom'); return update(row); };
    return q;
  } };
  await assert.rejects(() => decideProposal(db, WS, proposal.id, 'accept', ME), (e) => e.code === 'merge_failed');
  for (const r of base.tables.workspace_context_files) {
    const was = before.get(r.id);
    assert.equal(r.path, was.path, `${was.path} back at its path`);
    if (r.path !== BRAIN_PATH) assert.equal(r.body, was.body, `${r.path} back as it was`);
  }
  const [open] = await listProposals(base, WS);
  assert.equal(open.id, proposal.id);
  assert.equal(open.status, 'proposed');
  assert.equal(open.path, 'brain/objections/why-not-just-claude.md');
});

test('merge text: one accounts line, every source line once with its own source, the old titles kept as phrasings', () => {
  const text = mergeClusterText({
    folder: 'objections', title: 'Data privacy', into: 'brain/objections/data-privacy.md',
    target: { path: 'brain/objections/email-privacy.md', text: file('brain/objections/email-privacy.md', 'Email privacy', 'No inbox in a shared brain.\n\n## What they say\n\n- "Not my emails" Leo (call, 12 Nov 2026)\n\n## Evidence\n\n- Accounts: Harborline', 'raised: 2\n').text },
    sources: [{ path: 'brain/objections/inbox-access.md', text: file('brain/objections/inbox-access.md', 'Inbox access', 'Who can read my inbox.\n\n## What they say\n\n- "Not my emails" Leo (call, 12 Nov 2026)\n- "Who reads this?" Dana (call, 3 Nov 2026)\n\n## Evidence\n\n- Accounts: Fernpoint, Harborline', 'raised: 1\n').text }],
  });
  const f = readFile('brain/objections/data-privacy.md', text);
  assert.equal(f.title, 'Data privacy');
  assert.equal(f.fields.raised, 3);
  assert.equal((text.match(/Not my emails/g) ?? []).length, 1);
  assert.match(text, /- "Who reads this\?" Dana \(call, 3 Nov 2026\)/);
  assert.match(text, /- Email privacy \(merged, /);
  assert.match(text, /- Inbox access \(merged, /);
  assert.equal((text.match(/Accounts:/g) ?? []).length, 1);
  assert.match(text, /Accounts: Harborline, Fernpoint/);
  assert.match(text, /Who can read my inbox\./);
});
