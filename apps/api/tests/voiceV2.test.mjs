import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createVoiceV2Router } from '../src/routes/v2/voice.mjs';

const WS = '11111111-1111-1111-1111-111111111111';

function sampleData() {
  return {
    ok: true,
    source: 'core_themes',
    themes: [
      {
        id: 't-sso',
        slug: 'sso-rollout',
        title: 'Single sign-on before rollout',
        summary: 'Enterprise buyers require SAML SSO before production rollout.',
        category: 'feature_request',
        status: 'Open',
        priority: 'High',
        assignee: 'Maya',
        assigneeUserId: 'u-1',
        sumArr: 30000,
        contactsCount: 2,
        evidenceCount: 2,
        sourcesCount: 2,
        trendPct: 100,
        recent90: 2,
        prev90: 0,
        sentimentSplit: { positive: 0, neutral: 100, negative: 0 },
        topCompanies: [{ name: 'Acme', arr: 20000 }, { name: 'Birch', arr: 10000 }],
        categoryTags: ['feature request'],
        topicTags: ['sso'],
        brainId: 'b-root',
        brainSlug: 'root',
        brainName: 'Root',
        brainScope: 'explicit',
        brainFile: 'METRICS.md',
        updatedAt: '29 Dec 2026',
        evidence: [
          {
            id: 'e-1',
            themeId: 't-sso',
            claimId: 'c-1',
            title: 'Needs SAML SSO before rollout',
            quote: 'We need single sign-on before rollout.',
            confirmed: true,
            confirmedBy: 'Bennet',
            confirmedAt: '2026-12-28T10:00:00Z',
            isInternal: false,
            sentiment: 'neutral',
            severity: 'High',
            voiceCategory: 'feature_request',
            categoryTag: 'Feature request',
            source: 'fireflies',
            sourceLabel: 'Fireflies',
            sourceSystem: 'Fireflies',
            sourceTitle: 'Acme Q1 Kickoff',
            sourceRef: 'source://fireflies/call-1',
            contactId: 'p-1',
            contactName: 'Maya Chen',
            contactEmail: 'maya@acme.com',
            contactRole: 'VP Product',
            companyId: 'co-acme',
            companyName: 'Acme',
            companyDomain: 'acme.com',
            arr: 20000,
            saidAt: '2026-12-28T09:00:00Z',
            date: '28 Dec 2026',
            epistemicClass: 'confirmed',
            freshness: 'fresh',
            classifiedBy: 'human',
            causedByIds: ['c-2'],
            conflicts: [],
          },
          {
            id: 'e-2',
            themeId: 't-sso',
            claimId: 'c-2',
            title: 'Security team blocking launch',
            quote: 'Security will not approve login without SAML.',
            confirmed: false,
            isInternal: false,
            sentiment: 'negative',
            voiceCategory: 'feature_request',
            categoryTag: 'Feature request',
            source: 'gmail',
            sourceLabel: 'Gmail',
            sourceRef: 'source://gmail/thread-9',
            contactName: 'Sam Lee',
            contactRole: 'Security Lead',
            companyId: 'co-birch',
            companyName: 'Birch',
            arr: 10000,
            saidAt: '2026-12-27T12:00:00Z',
            date: '27 Dec 2026',
          },
        ],
      },
      {
        id: 't-int',
        slug: 'internal-pricing',
        title: 'Internal pricing review',
        summary: 'Team discussed annual discount guardrails.',
        category: 'internal_insight',
        status: 'Monitoring',
        priority: 'Low',
        sumArr: 0,
        contactsCount: 1,
        evidenceCount: 1,
        brainId: 'b-agency',
        brainSlug: 'dom-bennet',
        brainName: 'Dom/Bennet',
        evidence: [
          {
            id: 'e-3',
            themeId: 't-int',
            claimId: 'c-3',
            title: 'Hold 15% cap',
            quote: 'Let us keep discounts capped at 15 percent.',
            confirmed: false,
            isInternal: true,
            sentiment: 'neutral',
            voiceCategory: 'internal_insight',
            source: 'edda',
            sourceRef: 'edda://meeting/42',
            companyName: 'Workspace',
            arr: 0,
            saidAt: '2026-12-26T08:00:00Z',
            date: '26 Dec 2026',
          },
        ],
      },
    ],
    links: {
      causedBy: [{ from: 'c-1', to: 'c-2', kind: 'caused_by' }],
      conflicts: [{ id: 'cf-1', entityId: 'co-acme', property: 'close_date', status: 'open' }],
    },
  };
}

function makeFakeDb() {
  const updates = [];
  const db = {
    updates,
    from(table) {
      return {
        update(patch) {
          return {
            eq(k1, v1) {
              return {
                eq(k2, v2) {
                  updates.push({ table, patch, where: { [k1]: v1, [k2]: v2 } });
                  return Promise.resolve({ error: null });
                },
              };
            },
          };
        },
      };
    },
  };
  return db;
}

async function withServer({ book = null, capability = 'read_write', data = sampleData(), db = makeFakeDb() } = {}, fn) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.workspaceId = WS;
    req.keyCapability = capability;
    next();
  });

  const mentionCalls = [];
  const router = createVoiceV2Router({
    getClient: () => db,
    getBook: async () => book,
    loadThemes: async (_sb, _ws, passedBook) => {
      if (passedBook instanceof Set) {
        return {
          ...data,
          themes: data.themes.filter((t) => (t.evidence ?? []).some((e) => e.companyId && passedBook.has(e.companyId))),
        };
      }
      return data;
    },
    loadStateRow: async (_sb, _ws, id) => {
      if (id === 't-sso') return { table: 'fact_themes', row: { id: 't-sso', status: 'Open', priority: 'High' } };
      if (id === 't-int') return { table: 'voice_themes', row: { id: 't-int', status: 'Monitoring', priority: 'Low' } };
      return { table: null, row: null };
    },
    loadMentions: async (_sb, ws, passedBook, query) => {
      mentionCalls.push({ ws, passedBook, query });
      return { mentions: [{ id: 'm-1', name: 'Birch', kind: 'customer_example', quote: 'Birch uses SSO' }], total: 1 };
    },
  });

  app.use('/v2/voice', router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, { db, mentionCalls });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET /v2/voice/themes filters by category, brain slug, status, and search query', async () => {
  await withServer({}, async (base) => {
    const all = await (await fetch(`${base}/v2/voice/themes`)).json();
    assert.equal(all.total, 2);
    assert.equal(all.themes[0].sum_arr, 30000);
    assert.equal(all.themes[0].company_count, 2);
    assert.equal(all.themes[0].evidence_count, 2);
    assert.equal(all.themes[0].brain_slug, 'root');

    const byBrain = await (await fetch(`${base}/v2/voice/themes?brain_id=dom-bennet`)).json();
    assert.equal(byBrain.total, 1);
    assert.equal(byBrain.themes[0].id, 't-int');

    const byQuery = await (await fetch(`${base}/v2/voice/themes?q=saml&category=feature_request`)).json();
    assert.equal(byQuery.total, 1);
    assert.equal(byQuery.themes[0].id, 't-sso');
  });
});

test('GET /v2/voice/themes/:id returns full quote provenance and graph links', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/v2/voice/themes/t-sso`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.theme.id, 't-sso');
    assert.equal(body.evidence.length, 2);
    assert.equal(body.evidence[0].source_ref, 'source://fireflies/call-1');
    assert.equal(body.evidence[0].confirmed, true);
    assert.equal(body.evidence[0].company_name, 'Acme');
    assert.equal(body.evidence[0].arr, 20000);
    assert.deepEqual(body.links.caused_by, [{ from: 'c-1', to: 'c-2', kind: 'caused_by' }]);
    assert.equal(body.links.conflicts.length, 1);

    const miss = await fetch(`${base}/v2/voice/themes/does-not-exist`);
    assert.equal(miss.status, 404);
  });
});

test('PATCH /v2/voice/themes/:id enforces read-only keys, validation, and book visibility', async () => {
  await withServer({ capability: 'read_only' }, async (base) => {
    const res = await fetch(`${base}/v2/voice/themes/t-sso`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Archived' }),
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'read_only_key');
  });

  await withServer({ book: new Set(['co-other']) }, async (base) => {
    const res = await fetch(`${base}/v2/voice/themes/t-sso`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Planned' }),
    });
    assert.equal(res.status, 404);
  });

  await withServer({}, async (base, { db }) => {
    const bad = await fetch(`${base}/v2/voice/themes/t-sso`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Bogus' }),
    });
    assert.equal(bad.status, 400);

    const ok = await fetch(`${base}/v2/voice/themes/t-sso`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Archived', priority: 'Low', assignee_user_id: 'u-2' }),
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.status, 'Archived');
    assert.equal(body.priority, 'Low');
    assert.equal(body.assignee_user_id, 'u-2');
    assert.equal(db.updates.length, 1);
    assert.equal(db.updates[0].table, 'fact_themes');
  });
});

test('GET /v2/voice/facts filters confirmed, sentiment, and internal flags', async () => {
  await withServer({}, async (base) => {
    const confirmed = await (await fetch(`${base}/v2/voice/facts?confirmed=true`)).json();
    assert.equal(confirmed.total, 1);
    assert.equal(confirmed.facts[0].id, 'e-1');
    assert.equal(confirmed.facts[0].theme_id, 't-sso');

    const internal = await (await fetch(`${base}/v2/voice/facts?is_internal=true`)).json();
    assert.equal(internal.total, 1);
    assert.equal(internal.facts[0].source_ref, 'edda://meeting/42');

    const bad = await fetch(`${base}/v2/voice/facts?confirmed=maybe`);
    assert.equal(bad.status, 400);
  });
});

test('GET /v2/voice/graph and /v2/voice/mentions return expected shapes', async () => {
  await withServer({}, async (base, { mentionCalls }) => {
    const graph = await (await fetch(`${base}/v2/voice/graph`)).json();
    assert.equal(graph.nodes.length, 2);
    assert.equal(graph.edges.length, 2);
    assert.equal(graph.edges[0].kind, 'caused_by');
    assert.equal(graph.edges[0].from_theme_id, 't-sso');
    assert.equal(graph.edges[1].kind, 'conflict');
    assert.deepEqual(graph.edges[1].theme_ids, ['t-sso']);

    const mentions = await (await fetch(`${base}/v2/voice/mentions?category=customer_example&limit=5`)).json();
    assert.equal(mentions.total, 1);
    assert.equal(mentions.mentions[0].name, 'Birch');
    assert.equal(mentionCalls.length, 1);
    assert.equal(mentionCalls[0].query.category, 'customer_example');
  });
});
