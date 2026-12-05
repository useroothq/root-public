# Tool map

Open this when a skill needs data and you're not sure which Root tool holds it. Each line: what you
want, then the call. These twelve tools are the whole set a skill may name. A new job is a new skill on
top of them, never a new tool.

## Who and what is connected

- Who the key acts as, their scope and role, and whether Root has a CRM, email and a note-taker: `whoami`.
  Every skill calls it first, in its "What this skill needs" check.

## People, accounts, deals

- A list by filter (stage, ICP fit, owner, gone quiet, closing soon): `find { kind, filters, sort }`,
  with `kind` one of people, accounts or deals
- Everything about one person, account or deal, ranked for a task: `context { focus, intent }`
- Counts, sums, cohorts and custom fields across the CRM (deals, stage history, activities):
  `sql { query }`, one read-only SELECT over `root_sql`
- Root has no CRM synced: the person's own CRM connector in their agent (HubSpot or Salesforce)

## Numbers computed in code

- The forecast, win/loss, revenue, CRM coverage, customer success, one metric, or the GTM audit:
  `metrics { kind }`. Narrate them; never redo the arithmetic.
- What each number means in this workspace: `metrics { kind: "definitions" }`
- The people's answers to the audit's interview questions: `metrics { kind: "audit", answers }`

## Calls and emails

- Recent calls and threads, as cards (who, account, summary, next step, tags): `conversations { account, person, tags, since }`
- Where something was said across calls: `conversations { search }`
- The exact words of one call or thread: `conversations { ref }`, with `find` for just the passages around a phrase
- Anything the company knows, by words and meaning (facts, topics like pricing or a competitor, calls and
  emails): `search { q }`

## The GTM Brain and the ICP

- What the team knows for good (the ICP, personas, products, objections, competitors, messaging, voice,
  how we sell): `brain { action: "read" }` first, then `brain { action: "file", path }`, `list`, `search`
- The ICP the scorer reads: `brain { action: "file", path: "brain/icp/core.md" }`
- Change any of it, the ICP included: `brain { action: "propose", path, text, evidence, reason }`; the
  person accepts it
- Score accounts or people against the ICP: `score { identifiers }` (up to 100 per call), or
  `score { leads }` for a list that should not be written into Root

## Writing back

- Log a fact, a touch or a signal on a record: `record { focus, observations }`. The single write verb:
  you observe, Root derives.
- Reports, tables, briefs and dashboards: written by you, in your own host (an artifact, a canvas, a
  markdown file). Never saved into Root.
- A change to a CRM field: the person's own CRM connector, only when they ask.

## Skills

- What reaches this person, and open one: `my_desk`, `my_desk { skill }`, `my_desk { skill, reference }`
- Save a personal skill, or change one they made: `my_desk { save_title, save_body }`, with `skill` to change one
- The log of skill changes and undo (operators): `my_desk { changes: true }`, `my_desk { rollback }`
- Share a skill with the workspace or a role: an operator, on the Skills page in Root

## Running on a schedule

- A skill that should run every Monday or after every call is scheduled in the person's own agent (for
  example a Claude Code scheduled task), with the skill named in the prompt.
