-- Who said a mention, as a member (GET-1807): the speaker label is a name, and names change and
-- repeat. Filled when the label names exactly one workspace member; null otherwise.
ALTER TABLE public.memory_mentions ADD COLUMN IF NOT EXISTS speaker_user_id uuid;
