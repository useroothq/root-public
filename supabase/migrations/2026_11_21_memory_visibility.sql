-- Memory belongs to the conversation it came from (visibility audit G1, G2; Bennet's model, 2026-11-17).
--
-- 1. Two workspace settings (Settings > Permissions):
--      share_business_memory    "Share memory from business conversations"   default on
--      partner_calls_business   "Partner calls count as business"            default off
-- 2. memory_beliefs.audience: who a point was written for. 'shared' (from shared facts only),
--    'personal:<user id>' (one member's private facts), or 'mixed' (written before this change from both;
--    shown to others only when none of its private facts is hidden from them, as before). Consolidation
--    never mixes the two again (memory/topics.mjs).
-- 3. remark_memory_visibility(workspace, apply): the same rule as privacy/memoryVisibility.mjs, run over
--    the engine v2 facts already on file. A fact is shared only when its conversation was business: a sale
--    or customer frame, a prospect or customer call, or a prospect, customer or CRM person on it. Partner
--    calls are business only when the workspace says so; a friend, network or teammate read of the call
--    keeps it private. Idempotent: run it again after a setting or a relationship changes. Returns per
--    workspace how many facts it changes (apply = false only counts).
-- 4. Runs it once, for every workspace, and sets each point's audience from its facts.
--
-- Facts from the older engine (no engine = 'v2') are left as they are: they carry no frame to judge by.

alter table public.workspaces
  add column if not exists share_business_memory boolean not null default true,
  add column if not exists partner_calls_business boolean not null default false;

comment on column public.workspaces.share_business_memory is
  'Memory (facts, points) from a business conversation is the team''s. Off: every fact stays with its owner (2026-11-17).';
comment on column public.workspaces.partner_calls_business is
  'A call with a partner counts as business, so its memory is the team''s. Off by default (2026-11-17).';

alter table public.memory_beliefs add column if not exists audience text not null default 'shared';
comment on column public.memory_beliefs.audience is
  'Who the point was written for: shared, personal:<user id>, or mixed (written from both before 2026-11-17).';
create index if not exists memory_beliefs_audience on public.memory_beliefs (workspace_id, topic_id, audience) where status = 'current';

create or replace function public.memory_visibility_changes(p_workspace uuid default null)
returns table (id uuid, workspace_id uuid, cls text, vis_now text, vis_new text)
language sql stable
set search_path = public
as $$
  with f as (
    select c.id, c.workspace_id as ws, c.value->'metadata'->>'source_ref' as ref,
           c.value->'metadata'->>'frame_type' as frame,
           coalesce(c.value->'metadata'->>'visibility', 'shared') as vis,
           c.value->'metadata'->>'conversation_class' as cls_now
    from claims c
    where c.property like 'note.%' and c.invalid_at is null
      and c.value->'metadata'->>'engine' = 'v2'
      and c.value->'metadata'->>'doc_type' is null
      and c.value->'metadata'->>'source_ref' is not null
      and (p_workspace is null or c.workspace_id = p_workspace)
  ),
  refs as (select ws, ref, max(frame) as frame from f group by ws, ref),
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
        when cr.group_key in ('friend', 'network', 'teammate') then 'private'
        when r.frame in ('personal', 'internal') then 'private'
        when r.frame in ('sale', 'customer') then 'business'
        when cr.group_key in ('prospect', 'customer') then 'business'
        when cr.group_key = 'partner' or r.frame = 'partner_planning' then 'partner'
        when coalesce(cr.people, '[]'::jsonb) ?| array['prospect', 'customer']
          or exists (select 1 from buyer b where b.ws = r.ws and b.ref = r.ref)
          or exists (select 1 from crm m where m.ws = r.ws and m.ref = r.ref) then 'business'
        else 'private'
      end as cls
    from refs r
    left join call_relationships cr on cr.workspace_id = r.ws and cr.source_ref = r.ref
  )
  select f.id, f.ws, k.cls, f.vis,
    case
      when w.share_business_memory = false then 'personal'
      when k.cls = 'business' then 'shared'
      when k.cls = 'partner' and w.partner_calls_business then 'shared'
      else 'personal'
    end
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
revoke all on function public.remark_memory_visibility(uuid, boolean) from anon, authenticated, public;
grant execute on function public.memory_visibility_changes(uuid) to service_role;
grant execute on function public.remark_memory_visibility(uuid, boolean) to service_role;

-- Once, now. After this it runs again when a workspace changes one of the two settings.
select * from public.remark_memory_visibility(null, true);

-- A topic page's summary was written from every point, private ones included. Where a topic now holds
-- a point that is not shared, the summary goes; it is written again from the shared points the next time
-- the page is opened (refreshTopicSummary).
update public.memory_topics t
   set summary = null, summary_at = null
 where t.summary is not null
   and exists (select 1 from public.memory_beliefs b
                where b.topic_id = t.id and b.status = 'current' and b.audience <> 'shared');
