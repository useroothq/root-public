// Who is this call with (GET-1147): classifyCall reads the call itself, gives each person from
// outside a group, keeps the verdict per call and reuses it on a re-read, and never fails a read: a
// broken answer or a model error reads the call as a prospect call.
//
// Run: node --test apps/worker/tests/callRelationship.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeGroups } from '@useroothq/core';
import { classifyCall } from '../src/signals/relationship.mjs';

function fakeDb(onFile = null) {
  const kept = [];
  return {
    kept,
    from(table) {
      const q = {
        select: () => q, eq: () => q,
        maybeSingle: async () => ({ data: onFile, error: null }),
        upsert: async (row) => { kept.push({ table, row }); return { error: null }; },
      };
      return q;
    },
  };
}

const call = {
  workspaceId: 'ws', sourceRef: 'source://fireflies/abc', title: 'Catch up',
  participants: [{ name: 'Mira Holt', email: 'mira@gmail.example', contactId: 'c-mira' }],
  ourNames: ['Ren Ashby'],
  transcript: 'How are the kids? We should get dinner soon.',
};
const defaults = async () => mergeGroups([]);

test('a friend call is read as one, and the verdict is kept on the call with each person\'s group', async () => {
  const db = fakeDb();
  let asked = '';
  const { group, verdict } = await classifyCall({ ...call, supabase: db }, {
    loadGroups: defaults,
    ask: async (prompt) => { asked = prompt; return '{"call":"friend","people":[{"n":1,"group":"friend"}],"confidence":0.92,"why":"Old friends catching up."}'; },
  });
  assert.equal(group.key, 'friend');
  assert.deepEqual(verdict.people, ['friend']);
  assert.match(asked, /1\. Mira Holt <mira@gmail\.example>/);
  assert.match(asked, /OUR TEAM ON THE CALL: Ren Ashby/);
  assert.match(asked, /TITLE: Catch up/);
  assert.equal(db.kept.length, 1);
  assert.equal(db.kept[0].table, 'call_relationships');
  assert.equal(db.kept[0].row.group_key, 'friend');
  assert.deepEqual(db.kept[0].row.people, ['friend']);
  assert.equal(db.kept[0].row.decided_by, 'agent');
  assert.deepEqual(db.kept[0].row.contact_ids, ['c-mira']);
});

test('a call already placed keeps its verdict: no second read', async () => {
  const db = fakeDb({ group_key: 'investor', read_key: 'investor', confidence: 0.9, why: 'Fund update.', unsure: false, people: ['investor'] });
  const { group, verdict } = await classifyCall({ ...call, supabase: db }, {
    loadGroups: defaults, ask: async () => { throw new Error('should not be asked'); },
  });
  assert.equal(group.key, 'investor');
  assert.deepEqual(verdict.people, ['investor']);
  assert.equal(db.kept.length, 0);
});

test('a newly resolved attendee is a new room: it is read again', async () => {
  const db = fakeDb({ group_key: 'investor', people: ['investor'] });
  let asked = 0;
  const { verdict } = await classifyCall({ ...call, participants: [...call.participants, { name: 'Dana Whitfield' }], supabase: db }, {
    loadGroups: defaults,
    ask: async () => { asked++; return '{"call":"prospect","people":[{"n":1,"group":"investor"},{"n":2,"group":"prospect"}],"confidence":0.8}'; },
  });
  assert.equal(asked, 1);
  assert.deepEqual(verdict.people, ['investor', 'prospect']);
});

test('a model error reads the call as a prospect call, marked unsure', async () => {
  const db = fakeDb();
  const { group, verdict } = await classifyCall({ ...call, supabase: db }, {
    loadGroups: defaults, ask: async () => { throw new Error('model down'); },
  });
  assert.equal(group.key, 'prospect');
  assert.equal(verdict.unsure, true);
  assert.deepEqual(verdict.people, ['prospect']);
  assert.equal(db.kept[0].row.unsure, true);
});

test("groups that can't be read fall back to the defaults; a dry run keeps nothing", async () => {
  const db = fakeDb();
  const { group } = await classifyCall({ ...call, supabase: db, dryRun: true }, {
    loadGroups: async () => { throw new Error('db down'); },
    ask: async () => '{"call":"investor","confidence":0.8}',
  });
  assert.equal(group.key, 'investor');
  assert.equal(db.kept.length, 0);
});

test("a workspace's own group, with its items, comes back for the extractor", async () => {
  const { group } = await classifyCall({ ...call, supabase: fakeDb() }, {
    loadGroups: async () => mergeGroups([{ key: 'press', label: 'Press', description: 'Journalists.', items: ['The story angle'] }]),
    ask: async () => '{"call":"press","people":[{"n":1,"group":"press"}],"confidence":0.9}',
  });
  assert.equal(group.key, 'press');
  assert.deepEqual(group.items.map(i => i.text), ['The story angle']);
});

test('the read keeps who spoke for another company, and a database without those columns still keeps the verdict', async () => {
  const kept = [];
  let first = true;
  const db = { from: () => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error: null }),
      upsert: async (row) => { kept.push(row); if (first && 'speaks_for' in row) { first = false; return { error: { code: 'PGRST204', message: 'no column' } }; } return { error: null }; } };
    return q;
  } };
  const { verdict } = await classifyCall({ ...call, supabase: db, transcript: 'Ren: our pipeline at Cobalt Fen is full.' }, {
    loadGroups: defaults, ourCompany: 'Root',
    ask: async (prompt) => { assert.match(prompt, /not "Root"/); return '{"call":"other_business","people":[{"n":1,"group":"other_business"}],"confidence":0.9,"speaks_for":{"company":"Cobalt Fen","quote":"our pipeline at Cobalt Fen"}}'; },
  });
  assert.deepEqual(verdict.speaks_for, { company: 'Cobalt Fen', quote: 'our pipeline at Cobalt Fen' });
  assert.equal(kept[0].speaks_for, 'Cobalt Fen');
  assert.equal('speaks_for' in kept[1], false, 'kept again without the new columns');
});

test("the read takes what we know about us from the context pack, and reads the call alone when it fails", async () => {
  const seen = [];
  const pack = async (_db, ws, args) => { seen.push([ws, args.ownerUserId, args.ourNames]); return { owner: { name: 'Ren', businesses: [{ company: 'Cobalt Fen', confirmed: true }] }, people: [] }; };
  let asked = '';
  await classifyCall({ ...call, supabase: fakeDb(), ownerUserId: 'u-ren' }, {
    loadGroups: defaults, ourCompany: 'Root', contextPack: pack,
    ask: async (prompt) => { asked = prompt; return '{"call":"friend","people":[{"n":1,"group":"friend"}],"confidence":0.9}'; },
  });
  assert.deepEqual(seen, [['ws', 'u-ren', call.ourNames]]);
  assert.match(asked, /WHAT WE KNOW ABOUT US:\nUs: Ren\.\nBusiness: Cobalt Fen\./);
  let alone = '';
  const { group } = await classifyCall({ ...call, supabase: fakeDb() }, {
    loadGroups: defaults, ourCompany: null, contextPack: async () => { throw new Error('pack down'); },
    ask: async (prompt) => { alone = prompt; return '{"call":"friend","people":[{"n":1,"group":"friend"}],"confidence":0.9}'; },
  });
  assert.equal(group.key, 'friend');
  assert.doesNotMatch(alone, /WHAT WE KNOW ABOUT US/);
});

// ── A person's relationship, set by hand (GET-1157) ──────────────────────────────────────────────
const setOn = (entries) => async () => new Map(entries.map(([id, group]) => [id, { group, set_at: '2026-11-04T09:00:00Z' }]));
const room = {
  ...call, title: 'Weekly sync',
  participants: [
    { name: 'Theo Marsh', email: 'theo@personal.example', contactId: 'c-theo' },
    { name: 'Ivy Calder', email: 'ivy@fernhill.example', contactId: 'c-ivy', company: 'Fernhill' },
  ],
};

test('everyone on the call has a relationship set: nothing is asked, and the verdict is theirs and certain', async () => {
  const db = fakeDb();
  const { group, verdict } = await classifyCall({ ...room, supabase: db }, {
    loadGroups: defaults, loadSet: setOn([['c-theo', 'teammate'], ['c-ivy', 'partner']]),
    ask: async () => { throw new Error('should not be asked'); },
  });
  assert.equal(group.key, 'partner', 'the call takes its outside group, not the teammate');
  assert.deepEqual(verdict.people, ['teammate', 'partner']);
  const row = db.kept[0].row;
  assert.deepEqual([row.decided_by, row.confidence, row.unsure, row.read_failed], ['person', 1, false, false]);
});

test('some set: the read places only the rest, a teammate is heard as ours, and the setting stands', async () => {
  const db = fakeDb();
  let asked = '';
  const { verdict } = await classifyCall({ ...room, supabase: db, participants: [...room.participants, { name: 'Nell Ortiz', contactId: 'c-nell' }] }, {
    loadGroups: defaults, loadSet: setOn([['c-theo', 'teammate'], ['c-nell', 'investor']]),
    contextPack: async () => ({ owner: { name: 'Ren', teammates: [] }, people: [] }),
    // The model tries to re-place the set person as a prospect: ignored.
    ask: async (prompt) => { asked = prompt; return '{"call":"prospect","people":[{"n":1,"group":"prospect"},{"n":2,"group":"prospect"}],"confidence":0.85,"why":"Pricing questions."}'; },
  });
  assert.match(asked, /OUR TEAM ON THE CALL: Ren Ashby, Theo Marsh/);
  assert.match(asked, /Teammate: Theo Marsh <theo@personal\.example>/);
  assert.match(asked, /PEOPLE FROM OUTSIDE:\n1\. Ivy Calder \(Fernhill\) <ivy@fernhill\.example>\n\nALREADY SET BY US/);
  assert.match(asked, /- Nell Ortiz: Investor/);
  assert.deepEqual(verdict.people, ['teammate', 'prospect', 'investor']);
  assert.equal(verdict.group, 'prospect');
  assert.equal(db.kept[0].row.decided_by, 'agent');
});

test('the read may say the call contradicts a setting: unsure, with its reason, and the setting is kept', async () => {
  const db = fakeDb();
  const { verdict } = await classifyCall({ ...room, supabase: db }, {
    loadGroups: defaults, loadSet: setOn([['c-ivy', 'friend']]),
    ask: async () => '{"call":"prospect","people":[{"n":1,"group":"network"}],"confidence":0.9,"why":"Demo.","conflict":"Ivy is asking for a quote, which is a sale, not a friend."}',
  });
  assert.deepEqual(verdict.people, ['network', 'friend']);
  assert.equal(verdict.unsure, true);
  assert.match(verdict.why, /quote/);
  assert.equal(db.kept[0].row.unsure, true);
});

test('a read that errors is kept as not read, and the next pass reads it again', async () => {
  const db = fakeDb();
  await classifyCall({ ...call, supabase: db }, { loadGroups: defaults, ask: async () => { throw new Error('credits out'); } });
  const row = db.kept[0].row;
  assert.deepEqual([row.read_failed, row.read_key, row.why], [true, null, null]);
  let asked = 0;
  const again = fakeDb({ ...row });
  const { verdict } = await classifyCall({ ...call, supabase: again }, {
    loadGroups: defaults, ask: async () => { asked++; return '{"call":"friend","people":[{"n":1,"group":"friend"}],"confidence":0.9}'; },
  });
  assert.equal(asked, 1, 'a failed read is not a verdict on file');
  assert.deepEqual(verdict.people, ['friend']);
  assert.equal(again.kept[0].row.read_failed, false);
});

test('a verdict on file takes a relationship set since', async () => {
  const db = fakeDb({ group_key: 'prospect', read_key: 'prospect', confidence: 0.7, people: ['prospect'], decided_by: 'agent' });
  const { verdict, group } = await classifyCall({ ...call, supabase: db }, {
    loadGroups: defaults, loadSet: setOn([['c-mira', 'teammate']]), ask: async () => { throw new Error('should not be asked'); },
  });
  assert.deepEqual(verdict.people, ['teammate']);
  assert.equal(group.key, 'teammate');
});

test('a call with nothing to read is marked thin, with no reason', async () => {
  const db = fakeDb();
  const { verdict } = await classifyCall({ ...call, supabase: db }, {
    loadGroups: defaults, ask: async () => '{"call":"prospect","people":[{"n":1,"group":"prospect"}],"confidence":0.3,"why":"Only a calendar invite with a title."}',
  });
  assert.equal(verdict.thin, true);
  assert.equal(verdict.why, null);
  assert.equal(db.kept[0].row.thin, true);
});

// ── One of us under another address or by full name (GET-1159) ─────────────────────────────────
const team = async () => [{ userId: 'u-ren', name: 'Ren Ashby', emails: ['ren@fernpoint.example'] }];

test('a member under a second address, or by their full name, is ours: never placed as an outsider', async () => {
  const db = fakeDb();
  const { verdict } = await classifyCall({ ...call, supabase: db, participants: [{ name: 'Ren Ashby', email: 'ren.a@mail.example', contactId: 'c-ren2' }] }, {
    loadGroups: defaults, loadMembers: team, ask: async () => { throw new Error('should not be asked'); },
  });
  assert.deepEqual(verdict.people, ['teammate']);
  assert.equal(db.kept[0].row.decided_by, 'agent', 'a name match is not a person\'s word');
  let asked = '';
  const mixed = await classifyCall({ ...room, supabase: fakeDb(), participants: [{ name: 'Ren Ashby', contactId: 'c-ren2' }, room.participants[1]] }, {
    loadGroups: defaults, loadMembers: team,
    ask: async (p) => { asked = p; return '{"call":"partner","people":[{"n":1,"group":"partner"}],"confidence":0.9}'; },
  });
  assert.match(asked, /OUR TEAM ON THE CALL: Ren Ashby/);
  assert.match(asked, /PEOPLE FROM OUTSIDE:\n1\. Ivy Calder/);
  assert.deepEqual(mixed.verdict.people, ['teammate', 'partner']);
});

test('a looser likeness is not applied: the read places them', async () => {
  const { verdict } = await classifyCall({ ...call, supabase: fakeDb(), participants: [{ name: 'Ren J. Ashby', contactId: 'c-x' }] }, {
    loadGroups: defaults, loadMembers: team, ask: async () => '{"call":"prospect","people":[{"n":1,"group":"prospect"}],"confidence":0.9}',
  });
  assert.deepEqual(verdict.people, ['prospect']);
});

// ── A new person is judged once, as a person, before the call (GET-1159) ──────────────────────
test('live: new people are judged once each and the call proceeds on the proposals, never asked per call', async () => {
  const db = fakeDb();
  const asked = [];
  const { verdict } = await classifyCall({ ...room, supabase: db }, {
    loadGroups: defaults,
    proposePeople: async (_db, ws, ids, { extra }) => {
      asked.push(ids);
      assert.match(extra.get('c-theo')[0].text, /kids/);
      return new Map([['c-theo', { group: 'friend', confidence: 0.9 }], ['c-ivy', { group: 'partner', confidence: 0.5 }]]);
    },
    ask: async () => { throw new Error('the call read should not be asked'); },
  });
  assert.deepEqual(asked, [['c-theo', 'c-ivy']]);
  assert.deepEqual(verdict.people, ['friend', 'partner']);
  const row = db.kept[0].row;
  assert.deepEqual([row.decided_by, row.confidence, row.unsure], ['agent', 0.5, true], 'a weak proposal is unsure, and the agent\'s');
});

test('live: someone already on file is not judged again; a failed person read falls back to the call read', async () => {
  let judged = null;
  await classifyCall({ ...room, supabase: fakeDb() }, {
    loadGroups: defaults, loadSet: async () => new Map([['c-theo', { group: 'teammate', status: 'set' }]]),
    proposePeople: async (_db, _ws, ids) => { judged = ids; return new Map([['c-ivy', { group: 'partner', confidence: 0.95 }]]); },
    ask: async () => { throw new Error('not asked'); },
  });
  assert.deepEqual(judged, ['c-ivy']);
  let read = 0;
  const { verdict } = await classifyCall({ ...room, supabase: fakeDb() }, {
    loadGroups: defaults, proposePeople: async () => { throw new Error('credits out'); },
    ask: async () => { read++; return '{"call":"prospect","people":[{"n":1,"group":"friend"},{"n":2,"group":"prospect"}],"confidence":0.8}'; },
  });
  assert.equal(read, 1);
  assert.deepEqual(verdict.people, ['friend', 'prospect']);
});
