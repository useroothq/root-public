import { useEffect, useRef } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { activeTeam } from "@/lib/activeTeam";
import { applyBranding, cacheBranding } from "@/lib/branding/apply";

// Keeps the page in the current workspace's branding (GET-1231). /me carries it on the workspace
// row (`workspaces.branding`); before the migration is applied the field is absent and the app
// stays Root's. The cached copy main.tsx painted is replaced by what /me says, and re-cached
// under this workspace's id for the next reload. Renders nothing.
export function BrandingSync() {
  const { userData, loading, isAuthenticated } = useAuth();
  const ws = userData?.workspace;
  const wsId: string | undefined = ws?.id;
  const branding = ws?.branding;
  const name = activeTeam(userData)?.name || ws?.name || null;
  const key = JSON.stringify(branding ?? null);

  // Back to Root's look whenever no workspace is in view: signed out (an expired session lands on
  // /login with the cached brand painted), signed out after being in, or /me answered with no
  // workspace (removed from the one cached as selected).
  const had = useRef(false);
  useEffect(() => {
    if (!loading && !isAuthenticated) { had.current = false; applyBranding({}); return; }
    if (userData) { had.current = true; if (!userData.workspace?.id) applyBranding({}); return; }
    if (had.current) { had.current = false; applyBranding({}); }
  }, [userData, loading, isAuthenticated]);

  useEffect(() => {
    if (!wsId) return;
    applyBranding(branding, { workspaceName: name });
    cacheBranding(wsId, branding, name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsId, key, name]);

  return null;
}
