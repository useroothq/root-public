# @useroothq/sdk

A typed client for the Root Context API (`/v2`): accounts, people, deals, engineered context,
attention, the Inbox, tasks, conversations, Pulse, the GTM Brain, and `record`. No runtime
dependencies and no Node-only APIs: it needs a global `fetch` (Node 18+, Deno, Bun, browsers, edge
runtimes) or one passed in. ESM; `require()` works where Node loads ESM from CommonJS (20.19+,
22.12+), otherwise `await import('@useroothq/sdk')`.

```ts
import { Root } from '@useroothq/sdk';

const ns = new Root({ apiKey: process.env.ROOT_API_KEY });
const ctx = await ns.context({ focus: 'rowan@lumenfreight.example', intent: 'call_prep' });
const quiet = await ns.listAccounts({ last_activity_before: '30d', has_open_deal: true });
await ns.record({ focus: 'rowan@lumenfreight.example', observations: [{ kind: 'event', property: 'interaction.call', value: { summary: 'Intro call' } }] });
```

Failures are `RootError` (`status`, `code`, `detail`, `retryAfter`), including timeouts and
network failures (status 0). Safe calls are retried on 429/502/503/504 with backoff and
Retry-After (`maxRetries`, default 2); `timeoutMs` (default 60 s) covers the whole call; pass
`signal` to cancel. `ns.paginate('listAccounts', params)` walks every page.

Types are generated from the OpenAPI spec (`apps/api/openapi/v2.yaml`) with a pinned
`openapi-typescript`; `node scripts/gen-types.mjs` regenerates `src/schema.ts`. Full guide and
examples: [docs/sdk.md](../../docs/sdk.md).

Apache-2.0.
