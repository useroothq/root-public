-- The meeting bot (GET-1092, GET-1095, GET-1096). Recall records and transcribes a call, and the
-- transcript goes through the same pipeline as every other note-taker.
--
-- `meeting_recordings` has one row per planned bot. It is written BEFORE Recall is called, so a lost
-- response can be reconciled rather than sending a second bot. Recall sends every webhook to one
-- URL, so this row is also how a delivery finds its workspace: the payload is never trusted for it.
-- `uq_meeting_recordings_call` is what gives two reps on one call one bot. It covers live rows only:
-- a cancelled, skipped or failed row must not stop a new booking for the same time and link.
--
-- `removing` is a call someone called off whose bot isn't confirmed gone yet, and `drop_to` the end
-- state it reaches when it is. `ingest_progress` is how far a transcript got through the pipeline,
-- so a retry finishes the rest rather than repeating it.
--
-- `meeting_bot_settings` is the opt-in. No row means off: connecting a calendar authorises reading
-- it, not sending a bot to the meetings on it. A seat is on once the workspace is, unless it is in
-- `opted_out_user_ids`.
--
-- Written by the worker and the API (service role). No client access. Idempotent.

begin;

create table if not exists public.meeting_recordings (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references public.workspaces(id) on delete cascade,
  owner_user_id       uuid references public.users(id) on delete set null,
  origin              text not null default 'calendar' check (origin in ('calendar', 'manual')),
  calendar_event_id   text,
  title               text,
  meeting_url         text not null,
  start_at            timestamptz not null,
  organizer_email     text,
  -- [{ email, name, external }] from the invite. Empty for a pasted link.
  attendees           jsonb not null default '[]'::jsonb,
  status              text not null default 'scheduling' check (status in (
    'scheduling', 'unconfirmed', 'scheduled', 'joining', 'waiting_room', 'recording',
    'processing', 'transcribing', 'done', 'failed', 'cancelled', 'skipped', 'removing')),
  drop_to             text check (drop_to in ('cancelled', 'skipped')),
  failure_reason      text,
  recall_bot_id       text unique,
  recall_recording_id text,
  duration_minutes    numeric,
  -- Only a call that matched nobody in the graph keeps its words here, for the admin who sent it.
  -- Everything else lives in the meeting_notes document, like any other note-taker.
  transcript_text     text,
  processed_at        timestamptz,
  ingest_progress     jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create unique index if not exists uq_meeting_recordings_call
  on public.meeting_recordings (workspace_id, start_at, meeting_url)
  where status not in ('cancelled', 'skipped', 'failed');
create index if not exists meeting_recordings_event_idx
  on public.meeting_recordings (workspace_id, calendar_event_id);
create index if not exists meeting_recordings_list_idx
  on public.meeting_recordings (workspace_id, start_at desc);

alter table public.meeting_recordings enable row level security;

create table if not exists public.meeting_bot_settings (
  workspace_id       uuid primary key references public.workspaces(id) on delete cascade,
  enabled            boolean not null default false,
  opted_out_user_ids uuid[] not null default '{}',
  updated_at         timestamptz not null default now()
);

alter table public.meeting_bot_settings enable row level security;

commit;
