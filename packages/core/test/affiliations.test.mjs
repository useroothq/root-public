// GET-1359: memory knows when someone leaves or moves. The pure parts: reading the "job" object off the
// topics reply, resolving people and companies, folding the change log per viewer, the labels and the
// marks downstream. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normJob, jobEvents, companyKey, resolvePerson, resolveCompany, affiliationRows, foldAffiliations, affiliationLabel,
  departed, markLeft, departureContext, recordJobChanges, loadAffiliations,
} from '../src/memory/affiliations.mjs';
import { parseAssign, buildAssignPrompt, buildTopicSummaryPrompt } from '../src/memory/topics.mjs';

const WS = 'ws-1';
const RECORDS = [
  { id: 'p-rhea', name: 'Rhea Calder', kind: 'person' },
  { id: 'p-tomas', name: 'Tomas Vire', kind: 'person' },
  { id: 'p-tomas2', name: 'Tomas Okafor', kind: 'person' },
  { id: 'c-harbor', name: 'Harborline', kind: 'company', domain: 'harborline.example' },
  { id: 'c-fern', name: 'Fernpoint Labs', kind: 'company', domain: 'fernpoint.example' },
];

test('a job change is read only when it names a person, a known change and a company', () => {
  assert.deepEqual(normJob({ person: 'Rhea Calder', change: 'Left', company: 'Harborline', role: 'co-founder' }),
    { person: 'Rhea Calder', change: 'left', company: 'Harborline', to: null, role: 'co-founder', was: null });
  assert.equal(normJob({ person: 'Rhea Calder', change: 'retired', company: 'Harborline' }), null);
  assert.equal(normJob({ person: '', change: 'left', company: 'Harborline' }), null);
  assert.equal(normJob({ person: 'Rhea Calder', change: 'left' }), null);
  assert.deepEqual(normJob({ person: 'Rhea', change: 'moved', to: 'Fernpoint Labs' })?.to, 'Fernpoint Labs');
  assert.equal(normJob(null), null);
});

test('moving is leaving one company and joining the next; a role change keeps them there', () => {
  assert.deepEqual(jobEvents({ change: 'moved', company: 'Harborline', to: 'Fernpoint Labs', role: 'CTO', was: 'co-founder' }).map(e => [e.company, e.change, e.status, e.role]),
    [['Harborline', 'left', 'former', 'co-founder'], ['Fernpoint Labs', 'joined', 'current', 'CTO']]);
  assert.deepEqual(jobEvents({ change: 'role', company: 'Harborline', role: 'advisor', was: 'co-founder' }),
    [{ company: 'Harborline', change: 'role', status: 'current', role: 'advisor', previous_role: 'co-founder' }]);
  assert.deepEqual(jobEvents({ change: 'left', company: 'Harborline', role: null, was: 'co-founder' })[0].role, 'co-founder');
});

test('company keys drop punctuation and legal suffixes', () => {
  assert.equal(companyKey('Harborline, Inc.'), 'harborline');
  assert.equal(companyKey('Fernpoint Labs GmbH'), 'fernpoint labs');
  assert.equal(companyKey(''), '');
});

test('a person resolves to the record the fact is on, one it names, or the single full-name match; never a guess', () => {
  assert.equal(resolvePerson('Rhea', { self: RECORDS[0], records: RECORDS }), 'p-rhea');
  assert.equal(resolvePerson('Tomas', { self: RECORDS[0], records: RECORDS, linked: ['p-tomas'] }), 'p-tomas');
  assert.equal(resolvePerson('Tomas', { self: RECORDS[0], records: RECORDS }), null);                 // two Tomases, none named
  assert.equal(resolvePerson('Tomas Okafor', { self: RECORDS[3], records: RECORDS }), 'p-tomas2');
  assert.equal(resolvePerson('Iris Noor', { records: RECORDS }), null);
  assert.equal(resolveCompany('Harborline Inc', { records: RECORDS }), 'c-harbor');
  assert.equal(resolveCompany('fernpoint', { records: RECORDS }), 'c-fern');                        // the domain's stem
  assert.equal(resolveCompany('Lumen', { records: RECORDS }), null);
});

test('the topics reply carries a job change, also on a fact with no lasting topic', () => {
  const facts = [{ id: 'f1', said_at: '2026-11-10', content: 'x' }, { id: 'f2', said_at: '2026-11-11', content: 'y' }];
  const reply = JSON.stringify({ facts: [
    { n: 1, about: 'other', who: 'Rhea Calder', topics: ['Team'], job: { person: 'Rhea Calder', change: 'left', company: 'Harborline', role: 'co-founder' } },
    { n: 2, topics: [], job: { person: 'Tomas Vire', change: 'joined', company: 'Fernpoint Labs', role: 'advisor' } },
  ] });
  const out = parseAssign(reply, facts, [{ name: 'Team' }]);
  assert.equal(out.assignments[0].job.change, 'left');
  assert.deepEqual(out.assignments[1].names, []);
  assert.equal(out.assignments[1].job.company, 'Fernpoint Labs');
  assert.match(buildAssignPrompt({ subject: 'Rhea Calder', facts, topics: [], company: 'Harborline' }), /## Job changes[\s\S]*company "Harborline"/);
});

test('rows copy the fact\'s privacy: a change heard on a private call is its owner\'s', () => {
  const rows = affiliationRows(WS, { personId: 'p-rhea', job: normJob({ person: 'Rhea', change: 'moved', company: 'Harborline', to: 'Fernpoint Labs' }),
    fact: { id: 'f9', said_at: '2026-11-14T10:00:00Z', metadata: { visibility: 'personal', owner_user_id: 'u-2' } }, resolve: (n) => resolveCompany(n, { records: RECORDS }) });
  assert.deepEqual(rows.map(r => [r.company_entity_id, r.change, r.status, r.visibility, r.owner_user_id]),
    [['c-harbor', 'left', 'former', 'personal', 'u-2'], ['c-fern', 'joined', 'current', 'personal', 'u-2']]);
});

const row = (o) => ({ person_entity_id: 'p-rhea', company_key: 'harborline', company_name: 'Harborline', company_entity_id: 'c-harbor', visibility: 'shared', owner_user_id: null, role: null, previous_role: null, created_at: o.said_at, ...o });

test('where someone stands is the newest SAID change, whatever order it was read in', () => {
  const rows = [
    row({ change: 'left', status: 'former', role: 'co-founder', said_at: '2026-11-14', source_claim_id: 'f2' }),
    row({ change: 'joined', status: 'current', role: 'co-founder', said_at: '2025-03-01', source_claim_id: 'f1' }),   // imported late
  ];
  const [a] = foldAffiliations(rows).get('p-rhea');
  assert.equal(a.status, 'former');
  assert.equal(a.started_at, '2025-03-01');
  assert.equal(a.ended_at, '2026-11-14');
  assert.equal(a.source.claim_id, 'f2');
  assert.equal(affiliationLabel(a), 'Former co-founder · left Nov 2026');
});

test('a viewer who may not see the private change still sees them as current', () => {
  const rows = [
    row({ change: 'joined', status: 'current', role: 'co-founder', said_at: '2025-03-01', source_claim_id: 'f1' }),
    row({ change: 'left', status: 'former', said_at: '2026-11-14', source_claim_id: 'f2', visibility: 'personal', owner_user_id: 'u-2' }),
  ];
  const canSee = (viewer) => (v) => v.visibility !== 'personal' || v.owner_user_id === viewer;
  assert.equal(foldAffiliations(rows, canSee('u-1')).get('p-rhea')[0].status, 'current');
  assert.equal(foldAffiliations(rows, canSee('u-2')).get('p-rhea')[0].status, 'former');
});

test('a role change reads as the new role, since when; Key people mark only who left the topic\'s company', () => {
  const rows = [
    row({ change: 'role', status: 'current', role: 'advisor', previous_role: 'co-founder', said_at: '2026-11-02', source_claim_id: 'f3' }),
    row({ person_entity_id: 'p-tomas', change: 'left', status: 'former', said_at: '2026-10-01', source_claim_id: 'f4' }),
    row({ person_entity_id: 'p-iris', company_key: 'fernpoint labs', company_name: 'Fernpoint Labs', change: 'left', status: 'former', said_at: '2026-10-01', source_claim_id: 'f5' }),
  ];
  const folded = foldAffiliations(rows);
  assert.equal(affiliationLabel(folded.get('p-rhea')[0]), 'Advisor · since Nov 2026');
  assert.deepEqual([...departed(folded).keys()].sort(), ['p-iris', 'p-tomas']);
  const points = [{ id: 'b1', from: [{ id: 'p-rhea' }, { id: 'p-tomas' }, { id: 'p-iris' }] }];
  const marked = markLeft(points, folded, 'Harborline')[0].from;
  assert.deepEqual(marked.map(f => !!f.left), [false, true, false]);
  assert.equal(points[0].from[1].left, undefined);   // pure
  const ctx = departureContext(folded, new Map([['p-rhea', 'Rhea Calder'], ['p-tomas', 'Tomas Vire']]));
  assert.deepEqual(ctx.map(d => [d.person, d.change]), [['Rhea Calder', 'role'], ['Tomas Vire', 'left']]);
});

test('the topic page writer is told who left, and that what they decided stays', () => {
  const prompt = buildTopicSummaryPrompt({ topic: 'Harborline', beliefs: [{ text: 'Rhea runs onboarding', last_said_at: '2026-10-01' }],
    departures: [{ person: 'Rhea Calder', company: 'Harborline', change: 'left', role: 'co-founder', at: '2026-11-14' }] });
  assert.match(prompt, /\[2026-11-14\] Rhea Calder left Harborline \(was co-founder\)/);
  assert.match(prompt, /What they decided, said or built before they left still holds/);
  assert.doesNotMatch(buildTopicSummaryPrompt({ topic: 'X', beliefs: [] }), /People who left/);
});

// A small client: just what recordJobChanges and loadAffiliations call.
function fakeDb({ missing = false } = {}) {
  const t = { entity_affiliations: [] };
  const from = (name) => {
    const f = [];
    const q = {
      select() { return q; }, eq(c, v) { f.push(r => r[c] === v); return q; }, is(c, v) { f.push(r => (r[c] ?? null) === v); return q; },
      in(c, vs) { f.push(r => vs.includes(r[c])); return q; }, limit() { return q; },
      upsert(rows, opts) {
        if (missing) return Promise.resolve({ error: { code: 'PGRST205', message: "Could not find the table 'public.entity_affiliations' in the schema cache" } });
        const keys = opts.onConflict.split(',');
        for (const r of rows) if (!t[name].some(x => keys.every(k => x[k] === r[k]))) t[name].push({ id: `a${t[name].length + 1}`, ...r });
        return Promise.resolve({ error: null });
      },
      then(res) { return Promise.resolve(missing ? { data: null, error: { code: '42P01', message: 'relation "entity_affiliations" does not exist' } } : { data: t[name].filter(r => f.every(fn => fn(r))), error: null }).then(res); },
    };
    return q;
  };
  return { t, from };
}

test('job changes are written once, however often the fact is read', async () => {
  const db = fakeDb();
  const batch = [{ id: 'f1', said_at: '2026-11-14', metadata: {} }];
  const assignments = [{ id: 'f1', names: ['Team'], job: normJob({ person: 'Rhea Calder', change: 'left', company: 'Harborline', role: 'co-founder' }) }];
  assert.equal(await recordJobChanges(db, WS, { batch, assignments, records: RECORDS }), 1);
  await recordJobChanges(db, WS, { batch, assignments, records: RECORDS });
  assert.equal(db.t.entity_affiliations.length, 1);
  const r = db.t.entity_affiliations[0];
  assert.deepEqual([r.person_entity_id, r.company_entity_id, r.status, r.source_claim_id, r.visibility], ['p-rhea', 'c-harbor', 'former', 'f1', 'shared']);
  assert.equal((await loadAffiliations(db, WS, { personIds: ['p-rhea'] })).length, 1);
});

test('before the migration, job changes do nothing and nothing fails', async () => {
  const db = fakeDb({ missing: true });
  const assignments = [{ id: 'f1', names: [], job: normJob({ person: 'Rhea Calder', change: 'left', company: 'Harborline' }) }];
  assert.equal(await recordJobChanges(db, WS, { batch: [{ id: 'f1', said_at: '2026-11-14' }], assignments, records: RECORDS }), 0);
  assert.deepEqual(await loadAffiliations(db, WS, { personIds: ['p-rhea'] }), []);
  assert.deepEqual(await loadAffiliations(db, WS), []);
});

test('a job change about nobody we know is not filed', async () => {
  const db = fakeDb();
  const assignments = [{ id: 'f1', names: [], job: normJob({ person: 'Tomas', change: 'left', company: 'Harborline' }) }];
  assert.equal(await recordJobChanges(db, WS, { batch: [{ id: 'f1', said_at: '2026-11-14' }], assignments, records: RECORDS }), 0);
});
