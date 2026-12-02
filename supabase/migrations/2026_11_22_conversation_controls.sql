-- Controls on memory and meetings (GET-1390, 2026-11-17). Builds on 2026_11_21_memory_visibility.sql.
--
-- 1. conversations.memory_visibility   'auto' | 'private' | 'shared': "Keep private" / "Share memory" on a
--                                       call or email card. Its facts follow (the re-mark below).
-- 2. workspace_members.personal_mailboxes  addresses a person marked "Personal account": everything read
--                                       from them stays private.
-- 3. workspace_members.share_meetings  "Share meetings" (Settings > Profile > Permissions), off by default.
--                                       On: that person's BUSINESS meetings (recordings, transcripts, notes)
--                                       open to everyone in the workspace, and so to their agents and
--                                       workflows. Never a personal or internal call, never personal mail.
-- 4. memory_visibility_changes / remark_memory_visibility take the card's choice and personal mailboxes
--    into account, and stamp each call's notes and transcript with its class (metadata.conversation_class),
--    which is what Share meetings checks (canReadMeetingRaw).
-- Idempotent. Re-runs the re-mark once.

alter table public.conversations
  add column if not exists memory_visibility text not null default 'auto';
do $$ begin
  alter table public.conversations add constraint conversations_memory_visibility_check check (memory_visibility in ('auto', 'private', 'shared'));
exception when duplicate_object then null; end $$;
comment on column public.conversations.memory_visibility is
  'Keep private / Share memory on the card: auto follows the conversation''s class (2026-11-17).';

alter table public.workspace_members
  add column if not exists share_meetings boolean not null default false,
  add column if not exists personal_mailboxes text[] not null default '{}';
comment on column public.workspace_members.share_meetings is
  'Share meetings: this person''s business meetings open to everyone in the workspace (2026-11-17). Off by default.';
comment on column public.workspace_members.personal_mailboxes is
  'Mailboxes this person marked Personal account (lower case): everything read from them stays private (2026-11-17).';

-- The return columns change, so the function is dropped first.
drop function if exists public.memory_visibility_changes(uuid);

create or replace function public.memory_visibility_changes(p_workspace uuid default null)
returns table (id uuid, workspace_id uuid, ref text, cls text, vis_now text, vis_new text, doc_cls text)
language sql stable
set search_path = public
as $$
  with f as (
    select c.id, c.workspace_id as ws, c.value->'metadata'->>'source_ref' as ref,
           c.value->'metadata'->>'frame_type' as frame,
           coalesce(c.value->'metadata'->>'visibility', 'shared') as vis,
           c.value->'metadata'->>'conversation_class' as cls_now,
           c.value->'metadata'->>'owner_user_id' as owner
    from claims c
    where c.property like 'note.%' and c.invalid_at is null
      and c.value->'metadata'->>'engine' = 'v2'
      and c.value->'metadata'->>'doc_type' is null
      and c.value->'metadata'->>'source_ref' is not null
      and (p_workspace is null or c.workspace_id = p_workspace)
  ),
  refs as (select ws, ref, max(frame) as frame, max(owner) as owner from f group by ws, ref),
  -- An email thread read from a mailbox its owner marked Personal account: private, whatever was said.
  personal_mail as (
    select distinct r.ws, r.ref from refs r
    join workspace_members m on m.workspace_id = r.ws and m.user_id::text = r.owner and cardinality(m.personal_mailboxes) > 0
    where r.ref ~ '^source://(gmail|outlook)/'
      and exists (
        select 1 from observations o
        where o.workspace_id = r.ws and o.raw->>'thread_id' = split_part(r.ref, '/', 4)
          and (lower(coalesce(o.raw #>> '{participants,from}', o.raw->>'from', '')) = any(m.personal_mailboxes)
            or coalesce(o.raw #> '{participants,to}', '[]'::jsonb) ?| m.personal_mailboxes
            or coalesce(o.raw #> '{participants,cc}', '[]'::jsonb) ?| m.personal_mailboxes))),
  -- Who was on each conversation: the read's outsiders, and the records its notes are filed on.
  people as (
    select r.ws, r.ref, x.cid
    from refs r
    join call_relationships cr on cr.workspace_id = r.ws and cr.source_ref = r.ref
    cross join lateral unnest(cr.contact_ids) as x(cid)
    union
    select r.ws, r.ref, d.entity_id::text
    from refs r
    join claims d on d.workspace_id = r.ws and d.property like 'note.%' and d.invalid_at is null
     and d.value->'metadata'->>'source_ref' = r.ref and d.value->'metadata'->>'doc_type' is not null
  ),
  buyer as (
    select distinct p.ws, p.ref from people p
    join contact_relationships k on k.workspace_id = p.ws and k.contact_id::text = p.cid
    where k.group_key in ('prospect', 'customer') and coalesce(k.status, '') <> 'rejected'
  ),
  crm as (
    select distinct p.ws, p.ref from people p
    join entity_identifiers i on i.workspace_id = p.ws and i.entity_id::text = p.cid
    where i.kind in ('hubspot', 'salesforce', 'pipedrive', 'attio', 'crm')
  ),
  classed as (
    select r.ws, r.ref,
      case
        when exists (select 1 from personal_mail p where p.ws = r.ws and p.ref = r.ref) then 'private'
        when cr.group_key in ('friend', 'network', 'teammate') then 'private'
        when r.frame in ('personal', 'internal') then 'private'
        when r.frame in ('sale', 'customer') then 'business'
        when cr.group_key in ('prospect', 'customer') then 'business'
        when cr.group_key = 'partner' or r.frame = 'partner_planning' then 'partner'
        when coalesce(cr.people, '[]'::jsonb) ?| array['prospect', 'customer']
          or exists (select 1 from buyer b where b.ws = r.ws and b.ref = r.ref)
          or exists (select 1 from crm m where m.ws = r.ws and m.ref = r.ref) then 'business'
        else 'private'
      end as cls,
      coalesce(cv.memory_visibility, 'auto') as chosen
    from refs r
    left join call_relationships cr on cr.workspace_id = r.ws and cr.source_ref = r.ref
    left join conversations cv on cv.workspace_id = r.ws and cv.ref = r.ref
  )
  select f.id, f.ws, f.ref, k.cls, f.vis,
    case
      -- Keep private / Share memory on the conversation's card wins.
      when k.chosen = 'private' then 'personal'
      when k.chosen = 'shared' then 'shared'
      when w.share_business_memory = false then 'personal'
      when k.cls = 'business' then 'shared'
      when k.cls = 'partner' and w.partner_calls_business then 'shared'
      else 'personal'
    end,
    -- What the call's own notes and transcript are stamped with (Share meetings opens only business ones).
    case when k.chosen = 'private' then 'private' else k.cls end
  from f
  join classed k on k.ws = f.ws and k.ref = f.ref
  join workspaces w on w.id = f.ws;
$$;

create or replace function public.remark_memory_visibility(p_workspace uuid default null, p_apply boolean default false)
returns table (workspace_id uuid, facts int, to_shared int, to_personal int)
language plpgsql
set search_path = public
as $$
#variable_conflict use_column
begin
  -- Counted before anything changes, so an applied run reports what it changed.
  return query
    select x.workspace_id,
           count(*)::int,
           count(*) filter (where x.vis_now = 'personal' and x.vis_new = 'shared')::int,
           count(*) filter (where x.vis_now <> 'personal' and x.vis_new = 'personal')::int
      from public.memory_visibility_changes(p_workspace) x
     group by x.workspace_id;
  if p_apply then
    update claims c
       set value = jsonb_set(jsonb_set(c.value, '{metadata,visibility}', to_jsonb(x.vis_new)), '{metadata,conversation_class}', to_jsonb(x.cls))
      from public.memory_visibility_changes(p_workspace) x
     where c.id = x.id
       and (x.vis_new is distinct from x.vis_now or c.value->'metadata'->>'conversation_class' is distinct from x.cls);
    -- The call's notes and transcript carry its class, so Share meetings knows a business meeting.
    update claims d
       set value = jsonb_set(d.value, '{metadata,conversation_class}', to_jsonb(x.doc_cls))
      from (select distinct y.workspace_id, y.ref, y.doc_cls from public.memory_visibility_changes(p_workspace) y) x
     where d.workspace_id = x.workspace_id and d.property like 'note.%' and d.invalid_at is null
       and d.value->'metadata'->>'source_ref' = x.ref and d.value->'metadata'->>'doc_type' is not null
       and d.value->'metadata'->>'conversation_class' is distinct from x.doc_cls;
    -- Each point's audience from the facts behind it (current ones).
    update memory_beliefs b
       set audience = a.audience
      from (
        select b2.id,
          case
            when bool_and(coalesce(c.value->'metadata'->>'visibility', 'shared') = 'personal')
             and count(distinct c.value->'metadata'->>'owner_user_id') = 1
              then 'personal:' || max(c.value->'metadata'->>'owner_user_id')
            when bool_or(coalesce(c.value->'metadata'->>'visibility', 'shared') = 'personal') then 'mixed'
            else 'shared'
          end as audience
        from memory_beliefs b2
        cross join lateral unnest(b2.source_claim_ids) as s(cid)
        join claims c on c.id = s.cid and c.invalid_at is null
        where b2.status = 'current' and (p_workspace is null or b2.workspace_id = p_workspace)
        group by b2.id
      ) a
     where b.id = a.id and b.audience is distinct from a.audience;
  end if;
end;
$$;

revoke all on function public.memory_visibility_changes(uuid) from anon, authenticated, public;
grant execute on function public.memory_visibility_changes(uuid) to service_role;

select * from public.remark_memory_visibility(null, true);
