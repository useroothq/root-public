-- Custom data model (GET-1113, GET-1114): fields that read through a relationship. A lookup shows a
-- field of the linked record (a Product's Company > Industry); a rollup sums, counts or averages one
-- across the linked records (a Company's total deal value). Both are worked out when read, never
-- stored, so `config` holds only what to read: { link, dir, field, fn }. Additive and safe to re-run.

alter table public.field_definitions add column if not exists config jsonb not null default '{}'::jsonb;

alter table public.field_definitions drop constraint if exists field_definitions_type_check;
alter table public.field_definitions add constraint field_definitions_type_check
  check (type in ('text', 'number', 'currency', 'date', 'boolean', 'select', 'multi_select', 'url', 'lookup', 'rollup'));
