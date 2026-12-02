-- A call's summary on HubSpot (GET-1109). One row per recording of a call a person added, all taken
-- together BEFORE HubSpot is called, so two presses can't write two notes. `meeting_ref` is the
-- recording's source_ref.
--
-- `writing` is a press under way, `added` is done. `unknown` is a write whose outcome we can't tell (a
-- timeout, a 5xx, a press that died): HubSpot may hold the note, so only a person may send it again.
-- A clear refusal deletes the rows.
--
-- Written by the API (service role). No client access. Idempotent.

begin;

create table if not exists public.meeting_crm_notes (
  workspace_id     uuid not null references public.workspaces(id) on delete cascade,
  meeting_ref      text not null,
  state            text not null default 'writing' check (state in ('writing', 'added', 'unknown')),
  hubspot_note_id  text,
  created_by       uuid references public.users(id) on delete set null,
  created_at       timestamptz not null default now(),
  primary key (workspace_id, meeting_ref)
);

alter table public.meeting_crm_notes enable row level security;

commit;
