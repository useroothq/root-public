-- Custom data model (GET-1113, GET-1114, GET-1115): the fields a workspace adds to its Company,
-- Person and Deal records and to objects of its own, the objects themselves, and the links between
-- objects. Standard fields ship in code (apps/api/src/lib/fieldRegistry.mjs); these are the
-- workspace's own. A value is a claim named `field.<key>`, so it has no table of its own.
-- Archiving hides a field and keeps its values. Re-runnable.

begin;

create table if not exists public.field_definitions (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  -- company, person, deal, or a key in object_definitions.
  object text not null check (object ~ '^[a-z][a-z0-9_]{1,39}$'),
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  label text not null check (char_length(label) between 1 and 60),
  type text not null check (type in ('text', 'number', 'currency', 'date', 'boolean', 'select', 'multi_select', 'url')),
  options jsonb not null default '[]'::jsonb,
  description text not null default '',
  filled_by text not null default 'person' check (filled_by in ('person', 'ai', 'crm')),
  edit_policy text not null default 'editable' check (edit_policy in ('editable', 'ai_only', 'read_only')),
  position integer,
  archived_at timestamptz,
  created_by uuid references public.users(id) on delete set null,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, object, key)
);

-- A workspace's own objects (GET-1115). Company, Person and Deal ship in code.
create table if not exists public.object_definitions (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,39}$' and key not in ('company', 'person', 'deal', 'workspace')),
  label text not null check (char_length(label) between 1 and 40),
  plural text not null check (char_length(plural) between 1 and 40),
  icon text not null default 'box',
  description text not null default '',
  archived_at timestamptz,
  created_by uuid references public.users(id) on delete set null,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, key)
);

-- Links between objects (GET-1114): from, to, both names, one or many. The built-in ones
-- (works_at, belongs_to, stakeholder_of, subsidiary_of) ship in code.
create table if not exists public.link_definitions (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  from_object text not null check (from_object ~ '^[a-z][a-z0-9_]{1,39}$'),
  to_object text not null check (to_object ~ '^[a-z][a-z0-9_]{1,39}$'),
  label text not null check (char_length(label) between 1 and 40),
  inverse_label text not null check (char_length(inverse_label) between 1 and 40),
  cardinality text not null default 'one' check (cardinality in ('one', 'many')),
  archived_at timestamptz,
  created_by uuid references public.users(id) on delete set null,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, key)
);

-- The API reads and writes with the service role and checks membership itself.
alter table public.field_definitions enable row level security;
alter table public.object_definitions enable row level security;
alter table public.link_definitions enable row level security;

commit;
