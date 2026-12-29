import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createIngestV2Router } from '../src/routes/v2/ingest.mjs';

const WS = '11111111-1111-1111-1111-111111111111';
const ALLOWED_ENT = '22222222-2222-2222-2222-222222222222';
const BLOCKED_ENT = '33333333-3333-3333-3333-333333333333';

function makeFakeSupabase() {
  const upserts = [];
  return {
    upserts,
    from(table) {
      return {
        select() {
          const filters = {};
          const chain = {
            eq(k, v) { filters[k] = v; return chain; },
            maybeSingle() {
              if (table === 'entities' && filters.id === ALLOWED_ENT) {
                return Promise.resolve({ data: { id: ALLOWED_ENT, type: 'company' } });
              }
              if (table === 'companies') {
                return Promise.resolve({ data: { name: null } });
              }
              return Promise.resolve({ data: null });
            },
          };
          return chain;
        },
        upsert(rows, opts) {
          upserts.push({ table, rows, opts });
          return Promise.resolve({ error: null });
        },
      };
    },
  };
}

async function withServer({
  capability = 'read_write',
  book = null,
  duplicate = false,
  extractionImpl = null,
  memberUserId = 'u-bennet',
  noContent = false,
} = {}, fn) {
  const db = makeFakeSupabase();
  const recorded = {
    entities: [],
    observations: [],
    documents: [],
    claims: [],
    classifications: [],
    extractions: [],
  };

  let entitySeq = 1;
  const router = createIngestV2Router({
    getClient: () => db,
    getBook: async () => book,
    getEntity: async (_sb, ws, type, idents) => {
      const id = `ent-${type}-${entitySeq++}`;
      recorded.entities.push({ ws, type, idents, id });
      return id;
    },
    appendObservation: async (_sb, obs) => {
      recorded.observations.push(obs);
      if (duplicate) return null;
      return { id: 'obs-1', ...obs };
    },
    storeDocument: async (_sb, ws, doc) => {
      recorded.documents.push({ ws, doc });
    },
    assertEntityClaims: async (_sb, ws, id, payload) => {
      recorded.claims.push({ ws, id, payload });
    },
    saveClassification: async (_sb, ws, obsId, cls, by) => {
      recorded.classifications.push({ ws, obsId, cls, by });
    },
    runVoiceExtraction: async (_sb, ws, obs) => {
      recorded.extractions.push({ ws, obs });
      if (extractionImpl) return extractionImpl(obs);
      return {
        classified: { activityTag: 'Customer call', isInternal: false },
        routedToVoice: true,
        routedToBrain: false,
        themeId: 'theme-1',
      };
    },
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.workspaceId = WS;
    req.keyCapability = capability;
    req.memberUserId = memberUserId;
    req.noContent = noContent;
    req.apiKeyId = 'key-1';
    next();
  });
  app.use('/v2/ingest', router);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, { recorded, db });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('POST /v2/ingest/activity validates capability, fields, focus, and book scope', async () => {
  await withServer({ capability: 'read_only' }, async (base) => {
    const res = await fetch(`${base}/v2/ingest/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'meeting', text: 'hello', source_ref: 'edda://m/1' }),
    });
    assert.equal(res.status, 403);
  });

  await withServer({ book: new Set([ALLOWED_ENT]) }, async (base) => {
    const badChan = await fetch(`${base}/v2/ingest/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'carrier_pigeon', text: 'hi', source_ref: 'edda://1' }),
    });
    assert.equal(badChan.status, 400);

    const noRef = await fetch(`${base}/v2/ingest/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'meeting', text: 'Some transcript text here.' }),
    });
    assert.equal(noRef.status, 400);
    assert.equal((await noRef.json()).error, 'source_ref_or_external_id_required');

    const bareFocus = await fetch(`${base}/v2/ingest/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'meeting', text: 'Some text', source_ref: 'edda://2', focus: 'Acme Corp' }),
    });
    assert.equal(bareFocus.status, 400);
    assert.equal((await bareFocus.json()).error, 'invalid_focus');

    const blocked = await fetch(`${base}/v2/ingest/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'meeting', text: 'Some text', source_ref: 'edda://3', focus: BLOCKED_ENT }),
    });
    assert.equal(blocked.status, 404);
  });
});

test('POST /v2/ingest/activity records meeting with full provenance, raw doc, company link, and extraction', async () => {
  await withServer({}, async (base, { recorded }) => {
    const res = await fetch(`${base}/v2/ingest/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'meeting',
        source: 'edda',
        source_ref: 'edda://meeting/901',
        occurred_at: '2026-12-29T09:30:00Z',
        title: 'Acme Security Review',
        summary: 'Asked for SAML SSO before rollout.',
        text: 'Maya Chen: We need SAML SSO before we can roll this out across our engineering team next quarter.',
        speaker: { name: 'Maya Chen', email: 'maya@acme.com', role: 'VP Product' },
        company: 'Acme',
        project_id: 'proj-acme',
      }),
    });

    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.status, 'ingested');
    assert.equal(body.deduplicated, false);
    assert.equal(body.property, 'interaction.meeting_held');
    assert.equal(body.source, 'edda');
    assert.equal(body.source_ref, 'edda://meeting/901');
    assert.equal(body.project_id, 'proj-acme');
    assert.equal(body.document_stored, true);
    assert.equal(body.extraction.status, 'completed');
    assert.equal(body.extraction.routed_to_voice, true);
    assert.equal(body.extraction.theme_id, 'theme-1');

    assert.equal(recorded.observations.length, 1);
    assert.equal(recorded.observations[0].sourceRef, 'edda://meeting/901');
    assert.equal(recorded.observations[0].externalId, 'edda://meeting/901');
    assert.equal(recorded.observations[0].raw.project_id, 'proj-acme');
    assert.equal(recorded.observations[0].raw.contact_email, 'maya@acme.com');
    assert.equal(recorded.documents.length, 1);
    assert.equal(recorded.documents[0].doc.metadata.doc_type, 'meeting_notes');
    assert.equal(recorded.documents[0].doc.metadata.source_ref, 'edda://meeting/901');
    assert.equal(recorded.claims.length, 1);
    assert.equal(recorded.claims[0].payload.values.name, 'Acme');
  });
});

test('POST /v2/ingest/activity handles Buzz internal override, workspace anchor fallback, dedup, and extraction failure', async () => {
  await withServer({}, async (base, { recorded }) => {
    const res = await fetch(`${base}/v2/ingest/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'buzz',
        source: 'edda',
        source_ref: 'edda://buzz/msg-55',
        project_id: 'proj-internal',
        is_internal: true,
        text: 'Decision: keep enterprise annual discount floor at 15%.',
        run_extraction: false,
      }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.property, 'interaction.message_received');
    assert.equal(body.document_stored, false);
    assert.equal(body.extraction.status, 'skipped');
    assert.equal(recorded.entities[0].type, 'workspace');
    assert.equal(recorded.classifications.length, 1);
    assert.equal(recorded.classifications[0].cls.isInternal, true);
    assert.equal(recorded.classifications[0].by, 'human');
  });

  await withServer({ duplicate: true }, async (base, { recorded }) => {
    const res = await fetch(`${base}/v2/ingest/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'whatsapp',
        source_ref: 'edda://wa/1',
        text: 'Repeated excerpt',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'duplicate');
    assert.equal(body.deduplicated, true);
    assert.equal(recorded.documents.length, 0);
    assert.equal(recorded.extractions.length, 0);
  });

  await withServer({ extractionImpl: async () => { throw new Error('llm down'); } }, async (base) => {
    const res = await fetch(`${base}/v2/ingest/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'doc',
        source_ref: 'edda://doc/9',
        text: 'A long customer specification document outlining deployment needs across three regions.',
      }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.status, 'ingested');
    assert.equal(body.document_stored, true);
    assert.equal(body.extraction.status, 'failed');
  });
});
