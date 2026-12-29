import test from 'node:test';
import assert from 'node:assert/strict';
import { ExceptSet } from '@useroothq/core';
import {
  VOICE_CATEGORIES,
  BRAIN_ONLY_CATEGORIES,
  factVisibleInBook,
  mapCoreCategoryToVoice,
  projectFactThemeToVoice,
  buildFactProvenancePatch,
  chunkTranscript,
  extractObservationText,
  verifyMentionGrounded,
} from '../src/lib/voiceProjection.mjs';
import { recomputeThemeTotals } from '../src/lib/voiceWorker.mjs';

test('mapCoreCategoryToVoice excludes objections, competitors, and clear decisions (Brain-only)', () => {
  assert.ok(BRAIN_ONLY_CATEGORIES.has('objection'));
  assert.ok(BRAIN_ONLY_CATEGORIES.has('competitor'));
  assert.ok(BRAIN_ONLY_CATEGORIES.has('our_decision'));
  assert.ok(BRAIN_ONLY_CATEGORIES.has('our_plan'));
  assert.equal(mapCoreCategoryToVoice('objection'), null);
  assert.equal(mapCoreCategoryToVoice('competitor'), null);
  assert.equal(mapCoreCategoryToVoice('comparison'), null);
  assert.equal(mapCoreCategoryToVoice('our_decision'), null);
  assert.equal(mapCoreCategoryToVoice('our_plan'), null);
});

test('mapCoreCategoryToVoice routes internal observations (our_view) to internal_insight and customer categories to clean Voice buckets', () => {
  assert.equal(mapCoreCategoryToVoice('our_view'), 'internal_insight');
  assert.equal(mapCoreCategoryToVoice('our_commitment'), 'internal_insight');
  assert.equal(mapCoreCategoryToVoice('general', { side: 'ours' }), 'internal_insight');
  assert.equal(mapCoreCategoryToVoice('internal_insight'), 'internal_insight');

  assert.equal(mapCoreCategoryToVoice('bug'), 'bug');
  assert.equal(mapCoreCategoryToVoice('feature_ask'), 'feature_request');
  assert.equal(mapCoreCategoryToVoice('requirement'), 'feature_request');
  assert.equal(mapCoreCategoryToVoice('risk_signal'), 'churn_risk');
  assert.equal(mapCoreCategoryToVoice('churn_risk'), 'churn_risk');
  assert.equal(mapCoreCategoryToVoice('praise'), 'win_driver');
  assert.equal(mapCoreCategoryToVoice('expansion_signal'), 'win_driver');
  assert.equal(mapCoreCategoryToVoice('pain'), 'feedback');
  assert.equal(mapCoreCategoryToVoice('friction'), 'feedback');
  assert.equal(mapCoreCategoryToVoice('status_quo'), 'market_insight');

  // Generic personal/business goals never map to feature_request
  assert.equal(
    mapCoreCategoryToVoice('goal', {}, { text: 'Targets $420,000 revenue next year' }),
    null,
  );
  // External self-business capacity chatter stays on Account record, not Feedback
  assert.equal(
    mapCoreCategoryToVoice('pain', { quote: "We've been sold out this entire year since May." }, { text: 'Has been sold out since April' }),
    null,
  );
  // Internal speakers & internal calls always route strictly to internal_insight (never Feedback/Feature request)
  assert.equal(
    mapCoreCategoryToVoice('pain', { speaker: 'Sam Mercer' }, { internalSpeakers: new Set(['sam mercer']) }),
    'internal_insight',
  );
  assert.equal(
    mapCoreCategoryToVoice('feature_ask', {}, { isInternalCall: true }),
    'internal_insight',
  );
  // Purely personal chatter is excluded from Voice
  assert.equal(
    mapCoreCategoryToVoice('pain', { frame_type: 'personal' }, { text: 'Lacks an EIN and legal entity' }),
    null,
  );
  // Networking calls only surface as market_insight when genuinely about market/product
  assert.equal(
    mapCoreCategoryToVoice('pain', { quote: 'Buyers push back on adopting another CRM alongside their stack' }, { isNetworkingCall: true }),
    'market_insight',
  );
  assert.equal(
    mapCoreCategoryToVoice('pain', { quote: 'We moved offices last summer' }, { isNetworkingCall: true }),
    null,
  );

  assert.deepEqual([...VOICE_CATEGORIES], [
    'feedback',
    'feature_request',
    'bug',
    'churn_risk',
    'win_driver',
    'market_insight',
    'internal_insight',
  ]);
});

test('projectFactThemeToVoice projects core factThemes + claim_links + field_conflicts with full provenance', () => {
  const themeSummary = {
    id: 'th-1',
    kind: 'concept',
    name: 'SAML SSO for procurement',
    description: 'Enterprise buyers require SAML SSO before signing.',
    facts: 2,
    accounts: 2,
    by_category: { feature_ask: 2 },
    first_said_at: '2026-12-01T10:00:00Z',
    last_said_at: '2026-12-19T14:00:00Z',
  };
  const page = {
    id: 'th-1',
    kind: 'concept',
    name: 'SAML SSO for procurement',
    description: 'Enterprise buyers require SAML SSO before signing.',
    facts: [
      {
        id: 'cl-1',
        text: 'InfoSec blocked signature until SAML SSO is live.',
        category: 'feature_ask',
        said_at: '2026-12-19T14:00:00Z',
        record: { id: 'p-1', name: 'Anthony Gould' },
        account: { id: 'co-1', name: 'Harborline' },
      },
      {
        id: 'cl-2',
        text: 'We need SCIM provisioning for 200 seats.',
        category: 'requirement',
        said_at: '2026-12-15T09:00:00Z',
        record: { id: 'p-2', name: 'Dana Reyes' },
        account: { id: 'co-2', name: 'Fernpoint' },
      },
    ],
  };

  const projected = projectFactThemeToVoice(themeSummary, page, {
    arrByEntity: new Map([
      ['co-1', 148000],
      ['co-2', 92000],
    ]),
    claimMetaById: new Map([
      [
        'cl-1',
        {
          source: 'fireflies',
          epistemic_class: 'observed',
          freshness: 'fresh',
          metadata: {
            quote: 'InfoSec cannot approve without SAML SSO.',
            speaker: 'Anthony Gould',
            confirmed: true,
            confirmed_by: 'Alex',
            confirmed_at: '2026-12-20T09:00:00Z',
          },
        },
      ],
    ]),
    conflictsByEntity: new Map([
      [
        'co-1',
        [
          {
            id: 'cf-1',
            property: 'close_date',
            status: 'open',
            candidates: [
              { source: 'hubspot', value: '2026-12-30' },
              { source: 'fireflies', value: '2027-02-15' },
            ],
          },
        ],
      ],
    ]),
    causedByMap: new Map([['cl-1', ['cl-2']]]),
  });

  assert.ok(projected);
  assert.equal(projected.category, 'feature_request');
  assert.equal(projected.sumArr, 240000);
  assert.equal(projected.evidenceCount, 2);
  assert.equal(projected.evidence[0].confirmed, true);
  assert.equal(projected.evidence[0].confirmedBy, 'Alex');
  assert.equal(projected.evidence[0].sourceSystem, 'Fireflies');
  assert.equal(projected.evidence[0].freshness, 'fresh');
  assert.equal(projected.evidence[0].epistemicClass, 'observed');
  assert.deepEqual(projected.evidence[0].causedByIds, ['cl-2']);
  assert.equal(projected.evidence[0].conflicts.length, 1);
  assert.equal(projected.evidence[0].conflicts[0].id, 'cf-1');
});

test('projectFactThemeToVoice never leaks another person email onto a different speaker and exposes brainSync', () => {
  const projected = projectFactThemeToVoice(
    { id: 'th-int', kind: 'concept', name: 'Data access concerns' },
    {
      facts: [
        {
          id: 'cl-b',
          text: 'Offer self-hosted deployment on customer servers.',
          category: 'our_view',
          said_at: '2026-12-10T10:00:00Z',
          record: { id: 'p-sam', name: 'Sam Mercer', email: 'sam@harborline.example' },
          account: { id: 'co-ws', name: 'harborline.example' },
        },
        {
          id: 'cl-d',
          text: 'Clients care about keeping data on their own server.',
          category: 'our_view',
          said_at: '2026-12-11T10:00:00Z',
          record: { id: 'p-sam', name: 'Sam Mercer', email: 'sam@harborline.example' },
          account: { id: 'co-ws', name: 'harborline.example' },
        },
      ],
    },
    {
      claimMetaById: new Map([
        ['cl-b', { source: 'wispr', metadata: { speaker: 'Alex', side: 'ours' } }],
        ['cl-d', { source: 'wispr', metadata: { speaker: 'Sam Mercer', voiced_by_contact_id: 'p-sam' } }],
      ]),
      internalSpeakers: new Set(['alex', 'sam mercer', 'sam@harborline.example']),
      workspaceName: 'Harborline',
      workspaceDomain: 'harborline.example',
      brainSync: { status: 'in_brain', path: 'brain/POSITIONING.md', syncedEvidenceCount: 1 },
    },
  );
  assert.ok(projected);
  assert.equal(projected.evidence[0].contactName, 'Alex');
  assert.equal(projected.evidence[0].contactEmail, '');
  assert.equal(projected.evidence[0].contactId, null);
  assert.equal(projected.evidence[0].companyName, 'Harborline');
  assert.equal(projected.evidence[1].contactName, 'Sam Mercer');
  assert.equal(projected.evidence[1].contactEmail, 'sam@harborline.example');
  assert.equal(projected.evidence[1].contactId, 'p-sam');
  assert.equal(projected.brainSync?.status, 'in_brain');
  assert.equal(projected.brainSync?.newMentions, 1);
});

test('projectFactThemeToVoice returns null for competitor or objection-only themes (routed to Brain)', () => {
  const compTheme = {
    id: 'th-comp',
    kind: 'competitor',
    name: 'Lumen CRM',
    facts: 4,
    accounts: 3,
    by_category: { competitor: 4 },
  };
  assert.equal(projectFactThemeToVoice(compTheme, { id: 'th-comp', facts: [] }), null);

  const objTheme = {
    id: 'th-obj',
    kind: 'concept',
    name: 'Too expensive',
    facts: 2,
    accounts: 2,
    by_category: { objection: 2 },
  };
  const objPage = {
    id: 'th-obj',
    facts: [{ id: 'c1', text: 'Price is high', category: 'objection', said_at: '2026-12-18T00:00:00Z' }],
  };
  assert.equal(projectFactThemeToVoice(objTheme, objPage), null);
});

test('projectFactThemeToVoice forces sumArr=0 for internal_insight themes', () => {
  const theme = {
    id: 'th-int',
    kind: 'concept',
    name: 'Flat pricing hypothesis',
    facts: 1,
    accounts: 1,
    by_category: { our_view: 1 },
    last_said_at: '2026-12-20T00:00:00Z',
  };
  const page = {
    id: 'th-int',
    facts: [
      {
        id: 'c-int-1',
        text: 'Buyers prefer flat team pricing over per-seat.',
        category: 'our_view',
        said_at: '2026-12-20T00:00:00Z',
        account: { id: 'co-internal', name: 'Root Internal' },
      },
    ],
  };
  const projected = projectFactThemeToVoice(theme, page, {
    arrByEntity: new Map([['co-internal', 999999]]),
  });
  assert.ok(projected);
  assert.equal(projected.category, 'internal_insight');
  assert.equal(projected.sumArr, 0);
  assert.equal(projected.evidence[0].arr, 0);
});

test('buildFactProvenancePatch confirms and reclassifies with immutable audit history', () => {
  const base = { content: 'API limit hit', category: 'feedback', metadata: {} };
  const confirmed = buildFactProvenancePatch(base, {
    kind: 'confirm',
    confirmed: true,
    actor: 'Alex',
    now: '2026-12-22T22:00:00Z',
  });
  assert.equal(confirmed.metadata.confirmed, true);
  assert.equal(confirmed.metadata.confirmed_by, 'Alex');
  assert.equal(confirmed.metadata.classified_by, 'human');

  // Reclassify rejects invalid category or missing reason
  assert.throws(
    () => buildFactProvenancePatch(confirmed, { kind: 'reclassify', category: 'objection', reason: 'test', actor: 'Alex' }),
    /invalid_voice_category/,
  );
  assert.throws(
    () => buildFactProvenancePatch(confirmed, { kind: 'reclassify', category: 'bug', reason: '   ', actor: 'Alex' }),
    /reason_required/,
  );

  const reclass1 = buildFactProvenancePatch(confirmed, {
    kind: 'reclassify',
    category: 'bug',
    reason: 'Customer hit a 500 error, not UX feedback',
    actor: 'Alex',
    now: '2026-12-22T22:05:00Z',
  });
  assert.equal(reclass1.category, 'bug');
  assert.equal(reclass1.metadata.classified_by, 'human');
  assert.equal(reclass1.metadata.reclassifications.length, 1);
  assert.deepEqual(reclass1.metadata.reclassifications[0], {
    from: 'feedback',
    to: 'bug',
    reason: 'Customer hit a 500 error, not UX feedback',
    by: 'Alex',
    at: '2026-12-22T22:05:00Z',
  });

  // Second reclassification appends rather than overwriting history
  const reclass2 = buildFactProvenancePatch(reclass1, {
    kind: 'reclassify',
    category: 'feature_request',
    reason: 'Actually asking for higher rate limit tier',
    actor: 'Sam',
    now: '2026-12-22T22:10:00Z',
  });
  assert.equal(reclass2.category, 'feature_request');
  assert.equal(reclass2.metadata.reclassifications.length, 2);
  assert.equal(reclass2.metadata.reclassifications[1].from, 'bug');
  assert.equal(reclass2.metadata.reclassifications[1].to, 'feature_request');
});

test('buildFactProvenancePatch preserves canonical claim category, guards non-plain values, and uses asserted epistemic_class', () => {
  // Reject non-plain values (scalar / array / null) when requirePlainObject is true
  assert.throws(
    () => buildFactProvenancePatch('scalar-arr', { kind: 'confirm', confirmed: true, actor: 'Avery', requirePlainObject: true }),
    /invalid_claim_value/,
  );
  assert.throws(
    () => buildFactProvenancePatch(['a'], { kind: 'reclassify', category: 'bug', reason: 'bad', actor: 'Avery', requirePlainObject: true }),
    /invalid_claim_value/,
  );

  // Confirm sets epistemic_class to 'asserted' and unconfirm restores previous class
  const claimVal = { content: 'SAML SSO required', category: 'pain', metadata: {} };
  const confirmed = buildFactProvenancePatch(claimVal, {
    kind: 'confirm',
    confirmed: true,
    actor: 'Avery',
    requirePlainObject: true,
    currentEpistemicClass: 'observed',
    now: '2026-12-22T22:00:00Z',
  });
  assert.equal(confirmed._nextEpistemicClass, 'asserted');
  assert.equal(confirmed.metadata.prev_epistemic_class, 'observed');

  const unconfirmed = buildFactProvenancePatch(confirmed, {
    kind: 'confirm',
    confirmed: false,
    actor: 'Avery',
    requirePlainObject: true,
    currentEpistemicClass: 'asserted',
  });
  assert.equal(unconfirmed._nextEpistemicClass, 'observed');

  // Reclassify on core claims preserves canonical value.category while setting metadata.voice_category
  const reclass = buildFactProvenancePatch(claimVal, {
    kind: 'reclassify',
    category: 'feature_request',
    reason: 'Buyer asked for SAML SSO roadmap item',
    actor: 'Avery',
    requirePlainObject: true,
    preserveCanonicalCategory: true,
    now: '2026-12-22T22:05:00Z',
  });
  assert.equal(reclass.category, 'pain'); // canonical taxonomy preserved!
  assert.equal(reclass.metadata.voice_category, 'feature_request');
  assert.equal(mapCoreCategoryToVoice(reclass.category, reclass.metadata), 'feature_request');
});

test('projectFactThemeToVoice maps canonical_property from field_conflicts cleanly', () => {
  const projected = projectFactThemeToVoice(
    { id: 'th-cf', kind: 'concept', name: 'Close date drift', facts: 1, accounts: 1, by_category: { risk_signal: 1 } },
    {
      id: 'th-cf',
      facts: [{ id: 'cl-cf', text: 'Pushed to Q2', category: 'risk_signal', said_at: '2026-12-20T00:00:00Z', account: { id: 'co-1', name: 'Harborline' } }],
    },
    {
      conflictsByEntity: new Map([
        ['co-1', [{ id: 'cf-9', canonical_property: 'close_date', status: 'open', candidates: [] }]],
      ]),
    },
  );
  assert.ok(projected);
  assert.equal(projected.evidence[0].conflicts[0].property, 'close_date');
});

test('factVisibleInBook enforces account + contact visibility, fails closed for restricted members, and preserves admin ExceptSet', () => {
  // Unrestricted admin (book === null)
  assert.equal(factVisibleInBook(null, 'co-1', 'p-1'), true);
  assert.equal(factVisibleInBook(null, null, null), true);

  // Admin with teammates' personal records hidden (ExceptSet)
  const adminExcept = new ExceptSet(new Set(['p-private']));
  assert.equal(factVisibleInBook(adminExcept, 'co-1', 'p-public'), true);
  assert.equal(factVisibleInBook(adminExcept, 'co-1', 'p-private'), false);
  assert.equal(factVisibleInBook(adminExcept, null, null), true);

  // Restricted member book (Set)
  const memberBook = new Set(['co-mine', 'p-mine']);
  assert.equal(factVisibleInBook(memberBook, 'co-mine', 'p-mine'), true);
  assert.equal(factVisibleInBook(memberBook, 'co-mine', 'p-other'), false);
  assert.equal(factVisibleInBook(memberBook, 'co-other', 'p-mine'), false);
  // Fail closed when both account and contact are null unless explicitly internal
  assert.equal(factVisibleInBook(memberBook, null, null), false);
  assert.equal(factVisibleInBook(memberBook, null, null, { allowUnlinkedInternal: true }), true);
});

test('recomputeThemeTotals counts internal_insight rows with sum_arr=0 and excludes internal rows on customer themes', async () => {
  const updates = [];
  const makeDb = (themeCategory, evidenceRows) => ({
    from(table) {
      if (table === 'voice_themes') {
        return {
          select() { return this; },
          update(payload) { updates.push(payload); return this; },
          eq() { return this; },
          async maybeSingle() { return { data: { category: themeCategory }, error: null }; },
          then(resolve) { return Promise.resolve({ error: null }).then(resolve); },
        };
      }
      if (table === 'voice_evidence') {
        const filters = [];
        return {
          select() { return this; },
          eq(col, val) { filters.push([col, val]); return this; },
          then(resolve) {
            const matched = evidenceRows.filter((row) =>
              filters.every(([col, val]) => (col === 'is_internal' ? row.is_internal === val : true)),
            );
            return Promise.resolve({ data: matched, error: null }).then(resolve);
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  });

  await recomputeThemeTotals(
    makeDb('internal_insight', [
      { company_name: 'Root Internal', arr: 50000, is_internal: true },
      { company_name: 'Root Internal', arr: 0, is_internal: true },
    ]),
    'ws-1',
    'th-int',
  );
  assert.equal(updates[0].evidence_count, 2);
  assert.equal(updates[0].sum_arr, 0);

  await recomputeThemeTotals(
    makeDb('feedback', [
      { company_name: 'Harborline', arr: 120000, is_internal: false },
      { company_name: 'Root Internal', arr: 99999, is_internal: true },
    ]),
    'ws-1',
    'th-fb',
  );
  assert.equal(updates[1].evidence_count, 1);
  assert.equal(updates[1].sum_arr, 120000);
});

test('chunkTranscript produces overlapping windows up to maxChunks', () => {
  const short = chunkTranscript('Hello world', { chunkSize: 100 });
  assert.deepEqual(short, ['Hello world']);

  const long = 'a'.repeat(1200) + 'MARKER_DEEP' + 'b'.repeat(1200);
  const chunks = chunkTranscript(long, { chunkSize: 1000, overlap: 200, maxChunks: 6 });
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.some((c) => c.includes('MARKER_DEEP')), 'deep marker must appear in a scanned chunk');
});

test('extractObservationText prefers the longest raw transcript over short summary', () => {
  const obs = {
    raw: {
      title: 'Sam x Alex',
      summary: 'Short summary',
      transcript: 'We spoke for an hour and at minute 42 Sam said we should pitch Harborline as a design partner.',
    },
  };
  const out = extractObservationText(obs, { title: 'Sam x Alex', body: 'Short summary' });
  assert.ok(out.includes('pitch Harborline as a design partner'));
});

test('verifyMentionGrounded enforces verbatim company name and quote and blocks placeholders', () => {
  const transcript = 'Sam: Yeah I actually work with Harborline, we can probably bring Harborline in as a design partner next month.';
  assert.deepEqual(
    verifyMentionGrounded(
      { company_name: 'Harborline', quote: 'bring Harborline in as a design partner next month' },
      transcript,
    ),
    { ok: true, reason: null },
  );
  assert.deepEqual(
    verifyMentionGrounded(
      { company_name: 'Acme Corp', quote: 'bring Harborline in as a design partner next month' },
      transcript,
    ),
    { ok: false, reason: 'placeholder_name' },
  );
  assert.deepEqual(
    verifyMentionGrounded(
      { company_name: 'Fernpoint Labs', quote: 'Fernpoint Labs wants a pilot' },
      transcript,
    ),
    { ok: false, reason: 'name_not_in_source' },
  );
  assert.deepEqual(
    verifyMentionGrounded(
      { company_name: 'Harborline', quote: 'Harborline totally signed up for enterprise yesterday' },
      transcript,
    ),
    { ok: false, reason: 'quote_not_verbatim' },
  );
  assert.deepEqual(
    verifyMentionGrounded({ company_name: 'Harborline', quote: 'Harborline' }, transcript),
    { ok: false, reason: 'quote_too_short' },
  );
});
