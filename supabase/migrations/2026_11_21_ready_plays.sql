-- GET-1475: the ready-made Plays a workspace turned on (their slugs, lib/plays.mjs PLAYS). A Play is
-- set up by the person's agent; a ready-made one is turned on the same way and then listed like any other.
-- Additive and safe to re-run.
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS ready_plays text[] NOT NULL DEFAULT '{}';
