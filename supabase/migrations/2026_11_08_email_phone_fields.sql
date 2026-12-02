-- Custom data model (GET-1217): Email and Phone field types. An email is checked on save and opens a
-- mail draft; a phone number is stored one way (E.164 when it has a country) and opens a call. The
-- values are claims like every other field, so only the type check changes. Additive and safe to re-run.

alter table public.field_definitions drop constraint if exists field_definitions_type_check;
alter table public.field_definitions add constraint field_definitions_type_check
  check (type in ('text', 'number', 'currency', 'date', 'boolean', 'select', 'multi_select', 'url', 'email', 'phone', 'lookup', 'rollup'));
