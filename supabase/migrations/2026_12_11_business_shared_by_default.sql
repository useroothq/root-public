-- Business email and business meetings are the team's, in full, by default (GET-1935, decided 2026-12-11).
--
-- Settings › Workspace › Permissions is gone. What stays private is each person's own choice, made in
-- Settings › Permissions: a mailbox marked Private keeps everything read from it with them, and
-- personal addresses (gmail.com and the like) follow their Private email setting. Personal, partner and
-- internal calls still stay with the people on them; personal records stay private either way.
--
-- Applies to every existing workspace and member now, and is the default for new ones.

-- Every member who can see a company record reads its emails and call transcripts.
ALTER TABLE public.workspaces ALTER COLUMN message_content_visibility SET DEFAULT 'account';
UPDATE public.workspaces SET message_content_visibility = 'account' WHERE message_content_visibility <> 'account';

-- Everyone reads every account, and the facts from business calls are the team's.
UPDATE public.workspaces SET open_account_visibility = true WHERE open_account_visibility IS DISTINCT FROM true;
UPDATE public.workspaces SET share_business_memory = true WHERE share_business_memory IS DISTINCT FROM true;

-- Every member's business meetings are shared.
ALTER TABLE public.workspace_members ALTER COLUMN share_meetings SET DEFAULT true;
UPDATE public.workspace_members SET share_meetings = true WHERE share_meetings IS DISTINCT FROM true;

COMMENT ON COLUMN public.workspaces.message_content_visibility IS 'account (default since 2026-12-11, GET-1935): every member who can see a company record reads its emails and call transcripts. participants: only the people on it. A mailbox its owner marked Private, and personal records, stay private either way (GET-1254).';
COMMENT ON COLUMN public.workspace_members.share_meetings IS 'Share meetings: this person''s business meetings open to everyone in the workspace (2026-11-17). On by default and for everyone since 2026-12-11 (GET-1935); no longer a setting in the app.';
