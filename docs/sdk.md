# SDKs: TypeScript and Python

Root's `/v2` API has two small clients, one for TypeScript and one for Python. Both cover the
same everyday operations: who the key acts as, accounts, people and deals, engineered context, queries
across many accounts, attention, the Inbox, tasks, conversations, Pulse, the GTM Brain, and the one
write, `record`. Anything else on `/v2` is one `request()` call away.

Both are generated from, or checked against, one OpenAPI 3.1 spec:
[`apps/api/openapi/v2.yaml`](../apps/api/openapi/v2.yaml). A test
(`apps/api/tests/openapiDrift.test.mjs`) loads that spec and the real API router and fails when a
documented route no longer exists, so the spec cannot quietly drift from the server.

## Install

The packages are not on npm or PyPI yet; publishing is a separate step. Until then, install from a
checkout:

```bash
# TypeScript (Node 18+, Deno, Bun or a browser; no runtime dependencies)
cd packages/sdk && npm run build && npm pack
npm install ./root-sdk-0.1.0.tgz

# Python (3.9+, standard library only)
pip install ./packages/sdk-python
```

Once published:

```bash
npm install @useroothq/sdk
pip install root-sdk
```

Both read `ROOT_API_KEY` (a `pk_…` key from Settings, API keys) and `ROOT_API_URL`
(default `https://api.useroothq.com`; set it to your own origin on a self-hosted install), or take
them as arguments.

```ts
import { Root } from '@useroothq/sdk';
const ns = new Root({ apiKey: process.env.ROOT_API_KEY });
```

```python
from root_sdk import Root
ns = Root(api_key="pk_...")
```

## 1. Context before a call

Ask for the account as it stands, cut for the task. `focus` can be an email, a domain, a LinkedIn
URL, an entity id, a deal id or a name. A name that matches several records comes back as
`{ status: "ambiguous", candidates }`; pick one and call again.

```ts
import { Root, isAmbiguous } from '@useroothq/sdk';

const ns = new Root();
const ctx = await ns.context({ focus: 'rowan@lumenfreight.example', intent: 'call_prep' });
if (isAmbiguous(ctx)) {
  console.log('Which one?', ctx.candidates);
} else {
  console.log(ctx.summary);
  for (const f of ctx.current_position ?? []) console.log(`- ${f.category}: ${f.content}`);
}
```

```python
from root_sdk import Root, is_ambiguous

ns = Root()
ctx = ns.context("rowan@lumenfreight.example", intent="call_prep")
if is_ambiguous(ctx):
    print("Which one?", ctx["candidates"])
else:
    print(ctx.get("summary"))
    for f in ctx.get("current_position", []):
        print(f"- {f['category']}: {f['content']}")
```

## 2. Record after a call

You record what happened; Root derives the facts. `focus` must be a precise identifier (email,
domain, LinkedIn URL or entity id), never a bare name. Give each observation an `external_id` so a
retry is a no-op, and check `rejected`: a partial write never reads as a complete one.

```ts
const res = await ns.record({
  focus: 'rowan@lumenfreight.example',
  observations: [
    { kind: 'event', property: 'interaction.call', value: { summary: 'Discovery call: wants a pilot in Q1' },
      source: 'my-notetaker', external_id: 'call-2026-11-20:event', observed_at: '2026-11-20T15:00:00Z' },
    { kind: 'state', property: 'job_title', value: 'VP Operations', source: 'my-notetaker',
      external_id: 'call-2026-11-20:title' },
  ],
});
console.log(`recorded ${res.recorded}`, res.rejected ?? []);
```

```python
res = ns.record("rowan@lumenfreight.example", [
    {"kind": "event", "property": "interaction.call", "value": {"summary": "Discovery call: wants a pilot in Q1"},
     "source": "my-notetaker", "external_id": "call-2026-11-20:event", "observed_at": "2026-11-20T15:00:00Z"},
    {"kind": "state", "property": "job_title", "value": "VP Operations", "source": "my-notetaker",
     "external_id": "call-2026-11-20:title"},
])
print("recorded", res["recorded"], res.get("rejected", []))
```

## 3. Accounts gone quiet

`last_activity_before` takes a duration (`30d`, `12h`, `90m`). Combine it with `has_open_deal` to
find the deals nobody is working, or ask `attention` for the ranked list with a suggested action
each.

```ts
const quiet = await ns.listAccounts({ last_activity_before: '21d', has_open_deal: true, sort: 'pipeline_value' });
for (const a of quiet.accounts) console.log(a.name, a.pipeline_value, a.last_activity_at);

const { items } = await ns.attention({ limit: 10 });
for (const i of items) console.log(`${i.kind}: ${i.entity_name}: ${i.suggested_action}`);
```

```python
quiet = ns.list_accounts(last_activity_before="21d", has_open_deal=True, sort="pipeline_value")
for a in quiet["accounts"]:
    print(a.get("name"), a.get("pipeline_value"), a.get("last_activity_at"))

for i in ns.attention(limit=10)["items"]:
    print(f"{i['kind']}: {i.get('entity_name')}: {i['suggested_action']}")
```

## 4. SQL over the warehouse views

One read-only `SELECT` over `accounts`, `people`, `deals`, `activities`, `deal_stage_history` and
`sync_runs`, seeing exactly what the key sees everywhere else. `rows` are arrays in `columns` order;
`truncated` says more rows matched than `limit` (default 1,000, at most 5,000). Read-only keys may
call it.

```ts
const { columns, rows, truncated } = await ns.sql({ query: 'select name, domain from accounts order by name', limit: 100 });
```

```python
out = ns.sql("select name, domain from accounts order by name", limit=100)
```

A query that is not a single read is refused: `RootError` with `code` `sql_rejected` and the
reason in `detail`. The other codes: `invalid_limit`, `sql_error`, `sql_timeout` (408),
`sql_too_large` (413), `sql_unavailable` (503).

## 5. Every page of a list

`listAccounts`, `listPeople`, `listDeals` and `listConversations` answer a page with `has_more`.
`paginate` walks them all; it advances by what each page held (the API caps `limit`) and stops on
an empty page.

```ts
for await (const a of ns.paginate('listAccounts', { include: 'all', limit: 200 })) console.log(a.name);
```

```python
for a in ns.paginate("list_accounts", include_all=True, limit=200):
    print(a.get("name"))
```

## Errors, retries and timeouts

Every failure is a `RootError` with `status`, `code`, `detail`, the parsed `body` and
`retryAfter` / `retry_after` (seconds, when the API said). `code` is the API's stable error code
(`entity_not_found`, `unknown_query_param`, `invalid_api_key`, `api_key_expired`, `read_only_key`,
`rate_limited`, `subscribe_required`, `feature_not_in_plan`, …) or one of the SDK's own:

| code | status | when |
| --- | --- | --- |
| `timeout` | 0 | no complete answer within the timeout (the body included) |
| `network_error` | 0 | the connection failed (refused, reset, DNS) |
| `redirect` | 3xx | the API redirected a write; a write is never re-sent across a redirect. Point the base URL at the final address |
| `invalid_response` | 2xx | the answer was not JSON, usually because the base URL points at the web app or a proxy page |

List routes reject a filter they do not know rather than ignoring it, and the TypeScript types make
that a compile error too.

**Retries.** Both clients retry up to `maxRetries` / `max_retries` times (default 2; 0 turns them
off, per client or per call), with exponential backoff and jitter, and wait `Retry-After` when the
API sends it (a wait longer than `maxRetryDelayMs` / `max_retry_delay`, default 60 s, is not waited
for: the error comes back with `retryAfter` set).

- `429` is always retried: the rate limiter (600 calls a minute per key) refused it before it ran.
- `408`, `502`, `503`, `504`, timeouts and network failures are retried only when the call is safe
  to send twice: every `GET`, the read-only `POST`s (`context`, `query`, `sql`), and `record` when
  every observation carries an `external_id` (the API drops a repeat). A `record` without them is
  sent once.
- `400`, `401`, `402`, `403`, `404` and `500` are never retried.

**Timeouts.** `timeoutMs` / `timeout` (default 60 s) bounds each attempt, body included. In
TypeScript pass `signal` (an `AbortSignal`) to cancel a call; it rejects with the signal's reason and
is not retried.

**Base URL.** With or without a trailing slash, `http` or `https`, and with a path prefix when a
self-hosted install sits behind a proxy (`https://ns.example/api`). A URL without a scheme is refused
when the client is created. Reads follow redirects; the Python client never sends the key to another
host on a redirect (fetch drops it itself).

## Runtimes

- TypeScript: Node 18, 20 and 22 (tested), Deno, Bun, browsers and edge runtimes: no runtime
  dependencies and no Node-only APIs, only `fetch`, `AbortController` and `URL`. The package is ESM;
  `require('@useroothq/sdk')` works on Node 20.19+ and 22.12+ (require of ESM), and on Node 18 use
  `await import('@useroothq/sdk')`. The types work under `moduleResolution` `bundler`, `node16` and
  `nodenext`.
- Python: 3.9 to 3.14, standard library only (tests run on 3.11, 3.13 and 3.14; the source parses
  under the 3.9 and 3.10 grammars).

## What is covered

| TypeScript | Python | Route |
| --- | --- | --- |
| `whoami()` | `whoami()` | `GET /v2/workspace/whoami` |
| `workspaceStatus()` | `workspace_status()` | `GET /v2/workspace/status` |
| `listAccounts()` | `list_accounts()` | `GET /v2/accounts` |
| `getAccount(id)` | `get_account(id)` | `GET /v2/accounts/{id}` |
| `accountOutlook(id)` | `account_outlook(id)` | `GET /v2/accounts/{id}/outlook` |
| `pipelineOutlook()` | `pipeline_outlook()` | `GET /v2/accounts/outlook` |
| `listPeople()` | `list_people()` | `GET /v2/people` |
| `getPerson(id)` | `get_person(id)` | `GET /v2/people/{id}` |
| `listDeals()` | `list_deals()` | `GET /v2/deals` |
| `getDeal(id)` | `get_deal(id)` | `GET /v2/deals/{id}` |
| `context()` | `context()` | `POST /v2/context` |
| `query()` | `query()` | `POST /v2/query` |
| `attention()` | `attention()` | `GET /v2/attention` |
| `inbox()` | `inbox()` | `GET /v2/inbox` |
| `getInboxItem(id)` | `get_inbox_item(id)` | `GET /v2/inbox/{id}` |
| `tasks()` | `tasks()` | `GET /v2/action-items` |
| `listConversations()` | `list_conversations()` | `GET /v2/conversations` |
| `searchConversations()` | `search_conversations(q)` | `GET /v2/conversations/search` |
| `conversationSource()` | `conversation_source(ref)` | `GET /v2/conversations/source` |
| `pulse()` | `pulse()` | `GET /v2/pulse` |
| `brain()` | `brain()` | `GET /v2/gtm-brain` |
| `brainSearch()` | `brain_search(q)` | `GET /v2/gtm-brain/search` |
| `brainFile()` | `brain_file(path)` | `GET /v2/gtm-brain/file` |
| `record()` | `record(focus, observations)` | `POST /v2/observations` |
| `sql()` | `sql(query)` | `POST /v2/sql` |
| `paginate()` | `paginate()` | the list routes, every page |

Root Cloud has a few more `/v2` routes of its own; they are not in this spec or these clients.

## Changing the API

1. Change the route, then `apps/api/openapi/v2.yaml`. Run `node --test tests/openapiDrift.test.mjs`
   in `apps/api`: besides the paths, it calls every documented operation through the real app over
   the fake database (seeded by `apps/api/tests/v2World.mjs`), and fails when a documented query
   parameter is refused, a list route accepts one the spec does not list, or a 200 answer does not
   match its schema. Lint the spec: `npx @redocly/cli@2.77.0 lint apps/api/openapi/v2.yaml`.
2. Regenerate the TypeScript types: `node scripts/gen-types.mjs` in `packages/sdk` (pinned
   `openapi-typescript`). `npm test` there fails while `src/schema.ts` is older than the spec.
3. Add or change the method in both clients. Each one's tests compare its method table with the
   spec's operations, so a new operation without a method fails both. `npm test` in
   `packages/sdk` and `python3 -m pytest` in `packages/sdk-python` also run each client against
   the real API over the fake database (`packages/sdk/test/fake-api.mjs`).
