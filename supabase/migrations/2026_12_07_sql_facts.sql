-- The SQL facts view (GET-1839): every live fact Root holds, one row each, already linked to its person,
-- account and deal and to the deal's outcome. "Complaints by customer this quarter", "lost deals by
-- competitor" and "open promises per account" are then one GROUP BY an agent writes, with no code from us.
--
-- Which claims are facts. A row is a LIVE claim (invalid_at is null) that someone said or Root learned
-- from what was said, never the state Root keeps about a record:
--   note.*               extracted and written facts: pain, objection, competitor, goal, budget, timeline,
--                        authority, ... and our own side's words (side = 'ours': replies, commitments).
--                        Not the bookkeeping that shares the namespace, the same cut isIntelClaim makes in
--                        packages/core/src/db/claimCategories.ts: documents (doc_type: transcripts, meeting
--                        notes), summaries, speaker-name links, the adoption health signal, 'Data Quality'
--                        and identity-resolution breadcrumbs, empty text, and a transcript or heading dump
--                        saved as one note.
--   action_item.*        promises and to-dos, with their status (open, done, ...).
--   deal.close_record    how a closed deal closed: outcome, the rep's reason, the path.
--   deal.primary_reason  the main reason a deal did not close, and the competitor when one won (GET-1837).
-- Everything else is left out: names, titles, stages, scores, headcount, read markers (noema.*), monitor
-- mentions and the like are state about a record, read from accounts, people and deals.
--
-- Who may see a row:
--   the fact         the same rule as accounts and people: its record must be in the reader's book and
--                    never someone else's personal record (root_sql_private.sees). A linked person,
--                    account or deal the reader may not see comes back as null, never by name.
--   personal facts   a fact from a call that was not about a sale is its owner's alone in the app
--                    (factVisible); the view cannot tell owners apart, so it leaves them out for everyone.
--   the quote        a fact is the team's; the words it came from follow the conversation. A reader who
--                    may not open the source gets a short quote (about 25 words) only when the fact came
--                    from a business conversation, and no quote otherwise (filterDerivedForViewer,
--                    shortenDerivedText in packages/core/src/privacy). The view cannot tell who was on a
--                    call, so every reader gets that short form. A main loss reason follows the fact it
--                    quotes.
--
-- Columns, plain and stable (a view's columns only ever grow at the end):
--   fact_id, entity_id, entity_type      the claim and the record it is on (person, company, deal, workspace)
--   person_id, person_name               the person it is about or who said it
--   account_id, account_name, account_domain, account_headcount
--   deal_id, deal_link, deal_name, deal_stage, deal_outcome (open | won | lost)
--       deal_link says how the deal was found: on_deal (the fact is on the deal), filed (its conversation
--       was filed to the deal), task (the to-do names it), only_deal (the account has one deal)
--   category, property, label, competitor, fact, status, side (them | ours), quote
--   speaker_id, speaker_name, speaker_title, speaker_role (champion, economic_buyer, ... when known)
--   said_at (when it was said, else when observed), filed_at (when Root first had it), confidence
--   source_kind (call | email | slack | linkedin | whatsapp | crm | manual | note | root), source_ref
--   replaces                             the fact this one replaced, when it replaced one. A live fact is
--                                        never replaced, so there is no replaced_by.
--
-- Built in layers, each kept apart (offset 0) so a query pays only for the columns it reads: Postgres
-- drops the unused outputs of each layer, so `select category, count(*)` never looks up a name or a deal.
--
-- Same rules as the other root_sql views: built as their owner, cut to the scoped workspace, security
-- barrier, read by root_sql_reader only. Safe to re-run. scripts/check-schema-baseline.sh keeps this file
-- whole after 2026_12_01_root_branding.sql, like it, because the schema dump covers public only.

create or replace view root_sql.facts with (security_barrier) as
select
  j.id as fact_id,
  j.entity_id,
  j.entity_type,
  case when root_sql_private.sees(j.person_id) then j.person_id end as person_id,
  case when root_sql_private.sees(j.person_id) then (
    select coalesce(
      nullif(pg_catalog.btrim(pg_catalog.concat_ws(' ',
        pg_catalog.max(case when n.property = 'first_name' then case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end end),
        pg_catalog.max(case when n.property = 'last_name' then case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end end))), ''),
      pg_catalog.max(case when n.property = 'name' then case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end end))
    from public.claims n
    where n.entity_id = j.person_id and n.workspace_id = j.workspace_id and n.invalid_at is null
      and n.property in ('first_name', 'last_name', 'name')) end as person_name,
  case when root_sql_private.sees(j.account_id) then j.account_id end as account_id,
  case when root_sql_private.sees(j.account_id) then (
    select case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end
    from public.claims n
    where n.entity_id = j.account_id and n.workspace_id = j.workspace_id and n.invalid_at is null and n.property = 'name'
    limit 1) end as account_name,
  case when root_sql_private.sees(j.account_id) then (
    select case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end
    from public.claims n
    where n.entity_id = j.account_id and n.workspace_id = j.workspace_id and n.invalid_at is null and n.property = 'domain'
    limit 1) end as account_domain,
  case when root_sql_private.sees(j.account_id) then (
    select case pg_catalog.jsonb_typeof(n.value)
             when 'number' then pg_catalog.round((n.value #>> '{}')::numeric)::integer
             when 'object' then pg_catalog.round(((n.value ->> 'min')::numeric + (n.value ->> 'max')::numeric) / 2)::integer end
    from public.claims n
    where n.entity_id = j.account_id and n.workspace_id = j.workspace_id and n.invalid_at is null and n.property = 'headcount'
    limit 1) end as account_headcount,
  case when root_sql_private.sees(coalesce(j.d_on, j.d_filed, j.d_task, j.d_only)) then coalesce(j.d_on, j.d_filed, j.d_task, j.d_only) end as deal_id,
  case when root_sql_private.sees(coalesce(j.d_on, j.d_filed, j.d_task, j.d_only)) then
    case when j.d_on is not null then 'on_deal' when j.d_filed is not null then 'filed'
         when j.d_task is not null then 'task' when j.d_only is not null then 'only_deal' end end as deal_link,
  case when root_sql_private.sees(coalesce(j.d_on, j.d_filed, j.d_task, j.d_only)) then (
    select case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end
    from public.claims n
    where n.entity_id = coalesce(j.d_on, j.d_filed, j.d_task, j.d_only) and n.workspace_id = j.workspace_id
      and n.invalid_at is null and n.property = 'name'
    limit 1) end as deal_name,
  case when root_sql_private.sees(coalesce(j.d_on, j.d_filed, j.d_task, j.d_only)) then (
    select case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end
    from public.claims n
    where n.entity_id = coalesce(j.d_on, j.d_filed, j.d_task, j.d_only) and n.workspace_id = j.workspace_id
      and n.invalid_at is null and n.property = 'stage'
    limit 1) end as deal_stage,
  -- Open, won or lost: crmDealState (packages/core/src/services/dealRollup.ts), the one reading of a deal's
  -- outcome. The provider's verdict first, else the stage's words; "closed" with no outcome named is lost.
  case when root_sql_private.sees(coalesce(j.d_on, j.d_filed, j.d_task, j.d_only)) then (
    select case
             when ds.st = 'won' then 'won'
             when ds.st in ('lost', 'deleted') then 'lost'
             when ds.st = 'open' then 'open'
             when ds.sg = '' then 'open'
             when ds.sg ~ 'won' then 'won'
             when ds.sg ~ 'lost|abandon|cancel|disqualif|churn|dead|nurture' then 'lost'
             when ds.sg ~ 'closed' then 'lost'
             else 'open' end
    from (
      select pg_catalog.regexp_replace(pg_catalog.lower(coalesce(pg_catalog.max(case when n.property = 'status' then
               case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end end), '')), '[^a-z]', '', 'g') as st,
             pg_catalog.regexp_replace(pg_catalog.lower(coalesce(pg_catalog.max(case when n.property = 'stage' then
               case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end end), '')), '[^a-z]', '', 'g') as sg
      from public.claims n
      where n.entity_id = coalesce(j.d_on, j.d_filed, j.d_task, j.d_only) and n.workspace_id = j.workspace_id
        and n.invalid_at is null and n.property in ('status', 'stage')
    ) ds) end as deal_outcome,
  j.category,
  j.property,
  j.label,
  j.competitor,
  j.fact,
  j.status,
  j.side,
  -- The short quote, only from a business conversation (isBusinessFact; shortQuote: 25 words).
  case when j.qmeta is not null and (
         case when j.qmeta ->> 'conversation_class' is not null
              then j.qmeta ->> 'conversation_class' = 'business'
                   or (j.qmeta ->> 'conversation_class' = 'partner' and j.qmeta ->> 'visibility' = 'shared')
              else coalesce(j.qmeta ->> 'frame_type', '') in ('sale', 'customer') end)
         and coalesce(j.qmeta ->> 'visibility', '') <> 'personal'
       then (
         select case when pg_catalog.cardinality(q.w) <= 25 then q.s
                     else pg_catalog.regexp_replace(pg_catalog.array_to_string(q.w[1:25], ' '), '[,;:.!?-]+$', '') || '…' end
         from (select s, pg_catalog.string_to_array(s, ' ') as w
               from (select nullif(pg_catalog.btrim(pg_catalog.regexp_replace(j.quote_raw, '\s+', ' ', 'g')), '') as s) s0) q
         where q.s is not null)
  end as quote,
  case when root_sql_private.sees(j.speaker_id) then j.speaker_id end as speaker_id,
  j.speaker_name,
  case when root_sql_private.sees(j.speaker_id) then (
    select case pg_catalog.jsonb_typeof(n.value) when 'object' then n.value ->> 'value' else n.value #>> '{}' end
    from public.claims n
    where n.entity_id = j.speaker_id and n.workspace_id = j.workspace_id and n.invalid_at is null and n.property = 'job_title'
    limit 1) end as speaker_title,
  case when root_sql_private.sees(j.speaker_id) then (
    select n.value -> 'metadata' ->> 'role'
    from public.claims n
    where n.entity_id = j.speaker_id and n.workspace_id = j.workspace_id and n.invalid_at is null
      and n.property like 'note.%' and n.value ->> 'category' = 'authority'
      and coalesce(n.value -> 'metadata' ->> 'visibility', '') <> 'personal'
      and n.value -> 'metadata' ->> 'role' is not null
    order by n.valid_from desc nulls last
    limit 1) end as speaker_role,
  j.said_at,
  coalesce((select pg_catalog.min(o.ingested_at) from public.observations o
            where o.id = any(j.supporting_observation_ids) and o.workspace_id = j.workspace_id), j.computed_at) as filed_at,
  j.confidence,
  j.source_kind,
  j.source_ref,
  j.replaces
from (
  -- Layer 3: the deal, found four ways in order (see deal_link).
  select k.*,
    case when k.entity_type = 'deal' then k.entity_id end as d_on,
    (select od.deal_entity_id from public.observation_deals od
     where od.observation_id = any(k.supporting_observation_ids || k.activity_id) and od.workspace_id = k.workspace_id
     order by case od.source when 'human' then 0 when 'crm' then 1 else 2 end, od.confidence desc, od.created_at desc
     limit 1) as d_filed,
    (select d.id from public.entities d
     where d.id = k.task_deal and d.workspace_id = k.workspace_id and d.type = 'deal') as d_task,
    (select case when pg_catalog.count(*) = 1 then (pg_catalog.array_agg(r.from_entity_id))[1] end
     from public.relationships r
     where r.to_entity_id = k.account_id and r.workspace_id = k.workspace_id and r.type = 'belongs_to' and r.valid_to is null) as d_only
  from (
    -- Layer 2: the account. A company is its own; a deal's is the one it belongs to; a person's is where
    -- they work, the person the fact is about or who said it.
    select b.*,
      case
        when b.entity_type = 'company' then b.entity_id
        when b.entity_type = 'deal' then (
          select r.to_entity_id from public.relationships r
          where r.from_entity_id = b.entity_id and r.workspace_id = b.workspace_id and r.type = 'belongs_to' and r.valid_to is null
          order by r.computed_at desc limit 1)
        when b.person_id is not null then (
          select r.to_entity_id from public.relationships r
          where r.from_entity_id = b.person_id and r.workspace_id = b.workspace_id and r.type = 'works_at' and r.valid_to is null
          order by r.computed_at desc limit 1)
      end as account_id
    from (
      -- Layer 1: the live fact claims of the scoped workspace, with what is read off each.
      select
        a.id, a.workspace_id, a.entity_id, a.entity_type, a.property, a.confidence, a.computed_at,
        a.supporting_observation_ids,
        -- The person: the record itself, else who voiced it.
        case when a.entity_type = 'person' then a.entity_id else a.voiced_by end as person_id,
        -- Who said it: who voiced it, else the person it is on when it is their side's words.
        case when a.voiced_by is not null then a.voiced_by
             when a.entity_type = 'person' and a.side = 'them' then a.entity_id end as speaker_id,
        a.side,
        case
          when a.kind = 'note' then coalesce(nullif(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(a.value ->> 'category')), '\s+', '_', 'g'), ''), 'general')
          when a.kind = 'action_item' then 'action_item'
          else pg_catalog.substr(a.property, 6)
        end as category,
        case
          when a.kind = 'note' then nullif(pg_catalog.btrim(a.value ->> 'label'), '')
          when a.kind = 'action_item' then nullif(pg_catalog.btrim(coalesce(a.value ->> 'for_name', a.value ->> 'owner_name')), '')
          when a.property = 'deal.close_record' and pg_catalog.jsonb_typeof(a.value -> 'path') = 'array'
            then nullif((select pg_catalog.string_agg(p, ' > ') from pg_catalog.jsonb_array_elements_text(a.value -> 'path') p), '')
          when a.property = 'deal.primary_reason' then a.value ->> 'reason_label'
        end as label,
        case
          when a.kind = 'note' and a.value ->> 'category' = 'competitor'
            then nullif(pg_catalog.btrim(coalesce(a.meta ->> 'entity', a.value ->> 'label')), '')
          when a.property = 'deal.primary_reason' and pg_catalog.jsonb_typeof(a.value -> 'competitor') = 'object'
            then nullif(pg_catalog.btrim(a.value -> 'competitor' ->> 'name'), '')
        end as competitor,
        case
          when a.kind = 'note' then a.value ->> 'content'
          when a.kind = 'action_item' then a.value ->> 'title'
          when a.property = 'deal.close_record'
            then pg_catalog.initcap(coalesce(a.value ->> 'outcome', 'closed')) || coalesce(': ' || nullif(pg_catalog.btrim(a.value ->> 'rep_reason'), ''), '')
          else coalesce(a.value ->> 'text', a.value ->> 'reason_label')
        end as fact,
        case
          when a.kind = 'note' then a.meta ->> 'status'
          when a.kind = 'action_item' then a.value ->> 'status'
          else a.value ->> 'outcome'
        end as status,
        -- The words to quote, and the metadata that decides whether they may be shown. A main loss reason
        -- quotes another fact: that fact's own metadata decides, and it must still be on file and shared.
        case when a.kind = 'deal' then a.value ->> 'quote' else coalesce(a.meta ->> 'quote', a.value ->> 'quote') end as quote_raw,
        case
          when a.property = 'deal.primary_reason' then (
            select src.value -> 'metadata' from public.claims src
            where src.id = case when a.value ->> 'claim_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                then (a.value ->> 'claim_id')::uuid end
              and src.workspace_id = a.workspace_id and src.property like 'note.%')
          when a.kind = 'deal' then null
          else a.meta
        end as qmeta,
        nullif(pg_catalog.btrim(coalesce(a.meta ->> 'speaker', a.value ->> 'stated_by', a.value ->> 'asked_by')), '') as speaker_name,
        coalesce(a.valid_from,
                 case when a.value ->> 'said_at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}' then (a.value ->> 'said_at')::timestamptz end,
                 a.last_observed_at, a.computed_at) as said_at,
        case
          when a.kind = 'deal' then 'root'
          when a.sig ~ '^email|email_' or a.ref ~ 'gmail|outlook|email' then 'email'
          when a.sig ~ 'slack' or a.ref ~ 'slack' then 'slack'
          when a.sig ~ 'linkedin' or a.ref ~ 'linkedin' then 'linkedin'
          when a.sig ~ 'whatsapp' or a.ref ~ 'whatsapp' then 'whatsapp'
          when a.ref ~ '^source://(fireflies|fathom|granola|wispr|fellow|recall|ringcentral|gong|zoom|google_meet|meeting|otter|avoma|tldv|chorus|meet)/'
            or a.meta ->> 'engine' = 'v2' or a.sig ~ 'meeting|call|transcript' then 'call'
          when a.ref ~ 'hubspot|salesforce|pipedrive|attio' or a.src ~ 'hubspot|salesforce|pipedrive|attio|crm' then 'crm'
          when a.src in ('manual', 'agent', 'mcp', 'api', 'user') then 'manual'
          else 'note'
        end as source_kind,
        nullif(coalesce(a.meta ->> 'source_ref', a.value ->> 'source_id', a.value ->> 'source_ref'), '') as source_ref,
        case when a.meta ->> 'supersedes' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             then (a.meta ->> 'supersedes')::uuid end as replaces,
        case when a.meta ->> 'source_activity_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             then (a.meta ->> 'source_activity_id')::uuid end as activity_id,
        case when a.kind = 'action_item' and a.value ->> 'deal_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             then (a.value ->> 'deal_id')::uuid end as task_deal
      from (
        select c.*, e.type as entity_type, x.kind, x.meta,
          case when x.meta ->> 'side' = 'ours' or coalesce(c.value ->> 'category', '') like 'our\_%'
                 or (x.kind = 'action_item' and c.value ->> 'owner_kind' = 'user') then 'ours' else 'them' end as side,
          case when x.meta ->> 'voiced_by_contact_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               then (x.meta ->> 'voiced_by_contact_id')::uuid end as voiced_by,
          pg_catalog.lower(coalesce(x.meta ->> 'source_ref', c.value ->> 'source_id', c.value ->> 'source_ref', '')) as ref,
          pg_catalog.lower(coalesce(x.meta ->> 'signal_type', c.value ->> 'source_type', '')) as sig,
          pg_catalog.lower(coalesce(c.value ->> 'source', '')) as src
        from public.claims c
        join public.entities e on e.id = c.entity_id and e.workspace_id = c.workspace_id
        cross join lateral (
          select case when c.property like 'note.%' then 'note' when c.property like 'action_item.%' then 'action_item' else 'deal' end as kind,
                 case when c.property like 'note.%' and pg_catalog.jsonb_typeof(c.value -> 'metadata') = 'object' then c.value -> 'metadata'
                      when c.property like 'note.%' then '{}'::jsonb
                      when pg_catalog.jsonb_typeof(c.value) = 'object' then c.value
                      else '{}'::jsonb end as meta
        ) x
        where c.workspace_id = root_sql.workspace()
          and c.invalid_at is null
          and (c.property like 'note.%' or c.property like 'action_item.%' or c.property in ('deal.close_record', 'deal.primary_reason'))
          and pg_catalog.jsonb_typeof(c.value) = 'object'
          and e.status <> 'merged'
          and coalesce(x.meta ->> 'visibility', '') <> 'personal'
          and (x.kind <> 'note' or (
                x.meta ->> 'doc_type' is null
            and coalesce(x.meta ->> 'summary', '') <> 'true'
            and coalesce(x.meta ->> 'flag', '') <> 'speaker_name_link'
            and coalesce(x.meta ->> 'signal_type', '') <> 'health_adoption'
            and coalesce(c.value ->> 'category', '') <> 'Data Quality'
            and coalesce(c.value ->> 'source', '') <> 'identity_resolution'
            and pg_catalog.btrim(coalesce(c.value ->> 'content', '')) <> ''
            and c.value ->> 'content' !~* '^[\s—-]*[—-]{3,}\s*Transcript'
            and c.value ->> 'content' !~ E'^#{1,3}\\s[^\\n]+\\n'))
          and (x.kind <> 'action_item' or pg_catalog.btrim(coalesce(c.value ->> 'title', '')) <> '')
          and root_sql_private.sees(c.entity_id)
      ) a
      offset 0
    ) b
    offset 0
  ) k
  offset 0
) j;

revoke all on root_sql.facts from public, anon, authenticated, service_role;
grant select on root_sql.facts to root_sql_reader;
