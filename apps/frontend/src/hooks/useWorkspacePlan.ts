// The workspace's plan (GET-1445): GET /api/plan, the level, the trial or none, and what it includes.
// Every level has the whole product and unlimited teammates, so nothing in the app is locked by plan.
// The levels themselves are shown on Settings → Billing's Change level (GET-1447).
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

/** GET /api/plan: the level, the trial, or none, and what it includes. */
export type WorkspacePlan = {
  planId: string;
  kind: "level" | "trial" | "none";
  name: string;
  includedUsageUsd: number | null;
  includedCredits: number | null;
  trial: { endsAt: string | null; ended: boolean } | null;
};

/** The workspace's plan. Undefined while it loads or when it can't be read. */
export function useWorkspacePlan() {
  const { session, userData } = useAuth();
  const workspaceId = (userData as { workspace?: { id?: string } })?.workspace?.id ?? "";
  const q = useQuery({
    queryKey: ["workspace-plan", workspaceId],
    enabled: Boolean(session?.access_token && workspaceId),
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<WorkspacePlan> => {
      const token = (await freshAccessToken()) ?? session?.access_token;
      const r = await fetch(`${apiUrl}/api/plan?workspaceId=${encodeURIComponent(workspaceId)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    },
  });
  return q.data;
}
