// The written ICP, criterion by criterion, against the wins (GET-1858), and the CS team size field.
// Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writtenIcpCriteria, reviewWrittenIcp, writtenIcpSummary, frontMatter, loadWrittenIcpReview } from '../dist/services/icpWritten.mjs';
import { normaliseCsTeam, csTeamOf, csTeamObservation, csTeamText, CS_TEAM_PROPERTY } from '../dist/engineV2/csTeam.mjs';

const ICP = `---
section: icp
updated: 2025-11-03
sources:
  - "Notion: Who we sell to"
---
# Who we sell to

**B2B SaaS, Series B or later, 200 to 1,000 employees, with a Customer Success team of 10 or more and onboarding projects longer than 30 days.**

| Criterion | What we look for | Why |
|---|---|---|
| Size | 200 to 1,000 employees | Big enough |
| CS team | 10 or more people in Customer Success | Enough CSMs |
| Volume | 15 or more customers onboarding at the same time | Below that a spreadsheet works |

- Fewer than 5 new customers a quarter. Not enough volume.
`;

test('frontMatter reads the date and the sources', () => {
  const { meta, body } = frontMatter(ICP);
  assert.equal(meta.updated, '2025-11-03');
  assert.deepEqual(meta.sources, ['Notion: Who we sell to']);
  assert.match(body, /^# Who we sell to/);
  assert.deepEqual(frontMatter('# No front matter').meta, {});
});

test('writtenIcpCriteria reads size, CS team, funding and onboarding, the first statement of each', () => {
  const c = Object.fromEntries(writtenIcpCriteria(ICP).map(x => [x.key, x]));
  assert.deepEqual([c.size.min, c.size.max], [200, 1000]);
  assert.deepEqual([c.cs_team.min, c.cs_team.max], [10, null]);
  assert.equal(c.funding.stage, 'Series B or later');
  assert.equal(c.onboarding.days, 30);
  assert.match(c.size.text, /200 to 1,000 employees/);
  // Other phrasings, and nothing stated is nothing read.
  assert.deepEqual(writtenIcpCriteria('Teams of 500+ employees with a CS team of 8+').map(x => [x.key, x.min, x.max]), [['size', 500, null], ['cs_team', 8, null]]);
  assert.deepEqual(writtenIcpCriteria('Startups under 50 people').map(x => [x.key, x.min, x.max]), [['size', null, 50]]);
  assert.deepEqual(writtenIcpCriteria('# ICP\nAgencies that love spreadsheets.'), []);
});

test('reviewWrittenIcp counts wins that meet each criterion; unknown is never counted either way', () => {
  const criteria = writtenIcpCriteria(ICP);
  const wins = [
    { name: 'Kestrel', headcount: 90, cs_team: 3 },
    { name: 'Pinewood', headcount: { min: 100, max: 150 }, cs_team: { min: 3, max: 4 } },
    { name: 'Alder', headcount: 420, cs_team: 14 },
    { name: 'Marlow', headcount: null, cs_team: null },
  ];
  const r = Object.fromEntries(reviewWrittenIcp({ criteria, wins }).map(x => [x.key, x]));
  assert.deepEqual([r.size.meets, r.size.misses, r.size.below, r.size.above, r.size.unknown], [1, 2, 2, 0, 1]);
  assert.equal(r.size.meets + r.size.misses + r.size.unknown, 4);
  assert.deepEqual(r.size.range_of_wins, { min: 90, max: 420 });
  assert.deepEqual([r.cs_team.meets, r.cs_team.misses, r.cs_team.unknown], [1, 2, 1]);
  assert.equal(r.cs_team.deals.find(d => d.name === 'Pinewood').value, '3-4');
  assert.equal(r.cs_team.deals.find(d => d.name === 'Marlow').meets, null);
  assert.equal(r.cs_team.meets_pct, 33.3);
  assert.deepEqual([r.funding.checkable, r.funding.unknown], [false, 4]);
  const lines = writtenIcpSummary(Object.values(r));
  assert.ok(lines.some(l => l.startsWith('Company size: the ICP says 200 to 1,000 employees; 1 of 4 wins meet it, 2 below, 1 with nothing on record')));
  const none = writtenIcpSummary(reviewWrittenIcp({ criteria, wins: [{ name: 'Quay', headcount: null, cs_team: null }] }));
  assert.ok(none.some(l => l === 'Customer Success team: the ICP says 10 or more people in CS; none of the 1 wins has it on record, so it cannot be checked yet.'));
});

test('loadWrittenIcpReview reads the file, the wins, their headcount and their CS team', async () => {
  const rows = {
    workspace_context_files: [{ workspace_id: 'w', path: 'brain/icp/core.md', body: ICP, created_at: '2026-12-03T00:00:00Z' }],
    deal_outcomes: [{ workspace_id: 'w', entity_id: 'c1', outcome: 'won', closed_at: '2026-10-01' }, { workspace_id: 'w', entity_id: 'c2', outcome: 'won', closed_at: '2026-11-01' }, { workspace_id: 'w', entity_id: 'c3', outcome: 'lost', closed_at: '2026-11-01' }],
    claims: [{ workspace_id: 'w', entity_id: 'c1', property: 'headcount', value: 90, invalid_at: null }],
    observations: [
      { id: 'o1', workspace_id: 'w', entity_id: 'c1', property: CS_TEAM_PROPERTY, kind: 'state', value: 3, owner_user_id: null, observed_at: '2026-09-01' },
      { id: 'o2', workspace_id: 'w', entity_id: 'c2', property: CS_TEAM_PROPERTY, kind: 'state', value: 40, owner_user_id: 'u-private', observed_at: '2026-09-01' },
    ],
    companies: [{ workspace_id: 'w', id: 'c1', name: 'Kestrel' }, { workspace_id: 'w', id: 'c2', name: 'Pinewood' }],
  };
  const db = { from: (t) => {
    const f = []; const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (c, v) => (f.push(r => r[c] === v), q), in: (c, vs) => (f.push(r => vs.includes(r[c])), q), is: (c, v) => (f.push(r => (r[c] ?? null) === v), q),
      then: (res) => res({ data: (rows[t] ?? []).filter(r => f.every(fn => fn(r))), error: null }),
    }; return q; } };
  const out = await loadWrittenIcpReview(db, 'w');
  assert.equal(out.written_at, '2025-11-03');
  assert.deepEqual(out.source, ['Notion: Who we sell to']);
  assert.equal(out.wins, 2);
  const cs = out.criteria.find(c => c.key === 'cs_team');
  assert.deepEqual(cs.deals.map(d => [d.name, d.value]), [['Kestrel', 3], ['Pinewood', null]], 'a value kept private is never read');
  const size = out.criteria.find(c => c.key === 'size');
  assert.deepEqual([size.below, size.unknown], [1, 1]);
});

test('the CS team field: a count today on a company fact, never too big, as words', () => {
  assert.equal(normaliseCsTeam(3), 3);
  assert.deepEqual(normaliseCsTeam('3-4'), { min: 3, max: 4 });
  assert.equal(normaliseCsTeam(9000), null);
  assert.equal(normaliseCsTeam('a few'), null);
  assert.equal(csTeamOf({ kind: 'learned', about: 'c:Kestrel', cs_team: 3 }), 3);
  assert.equal(csTeamOf({ kind: 'learned', about: 'p1', cs_team: 3 }), null);
  assert.equal(csTeamOf({ kind: 'ours', about: 'c:Kestrel', cs_team: 3 }), null);
  const o = csTeamObservation({ workspaceId: 'w', entityId: 'c1', value: 3, sourceRef: 'source://m/1', observedAt: '2026-09-01' });
  assert.deepEqual([o.property, o.kind, o.externalId], [CS_TEAM_PROPERTY, 'state', 'cs_team:source://m/1:c1']);
  assert.equal(csTeamText(3), '3 people in CS');
  assert.equal(csTeamText({ min: 3, max: 4 }), '3-4 people in CS');
});
