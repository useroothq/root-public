import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLASSIFIER_CONFIDENCE_THRESHOLD,
  ROOT_ACTIVITY_TAGS,
  classifyActivity,
  classifyActivityWithFallback,
} from '../src/lib/activityClassifier.mjs';

test('classifies meeting with only logged-in workspace members on personal Gmail as Internal call at 0.99 confidence', async () => {
  const memberEmails = new Set(['alex.founder@gmail.com', 'sam.founder@gmail.com']);
  const internalDomains = new Set(['harborline.example']);
  let llmCalled = false;

  const obs = {
    property: 'interaction.meeting',
    source: 'google_calendar',
    summary: 'Alex x Sam',
    raw: { attendees: ['alex.founder@gmail.com', 'sam.founder@gmail.com'] },
  };

  const res = await classifyActivityWithFallback(obs, {
    internalDomains,
    memberEmails,
    llmClassify: async () => {
      llmCalled = true;
      return null;
    },
  });

  assert.equal(res.activityTag, 'Internal call');
  assert.equal(res.isInternal, true);
  assert.equal(res.confidence, 0.99);
  assert.equal(res.needsLlmReview, false);
  assert.equal(res.classifiedBy, 'rules');
  assert.equal(llmCalled, false);
});

test('keeps external corporate discovery call high-confidence without LLM escalation', async () => {
  const memberEmails = new Set(['alex.founder@gmail.com', 'sam@harborline.example']);
  const internalDomains = new Set(['harborline.example']);
  let llmCalled = false;

  const obs = {
    property: 'interaction.meeting',
    source: 'fathom',
    summary: 'Discovery call with Fernpoint',
    raw: { attendees: ['alex.founder@gmail.com', 'sam@harborline.example', 'vp-revops@fernpoint.example'] },
  };

  const res = await classifyActivityWithFallback(obs, {
    internalDomains,
    memberEmails,
    llmClassify: async () => {
      llmCalled = true;
      return null;
    },
  });

  assert.equal(res.activityTag, 'Discovery call');
  assert.equal(res.isInternal, false);
  assert.ok(res.confidence >= CLASSIFIER_CONFIDENCE_THRESHOLD);
  assert.equal(llmCalled, false);
});

test('flags ambiguous mixed-attendee call below threshold and escalates to LLM fallback', async () => {
  const memberEmails = new Set(['alex.founder@gmail.com', 'sam.founder@gmail.com']);
  const internalDomains = new Set(['harborline.example']);
  let llmCalled = false;

  const obs = {
    property: 'interaction.meeting',
    source: 'fathom',
    summary: 'Weekly sync',
    description: 'Discussed roadmap milestones and sprint priorities with our contractor.',
    raw: { attendees: ['alex.founder@gmail.com', 'sam.founder@gmail.com', 'contractor@gmail.com'] },
  };

  const ruleOnly = classifyActivity(obs, { internalDomains, memberEmails });
  assert.ok(ruleOnly.confidence < CLASSIFIER_CONFIDENCE_THRESHOLD);
  assert.equal(ruleOnly.needsLlmReview, true);

  const res = await classifyActivityWithFallback(obs, {
    internalDomains,
    memberEmails,
    llmClassify: async () => {
      llmCalled = true;
      return {
        activityTag: 'Internal call',
        isInternal: true,
        routingAction: 'internal_notes_only',
        confidence: 0.91,
        needsLlmReview: false,
        reason: 'Contractor sprint sync',
        classifiedBy: 'llm',
      };
    },
  });

  assert.equal(llmCalled, true);
  assert.equal(res.activityTag, 'Internal call');
  assert.equal(res.isInternal, true);
  assert.equal(res.classifiedBy, 'llm');
});

test('classifies teammate-to-teammate email as Internal email without LLM escalation', async () => {
  const memberEmails = new Set(['alex.founder@gmail.com', 'sam@harborline.example']);
  const internalDomains = new Set(['harborline.example']);

  const explicitObs = {
    property: 'interaction.email_received',
    source: 'gmail',
    summary: 'Fwd: Industry notes',
    raw: {
      from: 'sam@harborline.example',
      to: ['alex.founder@gmail.com'],
      is_internal: true,
      team_member: true,
      root_tag: 'Internal email',
    },
  };
  const explicitRes = classifyActivity(explicitObs, { internalDomains, memberEmails });
  assert.equal(explicitRes.activityTag, 'Internal email');
  assert.equal(explicitRes.isInternal, true);
  assert.equal(explicitRes.routingAction, 'internal_notes_only');
  assert.equal(explicitRes.needsLlmReview, false);

  const participantsObs = {
    property: 'interaction.email_sent',
    source: 'gmail',
    summary: 'Quick note',
    raw: { from: 'alex.founder@gmail.com', to: ['sam@harborline.example'] },
  };
  const participantsRes = classifyActivity(participantsObs, { internalDomains, memberEmails });
  assert.equal(participantsRes.activityTag, 'Internal email');
  assert.equal(participantsRes.isInternal, true);
  assert.equal(participantsRes.confidence, 0.99);
});

test('ROOT_ACTIVITY_TAGS includes all 7 unified Call Modes and email tags', () => {
  for (const tag of [
    'Sales call',
    'Customer call',
    'Internal call',
    'Partner call',
    'Investor call',
    'Network call',
    'Vendor / Skip',
    'Customer email',
    'Internal email',
  ]) {
    assert.ok(ROOT_ACTIVITY_TAGS.includes(tag), `missing expected call tag: ${tag}`);
  }
});
