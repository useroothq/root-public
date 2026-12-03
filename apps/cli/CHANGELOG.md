# root changelog

The CLI was published as `root` up to 0.20.0.

## 0.24.0

- `selfhost` no longer needs a model key: press Enter at the key prompt (or pass `--codex`) to run all
  of Root's AI on your ChatGPT plan through a Codex runner. It writes `ROOT_AI_RUNS_ON=codex` to
  root.env (GET-1740).

## 0.23.1

- The stack files match Root 0.4.1: the api image carries its own release number, so the sidebar
  shows the version even when `ROOT_VERSION=latest` (GET-1727). Self-host now runs the same
  first-run onboarding as Cloud (GET-1737).

## 0.23.0

### Self-host: DNS and the firewall come first

- On a domain install, `selfhost` prints this server's public IP and the three A records to create,
  then checks them and waits: Enter checks again, `c` carries on anyway, `q` stops before anything
  is written. `--yes` and `--skip-dns` still only warn (GET-1729).
- On Linux, when ufw is on and blocks 80 or 443, `selfhost` offers to open them, or prints the
  `sudo ufw allow` command.
- The closing notes on a domain install say what a certificate error right after install usually
  is (a cached old DNS answer), how to check it with `dig`, and the /etc/hosts workaround.

## 0.22.0

### Self-host: Gmail and Calendar, and the open-source repo

- `selfhost` offers a Google OAuth client step for Gmail and Calendar. It prints the redirect URI
  for your install and links the guide. `--google-client-id` and `--google-client-secret` set it
  without asking, and `selfhost keys google` adds it later and restarts (GET-1720).
- `selfhost --source` clones the open-source repo, `useroothq/root-public`, instead of the private
  one. `--repo` still picks another (GET-1718).
- After the install, `selfhost` prints how to connect your agent: the `claude mcp add` line for
  Claude Code. On localhost it says that claude.ai and ChatGPT need a domain install (GET-1716).
- The prebuilt images are public, so `npx @useroothq/cli selfhost` works for anyone with Docker.

## 0.21.0

### New name: `root`

- The CLI is now `npx @useroothq/cli`. The `root` command still works, and so do `ROOT_API_KEY` and
  `ROOT_API_URL` (`ROOT_API_KEY` and `ROOT_API_URL` work too) (GET-1483).
- A runner installed with `root` keeps running. `root runner install` replaces it in place.
- Signing in now defaults to `https://api.useroothq.com`. A saved `--url` is kept.
- `init` writes the MCP server as `root` in `.mcp.json` (an old `root` entry is replaced)
  and always pins the API address.

### Added: self-host in one command

- `npx @useroothq/cli selfhost` checks Docker, asks for your domain and AI key, writes the stack, generates
  every secret, starts it, waits until it's healthy and prints your owner setup link.
- It runs the prebuilt images (`ghcr.io/useroothq/root-*`) by default. `--source` clones the
  repo and builds instead. `--dry-run` prints every step and starts nothing.
- `root selfhost status` shows the containers, versions and, until you have an owner, the setup link.
- `root update` moves to newer images (`--version` to pick one), or runs `./update.sh` on a
  `--source` install.

## 0.20.0

### Added: workflow steps that look things up, on a stronger model

- A workflow's AI step can ask for a stronger model than the runner's default (Haiku, low effort):
  the call names it (the win/loss steps use Sonnet), and the runner answers on it (GET-1375).
- An AI step after a "Root memory" step gets Root's read-only tools (search, accounts,
  conversations, deals, pages, Pulse) and looks up what it needs. The runner signs in with your
  own key, kept in a file only you can read and removed after the call. Nothing that writes is
  offered: the server serves these tools only.
- Those calls may run up to 20 minutes.

## 0.19.4

### Added: turn reading off, or remove a runner, from the app

- Reading turned off in Settings → AI subscription: the runner reads nothing on your plan until
  it's back on, and says so once in its log (GET-1356).
- A runner removed in the app while it runs uninstalls itself on its next check-in: it stops, and
  won't start at login again.

## 0.19.3

### Changed: history reads go faster

- While your history is read, the runner keeps your Mac from idle-sleeping (closing the lid still
  sleeps it), and lets go five minutes after the reading stops (GET-1353).
- A call cut off by the machine sleeping is read again instead of failing.
- Six calls are answered at once instead of three. `ROOT_RUNNER_WORKERS` sets it (1 to 8).

## 0.19.2

### Fixed: `runner install` keeps `--agent` and `--workspace`

`runner install --agent codex --workspace <id>` installed a runner for whichever agent you were
signed in to and the workspace of your saved key (GET-1345).

## 0.19.1

### Changed: the first history read goes as far back as your workspace chose

The runner's own first read of your history used six months. It now uses the range picked in
onboarding: 3 months by default, or 6 or 12 (GET-1328).

## 0.19.0

### Added: read on your own API key

`runner install --api-key` reads on your own Anthropic or OpenAI API key instead of your plan. It
takes the key from `ANTHROPIC_API_KEY` / `OPENAI_API_KEY`, or asks for it without echoing it, and
keeps it in `~/.root/config.json`, which only you can read now. Each call gets only that key, for
that agent. The app shows the runner as reading with an API key (GET-1310).

## 0.18.2

### Fixed: the runner service finds your Mac's name

Started at login, the runner couldn't find `scutil`, so it named your Mac by its network hostname
instead of its own name. It now calls it by its full path, and saves nothing (GET-1308).

## 0.18.1

### Fixed: one machine is one runner

The runner named your machine by its network hostname, which on a Mac changes with the network, so
one Mac could show up as two runners. It now uses the Mac's own name, saved once (GET-1308).

## 0.18.0

### Changed: one command sets everything up, and the runner is quiet when idle

`runner install` is the only command you need: with no history read yet, the runner starts that read
itself (six months, on your plan), then keeps everything new current. Idle, it checks in about once a
minute and still picks up new work within seconds. `runner uninstall` tells Root this machine
stopped, so with no runner left your reading goes back to credits (GET-1307).

## 0.17.1

### Fixed: a sign-out or an outage no longer fails your reads

Signed out of Claude or Codex, or the model not answering: `runner` and `backfill` now wait instead
of marking every conversation unreadable, and tell you what to run. At your plan's limit they wait
until the reset time the limit message names, not a fixed 30 minutes (GET-1303).

## 0.17.0

### Added: `runner`, reading on your own plan all the time

`backfill` reads your history once. `runner` keeps going: it reads your new calls and email on your
own Claude or ChatGPT plan as they come in, with the same no-tools sandbox. `runner install` starts it
now and every time you log in (launchd on macOS, systemd on Linux); `runner status` and
`runner uninstall` check on it and remove it. When your plan hits its limit it waits and carries on
by itself. The app's Settings → Your plan shows it as connected (GET-1289).

## 0.16.0

### Added: your Intelligence report after `backfill`

When the read is done, `backfill` writes your Intelligence report: private to you, built from what it
read. Its executive summary, recommended next steps and objection responses are written by your own model, from the report's data only,
with no tools. The command prints the link. If that step fails, the report is still there (GET-1199).

## 0.15.0

### Added: Slack in `backfill`

On a workspace that syncs its history, your Slack messages (DMs and group DMs with customers) wait
for a backfill like email does. `backfill` counts them before it asks, and reads them on your plan
(GET-1087).

## 0.14.1

### Fixed: carrying on with `backfill --workspace`

The carry-on line now repeats `--workspace`, so a rerun stays in the same workspace. A workspace you
signed in to for a backfill keeps its key, so carrying on doesn't ask you to sign in again. `logout`
removes these keys too (GET-1087).

## 0.13.0

### Added: `backfill`, in one command

`npx @useroothq/cli@latest backfill` reads your history on your own Claude or ChatGPT plan. With no
saved key it opens the browser sign-in and carries on. If neither Claude Code nor Codex is signed in,
it says so before it asks you to sign in to anything (GET-1085, GET-1087).

After a sync it only reads: nothing is pulled again and no new contacts appear.

## 0.12.3

### Fixed: a plain message when the server's certificate isn't trusted

Against a self-hosted install with Caddy's local certificate, the CLI used to crash with
a Node stack trace (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`). It now says to point
`NODE_EXTRA_CA_CERTS` at the root certificate and links the self-host guide (GET-1011).

On Windows, where `api.localhost` doesn't resolve until the hosts file names it, it says which
line to add (GET-1015).

## 0.10.1

### Changed — new default vault folder structure

`root link` now scaffolds the vault with **inbox · projects · decisions · accounts ·
people · resources · archive**. `accounts/` and `people/` are where Root files the raw
of each touch (email, meeting) by resolved account/person. Backward-compatible: the
legacy folders (thoughts/briefs/content/company) are still walked, watched, and searched,
so any files already in them keep syncing — only the folders created on a fresh link
changed.

## 0.10.0

### Added — `root vault`: on-device retrieval over your linked local vault

Once a folder is paired with `root link`, an agent running on your own machine
(Claude Code, Hermes, …) can now read and search your private vault **locally** —
with no server round-trip. It's fresher (no sync lag), fuller (whole files, not
snippets), faster (no network), and private (the reads never leave the device).
This is the native counterpart to the `search_my_vault` MCP tool, which stays the
fallback for when you're *not* on the machine.

- `root vault search <query>` — local keyword search over your vault notes
  (filename-weighted, ranked, with snippets). Options: `--folder`, `--limit`, `--json`.
- `root vault read <path>` — print a note's full content (e.g. `decisions/pricing`).
- `root vault list [folder]` — list vault files, optionally within one folder.
- `root vault path` — print the linked folder, so you can point your own Grep/Read at it.
