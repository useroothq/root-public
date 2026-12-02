-- One Google consent for Gmail and Calendar (GET-1321): a connection made through Composio's Google
-- Super toolkit says so, because its actions carry that toolkit's names. Null for the per-product
-- Gmail and Google Calendar toolkits every connection used before.
ALTER TABLE public.workflow_provider_connections ADD COLUMN IF NOT EXISTS composio_toolkit text;
