<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/root-wordmark-dark.svg" />
    <img src=".github/assets/root-wordmark-light.svg" alt="Root" width="220" />
  </picture>
</p>

<h3 align="center">Open-source customer intelligence for your team and AI.</h3>

<p align="center">Turn years of customer calls, emails, and team knowledge into insights you can act on. Identify patterns across accounts, decide what to improve, and trace every answer back to the quote behind it.</p>

<p align="center">
  <a href="https://docs.useroothq.com"><img src="https://img.shields.io/badge/Docs-2c49c2?style=flat&logo=readthedocs&logoColor=white" alt="Docs" /></a>
  <a href="https://useroothq.com"><img src="https://img.shields.io/badge/Website-1f2937?style=flat&logo=googlechrome&logoColor=white" alt="Website" /></a>
  <a href="https://docs.useroothq.com/templates/overview/"><img src="https://img.shields.io/badge/Templates-15803d?style=flat&logo=react&logoColor=white" alt="Templates" /></a>
  <a href="https://docs.useroothq.com/trust/overview/"><img src="https://img.shields.io/badge/Trust%20Center-b45309?style=flat&logo=letsencrypt&logoColor=white" alt="Trust Center" /></a>
  <a href="https://discord.gg/wmbsDeAVm"><img src="https://img.shields.io/badge/Discord-5865F2?style=flat&logo=discord&logoColor=white" alt="Discord" /></a>
</p>

> [!TIP]
> **Don't want to self-host?** Root Cloud runs the same open-source core for you, with managed hosting, automatic updates, and hosted connectors. [Start with Root Cloud →](https://app.useroothq.com) · [Talk to the founder →](https://cal.com/bennetglinder/root-partner)

## About

Root is an open-source, self-hosted customer intelligence foundation. It connects your calls, emails, Slack threads, and CRM records into three core surfaces:

- **Voice of Customer:** group recurring requests, bugs, feedback, churn risks, and win drivers into `Themes` and `Facts` with verbatim quotes, account revenue counted once per company, and an `Evidence Graph`.
- **Customer Memory:** run `Entity resolution` across tools, build living `Account Briefs`, keep `CRM alignment`, track `Third-party mentions`, and enforce per-person `Privacy`.
- **Feedback Loops:** keep your `Company Brain` in readable Markdown with `Git sync`, `Learning loops` that propose playbook edits from real calls, and a `Changelog` for team review.

Most teams can now build their own tools with AI to give agents context or analyze customer conversations. The ongoing work is keeping calls and emails up to date, matching people and companies across tools, and linking answers to evidence your team can check. Root handles that work as new conversations come in.

Keep HubSpot or Pipedrive as your CRM. Run Root on your own infrastructure, own your PostgreSQL database, and feed Claude, ChatGPT, Codex, Cursor, or your own app over MCP, SQL, and REST.

## Screenshots

<table>
  <tr>
    <th width="50%">Voice of Customer</th>
    <th width="50%">Theme Detail &amp; Quotes</th>
  </tr>
  <tr>
    <td><img src=".github/assets/screenshots/voice-insights.png" alt="Voice of Customer themes ranked by ARR and evidence count" /></td>
    <td><img src=".github/assets/screenshots/voice-insight-detail.png" alt="Theme detail panel with verbatim quotes, affected accounts, and triage status" /></td>
  </tr>
  <tr>
    <th>Account Brief (Customer Memory)</th>
    <th>Company Brain &amp; Feedback Loops</th>
  </tr>
  <tr>
    <td><img src=".github/assets/screenshots/account-brief.png" alt="Account Brief showing current state, dated facts, next steps, and account health" /></td>
    <td><img src=".github/assets/screenshots/go-to-market-brain.png" alt="Company Brain Markdown editor, Git sync, and pending update proposals" /></td>
  </tr>
</table>

## Supported Models

| Provider | Ingestion &amp; Briefs | Local / Self-hosted |
|---|:---:|:---:|
| OpenRouter (`OPENROUTER_API_KEY`) | ✅ | ✅ |
| Anthropic (`ANTHROPIC_API_KEY`) | ✅ | ✅ |
| Ollama / any OpenAI-compatible endpoint (`LLM_BASE_URL`) | ✅ | ✅ |
| Codex subscription runner (`ROOT_AI_RUNS_ON=codex`) | ✅ | ✅ |

## Who Root Is For

- **Founders** deciding what to build next from what buyers keep asking for, weighted by account value and backed by verbatim quotes.
- **Sales and RevOps teams** checking why deals stall, tracking promises across calls, and spotting where CRM records drift from what buyers said.
- **Product teams** weighing how many accounts need a feature, reviewing customer quotes across calls and emails, and creating linked Linear issues.
- **Customer success teams** spotting churn risks, open blockers, and unfulfilled commitments before renewal.
- **Developers and AI engineers** embedding Account Briefs, Voice Insights, and Company Brain into their own apps using the `/v2` REST API, MCP server, read-only SQL, and starter templates.
- **Self-hosting and security-conscious teams** keeping every call transcript, email, and fact in their own PostgreSQL database with local Ollama or their own AI keys.

## Quick Start

You need Docker (Compose v2.24 or newer), Node 18 or newer, three DNS records (`app`, `api`, `mcp`), and an AI provider key. Run:

```bash
npx @useroothq/cli selfhost
```

The installer checks Docker, asks for your domain and AI key, writes the stack into `./root`, generates every secret, starts the containers, and prints your one-time owner signup link.

- **Try locally with no domain or DNS:** `npx @useroothq/cli selfhost --local`
- **Check container health:** `npx @useroothq/cli selfhost status`
- **Update to the latest release:** `npx @useroothq/cli@latest update`

To build and run from a source checkout:

```bash
git clone https://github.com/useroothq/root-public.git && cd root-public
cp root.env.example root.env
# Set APP_DOMAIN, API_DOMAIN, MCP_DOMAIN and OPENROUTER_API_KEY (or ANTHROPIC_API_KEY) in root.env
node scripts/selfhost-keys.mjs root.env
docker compose --env-file root.env up -d --build
```

See the [self-hosting guide](docs/self-host-bundled.md) for local TLS, SMTP, backups, and running background reads on Ollama or your own Codex runner.

## MCP Server

Root exposes a lean MCP server (`@useroothq/mcp`) so Claude, ChatGPT, Codex, Cursor, or your own agent can read Account Briefs, search Voice themes, query synced CRM views with SQL, and propose Company Brain updates.

Sign in, create a workspace key, and connect your coding agent in one command:

```bash
npx @useroothq/cli init
```

Add `--url https://api.yourdomain.com` for a self-hosted install. For hosted Streamable HTTP clients (Claude, ChatGPT, Grok), connect directly to:

```text
https://mcp.useroothq.com/mcp
```

To configure stdio manually:

```json
{
  "mcpServers": {
    "root": {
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
| `whoami` | Identity, access scope, usage, and setup steps for the current key |
| `brain` | Reads, searches, proposes, archives, and updates Company Brain Markdown files |
| `brief` | Written Account Brief plus ranked facts, stakeholders, mentions, deal details, and timeline |
| `search` | Searches facts, themes (`themes: "all"`, `topics: true`, `tag`), and calls or emails |
| `find` | Filtered lists of people, accounts, deals (`kind: "outlook"`), and third-party mentions (`kind: "mentions"`) |
| `conversations` | Call, email, and Slack cards, plus exact source text by ref |
| `documents` | Personal and workspace briefs, meeting briefs, and saved reports |
| `workflows` | Operational workflows such as post-meeting briefs and recurring summaries |
| `tasks` | Commitments from calls and emails, with Linear links and status updates |
| `score` | Scores accounts against your ICP |
| `record` | Logs new observations and facts back to Root |
| `metrics` | Shared metric definitions and numbers computed in code (`revenue`, `win_loss`, `forecast`, `complaints`, `audit`) |
| `sql` | Runs one read-only `SELECT` across 7 warehouse views, scoped to your book |
| `skills` | Your team's rules, guidelines, and GTM jobs |

Pass `?toolset=read` for read-only tools or `?toolset=all` for optional tools (`activity`, `inbox`, `assign`, `records`, `webhooks`, `rules`). Every connection only sees what the person behind its key can access. No MCP tool deletes customer data.

## REST API

Every route lives under `/v2` and matches the permissions of the person behind the bearer key.

| Route | Purpose |
|---|---|
| `POST /v2/context` | Returns `brief.body`, stakeholders, dated facts, and timeline for an account, person, or deal |
| `GET /v2/voice/themes`, `GET /v2/voice/themes/:id` | Lists ranked Voice themes and opens one theme with full quote provenance and graph links |
| `PATCH /v2/voice/themes/:id` | Updates theme triage `status`, `priority`, or `assignee_user_id` |
| `GET /v2/voice/facts`, `/graph`, `/mentions` | Flattened quotes, causal/conflict links, and third-party mentions |
| `POST /v2/ingest/activity` | Pushes normalized meetings, emails, Slack/WhatsApp/Buzz excerpts, and docs with full provenance |
| `GET /v2/gtm-brain/*` | Reads Company Brain files, lists multiple Brains, and reviews proposed diffs |
| `POST /v2/sql` | Runs one read-only `SELECT` over `accounts`, `people`, `deals`, `activities`, `deal_stage_history`, `sync_runs`, and `facts` |
| `GET /v2/webhooks`, `POST /v2/webhooks` | Subscribes to signed HTTP, Slack, GitHub Actions, or Claude events |

## Documentation

| Guide | What It Covers |
|---|---|
| [Meet Root](https://docs.useroothq.com/getting-started/introduction/) &amp; [Quickstart](https://docs.useroothq.com/getting-started/quickstart/) | Product overview and connecting your first source |
| [Core Concepts](https://docs.useroothq.com/getting-started/core-concepts/ingestion/) | Ingestion, Voice of Customer, Customer Memory, and Feedback Loops |
| [MCP Server](https://docs.useroothq.com/developers/agents/) &amp; [MCP Tools](https://docs.useroothq.com/developers/reference/mcp-tools/) | Connecting Claude, ChatGPT, Codex, and Cursor |
| [REST API](https://docs.useroothq.com/api/), [SQL](https://docs.useroothq.com/developers/sql/), [Webhooks](https://docs.useroothq.com/developers/webhooks/) &amp; [CLI](https://docs.useroothq.com/developers/reference/cli/) | Full `/v2` reference, 7 SQL views, signed events, and CLI commands |
| [Templates](https://docs.useroothq.com/templates/overview/) | Copyable React views for Account Brief, Voice Insights, and Go-to-Market Brain |
| [Self-Hosting](https://docs.useroothq.com/developers/self-host/docker-compose/) &amp; [Bundled Guide](docs/self-host-bundled.md) | Docker Compose setup, model keys, security, upgrades, and backups |
| [Trust Center](https://docs.useroothq.com/trust/overview/) | Security overview, AI and your data, access control, and sub-processors |
| [SDKs](docs/sdk.md) | TypeScript and Python clients and OpenAPI spec |

## Architecture

Root is a pnpm monorepo backed by PostgreSQL 17 with `pgvector`.

- `apps/api`: Express REST API (`/v2`), webhooks, and app backend
- `apps/worker`: background syncs, ingestion, entity resolution, clustering, and feedback loops
- `apps/mcp`: Streamable HTTP and stdio MCP server (`@useroothq/mcp`)
- `apps/frontend`: React, Vite, and Tailwind web app
- `apps/cli`: installer, login, and self-host CLI (`@useroothq/cli`)
- `apps/sandbox`: isolated container runner for agent skills
- `packages/core`: shared entity, claim, brief, theme, and Company Brain logic
- `packages/sdk`, `packages/sdk-python`: TypeScript and Python clients

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md), or join [Discord](https://discord.gg/wmbsDeAVm).

## License

The server is licensed under [AGPL-3.0](LICENSE). The MCP server (`apps/mcp`), CLI (`apps/cli`), and SDKs (`packages/sdk`, `packages/sdk-python`) are licensed under Apache-2.0, so connecting to Root does not place your project under the AGPL.

Root Cloud runs this same open-source core plus a small private layer in `src/hosted/` folders for billing, Clerk sign-in, and operator admin routes. A feature that needs a provider key you have not set tells you when you use it.

"Root" and the Root logo are trademarks and are not licensed under the AGPL or Apache-2.0.
