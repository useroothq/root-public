-- Fix RLS policy tautology on public.team_members (GET-1997).
-- Previously checked team_members_1.team_id = team_members_1.team_id instead of
-- comparing against the outer row team_members.team_id.
DROP POLICY IF EXISTS "Team admins can update team member roles" ON public.team_members;
CREATE POLICY "Team admins can update team member roles" ON public.team_members
  FOR UPDATE
  USING (
    EXISTS (
      SELECT 1
      FROM public.team_members team_members_1
      WHERE team_members_1.team_id = team_members.team_id
        AND team_members_1.user_id = auth.uid()
        AND team_members_1.role = ANY (ARRAY['founder'::text, 'owner'::text, 'admin'::text])
    )
  );
