// The reader sees the promises already made to an account and the known companies and people the
// conversation names (GET-1900). Invented names only (Harborline is us; Fernpoint and Wyndrel Data are
// accounts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickKnown, renderKnown, renderPromises, KNOWN_MAX } from '../src/engineV2/known.mjs';
import { buildReadPrompt } from '../src/engineV2/prompts.mjs';
import { checkItems, applyChanges } from '../src/engineV2/check.mjs';
import { transcriptOf, rosterFor, toLines } from '../src/engineV2/lines.mjs';

const COMPANIES = [
  { id: 'co-fern', name: 'Fernpoint', domain: 'fernpoint.example', industry: 'Logistics software' },
  { id: 'co-wyn', name: 'Wyndrel Data', domain: 'wyndrel.example', industry: null },
  { id: 'co-kes1', name: 'Kestrel Labs', domain: 'kestrel-labs.example' },
  { id: 'co-kes2', name: 'Kestrel Freight', domain: 'kestrel-freight.example' },
  { id: 'co-data', name: 'Data', domain: 'data.example' },
];
const PEOPLE = [
  { id: 'p-dana', first_name: 'Dana', last_name: 'Whitlow', email: 'dana@fernpoint.example', job_title: 'Head of Ops', company: 'Fernpoint', company_id: 'co-fern' },
  { id: 'p-ivo', first_name: 'Ivo', last_name: 'Marsh', email: 'ivo@wyndrel.example', job_title: 'CTO', company: 'Wyndrel Data', company_id: 'co-wyn' },
  { id: 'p-theo', first_name: 'Theo', last_name: 'Lind', email: 'theo@harborline.example', job_title: 'Founder', company: 'Harborline', company_id: null },
];
const MEMBERS = [{ name: 'Theo Lind', email: 'theo@harborline.example' }];

test('the picker finds names said whole, in the order they are said, with a role line', () => {
  const k = pickKnown('Fernpoint is moving fast. Ivo Marsh said the same about the pilot.', { companies: COMPANIES, people: PEOPLE, members: MEMBERS });
  assert.deepEqual(k.map(x => [x.ref, x.id, x.kind, x.match]), [['k1', 'co-fern', 'company', 'name'], ['k2', 'p-ivo', 'person', 'name']]);
  assert.equal(k[0].role, 'Logistics software');
  assert.equal(k[1].role, 'CTO at Wyndrel Data');
  assert.equal(renderKnown(k), 'k1 Fernpoint · company · Logistics software\nk2 Ivo Marsh · person · CTO at Wyndrel Data');
});

test('a short company name counts only when exactly one company starts with it', () => {
  const k = pickKnown('Wyndrel moved over last year. Kestrel never did.', { companies: COMPANIES, people: PEOPLE });
  assert.deepEqual(k.map(x => [x.id, x.match]), [['co-wyn', 'prefix']]);
  // Said whole, the whole name wins.
  assert.equal(pickKnown('Wyndrel, sorry, Wyndrel Data', { companies: COMPANIES })[0].match, 'name');
  // A lowercase common word is no name: "data" is not the company Data, "wyndrel" uncapitalised is nothing.
  assert.deepEqual(pickKnown('our data team, the wyndrel thing', { companies: COMPANIES }), []);
  assert.deepEqual(pickKnown('Data said yes', { companies: COMPANIES }).map(x => x.id), ['co-data']);
});

test('our own members and anyone excluded are never known; a first name needs their company named', () => {
  const text = 'Theo Lind and Dana Whitlow met. Later Ivo called.';
  assert.deepEqual(pickKnown(text, { companies: COMPANIES, people: PEOPLE, members: MEMBERS }).map(x => x.id), ['p-dana']);
  assert.deepEqual(pickKnown(text, { companies: COMPANIES, people: PEOPLE, members: MEMBERS, exclude: ['p-dana'] }).map(x => x.id), []);
  // "Dana from Fernpoint": her company is said, nobody else there is a Dana.
  assert.deepEqual(pickKnown('Dana from Fernpoint wants it.', { companies: COMPANIES, people: PEOPLE }).map(x => [x.id, x.match]), [['p-dana', 'first_name'], ['co-fern', 'name']]);
  // Two Danas at Fernpoint: neither.
  const two = [...PEOPLE, { id: 'p-dana2', first_name: 'Dana', last_name: 'Orrin', company: 'Fernpoint', company_id: 'co-fern' }];
  assert.deepEqual(pickKnown('Dana from Fernpoint wants it.', { companies: COMPANIES, people: two }).map(x => x.id), ['co-fern']);
});

test('someone on the call keeps their name: no namesake of theirs, and nobody by their first name or ours', () => {
  // The speaker labels say the attendee's whole name on every line. A namesake at another company is
  // not them, and is never listed as a known record for this call.
  const namesake = [...PEOPLE, { id: 'p-dana-b', first_name: 'Dana', last_name: 'Whitlow', company: 'Wyndrel Data', company_id: 'co-wyn' }];
  const call = 'Dana Whitlow: Hi, Dana Whitlow here.\nTheo Lind: Hi Dana.\nDana Whitlow: We looked at Wyndrel too.';
  assert.deepEqual(pickKnown(call, { companies: COMPANIES, people: namesake, members: MEMBERS, exclude: ['p-dana'] }).map(x => x.id), ['co-wyn']);
  // An attendee's first name, said all through the call, is never a third party's at a company named here.
  const ivoOnCall = [...PEOPLE, { id: 'p-ivo-guest', first_name: 'Ivo', last_name: 'Quaid', company: 'Fernpoint', company_id: 'co-fern' }];
  const call2 = 'Ivo Quaid: Wyndrel asked the same.\nTheo Lind: They did, Ivo.';
  assert.deepEqual(pickKnown(call2, { companies: COMPANIES, people: ivoOnCall, members: MEMBERS, exclude: ['p-ivo-guest'] }).map(x => x.id), ['co-wyn']);
  // Nor one of ours: "Theo" is our Theo, whoever else at Wyndrel Data is called Theo.
  const theoThere = [...PEOPLE, { id: 'p-theo-w', first_name: 'Theo', last_name: 'Brandt', company: 'Wyndrel Data', company_id: 'co-wyn' }];
  assert.deepEqual(pickKnown('Theo here. Wyndrel said yes.', { companies: COMPANIES, people: theoThere, members: MEMBERS }).map(x => x.id), ['co-wyn']);
});

test('a name two records share is left out; a confirmed alias counts', () => {
  const twins = [{ id: 'a', name: 'Alder Group' }, { id: 'b', name: 'Alder Group' }];
  assert.deepEqual(pickKnown('Alder Group signed', { companies: twins }), []);
  const k = pickKnown('the folks at WD said no', { companies: COMPANIES, aliases: [{ entity_id: 'co-wyn', spoken: 'WD' }] });
  assert.deepEqual(k, []);   // two letters is too short to be sure
  const k2 = pickKnown('the folks at Wynco said no', { companies: COMPANIES, aliases: [{ entity_id: 'co-wyn', spoken: 'Wynco' }] });
  assert.deepEqual(k2.map(x => [x.id, x.match, x.name]), [['co-wyn', 'alias', 'Wyndrel Data']]);
});

test('the picker lists at most 30, never the whole CRM', () => {
  const many = Array.from({ length: 50 }, (_, n) => ({ id: `c${n}`, name: `Harbor Account ${n}` }));
  const text = many.map(c => c.name).join(', ');
  const k = pickKnown(text, { companies: many });
  assert.equal(KNOWN_MAX, 30);
  assert.equal(k.length, 30);
  assert.equal(k[29].ref, 'k30');
  assert.deepEqual(pickKnown('', { companies: many }), []);
});

const BASE = { ourCompany: 'Harborline', whatWeSell: 'memory', sourceType: 'call', date: '2026-12-01', relationshipLine: 'a call', roster: 'p1 Dana', openItems: '', lines: 'L1 x' };

test('both blocks are in the prompt when given, and an empty input gives exactly today\'s prompt', () => {
  const today = buildReadPrompt(BASE);
  assert.deepEqual(buildReadPrompt({ ...BASE, promises: '', known: '' }), today);
  assert.doesNotMatch(today.system, /PROMISES WE ALREADY MADE|KNOWN \(/);
  const promises = renderPromises([{ id: 'pr1', deliverable: 'Jira sync, both ways', to: 'Dana Whitlow', by: 'end of March', when: '2027-03-31', on: '2026-11-02' }]);
  assert.equal(promises, 'pr1 Jira sync, both ways · to Dana Whitlow · by end of March (2027-03-31) · made 2026-11-02');
  const p = buildReadPrompt({ ...BASE, promises, known: 'k1 Wyndrel Data · company' });
  assert.match(p.system, /PROMISES WE ALREADY MADE TO THIS ACCOUNT[^\n]*\npr1 Jira sync/);
  assert.match(p.system, /"type": "updates", "of": "<id>"/);
  assert.match(p.system, /"type": "withdraws", "of": "<id>"/);
  assert.match(p.system, /KNOWN [^\n]*\nk1 Wyndrel Data · company/);
  // Everything else is unchanged around them.
  assert.equal(p.system.replace(/PROMISES WE ALREADY[\s\S]*?\nKNOWN[\s\S]*?never a guess\.\n/, ''), today.system);
});

const DOC = `Transcript ————

Theo Lind: Quick update on the Jira sync.
Dana Whitlow: Good, we need it.
Theo Lind: The Jira sync will be live by end of Q2 now, not March.
Theo Lind: And the Slack digest we talked about, we are not doing that after all.
Theo Lind: The Jira sync, tickets and status both ways, is still coming.
Dana Whitlow: Wyndrel moved over to you last year, right?`;

function setup() {
  const turns = transcriptOf(DOC);
  const { roster, refOf } = rosterFor(turns, [{ ref: 'p1', name: 'Dana Whitlow', side: 'them', company: 'Fernpoint' }, { ref: 'u1', name: 'Theo Lind', side: 'us' }]);
  return { lines: toLines(turns, refOf), roster };
}
const ON_FILE = [
  { id: 'pr1', deliverable: 'Jira sync: tickets and status, both ways', claim: 'claim-jira' },
  { id: 'pr2', deliverable: 'Slack digest', claim: 'claim-slack' },
];

test('checkItems: a promise may update a promise on file, our side may withdraw one, a repeat is dropped, an unknown id is not a change', () => {
  const { lines, roster } = setup();
  const { kept, dropped } = checkItems([
    { id: 'i1', kind: 'promise', about: 'p1', fact: 'Promised the Jira sync by end of Q2', quote: 'The Jira sync will be live by end of Q2 now', speaker: 'u1', lines: ['L3'],
      deliverable: 'Jira sync: tickets and status, both ways', by: 'end of Q2', change: { type: 'updates', of: 'pr1' } },
    { id: 'i2', kind: 'ours', about: 'p1', fact: 'Slack digest is no longer coming', quote: 'we are not doing that after all', speaker: 'u1', lines: ['L4'], change: { type: 'withdraws', of: 'pr2' } },
    { id: 'i3', kind: 'promise', about: 'p1', fact: 'Promised the Jira sync', quote: 'is still coming', speaker: 'u1', lines: ['L5'], deliverable: 'Jira sync: tickets and status, both ways' },
    { id: 'i4', kind: 'promise', about: 'p1', fact: 'Promised the Jira sync by Q2', quote: 'live by end of Q2', speaker: 'u1', lines: ['L3'], deliverable: 'Jira sync by Q2', change: { type: 'updates', of: 'pr9' } },
    // A buyer cannot withdraw our promise, and a learned fact cannot update one.
    { id: 'i5', kind: 'learned', about: 'p1', fact: 'Needs the sync', quote: 'we need it', speaker: 'p1', lines: ['L2'], change: { type: 'withdraws', of: 'pr1' } },
  ], { lines, roster, promises: ON_FILE });
  assert.deepEqual(kept.map(i => [i.id, i.kind, i.change?.type ?? null, i.change?.of ?? null]), [
    ['i1', 'promise', 'updates', 'pr1'], ['i2', 'ours', 'withdraws', 'pr2'], ['i4', 'promise', null, null], ['i5', 'learned', null, null],
  ]);
  assert.deepEqual(dropped.map(d => [d.item.id, d.reason]), [['i3', 'repeats promise pr1']]);
  // Without promises on file, nothing is a change of one.
  const none = checkItems([{ id: 'i1', kind: 'promise', about: 'p1', fact: 'Promised the sync', quote: 'live by end of Q2', speaker: 'u1', lines: ['L3'], deliverable: 'Jira sync', change: { type: 'updates', of: 'pr1' } }], { lines, roster });
  assert.equal(none.kept[0].change, undefined);
});

test('applyChanges marks a withdrawn promise and names the claim it is on file as', () => {
  const { open, events } = applyChanges(ON_FILE.map(p => ({ ...p, fact: p.deliverable })), [
    { id: 'i1', fact: 'Promised the Jira sync by end of Q2', change: { type: 'updates', of: 'pr1' } },
    { id: 'i2', fact: 'Slack digest is no longer coming', change: { type: 'withdraws', of: 'pr2' } },
  ], { date: '2026-12-01' });
  assert.deepEqual(open.map(o => [o.id, o.status]), [['pr1', 'replaced'], ['pr2', 'withdrawn']]);
  assert.deepEqual(events.map(e => [e.type, e.of, e.claim]), [['updates', 'pr1', 'claim-jira'], ['withdraws', 'pr2', 'claim-slack']]);
});

test('checkItems: a known ref resolves to that record; an unknown ref is still dropped, a bare name is left alone', () => {
  const { lines, roster } = setup();
  const known = [{ ref: 'k1', id: 'co-wyn', name: 'Wyndrel Data', kind: 'company', match: 'prefix' }, { ref: 'k2', id: 'p-ivo', name: 'Ivo Marsh', kind: 'person', match: 'name' }];
  const { kept, dropped } = checkItems([
    { id: 'i1', kind: 'mention', about: 'k1', fact: 'Moved over to us last year', quote: 'Wyndrel moved over to you last year', speaker: 'p1', lines: ['L6'] },
    { id: 'i2', kind: 'learned', about: 'k1', fact: 'Is a customer of ours since last year', quote: 'Wyndrel moved over to you last year', speaker: 'p1', lines: ['L6'] },
    { id: 'i3', kind: 'learned', about: 'k2', fact: 'k2 was asked about it', quote: 'Wyndrel moved over', speaker: 'p1', lines: ['L6'] },
    { id: 'i4', kind: 'learned', about: 'k7', fact: 'Nobody', quote: 'we need it', speaker: 'p1', lines: ['L2'] },
    { id: 'i5', kind: 'mention', about: 'x:Wyndrel', fact: 'Moved over', quote: 'Wyndrel moved over', speaker: 'p1', lines: ['L6'] },
  ], { lines, roster, known });
  const by = Object.fromEntries(kept.map(i => [i.id, i]));
  assert.deepEqual([by.i1.about, by.i1.about_id, by.i1.about_kind, by.i1.about_match], ['x:Wyndrel Data', 'co-wyn', 'company', 'prefix']);
  assert.deepEqual([by.i2.about, by.i2.about_id, by.i2.kind], ['c:Wyndrel Data', 'co-wyn', 'learned']);
  assert.deepEqual([by.i3.about, by.i3.about_id, by.i3.kind, by.i3.fact], ['x:Ivo Marsh', 'p-ivo', 'mention', 'Ivo Marsh was asked about it']);
  assert.deepEqual([by.i5.about, by.i5.about_id], ['x:Wyndrel', undefined]);
  assert.deepEqual(dropped.map(d => d.item.id), ['i4']);
});

test('readConversation hands Read both blocks and leaves them out when there is nothing; a promise update names its claim', async () => {
  const { readConversation, newAccountState, peopleFor } = await import('../src/engineV2/run.mjs');
  const people = peopleFor([{ id: 'm1', name: 'Theo Lind', email: 'theo@harborline.example' }], [{ id: 'p-dana', first_name: 'Dana', last_name: 'Whitlow', company: 'Fernpoint', company_id: 'co-fern' }]);
  const run = async (account, known) => {
    const systems = {};
    const ask = async (pass, _m, system) => {
      systems[pass] = system;
      const parsed = pass === 'read' ? { frame: { type: 'sale', same_side: ['u1'], other_side: ['p1'] }, items: [
        { id: 'i1', kind: 'promise', about: 'p1', fact: 'Promised the Jira sync by end of Q2', quote: 'The Jira sync will be live by end of Q2 now', speaker: 'u1', lines: ['L3'],
          deliverable: 'Jira sync by end of Q2', by: 'end of Q2', change: { type: 'updates', of: 'pr1' } },
      ] } : pass === 'interpret' ? { missed: [], reads: [] } : pass === 'sort' ? [] : { story: 's', stakeholders: [] };
      return { parsed, model: 'fake', usage: {}, cost: 0, ms: 1 };
    };
    const r = await readConversation({ ask, conv: { ref: 'call-1', date: '2026-12-01', system: 'call', content: DOC }, people, account, known, ourCompany: 'Harborline', whatWeSell: 'memory' });
    return { r, systems };
  };
  const empty = await run(newAccountState('Fernpoint', 'co-fern'), []);
  assert.doesNotMatch(empty.systems.read, /PROMISES WE ALREADY MADE|KNOWN \(/);
  assert.equal(empty.r.output.changes.length, 0);
  assert.equal(empty.r.output.known, undefined);
  assert.equal(empty.r.account.promises.length, 1);   // the new promise joins the state for the next call

  const state = newAccountState('Fernpoint', 'co-fern');
  state.promises = [{ id: 'pr1', deliverable: 'Jira sync: tickets and status, both ways', fact: 'Promised the Jira sync by March', to: 'Dana Whitlow', by: 'by March', on: '2026-11-02', claim: 'claim-jira' }];
  // Dana is on the call: never listed as known.
  const full = await run(state, [{ ref: 'k1', id: 'co-wyn', name: 'Wyndrel Data', kind: 'company', role: null, match: 'prefix' }, { ref: 'k2', id: 'p-dana', name: 'Dana Whitlow', kind: 'person', match: 'name' }]);
  assert.match(full.systems.read, /pr1 Jira sync: tickets and status, both ways · to Dana Whitlow · by by March · made 2026-11-02/);
  assert.match(full.systems.read, /k1 Wyndrel Data · company/);
  assert.doesNotMatch(full.systems.read, /k2 Dana/);
  assert.deepEqual(full.r.output.changes.map(e => [e.type, e.of, e.claim]), [['updates', 'pr1', 'claim-jira']]);
  assert.deepEqual(full.r.account.promises.map(p => [p.id, p.status ?? null]), [['pr1', 'replaced'], ['pr1.i1', null]]);
});

// ---- Filing (dist): an in-memory stand-in for the Supabase client, as promiseFiling.test.mjs uses.
function at(row, path) {
  const parts = String(path).split(/->>?/);
  let v = row[parts[0]];
  for (const p of parts.slice(1)) v = v == null ? undefined : v[p];
  return v;
}
function fakeDb(tables) {
  let seq = 0;
  const from = (name) => {
    const rows = (tables[name] ??= []);
    const filters = [];
    let op = 'select'; let payload = null; let lim = null; let single = false;
    const q = {
      select() { return q; },
      eq(c, v) { filters.push((r) => at(r, c) != null && String(at(r, c)) === String(v)); return q; },
      is(c, v) { filters.push((r) => (v === null ? at(r, c) == null : at(r, c) === v)); return q; },
      in(c, vs) { filters.push((r) => vs.map(String).includes(String(at(r, c)))); return q; },
      like(c, pat) { const re = new RegExp(`^${pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`); filters.push((r) => re.test(String(at(r, c) ?? ''))); return q; },
      ilike(c, pat) { const re = new RegExp(`^${String(pat).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`, 'i'); filters.push((r) => re.test(String(at(r, c) ?? ''))); return q; },
      not(c, o, v) { filters.push((r) => !(o === 'is' && v === null ? at(r, c) == null : false)); return q; },
      gte() { return q; }, order() { return q; },
      limit(n) { lim = n; return q; },
      maybeSingle() { single = true; return q; },
      single() { single = true; return q; },
      insert(p) { op = 'insert'; payload = p; return q; },
      update(p) { op = 'update'; payload = p; return q; },
      upsert(p) { op = 'insert'; payload = p; return q; },
      then(res, rej) {
        try {
          if (op === 'insert') {
            const list = (Array.isArray(payload) ? payload : [payload]).map((r) => ({ id: r.id ?? `${name}-${++seq}`, ...r }));
            rows.push(...list);
            return Promise.resolve({ data: single ? list[0] : list, error: null }).then(res, rej);
          }
          let hit = rows.filter((r) => filters.every((f) => f(r)));
          if (op === 'update') { for (const r of hit) Object.assign(r, payload); return Promise.resolve({ data: hit, error: null }).then(res, rej); }
          if (lim != null) hit = hit.slice(0, lim);
          return Promise.resolve({ data: single ? (hit[0] ?? null) : hit, error: null }).then(res, rej);
        } catch (e) { return Promise.reject(e).then(res, rej); }
      },
    };
    return q;
  };
  return { from, rpc: async () => ({ data: null, error: null }) };
}

const WS = 'ws-1';
const REF = 'source://fellow/call-12';
const seed = () => ({
  workspace_members: [{ workspace_id: WS, user_id: 'u-theo', users: { name: 'Theo Lind', email: 'theo@harborline.example' } }],
  companies: [{ id: 'co-fern', workspace_id: WS, name: 'Fernpoint', domain: 'fernpoint.example' }, { id: 'co-wyn', workspace_id: WS, name: 'Wyndrel Data', domain: 'wyndrel.example' },
    { id: 'co-wynd2', workspace_id: WS, name: 'Wyndrel', domain: 'wyndrel-other.example' }],
  contacts: [{ id: 'p-dana', workspace_id: WS, first_name: 'Dana', last_name: 'Whitlow', email: 'dana@fernpoint.example', company: 'Fernpoint', company_id: 'co-fern' },
    { id: 'p-ivo', workspace_id: WS, first_name: 'Ivo', last_name: 'Marsh', email: 'ivo@wyndrel.example', company: 'Wyndrel Data', company_id: 'co-wyn' }],
  call_relationships: [{ workspace_id: WS, source_ref: REF, contact_ids: ['p-dana'], group_key: null, people: [] }],
  workspaces: [{ id: WS, share_business_memory: true, partner_calls_business: false }],
  claims: [
    { id: 'claim-jira', workspace_id: WS, entity_id: 'co-fern', property: 'note.jira', invalid_at: null, valid_from: '2026-11-02T00:00:00Z',
      value: { content: 'Promised a two-way Jira sync by March', category: 'our_commitment', metadata: { engine: 'v2', side: 'ours', promise: { deliverable: 'Jira sync, both ways', due_phrase: 'by March' } } } },
    { id: 'claim-slack', workspace_id: WS, entity_id: 'co-fern', property: 'note.slack', invalid_at: null, valid_from: '2026-11-02T00:00:00Z',
      value: { content: 'Promised a Slack digest', category: 'our_commitment', metadata: { engine: 'v2', side: 'ours', promise: { deliverable: 'Slack digest' } } } },
  ],
  observations: [], memory_mentions: [],
  entities: [{ id: 'co-fern', workspace_id: WS, type: 'company' }, { id: 'co-wyn', workspace_id: WS, type: 'company' }, { id: 'p-dana', workspace_id: WS, type: 'person' }],
});
const runOf = (items, changes = []) => ({
  source_ref: REF, occurred_at: '2026-12-01T10:00:00Z', title: 'Fernpoint check-in',
  output: {
    roster: [{ ref: 'p1', name: 'Dana Whitlow', side: 'them', id: 'p-dana' }, { ref: 'u1', name: 'Theo Lind', side: 'us' }],
    frame: { type: 'customer', same_side: ['u1'], other_side: ['p1'], discussed: [] },
    items, changes,
  },
});

test('filing a promise update retires the old promise; a withdrawal retires it marked withdrawn', async () => {
  const { fileConversation } = await import('../dist/engineV2/file.mjs');
  const tables = seed();
  const items = [
    { id: 'i1', kind: 'promise', about: 'p1', speaker: 'u1', fact: 'Promised the Jira sync by end of Q2', quote: 'live by end of Q2', deliverable: 'Jira sync, both ways', by: 'end of Q2', change: { type: 'updates', of: 'pr1' } },
    { id: 'i2', kind: 'ours', about: 'p1', speaker: 'u1', fact: 'Slack digest is no longer coming', quote: 'not doing that after all', change: { type: 'withdraws', of: 'pr2' } },
  ];
  const changes = [
    { type: 'updates', of: 'pr1', by: 'i1', was: 'Promised a two-way Jira sync by March', now: 'Promised the Jira sync by end of Q2', claim: 'claim-jira' },
    { type: 'withdraws', of: 'pr2', by: 'i2', was: 'Slack digest', now: 'Slack digest is no longer coming', claim: 'claim-slack' },
  ];
  const { counts } = await fileConversation(fakeDb(tables), WS, runOf(items, changes), { label: 'test' });
  assert.equal(counts.changes, 2);
  assert.equal(counts.promises_withdrawn, 1);
  const byId = (id) => tables.claims.find(c => c.id === id);
  assert.ok(byId('claim-jira').invalid_at);
  assert.equal(byId('claim-jira').value.metadata.promise.status, undefined);
  assert.ok(byId('claim-slack').invalid_at);
  assert.equal(byId('claim-slack').value.metadata.promise.status, 'withdrawn');
  const fresh = tables.claims.find(c => c.value?.content === 'Promised the Jira sync by end of Q2');
  assert.equal(fresh.entity_id, 'co-fern');
  assert.equal(fresh.value.metadata.supersedes, 'claim-jira');
  assert.equal(fresh.invalid_at ?? null, null);
  // Open promises on the account now: only the new one.
  const open = tables.claims.filter(c => c.value?.metadata?.promise && !c.invalid_at);
  assert.deepEqual(open.map(c => c.value.metadata.promise.due_phrase), ['end of Q2']);
});

test('a known ref files on that record; a bare short name is matched as before', async () => {
  const { fileConversation } = await import('../dist/engineV2/file.mjs');
  const tables = seed();
  await fileConversation(fakeDb(tables), WS, runOf([
    // "Wyndrel" alone would be the company named Wyndrel; the reader named Wyndrel Data by ref.
    { id: 'i1', kind: 'learned', about: 'c:Wyndrel Data', about_id: 'co-wyn', about_kind: 'company', about_match: 'prefix', speaker: 'p1', fact: 'Runs on us since last year', quote: 'moved over' },
    { id: 'i2', kind: 'mention', about: 'x:Ivo Marsh', about_id: 'p-ivo', about_kind: 'person', about_match: 'name', speaker: 'p1', fact: 'Asked about the pilot', quote: 'Ivo asked' },
    { id: 'i3', kind: 'mention', about: 'x:Wyndrel Data', about_id: 'co-wyn', about_kind: 'company', about_match: 'prefix', speaker: 'p1', fact: 'Moved over last year', quote: 'Wyndrel moved over' },
    // A ref to a record that is not this workspace's is not trusted: matched by name as before.
    { id: 'i4', kind: 'learned', about: 'c:Wyndrel', about_id: 'co-elsewhere', about_kind: 'company', speaker: 'p1', fact: 'Has 40 people', quote: 'forty people' },
  ]), { label: 'test' });
  const fact = (t) => tables.claims.find(c => c.value?.content === t);
  assert.equal(fact('Runs on us since last year').entity_id, 'co-wyn');
  assert.equal(fact('Has 40 people').entity_id, 'co-wynd2');
  const m = Object.fromEntries(tables.memory_mentions.map(x => [x.spoken_name, x]));
  assert.deepEqual([m['Ivo Marsh'].resolved_entity_id, m['Ivo Marsh'].tier, m['Ivo Marsh'].method, m['Ivo Marsh'].mention_kind], ['p-ivo', 'linked', 'identifier', 'person']);
  // Found by its prefix only: offered, never linked for certain.
  assert.deepEqual([m['Wyndrel Data'].resolved_entity_id, m['Wyndrel Data'].tier, m['Wyndrel Data'].mention_kind], ['co-wyn', 'probably', 'company']);
});
