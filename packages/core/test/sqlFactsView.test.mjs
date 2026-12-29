// The SQL facts view (GET-1839) on a real, throwaway Postgres, through run_readonly_sql as an agent's
// query runs: one row per live fact, linked to its person, account and deal and the deal's outcome; the
// bookkeeping that shares the claims table left out; personal facts out for everyone; a short quote only
// from a business conversation; and a member held to their book sees only their book's facts, with a
// linked record outside it as null. Read from supabase/schema.sql, so a fresh install has the view.
//
// Opt-in, because it needs Docker and takes a while: SQL_VIEWS_TEST=1 node --test packages/core/test/sqlFactsView.test.mjs
// Same image as scripts/check-schema-baseline.sh. Never connects to any Supabase project.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const on = process.env.SQL_VIEWS_TEST === '1' && spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
const skip = !on && 'set SQL_VIEWS_TEST=1 with Docker';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NAME = `sql-facts-${process.pid}`;
const IMAGE = process.env.PG_IMAGE || 'pgvector/pgvector:pg17';

const psql = (sql) => execFileSync('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'f', '-q', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1'],
  { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const file = (path) => execFileSync('docker', ['exec', '-i', NAME, 'psql', '-U', 'postgres', '-d', 'f', '-q', '-X', '-v', 'ON_ERROR_STOP=1', '-f', `/repo/${path}`], { encoding: 'utf8' });

const WS = '11111111-1111-4111-8111-111111111111';
const WS2 = '11111111-1111-4111-8111-222222222222';
const MEMBER = '55555555-5555-4555-8555-555555555555';
const CO = 'a0000000-0000-4000-8000-00000000000a';     // Harborline: one deal, lost
const CO2 = 'a0000000-0000-4000-8000-00000000000b';    // Fernpoint: no deal
const P = 'd0000000-0000-4000-8000-00000000000d';      // Dana Whitlock at Harborline
const P2 = 'd0000000-0000-4000-8000-00000000000e';     // a teammate's personal record at Harborline
const P3 = 'd0000000-0000-4000-8000-00000000000f';     // Theo Marsh at Fernpoint
const D = 'c0000000-0000-4000-8000-00000000000c';      // Harborline renewal
const O1 = 'b0000000-0000-4000-8000-000000000001';     // the call, filed to the deal
const OTHER = 'a0000000-0000-4000-8000-0000000000ff';  // another workspace's company
const F = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const LONG = 'Honestly the setup took our team three full weeks and we still have two reps who never logged in, which is not what we were promised at the start at all.';
const SHORT = 'Honestly the setup took our team three full weeks and we still have two reps who never logged in, which is not what we were…'; // shortQuote's own answer

const j = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`;
const claim = (id, entity, property, value, extra = '') =>
  `insert into claims (id, workspace_id, entity_id, property, value, confidence, epistemic_class, valid_from, supporting_observation_ids${extra ? ', invalid_at' : ''})
   values ('${id}', '${WS}', '${entity}', '${property}', ${j(value)}, 0.9, 'observed', '2026-11-02T10:00:00Z', '{${property.startsWith('note.') && entity === P ? O1 : ''}}'${extra ? `, ${extra}` : ''});`;
const scalar = (entity, property, value) => claim(crypto.randomUUID(), entity, property, value);
const note = (id, entity, category, content, metadata = {}, extra = '') =>
  claim(id, entity, `note.${id}`, { category, content, source: 'signal_extraction', metadata }, extra);
const business = { engine: 'v2', source_ref: 'source://fireflies/harborline-1', conversation_class: 'business', visibility: 'shared', speaker: 'Dana Whitlock' };

// One SELECT through the real entry point. Returns rows as objects.
function run(query, { member = 'null', book = 'null', hidden = 'null', ws = WS } = {}) {
  const out = JSON.parse(psql(`select public.run_readonly_sql('${ws}', $q$${query}$q$, 1000, ${member}, ${book}, ${hidden});`));
  if (out.error) throw new Error(`${out.error.sqlstate}: ${out.error.message}`);
  return out.rows.map(r => Object.fromEntries(out.columns.map((c, i) => [c, r[i]])));
}
const uuids = (ids) => `array[${ids.map(i => `'${i}'`).join(', ')}]::uuid[]`;

before(() => {
  if (!on) return;
  execFileSync('docker', ['run', '-d', '--name', NAME, '--tmpfs', '/var/lib/postgresql/data:rw,size=2g', '-e', 'POSTGRES_PASSWORD=postgres', '-v', `${ROOT}:/repo:ro`, IMAGE]);
  const ready = () => spawnSync('docker', ['exec', NAME, 'pg_isready', '-U', 'postgres', '-q']).status === 0;
  const wait = () => { for (let i = 0; i < 120 && !ready(); i++) spawnSync('sleep', ['1']); };
  wait(); spawnSync('sleep', ['3']); wait();
  execFileSync('docker', ['exec', NAME, 'psql', '-U', 'postgres', '-q', '-c', 'create database f']);
  file('supabase/bare-postgres-shims.sql');
  file('supabase/schema.sql');
  psql(`
    insert into teams (id, name) values ('22222222-2222-4222-8222-222222222222', 't');
    insert into workspaces (id, team_id, name) values ('${WS}', '22222222-2222-4222-8222-222222222222', 'Lumen'), ('${WS2}', '22222222-2222-4222-8222-222222222222', 'Other');
    insert into entities (id, workspace_id, type) values ('${CO}', '${WS}', 'company'), ('${CO2}', '${WS}', 'company'), ('${P}', '${WS}', 'person'),
      ('${P2}', '${WS}', 'person'), ('${P3}', '${WS}', 'person'), ('${D}', '${WS}', 'deal'), ('${OTHER}', '${WS2}', 'company');
    insert into relationships (workspace_id, from_entity_id, to_entity_id, type) values
      ('${WS}', '${P}', '${CO}', 'works_at'), ('${WS}', '${P2}', '${CO}', 'works_at'), ('${WS}', '${P3}', '${CO2}', 'works_at'), ('${WS}', '${D}', '${CO}', 'belongs_to');
    insert into observations (id, workspace_id, entity_id, kind, property, value, source, method, observed_at, ingested_at)
      values ('${O1}', '${WS}', '${P}', 'event', 'interaction.meeting_held', '{}', 'fireflies', 'sync', '2026-11-02T10:00:00Z', '2026-11-02T12:00:00Z');
    insert into observation_deals (workspace_id, observation_id, deal_entity_id, source) values ('${WS}', '${O1}', '${D}', 'human');

    ${scalar(CO, 'name', 'Harborline')} ${scalar(CO, 'domain', 'harborline.example')} ${scalar(CO, 'headcount', { min: 100, max: 150 })}
    ${scalar(CO2, 'name', 'Fernpoint')}
    ${scalar(P, 'first_name', 'Dana')} ${scalar(P, 'last_name', 'Whitlock')} ${scalar(P, 'job_title', 'VP Sales')}
    ${scalar(P3, 'first_name', 'Theo')} ${scalar(P3, 'last_name', 'Marsh')}
    ${scalar(D, 'name', 'Harborline renewal')} ${scalar(D, 'stage', 'Closed lost')} ${scalar(D, 'status', { value: 'lost' })}
    ${scalar(P, 'pipeline_stage', 'evaluating')} ${scalar(P, 'noema.read', { at: '2026-11-02' })}

    ${note(F(1), P, 'pain', 'Setup took three weeks and two reps never logged in.', { ...business, quote: LONG, voiced_by_contact_id: P })}
    ${note(F(2), CO2, 'objection', 'Wants a lower price before signing.', { source_ref: 'gmail:thread-7', signal_type: 'email_reply', conversation_class: 'personal', visibility: 'shared', quote: 'Your price is too high.', voiced_by_contact_id: P3, status: 'open' })}
    ${note(F(3), P, 'goal', 'Wants to coach their own kid’s team.', { ...business, visibility: 'personal', owner_user_id: MEMBER })}
    ${note(F(4), P, 'general', 'Transcript of the call', { doc_type: 'transcript', ...business })}
    ${note(F(5), P, 'budget', 'Budget is 40k.', business, `'2026-11-03T10:00:00Z'`)}
    ${note(F(6), P, 'our_commitment', 'We will send the security review by Friday.', { ...business, side: 'ours', speaker: 'Avery Lund' })}
    ${note(F(11), P2, 'pain', 'Hates the dashboard.', business)}
    ${note(F(12), P, 'authority', 'Dana signs off on anything under 50k.', { ...business, role: 'champion', voiced_by_contact_id: P })}
    ${note(F(13), CO, 'competitor', 'Also looking at Halvara.', { ...business, entity: 'Halvara' })}
    ${note(F(14), CO, 'general', 'Linked this meeting by transcript speaker name.', { flag: 'speaker_name_link' })}
    ${claim(F(7), CO, 'action_item.send_security_review', { title: 'Send the security review', status: 'open', owner_kind: 'user', owner_name: 'Avery Lund', deal_id: D, source_id: 'source://fireflies/harborline-1' })}
    ${claim(F(8), D, 'deal.close_record', { outcome: 'lost', rep_reason: 'Budget cut', path: ['objection_raised', 'went_quiet'], events: [] })}
    ${claim(F(9), D, 'deal.primary_reason', { outcome: 'lost', reason_kind: 'competitor', reason_label: 'Went with a competitor', competitor: { name: 'Halvara', entity_id: null, brain_file: null }, text: 'They chose Halvara for the reporting module.', quote: LONG, claim_id: F(1), source_ref: 'source://fireflies/harborline-1', said_at: '2026-11-20T15:00:00.000Z' })}
    insert into claims (id, workspace_id, entity_id, property, value, confidence, epistemic_class) values ('${F(10)}', '${WS2}', '${OTHER}', 'note.x', ${j({ category: 'pain', content: 'Not ours.', metadata: {} })}, 0.9, 'observed');
  `);
});
after(() => { if (on) spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' }); });

test('one row per live fact; bookkeeping, state, personal, documents and other workspaces left out', { skip }, () => {
  const ids = run('select fact_id from facts order by fact_id').map(r => r.fact_id);
  assert.deepEqual(ids, [F(1), F(2), F(6), F(7), F(8), F(9), F(11), F(12), F(13)]);
});

test('a fact is linked to its person, account, deal and the deal\'s outcome', { skip }, () => {
  const [r] = run(`select * from facts where fact_id = '${F(1)}'`);
  assert.equal(r.entity_type, 'person');
  assert.equal(r.person_id, P);
  assert.equal(r.person_name, 'Dana Whitlock');
  assert.equal(r.account_id, CO);
  assert.equal(r.account_name, 'Harborline');
  assert.equal(r.account_domain, 'harborline.example');
  assert.equal(r.account_headcount, 125);
  assert.equal(r.deal_id, D);
  assert.equal(r.deal_link, 'filed');
  assert.equal(r.deal_name, 'Harborline renewal');
  assert.equal(r.deal_stage, 'Closed lost');
  assert.equal(r.deal_outcome, 'lost');
  assert.equal(r.category, 'pain');
  assert.equal(r.fact, 'Setup took three weeks and two reps never logged in.');
  assert.equal(r.side, 'them');
  assert.equal(r.speaker_id, P);
  assert.equal(r.speaker_name, 'Dana Whitlock');
  assert.equal(r.speaker_title, 'VP Sales');
  assert.equal(r.speaker_role, 'champion');
  assert.equal(r.source_kind, 'call');
  assert.equal(r.source_ref, 'source://fireflies/harborline-1');
  assert.equal(r.said_at.slice(0, 10), '2026-11-02');
  assert.equal(r.filed_at.slice(0, 13), '2026-11-02T12');
  assert.equal(r.confidence, 0.9);
});

test('the deal is found four ways, and says which', { skip }, () => {
  const rows = Object.fromEntries(run('select fact_id, deal_id, deal_link from facts').map(r => [r.fact_id, r]));
  assert.equal(rows[F(8)].deal_link, 'on_deal');
  assert.equal(rows[F(1)].deal_link, 'filed');
  assert.equal(rows[F(7)].deal_link, 'task');
  assert.equal(rows[F(13)].deal_link, 'only_deal', 'the account has one deal');
  assert.equal(rows[F(13)].deal_id, D);
  assert.equal(rows[F(2)].deal_id, null, 'Fernpoint has no deal');
});

test('a short quote only from a business conversation; a main loss reason follows the fact it quotes', { skip }, () => {
  const rows = Object.fromEntries(run('select fact_id, quote, source_kind, status, competitor, label, category, fact, side from facts').map(r => [r.fact_id, r]));
  assert.equal(rows[F(1)].quote, SHORT);
  assert.equal(rows[F(2)].quote, null, 'a conversation that was not business keeps its words');
  assert.equal(rows[F(2)].source_kind, 'email');
  assert.equal(rows[F(2)].status, 'open');
  assert.equal(rows[F(9)].quote, SHORT);
  assert.equal(rows[F(9)].category, 'primary_reason');
  assert.equal(rows[F(9)].competitor, 'Halvara');
  assert.equal(rows[F(9)].label, 'Went with a competitor');
  assert.equal(rows[F(9)].source_kind, 'root');
  assert.equal(rows[F(13)].competitor, 'Halvara');
  assert.equal(rows[F(8)].fact, 'Lost: Budget cut');
  assert.equal(rows[F(8)].label, 'objection_raised > went_quiet');
  assert.equal(rows[F(7)].category, 'action_item');
  assert.equal(rows[F(7)].side, 'ours');
  assert.equal(rows[F(6)].side, 'ours');
});

test('the questions it is for are one GROUP BY', { skip }, () => {
  assert.deepEqual(run(`select competitor, count(distinct deal_id)::int as lost from facts
    where category = 'primary_reason' and deal_outcome = 'lost' group by 1`), [{ competitor: 'Halvara', lost: 1 }]);
  assert.deepEqual(run(`select account_name, count(*)::int as n from facts where category in ('pain', 'objection') and side = 'them'
    group by 1 order by 1`), [{ account_name: 'Fernpoint', n: 1 }, { account_name: 'Harborline', n: 2 }]);
});

test('a member held to a book sees its facts only, and a linked record outside it as null', { skip }, () => {
  // Harborline and Dana are in the book; the deal, Fernpoint and Theo are not.
  const rows = run('select fact_id, deal_id, deal_name, deal_outcome, account_name from facts order by fact_id',
    { member: `'${MEMBER}'`, book: uuids([CO, P, P2]) });
  assert.deepEqual(rows.map(r => r.fact_id), [F(1), F(6), F(7), F(11), F(12), F(13)]);
  const f1 = rows.find(r => r.fact_id === F(1));
  assert.equal(f1.deal_id, null);
  assert.equal(f1.deal_name, null);
  assert.equal(f1.deal_outcome, null);
  assert.equal(f1.account_name, 'Harborline');
  // Someone else's personal record is out, whatever the book.
  const all = run('select fact_id from facts', { member: `'${MEMBER}'`, hidden: uuids([P2]) }).map(r => r.fact_id);
  assert.ok(!all.includes(F(11)));
  assert.ok(all.includes(F(1)));
});

test('the view is read through its checks only: no raw table, no other workspace', { skip }, () => {
  assert.throws(() => run('select count(*) from claims'), /not one of|NSQ02|42501|permission|does not exist/);
  assert.deepEqual(run('select count(*)::int as n from facts', { ws: WS2 }), [{ n: 1 }]);
});
