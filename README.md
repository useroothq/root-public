<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/root-wordmark-dark.svg" />
    <img src=".github/assets/root-wordmark-light.svg" alt="Root" width="220" />
  </picture>
</p>

<h3 align="center">The foundation your whole go-to-market grows from.</h3>

<p align="center">Give your team and your agents the strategy and customer context to build your revenue system.</p>

<p align="center">
  <a href="https://useroothq.com">Website</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="docs/self-host-bundled.md">Self-host</a> ·
  <a href="https://cal.com/bennetglinder/root-partner">Managed hosting</a> ·
  <a href="https://discord.gg/wmbsDeAVm">Discord</a>
</p>

<br />


Root connects how your company sells with what is happening across its accounts. Your GTM Brain holds the strategy; your Context Graph connects first-party customer history across accounts, people and deals. Together, they give your team and agents a foundation for a revenue system that improves with every conversation and deal.

Purpose-built for RevOps, Root works with Claude Code, ChatGPT, GrokBot and any other MCP-compatible agent. Root provides the foundation; you bring the assistant. Run it on your servers or ours.

## Who Root is for

- **RevOps teams and leaders.** Own the data, definitions, systems and handoffs your revenue process runs on.
- **Revenue and GTM engineers.** Build workflows and agent integrations on shared strategy and customer context.
- **Founders.** Turn customer knowledge into a repeatable revenue system, even before your first RevOps hire.
- **CROs and revenue leaders.** Review pipeline risk, understand deal outcomes and prioritize improvements.

## Quick Start

You need a server with Docker (Compose v2.24 or later) and Node 18 or later, three DNS records (`app`, `api`, `mcp`) pointing at it, and an AI provider key. Then run:

```bash
npx @useroothq/cli selfhost
```

It asks for your domain and AI key, writes the stack into `./root`, generates every secret, starts it and prints the link that makes you the owner. `npx @useroothq/cli selfhost status` checks on it and `npx @useroothq/cli update` updates it.

Prefer to do it by hand, or build from source:

```bash
git clone https://github.com/useroothq/root.git && cd root
cp root.env.example root.env
# Set APP_DOMAIN, API_DOMAIN, MCP_DOMAIN and an AI provider key in root.env
node scripts/selfhost-keys.mjs root.env
docker compose --env-file root.env up -d --build
```

The [self-hosting guide](docs/self-host-bundled.md) covers local installs, updates, backups and running the models on your own Claude or ChatGPT subscription.

## MCP Server

The CLI signs you in, creates a workspace key and registers the MCP server with your agent:

```bash
npx @useroothq/cli init
```

For a self-hosted install, add `--url https://api.yourdomain.com`. To configure a client by hand:

```json
{
  "mcpServers": {
    "Root": {
      "command": "npx",
      "args": ["-y", "@useroothq/mcp"],
      "env": {
        "ROOT_API_KEY": "your-workspace-key",
        "ROOT_API_URL": "https://api.yourdomain.com"
      }
    }
  }
}
```

| Tool | What It Does |
|---|---|
| `whoami` | The identity, access scope, usage, and next setup steps for the current key |
| `brain` | Reads, searches, proposes, archives, and maintains GTM Brain files (`brain/icp/core.md` holds the ICP) |
| `brief` | The written brief plus facts, stakeholders, deal details, and timeline for one person, account, or deal (`intent: "full_record"` for the full record) |
| `search` | Searches facts, topics (`topics: true`, `topic`, `focus`, `tag`), and calls/emails in one call |
| `find` | Filtered lists of people, accounts, and deals (`kind: "outlook"` for deal health and close odds) |
| `conversations` | Call, email, and Slack cards, plus one source's exact words by ref |
| `score` | Scores accounts against your ICP |
| `record` | The single write verb: logs new observations and facts |
| `sql` | Read-only SQL over the warehouse views, scoped to the caller's book |
| `my_desk` | Your team's rules, skills, and GTM jobs |
| `metrics` | Semantic-layer numbers and definitions computed in code, plus GTM audit snapshot and answers |

Every response is scoped to what the person behind the key may see. The same context is available over the REST API at `/v2/context`.

## Why open source?

Your revenue system depends on your company's strategy and customer knowledge. You should be able to inspect the foundation it runs on, host it yourself and build the workflows your business needs.

Root gives RevOps teams that foundation. Your team decides what to build, which agents to use and which changes to accept.

## Deployment Options

- **Self-Hosted**: run Root for free on your own infrastructure with Docker Compose. [Get started →](docs/self-host-bundled.md)
- **Root Cloud**: managed hosting with automatic updates, unlimited teammates, the meeting note-taker and Slack. One plan at levels, starting with a free trial. [Talk to the founder →](https://cal.com/bennetglinder/root-partner)

## Architecture and Tech Stack

An API serves the app, the REST API and the agent tools, a worker runs syncs, backfills and extraction, and PostgreSQL holds the graph, the claims and the brain. The MCP server and CLI are separate packages, so agents connect without touching the server code.

- [Docker Compose](https://docs.docker.com/compose/)
- [PostgreSQL](https://www.postgresql.org/) via [Supabase](https://supabase.com/)
- [Node.js](https://nodejs.org/) and [Express](https://expressjs.com/)
- [React](https://react.dev/), [Vite](https://vite.dev/) and [Tailwind CSS](https://tailwindcss.com/)
- [Model Context Protocol](https://modelcontextprotocol.io/)

## Documentation

- [Self-hosting](docs/self-host-bundled.md): install, update and back up your own server
- [SDKs](docs/sdk.md): the TypeScript and Python clients for the API
- [Full docs](https://docs.useroothq.com)

## Contact

- [Discord](https://discord.gg/wmbsDeAVm)
- [Talk to the founder](https://cal.com/bennetglinder/root-partner)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [security policy](SECURITY.md).

## License

The server is licensed under [AGPL-3.0](LICENSE). The MCP server (`apps/mcp`) and CLI (`apps/cli`) are licensed under Apache-2.0, so installing them does not place your project under the AGPL.

Every feature is in this repo. Root Cloud runs this same code plus a small private layer in `src/hosted/` folders that only runs the hosted service: billing, Clerk sign-in and the operator's admin tools. A feature that needs a provider key you have not set (Slack, the meeting note-taker) tells you so when you use it.

"Root" and the Root logo are trademarks and are not licensed under the AGPL or Apache-2.0.
