# Root docs

Root is the open-source foundation for RevOps. These docs explain the Context Graph, data connections and agent tools behind it. Start with [Root positioning](positioning.md) for the product definition, audience and approved language, then read the technical guides below.

## How it works

- **[Context graph](./context-graph.md)**: start here. What the graph is, why go-to-market agents need one, and how every signal becomes one record per account that an agent reads in one call.
- [Context engineering](./context-engineering.md): what an agent reads before it acts. How evidence is ranked, compressed and searched.
- [Identity resolution](./identity-resolution.md): how every email, call and CRM row folds into one record per person and company.
- [Claims](./claims.md): the facts Root extracts from conversations, and how they roll up across accounts.
- [Data model](./data-model.md): your CRM in Postgres you own, as raw records and typed tables to query.

## Brain and signals

- [ICP scoring and GTM context](./icp-scoring.md): your ICP, the scorer, and how closed deals teach it.
- [Intent score](./intent-score.md): which accounts are moving now, from your own data and the market.

## Run it

- [Self-hosting](./self-host-bundled.md): install, update and back up Root on your own server.
- [Agent activity](./api-mcp-activity.md): when and how your agents call the API and MCP server.
- [SDKs](./sdk.md): the TypeScript and Python clients for the `/v2` API, and the OpenAPI spec behind them.
- [Product events](./product-events.md): the events Root Cloud records about its own use, and nothing else.
