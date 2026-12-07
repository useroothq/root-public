-- The fields the scheduled CRM sync last pulled with (GET-1816). When the code asks for a field it did
-- not before, the next twice-daily run pulls every record once, so the new field reaches records nobody
-- touched in the CRM. Null (never recorded) also pulls once.
alter table public.crm_sync_configs add column if not exists synced_properties_key text;

comment on column public.crm_sync_configs.synced_properties_key is 'The fields the last twice-daily sync pulled with (crmPropertySetKey). A different key makes the next run a full pull.';
