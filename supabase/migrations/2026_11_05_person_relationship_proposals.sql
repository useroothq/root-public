-- Who a person is to us, judged once per person before extraction (GET-1159).
--
-- contact_relationships (GET-1157) held only relationships someone set. It now also holds the
-- agent's proposal for a person, judged once across all their conversations:
--   status         'set' (a person said so), 'proposed' (the agent's judgment, waiting for a look),
--                  'ignored' (a bulk sender: not a person, never asked). Rows before this are 'set'.
--   evidence       the one line that decided it, shown in Routing and kept as a calibration example
--   confidence     the judgment's confidence (1 for set)
--   secondary_group  a second role (a friend who invested), or null
--   volume         calls x3 + emails, for asking where it matters
--   ask_priority   (1 - confidence) x log2(1 + volume); 0 = never asked (one-offs, bulk)
--   proposed_at    when the agent proposed it
-- A proposal is used like a setting (the call reads it, nothing is asked again); confirming it
-- ("Looks right", or picking a group) makes it 'set'.
--
-- relationship_domain_rules: "everyone at <domain> is <group>", proposed when two or more people at
-- one company domain are confirmed the same, applied when someone says so.
--
-- Written by the API and the worker (service role). No client access. Idempotent.

begin;

alter table public.contact_relationships add column if not exists status text not null default 'set';
alter table public.contact_relationships add column if not exists evidence text;
alter table public.contact_relationships add column if not exists confidence real;
alter table public.contact_relationships add column if not exists secondary_group text;
alter table public.contact_relationships add column if not exists volume integer not null default 0;
alter table public.contact_relationships add column if not exists ask_priority real not null default 0;
alter table public.contact_relationships add column if not exists proposed_at timestamptz;

do $$ begin
  alter table public.contact_relationships add constraint contact_relationships_status_check
    check (status in ('set', 'proposed', 'ignored'));
exception when duplicate_object then null; end $$;

create index if not exists contact_relationships_proposed on public.contact_relationships (workspace_id, ask_priority desc)
  where status = 'proposed';

create table if not exists public.relationship_domain_rules (
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  domain        text not null check (domain = lower(domain)),
  group_key     text not null check (group_key ~ '^[a-z][a-z0-9_]{1,39}$'),
  status        text not null default 'proposed' check (status in ('proposed', 'set', 'dismissed')),
  people        integer not null default 0,
  set_by        uuid references public.users(id) on delete set null,
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, domain)
);

alter table public.relationship_domain_rules enable row level security;

commit;
