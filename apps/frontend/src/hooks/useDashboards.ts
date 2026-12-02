import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
export interface Dashboard {
  id: string; title: string; description: string; source: string; data_sources: string[];
  created_by: string | null; owner: {id: string; name: string | null; profile_picture_url?: string | null} | null;
  version: number; created_at: string; updated_at: string; html?: string;
  /** private: only its maker. workspace: everyone in it (GET-1253). */
  visibility?: 'private' | 'workspace';
  /** dashboard: a live grid of tiles. report: a saved answer (GET-1324). */
  kind?: 'dashboard' | 'report';
}
const base = import.meta.env.VITE_API_URL ?? '';
export function useDashboardApi() {
  const {session,userData} = useAuth();
  const token = session?.access_token ?? '';
  const workspaceId = userData?.workspace?.id ?? '';
  // A body makes it a POST: the read-only aggregate (GET-1247) takes its spec as JSON.
  const read = useCallback(async <T,>(path: string, signal?: AbortSignal, body?: Record<string, unknown>): Promise<T> => {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetch(`${base}${path}${sep}workspaceId=${encodeURIComponent(workspaceId)}`, {
      signal, cache:'no-store',
      ...(body
        ? { method:'POST', headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'}, body:JSON.stringify({...body,workspaceId}) }
        : { headers:{Authorization:`Bearer ${token}`} }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.message ?? (out.error === 'not_found' ? 'This artifact could not be found.' : out.error === 'dashboards_not_set_up' ? 'Artifacts need the database migration before they can be used.' : 'Could not load artifact data.'));
    return out;
  },[token,workspaceId]);
  return {read,workspaceId,ready:!!token && !!workspaceId};
}
/** Switch a dashboard between private and workspace; only its maker may (GET-1253). */
export function useSetDashboardVisibility() {
  const {session,userData} = useAuth();
  const workspaceId = userData?.workspace?.id ?? '';
  return useCallback(async (id: string, visibility: 'private' | 'workspace') => {
    const res = await fetch(`${base}/api/dashboards/${encodeURIComponent(id)}/visibility?workspaceId=${encodeURIComponent(workspaceId)}`, {
      method:'POST', headers:{Authorization:`Bearer ${session?.access_token ?? ''}`,'Content-Type':'application/json'}, body:JSON.stringify({visibility}),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error === 'only_its_maker_changes_who_sees_it' ? 'Only the person who made it can change who sees it.' : 'Could not change who sees it.');
    return out.dashboard as Dashboard;
  },[session?.access_token,workspaceId]);
}
export function useDashboards() {
  const {read,workspaceId,ready} = useDashboardApi();
  return useQuery({queryKey:['dashboards',workspaceId],enabled:ready,staleTime:10_000,refetchInterval:15_000,
    queryFn:async ({signal}) => (await read<{dashboards:Dashboard[]}>('/api/dashboards',signal)).dashboards});
}
export function useDashboard(id: string) {
  const {read,workspaceId,ready} = useDashboardApi();
  return useQuery({queryKey:['dashboard',workspaceId,id],enabled:ready && !!id,staleTime:0,refetchInterval:15_000,
    queryFn:async ({signal}) => (await read<{dashboard:Dashboard}>(`/api/dashboards/${encodeURIComponent(id)}`,signal)).dashboard});
}
