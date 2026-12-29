import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MENTION_KINDS,
  normalizeMentionKind,
  verifyEntityMentionGrounded,
  formatMentionClaim,
  loadEntityMentions,
} from '../src/lib/mentionExtraction.mjs';

test('normalizeMentionKind preserves all 6 canonical kinds and maps legacy kinds', () => {
  for (const kind of MENTION_KINDS) {
    assert.equal(normalizeMentionKind(kind), kind);
  }
  assert.equal(normalizeMentionKind('design_partner'), 'partner_intro');
  assert.equal(normalizeMentionKind('referral'), 'partner_intro');
  assert.equal(normalizeMentionKind('high_fit_account'), 'prospect_signal');
  assert.equal(normalizeMentionKind('churn_risk'), 'customer_example');
  assert.equal(normalizeMentionKind('other'), 'general_mention');
  assert.equal(normalizeMentionKind('unknown_value'), 'general_mention');
});

test('verifyEntityMentionGrounded accepts grounded company & person mentions and rejects hallucinations', () => {
  const transcript = 'Daniel Murray said we should talk to Sarah Jenkins at Acme Analytics because they switched off Gong to Clay last quarter.';

  const goodCompany = verifyEntityMentionGrounded(
    {
      entity_type: 'company',
      company_name: 'Acme Analytics',
      quote: 'talk to Sarah Jenkins at Acme Analytics because they switched off Gong',
    },
    transcript,
  );
  assert.equal(goodCompany.ok, true);

  const goodPerson = verifyEntityMentionGrounded(
    {
      entity_type: 'person',
      person_name: 'Sarah Jenkins',
      quote: 'we should talk to Sarah Jenkins at Acme Analytics',
    },
    transcript,
  );
  assert.equal(goodPerson.ok, true);

  const singleWordPerson = verifyEntityMentionGrounded(
    {
      entity_type: 'person',
      person_name: 'Sarah',
      quote: 'we should talk to Sarah Jenkins at Acme Analytics',
    },
    transcript,
  );
  assert.equal(singleWordPerson.ok, false);
  assert.equal(singleWordPerson.reason, 'single_word_person');

  const hallucinatedCompany = verifyEntityMentionGrounded(
    {
      entity_type: 'company',
      company_name: 'Phantom Corp',
      quote: 'we should talk to Sarah Jenkins at Acme Analytics',
    },
    transcript,
  );
  assert.equal(hallucinatedCompany.ok, false);
  assert.equal(hallucinatedCompany.reason, 'name_not_in_source');

  const fabricatedQuote = verifyEntityMentionGrounded(
    {
      entity_type: 'company',
      company_name: 'Clay',
      quote: 'They signed a two hundred thousand dollar enterprise deal yesterday',
    },
    transcript,
  );
  assert.equal(fabricatedQuote.ok, false);
  assert.equal(fabricatedQuote.reason, 'quote_not_in_source');
});

test('formatMentionClaim normalizes both company and person mentions with second_hand provenance', () => {
  const formatted = formatMentionClaim({
    id: 'm1',
    entity_id: 'ent-1',
    epistemic_class: 'second_hand',
    valid_from: '2026-12-27T12:00:00Z',
    value: {
      label: 'Sarah Jenkins',
      content: 'Recommended as a warm intro for enterprise RevOps.',
      metadata: {
        entity_type: 'person',
        person_name: 'Sarah Jenkins',
        person_title: 'VP RevOps',
        company_name: 'Acme Analytics',
        mention_kind: 'partner_intro',
        mentioned_by: 'Daniel Murray',
        quote: 'we should talk to Sarah Jenkins at Acme Analytics',
        source: 'fireflies',
        source_ref: 'call:99',
      },
    },
  });

  assert.equal(formatted.entityType, 'person');
  assert.equal(formatted.name, 'Sarah Jenkins');
  assert.equal(formatted.personTitle, 'VP RevOps');
  assert.equal(formatted.companyName, 'Acme Analytics');
  assert.equal(formatted.kind, 'partner_intro');
  assert.equal(formatted.sourceLabel, 'Fireflies');
  assert.equal(formatted.epistemicClass, 'second_hand');
});

test('loadEntityMentions returns formatted second-hand mentions for requested entity IDs', async () => {
  const mockRows = [
    {
      id: 'm2',
      entity_id: 'ent-company',
      property: 'third_party_mention',
      epistemic_class: 'second_hand',
      valid_from: '2026-12-27T15:00:00Z',
      computed_at: '2026-12-27T15:00:00Z',
      value: {
        label: 'Clay',
        content: 'Used for waterfall enrichment before CRM sync.',
        metadata: {
          entity_type: 'company',
          company_name: 'Clay',
          mention_kind: 'vendor_tool',
          mentioned_by: 'Bennet',
          quote: 'They run waterfall enrichment through Clay every morning.',
          source: 'wispr',
          source_ref: 'wispr:42',
        },
      },
    },
  ];

  const mockSupabase = {
    from() {
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        in() { return chain; },
        is() { return chain; },
        order() { return chain; },
        limit() { return Promise.resolve({ data: mockRows, error: null }); },
      };
      return chain;
    },
  };

  const out = await loadEntityMentions(mockSupabase, 'ws-1', ['ent-company']);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'vendor_tool');
  assert.equal(out[0].source, 'Wispr');
  assert.equal(out[0].mentioned_by, 'Bennet');
  assert.equal(out[0].epistemic_class, 'second_hand');
});
