// The workspace's workflows, read-only (GET-1371): the list and one workflow's page read the same
// payload. The only writes left in the app are the on/off switch and Run now; the definition is
// made and changed by the user's own agent over MCP.
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { automationsFetch, type Automation } from "@/lib/automations";
import { trackProductEvent } from "@/lib/posthog";
import type { RecentRun, WfStep } from "@/lib/workflowView";

export type WorkflowRow = Automation & {
  description?: string | null;
  steps?: WfStep[] | null;
  trigger_config?: Record<string, unknown> | null;
  /** When a clock workflow runs next (computed by the API), null otherwise. */
  next_run_at?: string | null;
  /** The last three runs, newest first. */
  recent_runs?: RecentRun[];
};

export function useWorkflows() {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const [rows, setRows] = useState<WorkflowRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token || !workspaceId) return;
    const res = await automationsFetch(`?workspaceId=${workspaceId}`, token).catch(() => null);
    const body = res && res.ok ? await res.json().catch(() => null) : null;
    if (!body) { setError("Could not load plays."); setRows(r => r ?? []); return; }
    setError(null);
    setRows(Array.isArray(body.automations) ? body.automations : []);
  }, [token, workspaceId]);

  useEffect(() => { void load(); }, [load]);

  /** Pause or resume. */
  const setEnabled = useCallback(async (w: WorkflowRow, enabled: boolean) => {
    setBusy(w.id); setError(null);
    try {
      const res = await automationsFetch(`/${w.id}?workspaceId=${workspaceId}`, token, { method: "PATCH", body: JSON.stringify({ enabled }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(body.message ?? body.error ?? "Could not change it."); return; }
      if (enabled) trackProductEvent("automation_enabled", { built_in: false, workspace_id: workspaceId || null });
      setRows(rs => rs?.map(r => (r.id === w.id ? { ...r, enabled } : r)) ?? rs);
    } finally { setBusy(null); }
  }, [token, workspaceId]);

  return { rows, error, busy, reload: load, setEnabled, token, workspaceId };
}
