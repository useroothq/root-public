// The GTM Brain (GET-1400, as markdown files since GET-1410): evidence and fields, the files with their
// versions, links and backlinks (kept on a move), suggestions as diffs (evidence required, one open per
// file, accept writes a version, dismiss leaves the file), BRAIN.md's map, personal files, the linked
// sources (ICP, the About us file, competitor pages), the move from items, idempotent.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/brain.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECTIONS, sectionOf, itemKey, cleanFields, cleanEvidence, mergeEvidence, hasEvidence, updatedLine, evidenceLine, cleanInput,
  listItems, saveItem, propose, decideProposal, listProposals, proposalOut, importObjectionPage, migrateBrain, getFile, listFiles, listFolders, writeFile,
  renameFile, archiveFile, searchFiles, recentChanges, brainChangelog, groupVersions, personalFile, brainDigest, backlinksOf, applyDirect, moveBlocksToFolders, folderKeyOf,
  linksOf, blocksOf, migrateLayout, listTree, brainLinks, mergeFileText, resolveLink, relativeLink, rewriteLinks, parseFile, renderFile, readFile, targetOf, applyChange, lineDiff, brainMap, withBrainMap, normPath, BRAIN_PATH } from '../dist/brain/index.mjs';
import { objectionPageFromBrain, answerFromPage } from '../dist/services/objections.mjs';
import { can } from '../dist/policy/actions.mjs';
import { memDb } from './helpers/memDb.mjs';
import { indexLinks } from '../dist/brain/files.mjs';

const WS = 'ws1';
const ME = { userId: 'u1', kind: 'person' };
const PEER = { userId: 'u2', kind: 'person' };
const QUOTE = { quotes: [{ text: 'We already pay for a tool that sort of does this, so the budget question comes first for us every time we look at anything new.', label: 'Dana Whitlow, call, 4 Nov', account: 'Harborline' }], counts: { calls: 3, accounts: 2 } };

test('sections: twelve, in reading order, each with its fields', () => {
  assert.deepEqual(SECTIONS.map(s => s.label), [
    'Market profile', 'Personas', 'Message pillars', 'Objections', 'Competitors', 'Signals',
    'Keywords', 'Voice', 'Pain points', 'Product feedback', 'Customer language', 'Reports',
  ]);
  assert.equal(sectionOf('PERSONAS').key, 'personas');
  assert.equal(sectionOf('nope'), null);
  assert.equal(itemKey('RevOps leader / Head of Ops'), 'revops-leader-head-of-ops');
});

test('fields follow the section: lists, numbers, options; unknown keys dropped', () => {
  assert.deepEqual(cleanFields('personas', { role: 'Runs revenue operations', problems: 'Dirty CRM\nNo forecast', bogus: 1 }), { role: 'Runs revenue operations', problems: ['Dirty CRM', 'No forecast'] });
  assert.deepEqual(cleanFields('objections', { status: 'Proven', raised: '7', trend: 'sideways' }), { status: 'proven', raised: 7 });
  assert.deepEqual(cleanFields('signals', { type: 'tech stack' }), { type: 'tech_stack' });
});

test('evidence: quotes cut to about 25 words with their label, merged newest first, summed up in a line', () => {
  const e = cleanEvidence(QUOTE);
  assert.ok(e.quotes[0].text.endsWith('…'));
  assert.ok(e.quotes[0].text.split(' ').length <= 26);
  assert.equal(e.quotes[0].label, 'Dana Whitlow, call, 4 Nov');
  const m = mergeEvidence(e, { quotes: ['Too pricey per seat.'], counts: { calls: 5 }, sources: ['https://harborline.example/pricing', 'not a url'] });
  assert.equal(m.quotes[0].text, 'Too pricey per seat.');
  assert.equal(m.counts.calls, 5);
  assert.equal(m.counts.accounts, 2);
  assert.deepEqual(m.sources, [{ title: null, url: 'https://harborline.example/pricing' }]);
  assert.equal(evidenceLine(m), '5 calls · 2 accounts');
  assert.equal(hasEvidence({}), false);
  assert.equal(hasEvidence({ counts: { calls: 0 } }), false);
  assert.equal(updatedLine({ updated_at: '2026-11-18T10:00:00Z', evidence: { counts: { calls: 3 } } }), 'Updated 18 Nov from 3 calls');
  assert.equal(updatedLine({ updated_at: '2026-11-18T10:00:00Z', evidence: { sources: ['https://a.example'] } }), 'Updated 18 Nov from 1 source');
  assert.equal(updatedLine({ updated_at: null }), null);
});

test('input is checked: known section, a title', () => {
  assert.equal(cleanInput({ section: 'x', title: 'a' }).error, 'unknown_section');
  assert.equal(cleanInput({ section: 'personas', title: ' ' }).error, 'title_required');
  assert.equal(cleanInput({ section: 'personas', title: 'RevOps leader' }).value.key, 'revops-leader');
});

test('roles: anyone reads, a member suggests and decides, an admin writes', () => {
  const viewer = { kind: 'user', role: 'viewer' }, member = { kind: 'user', role: 'member' }, admin = { kind: 'user', role: 'admin' };
  assert.ok(can(viewer, 'brain.read'));
  assert.ok(!can(viewer, 'brain.propose'));
  assert.ok(can(member, 'brain.propose') && can(member, 'brain.decide'));
  assert.ok(!can(member, 'brain.write'));
  assert.ok(can(admin, 'brain.write'));
});

// ── Markdown, pure (GET-1410) ───────────────────────────────────────────────

test('paths: under brain/, .md added, .. may not leave the brain', () => {
  assert.equal(normPath('competitors/attio'), 'brain/competitors/attio.md');
  assert.equal(normPath('brain/personas/../objections/price.md'), 'brain/objections/price.md');
  assert.equal(normPath('../../etc/passwd'), null);
  assert.equal(relativeLink('brain/personas/revops.md', 'brain/objections/price.md'), '../objections/price.md');
  assert.equal(relativeLink('brain/BRAIN.md', 'brain/objections/price.md'), 'objections/price.md');
  assert.equal(resolveLink('brain/personas/revops.md', '../competitors/attio.md#pricing'), 'brain/competitors/attio.md');
  assert.equal(resolveLink('brain/personas/revops.md', 'https://attio.example'), null);
});

test('links: relative and wiki links between files are the relationships; images, web links and self links are not', () => {
  const md = '---\ntitle: RevOps leader\n---\n# RevOps leader\n\nRaises [price](../objections/price.md) and [[objections/security-review|security]].\nCompares [Attio](../competitors/attio.md) and [Attio again](/brain/competitors/attio.md).\n![logo](../img/x.png) [site](https://x.example) [me](revops-leader.md)';
  assert.deepEqual(linksOf('brain/personas/revops-leader.md', md).map(l => [l.path, l.label]), [
    ['brain/objections/price.md', 'price'], ['brain/competitors/attio.md', 'Attio'], ['brain/objections/security-review.md', 'security'],
  ]);
});

test('a move rewrites the links: to the file from others, and the file\'s own relative links', () => {
  const other = 'See [Price](../objections/price.md), [[objections/price]] and [x](../objections/other.md).';
  assert.equal(rewriteLinks(other, { from: 'brain/personas/a.md', oldPath: 'brain/objections/price.md', newPath: 'brain/objections/pricing/per-seat.md' }),
    'See [Price](../objections/pricing/per-seat.md), [[objections/pricing/per-seat]] and [x](../objections/other.md).');
  assert.equal(rewriteLinks('Raised by [A](../personas/a.md).', { from: 'brain/objections/pricing/per-seat.md', fromBefore: 'brain/objections/price.md', oldPath: 'brain/objections/price.md', newPath: 'brain/objections/pricing/per-seat.md' }),
    'Raised by [A](../../personas/a.md).');
});

test('front matter: written and read back; a file without one is all markdown', () => {
  const t = renderFile({ section: 'competitors', title: 'Attio: the CRM', status: 'hypothesis', updated: '2026-11-18', mentions: 3, evidence: { calls: 2 }, sources: ['Pricing <https://attio.example/pricing>'] }, '# Attio\n');
  const { meta, body } = parseFile(t);
  assert.deepEqual(meta, { section: 'competitors', title: 'Attio: the CRM', status: 'hypothesis', updated: '2026-11-18', mentions: 3, evidence: { calls: 2 }, sources: ['Pricing <https://attio.example/pricing>'] });
  assert.equal(body, '# Attio\n');
  assert.deepEqual(parseFile('# Just text').meta, {});
});

test('where a change lands: one file per persona, objection, competitor, pillar, signal; blocks in MARKET (keywords) and VOICE; the old section names and paths still work', () => {
  assert.equal(targetOf({ section: 'personas', title: 'RevOps leader' }).path, 'brain/personas/revops-leader.md');
  // GET-1472: a pillar and a signal are files of their own.
  assert.deepEqual(targetOf({ section: 'pillars', title: 'Speed to value' }), { path: 'brain/pillars/speed-to-value.md', folder: 'pillars', kind: 'pillar', block: null, blockFile: false });
  assert.deepEqual([targetOf({ section: 'signals', title: 'Hiring a first RevOps lead' }).path, targetOf({ section: 'signals', title: 'x' }).kind], ['brain/signals/hiring-a-first-revops-lead.md', 'signal']);
  assert.deepEqual(targetOf({ section: 'keywords', title: 'route planning' }).blockSection, 'Keywords');
  assert.equal(targetOf({ section: 'voice', title: 'Short' }).path, 'brain/VOICE.md');
  assert.equal(targetOf({ section: 'market', title: 'Ideal customer profile' }).path, 'brain/icp/core.md');
  assert.equal(targetOf({ section: 'market', title: 'Overview' }).path, 'brain/MARKET.md');
  assert.equal(targetOf({ section: 'market', title: 'Company' }).path, 'brain/COMPANY.md');
  assert.equal(targetOf({ section: 'company', title: 'Value prop' }).path, 'brain/VALUE-PROP.md');
  assert.deepEqual([targetOf({ section: 'how-we-sell', title: 'Pricing approach' }).path, targetOf({ section: 'how-we-sell', title: 'Pricing approach' }).section], ['brain/HOW-WE-SELL.md', 'Pricing approach']);
  assert.equal(targetOf({ path: 'brain/company/VOICE.md', title: 'Short' }).path, 'brain/VOICE.md', 'an old path lands on the new file');
  assert.equal(targetOf({ path: 'brain/messaging/PILLARS.md', title: 'Speed' }).path, 'brain/VALUE-PROP.md', 'an old pillars file lands in VALUE-PROP.md, then moves to pillars/');
  assert.equal(targetOf({ path: 'brain/messaging/PROOF-POINTS.md' }).section, 'Proof points');
  assert.equal(targetOf({ path: 'brain/MARKET.md', title: 'route planning', kind: 'keyword' }).blockSection, 'Keywords');
  assert.equal(targetOf({ section: 'icp', title: 'Mid-market logistics' }).path, 'brain/icp/mid-market-logistics.md');
  assert.equal(targetOf({ section: 'instructions', title: 'Team' }).path, BRAIN_PATH);
  assert.equal(targetOf({ section: 'nope', title: 'x' }).error, 'unknown_section');
});

test('a change is a diff: a new line ends with its source and date, a count moves, links go under Related, a guess says so', () => {
  const at = '2026-11-18T10:00:00Z';
  const t = targetOf({ section: 'competitors', title: 'Attio' });
  const guess = applyChange(t, '', { title: 'Attio', body: null }, { at, origin: 'agent' });
  assert.match(guess, /This is a hypothesis; the sources do not show it\./);
  const v1 = applyChange(t, '', { title: 'Attio', fields: { mentions: 3, how_we_win: 'Setup in a day' }, evidence: { sources: [{ title: 'comparison pages', url: 'https://x.example/vs' }] } }, { at, origin: 'setup' });
  assert.match(v1, /## How we win\n\nSetup in a day \(research: comparison pages, Nov 18 2026\)/);
  assert.doesNotMatch(v1, /hypothesis; the sources/);
  const v2 = applyChange(t, v1, { fields: { mentions: 7 }, links: [{ path: 'brain/objections/price.md', label: 'Price per seat' }], evidence: { quotes: [{ text: 'We looked at Attio first.', label: 'Dana Whitlow, call, 4 Nov' }], counts: { calls: 4 } } }, { at, origin: 'memory' });
  const diff = lineDiff(v1, v2);
  assert.deepEqual(diff.filter(d => d.op === '-').map(d => d.text), ['mentions: 3']);
  const added = diff.filter(d => d.op === '+').map(d => d.text);
  for (const l of ['mentions: 7', 'evidence:', '  calls: 4', '## Related', '- [Price per seat](../objections/price.md)', '- "We looked at Attio first." (Dana Whitlow, call, 4 Nov)']) assert.ok(added.includes(l), `${l}\n${added.join('\n')}`);
  const r = readFile(t.path, v2);
  assert.deepEqual(r.fields, { mentions: 7, how_we_win: 'Setup in a day' });
  assert.equal(r.evidence.counts.calls, 4);
  assert.equal(applyChange(t, v2, { fields: { mentions: 7 } }, { at, origin: 'memory' }), v2, 'nothing new, nothing changed');
});

test("BRAIN.md's map: one line per area with links to every file; personal files never on it", () => {
  const files = [{ path: 'brain/competitors/attio.md', title: 'Attio' }, { path: 'brain/icp/mid-market.md', title: 'Mid-market' }, { path: 'brain/VALUE-PROP.md', title: 'Value prop' }, { path: 'brain/people/dana.md', title: 'Dana' }];
  const map = brainMap(files);
  assert.match(map, /What we sell, proof points and use cases → \[VALUE-PROP\.md\]\(VALUE-PROP\.md\)/);
  assert.match(map, /Who we sell to, one file per segment \(icp\/\) → \[Mid-market\]\(icp\/mid-market\.md\)/);
  assert.match(map, /Who we lose to and how we win \(competitors\/\) → \[Attio\]\(competitors\/attio\.md\)/);
  assert.doesNotMatch(map, /dana/);
  const once = withBrainMap('# Brain\n', files);
  assert.equal(withBrainMap(once, files), once);
});

// ── The store ───────────────────────────────────────────────────────────────

const seats = () => ({ workspaces: [{ id: WS, name: 'Root' }], workspace_members: [{ workspace_id: WS, user_id: 'u1', role: 'owner' }, { workspace_id: WS, user_id: 'u2', role: 'member' }],
  users: [{ id: 'u1', name: 'Dana Whitlow' }, { id: 'u2', name: 'Leo Brandt' }] });
const soloSeats = () => ({ workspaces: [{ id: WS, name: 'Root' }], workspace_members: [{ workspace_id: WS, user_id: 'u1', role: 'owner' }],
  users: [{ id: 'u1', name: 'Dana Whitlow' }] });

test('a file saves a version on every change; the same text is no new version; BRAIN.md maps every new file', async () => {
  const db = memDb(soloSeats());
  await migrateBrain(db, WS);
  const a = await saveItem(db, WS, { section: 'personas', title: 'RevOps leader', body: 'Owns the CRM.', fields: { problems: ['Dirty CRM'] } }, ME);
  assert.equal(a.version, 1);
  assert.equal(a.path, 'brain/personas/revops-leader.md');
  const b = await saveItem(db, WS, { id: a.id, fields: { problems: ['No forecast'] } }, ME);
  assert.equal(b.version, 2);
  assert.deepEqual(b.fields.problems, ['Dirty CRM', 'No forecast']);
  assert.equal((await saveItem(db, WS, { id: a.id, fields: { problems: ['No forecast'] } }, ME)).version, 2);
  const root = await getFile(db, WS, BRAIN_PATH);
  assert.match(root.content, /Who we talk to \(personas\/\) → \[RevOps leader\]\(personas\/revops-leader\.md\)/);
  assert.ok(root.links.some(l => l.path === 'brain/personas/revops-leader.md' && l.exists));
  const changes = await recentChanges(db, WS, { userId: 'u1' });
  assert.deepEqual(changes.slice(0, 2).map(c => [c.path, c.note]), [['brain/personas/revops-leader.md', 'Edited'], ['brain/personas/revops-leader.md', 'Added']], 'the map keeping itself current is not news');
});

test('the changelog (GET-1423): every change newest first, with its lines, whether it made the file, and the suggestion it came from', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  await writeFile(db, WS, { path: 'brain/objections/price.md', text: '# Price per seat\n\nThey pay per seat today.\n' }, ME);
  await writeFile(db, WS, { path: 'brain/objections/price.md', text: '# Price per seat\n\nThey pay per seat today.\nFinance asks first.\n' }, ME);
  const p = (await propose(db, WS, { path: 'brain/objections/price.md', title: 'Price per seat', fields: { raised: 4 }, evidence: QUOTE }, ME, { origin: 'memory' })).proposal;
  await decideProposal(db, WS, p.id, 'accept', ME);
  await decideProposal(db, WS, p.id, 'accept', PEER);
  const log = await brainChangelog(db, WS, { userId: 'u1' });
  const price = log.filter(c => c.path === 'brain/objections/price.md');
  // GET-1465: the add and the edit right after it, by the same person, are one row.
  assert.equal(price.length, 2);
  assert.ok(price.every((c, i) => !i || String(price[i - 1].created_at) >= String(c.created_at)), 'newest first');
  const [accepted, written] = price;
  assert.deepEqual([written.created, written.added, written.removed, written.edits, written.author], [true, 3, 0, 2, 'Dana Whitlow']);
  assert.equal(accepted.author, 'Leo Brandt');
  assert.ok(accepted.added >= 1);
  assert.deepEqual(accepted.proposal, { origin: 'memory', counts: { calls: 3, accounts: 2 } });
  assert.ok(!log.some(c => c.path === BRAIN_PATH || c.note === 'Map updated'), 'BRAIN.md and the map are not in it');
  assert.equal((await brainChangelog(db, WS, { userId: 'u1' }, { limit: 1 })).length, 1);
});

test('the changelog groups a run of edits (GET-1465): same file, same author, minutes apart', () => {
  const v = (id, file, at, kind = 'root') => ({ id, file_id: file, author_kind: kind, author_user_id: null, created_at: `2026-11-20T14:${at}:00Z` });
  const runs = groupVersions([v('a', 'm', '34'), v('b', 'c', '34'), v('c', 'm', '33'), v('d', 'm', '31'), v('e', 'm', '10'), v('f', 'm', '09', 'person')]);
  assert.deepEqual(runs.map(g => [g.top.id, g.first.id, g.count]), [['a', 'd', 3], ['b', 'b', 1], ['e', 'e', 1], ['f', 'f', 1]]);
});

test('backlinks: who links to a file; a move keeps every link valid, with a version of each file it touched', async () => {
  const db = memDb(soloSeats());
  await migrateBrain(db, WS);
  await writeFile(db, WS, { path: 'brain/objections/price.md', text: '# Price per seat\n\nRaised by [RevOps](../personas/revops.md).\n' }, ME);
  await writeFile(db, WS, { path: 'brain/personas/revops.md', text: '# RevOps leader\n\nRaises [price](../objections/price.md).\n' }, ME);
  await writeFile(db, WS, { path: 'brain/competitors/attio.md', text: '# Attio\n\nCauses [[objections/price|price]].\n' }, ME);
  const back = await backlinksOf(db, WS, 'brain/objections/price.md');
  assert.deepEqual(back.map(b => b.path), ['brain/competitors/attio.md', 'brain/personas/revops.md']);
  const r = await renameFile(db, WS, 'brain/objections/price.md', 'brain/objections/per-seat-pricing.md', ME);
  assert.equal(r.links_fixed, 2);
  assert.match((await getFile(db, WS, 'brain/personas/revops.md')).content, /\[price\]\(\.\.\/objections\/per-seat-pricing\.md\)/);
  assert.match((await getFile(db, WS, 'brain/competitors/attio.md')).content, /\[\[objections\/per-seat-pricing\|price\]\]/);
  const moved = await getFile(db, WS, 'brain/objections/per-seat-pricing.md');
  assert.deepEqual(moved.backlinks.map(b => b.path), ['brain/competitors/attio.md', 'brain/personas/revops.md']);
  assert.ok(moved.links.every(l => l.exists), 'its own links still resolve');
  assert.equal(await getFile(db, WS, 'brain/objections/price.md'), null);
  assert.match((await getFile(db, WS, BRAIN_PATH)).content, /objections\/per-seat-pricing\.md/);
  await assert.rejects(() => renameFile(db, WS, 'brain/personas/revops.md', 'brain/competitors/attio.md', ME), (e) => e.code === 'path_taken');
});

test('a suggestion needs evidence, is a diff to its file, merges into the open one for that file, and skips what the file already says', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  await assert.rejects(() => propose(db, WS, { section: 'personas', title: 'RevOps leader' }, ME), (e) => e instanceof Error && e.code === 'evidence_required');
  const a = await propose(db, WS, { section: 'personas', title: 'RevOps leader', fields: { problems: ['Dirty CRM'] }, evidence: QUOTE }, ME, { origin: 'memory' });
  assert.equal(a.proposal.kind, 'new');
  assert.equal(a.proposal.path, 'brain/personas/revops-leader.md');
  const b = await propose(db, WS, { section: 'personas', title: 'RevOps leader', fields: { problems: ['No forecast'] }, links: [{ path: 'brain/objections/price.md', label: 'Price' }], evidence: { counts: { calls: 5 } } }, ME, { origin: 'memory' });
  assert.equal(b.merged, true);
  const out = proposalOut((await listProposals(db, WS))[0]);
  assert.equal(out.evidence.counts.calls, 5);
  assert.match(out.body, /- Dirty CRM \(calls, [A-Z][a-z]{2} \d+ \d{4}\)\n- No forecast/);
  assert.match(out.body, /\[Price\]\(\.\.\/objections\/price\.md\)/);
  assert.equal(out.diff_stat.removed, 0);
  assert.equal((await listFiles(db, WS, ME, { folder: 'personas' })).length, 0, 'suggested, not written');
  await decideProposal(db, WS, a.proposal.id, 'accept', ME);
  await decideProposal(db, WS, a.proposal.id, 'accept', PEER);
  assert.deepEqual((await propose(db, WS, { section: 'personas', title: 'RevOps leader', fields: { problems: ['No forecast'] }, evidence: QUOTE }, ME)), { skipped: 'no_change' });
});

test('accept writes the file as a new version (the changes again on a file that moved on); dismiss leaves it; a decided one stays decided', async () => {
  const db = memDb(soloSeats());
  await migrateBrain(db, WS);
  const item = await saveItem(db, WS, { section: 'objections', title: 'Security review', fields: { response: 'SOC 2 report.' } }, ME);
  const p = (await propose(db, WS, { item_id: item.id, title: 'Security review', fields: { raised: 6, trend: 'rising' }, evidence: QUOTE }, ME)).proposal;
  // Someone edits the file meanwhile: the accepted change lands on top of their edit.
  await saveItem(db, WS, { id: item.id, fields: { response: 'EU hosting.' } }, ME);
  const r = await decideProposal(db, WS, p.id, 'accept', ME);
  assert.equal(r.proposal.status, 'accepted');
  const f = await getFile(db, WS, item.path);
  assert.deepEqual([f.fields.response, f.fields.raised, f.fields.trend], ['EU hosting.', 6, 'rising']);
  assert.equal(f.version, 3);
  assert.match(f.versions[0].changelog, /^Accepted/);
  await assert.rejects(() => decideProposal(db, WS, p.id, 'dismiss', ME), (e) => e.code === 'already_decided');
  const q = (await propose(db, WS, { item_id: item.id, title: 'Security review', fields: { raised: 9 }, evidence: QUOTE }, ME)).proposal;
  await decideProposal(db, WS, q.id, 'dismiss', ME);
  assert.equal((await getFile(db, WS, item.path)).fields.raised, 6);
  assert.equal((await listProposals(db, WS, { status: 'dismissed' })).length, 1);
});

test('a personal file is its person\'s alone: created per member, never on the map, never read for anyone else', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  const mine = await personalFile(db, WS, 'u2');
  assert.equal(mine.path, 'brain/people/leo-brandt.md');
  assert.equal((await personalFile(db, WS, 'u2')).id, mine.id, 'one per member');
  assert.ok(await getFile(db, WS, mine.path, { userId: 'u2' }));
  assert.equal(await getFile(db, WS, mine.path, { userId: 'u1' }), null, 'not even an admin');
  assert.equal(await getFile(db, WS, mine.path, {}), null, 'nor a key with no person');
  assert.ok(!(await listFiles(db, WS, { userId: 'u1' })).some(f => f.personal));
  assert.doesNotMatch((await getFile(db, WS, BRAIN_PATH)).content, /people\//);
  assert.ok(!(await recentChanges(db, WS, { userId: 'u1' })).some(c => c.path === mine.path));
  const row = db.tables.workspace_context_files.find(f => f.path === mine.path);
  assert.deepEqual([row.visibility, row.created_by], ['boxes', 'u2'], "the library's Only me: not even an admin reads it there");
  const { readableContextFiles } = await import('../dist/context/library.mjs');
  assert.ok(!(await readableContextFiles(db, WS, { userId: 'u1', admin: true })).some(f => f.id === row.id));
  assert.ok((await readableContextFiles(db, WS, { userId: 'u2' })).some(f => f.id === row.id), 'their own agent reads it');
});

test('linked: the About us file and competitor pages are brain files in place; the ICP mirrors its foundation and writes through it; no-competitor archives', async () => {
  const db = memDb({ ...seats(),
    foundations: [{ workspace_id: WS, kind: 'icp', title: 'ICP', body_md: '# ICP\nSales-led SaaS, 50-500 people.', updated_at: '2026-11-01T00:00:00Z' }],
    workspace_context_files: [
      { id: 'f-about', workspace_id: WS, kind: 'about', title: 'Root', body: '# Root\nWe sell memory.', visibility: 'workspace', created_by: 'u1', updated_at: '2026-11-02T00:00:00Z' },
      { id: 'f-c1', workspace_id: WS, kind: 'reference', folder: 'Competitors', title: 'Fernpoint', body: '# Fernpoint\nA CRM.', visibility: 'workspace', created_by: 'u1', updated_at: '2026-11-03T00:00:00Z' },
      { id: 'f-c2', workspace_id: WS, kind: 'reference', folder: 'Competitors', title: 'Lumen Mail', body: '<!-- root:not-competitor -->\n> Not a competitor: a mail tool', visibility: 'workspace', created_by: 'u1', updated_at: '2026-11-03T00:00:00Z' },
    ],
  });
  await migrateBrain(db, WS);
  assert.equal(db.tables.workspace_context_files.find(f => f.id === 'f-about').path, 'brain/COMPANY.md');
  assert.equal(db.tables.workspace_context_files.find(f => f.id === 'f-c1').path, 'brain/competitors/fernpoint.md');
  const folders = await listFolders(db, WS, ME);
  assert.equal(folders.find(f => f.key === 'competitors').count, 1, 'the no-competitor page is left out');
  assert.deepEqual(folders.find(f => f.key === 'icp').files.map(f => f.path), ['brain/icp/core.md']);
  // A new competitor accepted in the brain is a competitor page too (Settings > Competitors lists that folder).
  const p = (await propose(db, WS, { section: 'competitors', title: 'Tallyline', evidence: QUOTE }, ME)).proposal;
  await decideProposal(db, WS, p.id, 'accept', ME);
  await decideProposal(db, WS, p.id, 'accept', PEER);
  assert.equal(db.tables.workspace_context_files.find(f => f.path === 'brain/competitors/tallyline.md').folder, 'Competitors');
  // The ICP: an edit writes the foundation through the API's writer, without the front matter.
  const written = [];
  await writeFile(db, WS, { path: 'brain/icp/core.md', text: '---\nstatus: proven\n---\n# ICP\nSales-led SaaS, 50-1000 people.\n' }, ME, { writers: { icp: async (b) => { written.push(b); } } });
  assert.deepEqual(written, ['# ICP\nSales-led SaaS, 50-1000 people.']);
  await assert.rejects(() => writeFile(db, WS, { path: 'brain/icp/core.md', text: '# ICP\nx' }, ME), (e) => e.code === 'icp_writer_missing');
  await assert.rejects(() => writeFile(db, WS, { path: 'brain/icp/ICP.md', text: '# ICP\nx' }, ME), (e) => e.code === 'icp_writer_missing', 'the old path writes the same file');
  await assert.rejects(() => archiveFile(db, WS, 'brain/icp/core.md', ME), (e) => e.code === 'fixed_file');
});

test('moving in from items: files with their history, open suggestions as diffs; a second run changes nothing', async () => {
  const db = memDb({ ...seats(),
    brain_items: [
      { id: 'i1', workspace_id: WS, section: 'personas', key: 'revops-leader', title: 'RevOps leader', body: 'Owns the CRM.', fields: { problems: ['Dirty CRM'] }, evidence: {}, status: 'live', updated_at: '2026-11-10T00:00:00Z' },
      { id: 'i2', workspace_id: WS, section: 'pillars', key: 'speed', title: 'Speed to value', body: '', fields: { for: ['RevOps'] }, evidence: {}, status: 'live', updated_at: '2026-11-10T00:00:00Z' },
      { id: 'i3', workspace_id: WS, section: 'voice', key: 'short', title: 'Short sentences', body: 'No dashes.', fields: {}, evidence: {}, status: 'live' },
      { id: 'i4', workspace_id: WS, section: 'objections', key: 'old', title: 'Gone', body: '', fields: {}, evidence: {}, status: 'archived' },
    ],
    brain_item_versions: [
      { workspace_id: WS, item_id: 'i1', version: 1, title: 'RevOps lead', body: 'Owns the CRM.', fields: {}, evidence: {}, note: 'Added', created_at: '2026-11-09T00:00:00Z' },
      { workspace_id: WS, item_id: 'i1', version: 2, title: 'RevOps leader', body: 'Owns the CRM.', fields: { problems: ['Dirty CRM'] }, evidence: {}, note: 'Edited', created_at: '2026-11-10T00:00:00Z' },
    ],
    brain_proposals: [{ id: 'p1', workspace_id: WS, section: 'competitors', key: 'tallyline', path: null, item_id: null, kind: 'new', title: 'Tallyline', body: '# Tallyline', fields: { mentions: 3 }, evidence: { counts: { calls: 2 } }, status: 'proposed', origin: 'memory', updated_at: '2026-11-11T00:00:00Z' }],
  });
  const first = await migrateBrain(db, WS);
  assert.ok(first.moved >= 3);
  const paths = (await listFiles(db, WS, ME)).map(f => f.path).sort();
  assert.deepEqual(paths, [BRAIN_PATH, 'brain/VOICE.md', 'brain/personas/revops-leader.md', 'brain/pillars/speed.md']);
  const persona = await getFile(db, WS, 'brain/personas/revops-leader.md');
  assert.deepEqual(persona.fields.problems, ['Dirty CRM']);
  assert.equal(persona.versions.length, 2, 'the earlier version came along');
  assert.match(persona.versions.at(-1).changelog, /^Earlier version 1/);
  assert.deepEqual((await getFile(db, WS, 'brain/pillars/speed.md')).fields.for, ['RevOps'], 'a pillar is a file of its own (GET-1472)');
  const [p] = (await listProposals(db, WS)).map(proposalOut);
  assert.equal(p.path, 'brain/competitors/tallyline.md');
  assert.ok(p.diff.some(d => d.op === '+' && d.text === 'mentions: 3'));
  const count = db.tables.workspace_context_files.length, versions = db.tables.workspace_context_file_versions.length;
  assert.equal((await migrateBrain(db, WS)).moved, 0);
  assert.equal(db.tables.workspace_context_files.length, count, 'idempotent: no new file');
  assert.equal(db.tables.workspace_context_file_versions.length, versions, 'idempotent: no new version');
});

test('the Objection playbook page becomes objection files once; the brief reads answers from the brain', async () => {
  const db = memDb({ ...seats(), documents: [{ id: 'd1', workspace_id: WS, series: 'page:objection-playbook', status: 'live', title: 'Objection playbook', version: 3,
    sections: [{ label: 'Overview', body: 'How to use this.' }, { label: 'Security review', body: 'Buyers ask who hosts the data.\n- **Answer:** EU hosting, then the SOC 2 report.' }, { label: 'Pricing', body: 'Per seat hurts.' }] }] });
  await migrateBrain(db, WS);
  assert.equal(await importObjectionPage(db, WS), 0, 'once');
  const items = await listItems(db, WS, 'objections');
  assert.deepEqual(items.map(i => i.title).sort(), ['Pricing', 'Security review']);
  assert.equal(items.find(i => i.key === 'security-review').fields.response, 'EU hosting, then the SOC 2 report.');
  const page = await objectionPageFromBrain(db, WS);
  assert.equal(answerFromPage(page, 'security review questions').answer, 'EU hosting, then the SOC 2 report.');
});

test('search and the agent digest: BRAIN.md first, then each folder', async () => {
  const db = memDb(soloSeats());
  await migrateBrain(db, WS);
  await saveItem(db, WS, { section: 'personas', title: 'RevOps leader', body: 'Owns the CRM and the forecast.', fields: { problems: ['Dirty CRM'] }, evidence: QUOTE }, ME);
  await saveItem(db, WS, { section: 'voice', title: 'Short sentences', body: 'No dashes.' }, ME);
  const hits = await searchFiles(db, WS, 'crm forecast', ME);
  assert.deepEqual(hits.map(h => h.title), ['RevOps leader']);
  const text = await brainDigest(db, WS, ME);
  assert.match(text, /^# Root's GTM Brain/);
  assert.match(text, /## Files \(1\)\n- Voice \[brain\/VOICE\.md\]/);
  assert.match(text, /## Personas \(1\)\n- RevOps leader \[brain\/personas\/revops-leader\.md\] \(3 calls · 2 accounts\)/);
  assert.match(text, /## Objections \(0\)\n\(empty\)/);
});

test('an admin write to a shared file routes to a proposal in a multi-reviewer workspace; solo workspaces write directly', async () => {
  // Multi-reviewer workspace (GET-1964): applyDirect routes shared writes to a proposal.
  const teamDb = memDb(seats());
  await migrateBrain(teamDb, WS);
  const routed = await applyDirect(teamDb, WS, { path: 'brain/VALUE-PROP.md', title: 'Value prop', body: 'Memory every agent reads.' }, ME);
  assert.equal(routed.routed_to_proposal, true);
  assert.equal(routed.changed, false);
  assert.equal(routed.proposal.path, 'brain/VALUE-PROP.md');
  await decideProposal(teamDb, WS, routed.proposal.id, 'accept', PEER);
  const routedOld = await applyDirect(teamDb, WS, { path: 'brain/company/VALUE-PROP.md', body: 'Memory every agent reads, kept current.' }, ME);
  assert.equal(routedOld.routed_to_proposal, true);
  assert.equal(routedOld.proposal.path, 'brain/VALUE-PROP.md', 'an old path targets the new file');

  // Solo workspace: owner writes directly without deadlock.
  const soloDb = memDb({
    workspaces: [{ id: WS, name: 'Root' }],
    workspace_members: [{ workspace_id: WS, user_id: 'u1', role: 'owner' }],
    users: [{ id: 'u1', name: 'Dana Whitlow' }],
  });
  await migrateBrain(soloDb, WS);
  const r = await applyDirect(soloDb, WS, { path: 'brain/VALUE-PROP.md', title: 'Value prop', body: 'Memory every agent reads.' }, ME);
  assert.equal(r.changed, true);
  assert.equal(r.file.path, 'brain/VALUE-PROP.md');
  const old = await applyDirect(soloDb, WS, { path: 'brain/company/VALUE-PROP.md', body: 'Memory every agent reads, kept current.' }, ME);
  assert.equal(old.file.path, 'brain/VALUE-PROP.md', 'an old path writes the new file');
  await assert.rejects(() => writeFile(soloDb, WS, { path: '../x.md', text: 'x' }, ME), (e) => e.code === 'invalid_path');
});

test('the layout before GET-1416 moves once: whole files renamed with their versions, single files merged into sections, links rewritten, open suggestions moved', async () => {
  const at = '2026-11-10T00:00:00Z';
  const f = (id, path, body, extra = {}) => ({ id, workspace_id: WS, path, title: path.split('/').pop(), body, kind: 'reference', folder: 'GTM Brain', visibility: 'workspace', created_by: 'u1', created_at: at, updated_at: at, ...extra });
  const db = memDb({ ...seats(),
    workspace_context_files: [
      f('root', BRAIN_PATH, '# Brain\n\n## Where the rest lives\n\n<!-- brain:map start -->\n<!-- brain:map end -->\n', { kind: 'instructions' }),
      f('about', 'brain/company/COMPANY.md', '---\nsection: company\ntitle: Root\n---\n# Root\n\nWe sell memory.\n', { kind: 'about' }),
      f('vp', 'brain/company/VALUE-PROP.md', '---\nsection: company\ntitle: Value prop\n---\n# Value prop\n\nMemory every agent reads.\n'),
      f('voice', 'brain/company/VOICE.md', '---\ntitle: Voice\n---\n# Voice\n\n## Short sentences\n\n- **Do:** one idea a line\n'),
      f('mk', 'brain/market/MARKET.md', '---\ntitle: Market\n---\n# Market\n\n## What\'s shifting\n\n- EV fleets (research, Nov 1 2026)\n'),
      f('kw', 'brain/market/KEYWORDS.md', '---\ntitle: Keywords\n---\n# Keywords\n\n## route planning\n\n- **Intent:** problem\n'),
      f('pl', 'brain/messaging/PILLARS.md', '---\ntitle: Pillars\n---\n# Pillars\n\n## Speed to value\n\n- **For:** RevOps\n'),
      f('pp', 'brain/messaging/PROOF-POINTS.md', '---\ntitle: Proof points\nsources:\n  - Harborline case <https://h.example/case>\n---\n# Proof points\n\nHarborline cut CRM cleanup to none.\n\n## Related\n\n- [Security review](../objections/security-review.md)\n'),
      f('icp', 'brain/icp/ICP.md', '---\ntitle: Ideal customer profile\n---\n# ICP\n\nSales-led SaaS.\n'),
      f('obj', 'brain/objections/security-review.md', '---\ntitle: Security review\n---\n# Security review\n\n## Related\n\n- [Proof points](../messaging/PROOF-POINTS.md)\n- [Company](../company/COMPANY.md)\n'),
    ],
    workspace_context_file_versions: [{ id: 'v0', workspace_id: WS, file_id: 'about', title: 'Root', body: '# Root', author_kind: 'person', changelog: 'Added', created_at: at }],
    brain_proposals: [{ id: 'p-kw', workspace_id: WS, section: 'market', key: 'brain/market/KEYWORDS.md', path: 'brain/market/KEYWORDS.md', item_id: 'kw', kind: 'update', title: 'fleet software', body: '', base_body: '',
      changes: [{ target: { path: 'brain/market/KEYWORDS.md', folder: 'market', kind: 'keyword', block: 'fleet software', blockFile: true }, change: { fields: { intent: 'category' }, evidence: { sources: [{ url: 'https://s.example' }] } }, origin: 'setup' }],
      evidence: { sources: [{ url: 'https://s.example' }] }, status: 'proposed', origin: 'setup', created_at: at, updated_at: at }],
  });
  for (const r of db.tables.workspace_context_files) await indexLinks(db, WS, r);
  const moved = await migrateLayout(db, WS);
  assert.ok(moved >= 8);
  const byId = (id) => db.tables.workspace_context_files.find(r => r.id === id);
  // Whole files keep their row (so their versions): the About us file is COMPANY.md, the ICP icp/core.md.
  assert.deepEqual(['about', 'vp', 'voice', 'mk', 'icp'].map(id => byId(id).path), ['brain/COMPANY.md', 'brain/VALUE-PROP.md', 'brain/VOICE.md', 'brain/MARKET.md', 'brain/icp/core.md']);
  assert.equal(byId('about').kind, 'about');
  assert.ok(db.tables.workspace_context_file_versions.some(v => v.file_id === 'about' && v.id === 'v0'), 'the old versions stay');
  assert.doesNotMatch(byId('about').body, /section: company/);
  // Single files merged into sections; the old rows archived, not deleted.
  const vp = byId('vp').body;
  assert.match(vp, /## Pillars\n\n### Speed to value\n\n- \*\*For:\*\* RevOps/);
  assert.match(vp, /## Proof points\n\nHarborline cut CRM cleanup to none\./);
  assert.match(vp, /\[Security review\]\(objections\/security-review\.md\)/, 'its Related links come along, from the new place');
  assert.match(vp, /Harborline case <https:\/\/h\.example\/case>/);
  assert.match(byId('mk').body, /## Keywords\n\n### route planning\n\n- \*\*Intent:\*\* problem/);
  for (const id of ['kw', 'pl', 'pp']) assert.equal(parseFile(byId(id).body).meta.status, 'archived', id);
  // Links to the old files now point at the new ones.
  const obj = byId('obj').body;
  assert.match(obj, /\[Proof points\]\(\.\.\/VALUE-PROP\.md\)/);
  assert.match(obj, /\[Company\]\(\.\.\/COMPANY\.md\)/);
  assert.deepEqual((await backlinksOf(db, WS, 'brain/VALUE-PROP.md')).map(b => b.path), ['brain/objections/security-review.md']);
  // The open suggestion on KEYWORDS.md is a diff to MARKET.md now.
  const [p] = (await listProposals(db, WS)).map(proposalOut);
  assert.equal(p.path, 'brain/MARKET.md');
  assert.equal(p.base_body, byId('mk').body);
  assert.match(p.body, /### fleet software\n\n- \*\*Intent:\*\* category/);
  await decideProposal(db, WS, p.id, 'accept', ME);
  await decideProposal(db, WS, p.id, 'accept', PEER);
  assert.match(byId('mk').body, /### fleet software/);
  // The tree: the top files, then the four folders; BRAIN.md and the archived files are not in it.
  const tree = await listTree(db, WS, ME);
  assert.deepEqual(tree.files.map(x => x.name), ['COMPANY.md', 'VALUE-PROP.md', 'VOICE.md', 'MARKET.md']);
  assert.deepEqual(tree.folders.map(x => x.key), ['icp', 'personas', 'products', 'pillars', 'competitors', 'objections', 'pain-points', 'product-feedback', 'customer-language', 'signals', 'reports', 'domains', 'motions', 'skills']);
  assert.deepEqual((await brainLinks(db, WS, ME)).map(l => [l.from, l.to].sort().join(' - ')).sort(), ['brain/COMPANY.md - brain/objections/security-review.md', 'brain/VALUE-PROP.md - brain/objections/security-review.md'], 'one edge per pair of files');
  const root = byId('root').body;
  assert.match(root, /\[COMPANY\.md\]\(COMPANY\.md\)/);
  assert.doesNotMatch(root, /messaging\//);
  // Idempotent.
  const files = db.tables.workspace_context_files.length, versions = db.tables.workspace_context_file_versions.length;
  assert.equal(await migrateLayout(db, WS), 0);
  assert.equal((await migrateBrain(db, WS)).moved, 2, 'then the pillars move to pillars/ (GET-1472)');
  assert.equal(db.tables.workspace_context_files.length, files + 1, 'one pillar file');
  const after = db.tables.workspace_context_file_versions.length;
  assert.equal((await migrateBrain(db, WS)).moved, 0);
  assert.equal(db.tables.workspace_context_file_versions.length, after, 'a second run writes nothing');
});

test('merging a file into a section: its title dropped, headings one level down, links resolved from the new place, twice is once', () => {
  const sourceText = '---\ntitle: Use cases\n---\n# Use cases\n\nIntro.\n\n## Fleet dispatch\n\nSee [Attio](../competitors/attio.md).\n';
  const once = mergeFileText({ targetPath: 'brain/VALUE-PROP.md', targetText: '# Value prop\n\nWhat we sell.\n', sourcePath: 'brain/messaging/USE-CASES.md', sourceText, section: 'Use cases', at: new Date('2026-11-18') });
  assert.match(once, /## Use cases\n\nIntro\.\n\n### Fleet dispatch\n\nSee \[Attio\]\(competitors\/attio\.md\)\./);
  assert.equal(mergeFileText({ targetPath: 'brain/VALUE-PROP.md', targetText: once, sourcePath: 'brain/messaging/USE-CASES.md', sourceText, section: 'Use cases' }), once);
});

test('signals and pillars in MARKET.md and VALUE-PROP.md move into files of their own, once (GET-1472)', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  await writeFile(db, WS, { path: 'brain/MARKET.md', text: '# Market\n\nWhat moves.\n\n## Signals\n\n### Hiring a first RevOps lead\n\n- **Type:** hiring\n- **Why it matters:** They feel the pain.\n\n## Keywords\n\n### route planning\n\n- **Intent:** problem\n' }, ME);
  await writeFile(db, WS, { path: 'brain/VALUE-PROP.md', text: '# Value prop\n\n## Pillars\n\n### Stale pipeline reviews\n\n- **For:** RevOps\n' }, ME);
  const moved = await moveBlocksToFolders(db, WS);
  assert.ok(moved >= 4);
  const row = db.tables.workspace_context_files.find(r => r.path === 'brain/signals/hiring-a-first-revops-lead.md');
  assert.deepEqual([row.kind, row.folder], ['reference', 'GTM Brain'], 'a brain file like any other: the database kind and folder (never the Wiki)');
  const sig = await getFile(db, WS, 'brain/signals/hiring-a-first-revops-lead.md');
  assert.deepEqual([sig.title, sig.fields.type, sig.fields.why], ['Hiring a first RevOps lead', 'hiring', 'They feel the pain.']);
  assert.deepEqual((await getFile(db, WS, 'brain/pillars/stale-pipeline-reviews.md')).fields.for, ['RevOps']);
  const market = await getFile(db, WS, 'brain/MARKET.md');
  assert.doesNotMatch(market.content, /## Signals/);
  assert.match(market.content, /## Keywords/, 'keywords stay in MARKET.md');
  assert.equal(await moveBlocksToFolders(db, WS), 0, 'a second run changes nothing');
  // The tree carries a signal's type, so the map can group them into Hiring and Tech stack (GET-1504).
  const signals = (await listTree(db, WS, ME)).folders.find(f => f.key === 'signals');
  assert.equal(signals.files.find(f => f.path === 'brain/signals/hiring-a-first-revops-lead.md')?.type, 'hiring');
  assert.equal((await listTree(db, WS, ME)).folders.find(f => f.key === 'pillars').files[0].type, undefined, 'only signals carry one');
});

test('a folder the team\'s agent starts shows in the tree and the map, after ours (GET-1472)', async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  await writeFile(db, WS, { path: 'brain/campaigns/q4-launch.md', text: '# Q4 launch\n\nWhat we ran.\n' }, ME);
  const tree = await listTree(db, WS, ME);
  const last = tree.folders.at(-1);
  assert.deepEqual([last.key, last.label, last.custom, last.files.map(f => f.path)], ['campaigns', 'Campaigns', true, ['brain/campaigns/q4-launch.md']]);
  assert.equal(folderKeyOf('brain/people/ana.md'), null, 'people/ is never a folder');
  assert.equal(folderKeyOf('brain/market/x.md'), null, 'an old layout folder is not one either');
});

test("an agent's change is its person's in the changelog, not Root's (GET-1525)", async () => {
  const db = memDb(seats());
  await migrateBrain(db, WS);
  // Dana's Claude on the MCP server: the API key's owner, as an agent.
  await writeFile(db, WS, { path: 'brain/objections/seats.md', text: '# Seats\n\nThey count seats.\n' }, { userId: 'u1', kind: 'agent' });
  // Root's own research and a key with no person stay Root.
  await writeFile(db, WS, { path: 'brain/objections/budget.md', text: '# Budget\n\nQ4 is closed.\n' }, { userId: 'u2', kind: 'system' });
  await writeFile(db, WS, { path: 'brain/objections/legal.md', text: '# Legal\n\nReview takes weeks.\n' }, { userId: null, kind: 'agent' });
  const log = await brainChangelog(db, WS, { userId: 'u1' });
  const by = (path) => log.find(c => c.path === path);
  assert.deepEqual([by('brain/objections/seats.md').author, by('brain/objections/seats.md').author_kind], ['Dana Whitlow', 'person']);
  assert.equal(by('brain/objections/budget.md').author, 'Root');
  assert.equal(by('brain/objections/legal.md').author, 'Root');
});
