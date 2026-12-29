// In-app workflows (GET-1438): who may build them, and the calls to /api/team-workflows.
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { usePlan } from "@/hooks/usePlan";
import { useWorkspacePlan } from "@/hooks/useWorkspacePlan";
import { freshAccessToken } from "@/lib/freshToken";
import { canBuildWorkflows, type ListResponse, type ModelRef, type TeamWorkflowDetail } from "./teamWorkflows";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

/** Every plan and self-host build in the app; no plan keeps the read-only page. `ready` once the plan is known. */
export function useCanBuildWorkflows(): { canBuild: boolean; ready: boolean } {
  const { selfHosted, loading } = usePlan();
  const plan = useWorkspacePlan();
  return { canBuild: canBuildWorkflows({ kind: plan?.kind ?? null, selfHosted }), ready: !loading && (selfHosted || plan !== undefined) };
}

export function useTeamFetch() {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  return useCallback(async <T,>(path: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; body: T & { message?: string; error?: string } }> => {
    const sep = path.includes("?") ? "&" : "?";
    const res = await fetch(`${apiUrl}/api/team-workflows${path}${sep}workspaceId=${encodeURIComponent(workspaceId)}`, {
      ...init,
      headers: { Authorization: `Bearer ${(await freshAccessToken()) ?? token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  }, [token, workspaceId]);
}

export function useTeamWorkflowList() {
  const call = useTeamFetch();
  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await call<ListResponse>("").catch(() => null);
    if (!r?.ok) { setError(r?.body?.message ?? "Could not load workflows."); setData(d => d ?? { workflows: [], counts: { all: 0, company: 0, personal: 0 }, usage: { cap_reached: false }, can_build: false }); return; }
    setError(null); setData(r.body);
  }, [call]);
  useEffect(() => { void load(); }, [load]);
  return { data, error, reload: load, call };
}

export function useTeamWorkflow(id: string | undefined) {
  const call = useTeamFetch();
  const [w, setW] = useState<TeamWorkflowDetail | null | undefined>(undefined);
  const load = useCallback(async () => {
    if (!id) return;
    const r = await call<TeamWorkflowDetail>(`/${id}`).catch(() => null);
    setW(r?.ok ? r.body : null);
  }, [call, id]);
  useEffect(() => { void load(); }, [load]);
  return { w, setW, reload: load, call };
}

export function useTeamModels() {
  const call = useTeamFetch();
  const [models, setModels] = useState<(ModelRef & { default?: boolean })[]>([]);
  useEffect(() => { void call<{ models: ModelRef[] }>("/models").then(r => { if (r.ok) setModels(r.body.models ?? []); }).catch(() => {}); }, [call]);
  return models;
}
