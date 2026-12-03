# root

The Root CLI. Run Root on your own server, connect it to your coding agent, and read your calls and email on your own AI plan.

Needs [Node 18+](https://nodejs.org). The same commands work on macOS, Linux and Windows.

## Self-host Root

One command, on your own machine or on a server with Docker:

```bash
npx @useroothq/cli selfhost
```

It checks Docker (Compose 2.24 or later), asks how you'll reach Root and for an AI key, writes the stack into `./root`, generates every secret, starts it, and waits until it's healthy. Then it prints the link that makes you the owner.

The first question is where it runs:

- **On this machine**, at `https://localhost`. Nothing to own and no DNS, so this is the way to try it. Caddy serves it with its own certificate authority, so the browser warns once; the CLI prints how to trust it.
- **From a domain you own**, for a server other people use. Point three DNS records (`app.`, `api.` and `mcp.` under your domain) at the server first.

Ask nothing, for scripts:

```bash
npx @useroothq/cli selfhost --local --openrouter-key sk-or-... --yes
npx @useroothq/cli selfhost --domain root.acme.com --openrouter-key sk-or-... --yes
```

| Flag | What it does |
|---|---|
| `--exa-key`, `--blitz-key`, `--apify-token` | Keys for the optional data providers. The installer asks for these too; Enter skips any of them. |
| `--google-client-id`, `--google-client-secret` | Your Google OAuth client, so people can connect Gmail and Calendar. The installer offers it as a yes/no; `selfhost keys google` sets it later. |
| `--local` | Run it on this machine at `https://localhost`. The same as `--domain localhost`. |
| `--domain <domain>` | Uses `app.`, `api.` and `mcp.` under it. Or set each with `--app-domain`, `--api-domain`, `--mcp-domain`. |
| `--openrouter-key`, `--anthropic-key` | Your AI key. `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY` in the environment work too. |
| `--codex` | No key: run all AI on your ChatGPT plan through a Codex runner (Settings → AI → Connect Codex). |
| `--dir <path>` | Where the stack goes. Default `./root`. |
| `--version <x.y.z>` | The image release to run. Default `latest`. |
| `--source` | Clone the open-source repo (`useroothq/root-public`) and build on this machine instead of pulling images. `--repo <url>` clones another. |
| `--dry-run` | Prints every step and writes the files. Starts nothing. |
| `--skip-dns` | Skips the check that your domains point at this machine. |
| `-y, --yes` | Asks nothing. |

After that:

```bash
npx @useroothq/cli selfhost status    # containers, versions, and the setup link until you have an owner
npx @useroothq/cli selfhost keys      # add or change a provider key, and restart
npx @useroothq/cli update             # newer images (or --version 1.2.3); runs ./update.sh on a --source install
```

### The optional providers

Root runs on the model key alone. These three each unlock one thing, and without them that
thing is quietly off:

| Key | What you get without it | Where |
|---|---|---|
| `EXA_API_KEY` | the Brain skips competitors, hiring, stack and keywords, and `find_companies` / `company_signals` steps stop | [exa.ai](https://exa.ai) |
| `BLITZ_API_KEY` | `find_people` and `find_email` steps stop | [blitz-api.ai](https://blitz-api.ai) |
| `APIFY_TOKEN` | `linkedin_posts` and `linkedin_engagers` steps stop | [apify.com](https://apify.com) |

The installer asks for all three and Enter skips any of them, so you can look at the product
first. `npx @useroothq/cli selfhost keys` adds one later and restarts the stack; `npx @useroothq/cli selfhost
keys exa` does just that one. They live in `root.env` and nowhere else: there is no way to set
them from inside the app.

Run them in the stack folder, or pass `--dir`. Your secrets live in `root.env` in that folder, readable by you only. The full guide: [docs/self-host-bundled.md](https://github.com/useroothq/root/blob/main/docs/self-host-bundled.md).

## Connect your agent

```bash
npx @useroothq/cli init
```

Signs you in (it creates your account if you don't have one), connects Root to the agent on your machine, and hands off. Then tell your agent "set up my Root workspace". On your own server, add `--url https://api.yourdomain.com`.

## Read on your own plan

Reading your calls and email can run on your own Claude Code or Codex plan instead of credits:

```bash
npx @useroothq/cli backfill          # your history, once
npx @useroothq/cli runner install    # what's new, from now on; starts at login
```

`runner status` says whether it's running. `runner uninstall` stops it. Settings → AI subscription in the app shows each runner and what's waiting to be read.

## Other commands

```bash
root login                  # sign in with your browser
root join <token>           # join a team with an invite token
root connect gmail          # connect Gmail (or: calendar)
root pull                   # write your context docs into ./context
root auth status            # who you're signed in as
root logout
```

Run `root --help` for the full list. The `root` command is the same CLI under its old name, so existing setups keep working.

## Auth

Sign in with `root login`, or set `ROOT_API_KEY` (`ROOT_API_KEY` works too). Make a key at [app.useroothq.com](https://app.useroothq.com) → Settings → API Keys. For your own server, set `ROOT_API_URL` (or `ROOT_API_URL`), or pass `--url`.

## License

Apache-2.0
