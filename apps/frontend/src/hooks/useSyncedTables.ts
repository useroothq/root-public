// The synced tables (GET-1617): GET /api/data-model/synced, and one table's rows, read by any member.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import type { SyncedTablesIn } from "@/lib/syncedTables";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

function useReader() {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const get = async <T,>(path: string, params: Record<string, string> = {}): Promise<T> => {
    const qs = new URLSearchParams({ workspaceId, ...params });
    const res = await fetch(`${apiUrl}/api/data-model${path}?${qs}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`data model: ${res.status}`);
    return res.json();
  };
  return { get, workspaceId, ready: !!token && !!workspaceId };
}

export function useSyncedTables() {
  const { get, workspaceId, ready } = useReader();
  return useQuery<SyncedTablesIn>({
    queryKey: ["data-model-synced", workspaceId],
    enabled: ready,
    staleTime: 60_000,
    queryFn: () => get<SyncedTablesIn>("/synced"),
  });
}

export interface SyncedRecord { id: string; properties: Record<string, unknown>; updated_at: string | null; archived: boolean }
export interface SyncedRowsPage {
  provider: string; object_type: string; rows: SyncedRecord[]; total: number; keys: string[];
  limit: number; offset: number; sort: string | null; dir: "asc" | "desc";
}
export interface SyncedRowsQuery { offset: number; q: string; sort: string | null; dir: "asc" | "desc" }

/** One page (50) of a synced table's rows; the previous page stays on screen while the next loads. */
export function useSyncedRows(provider: string, objectType: string, query: SyncedRowsQuery) {
  const { get, workspaceId, ready } = useReader();
  return useQuery<SyncedRowsPage>({
    queryKey: ["data-model-synced-rows", workspaceId, provider, objectType, query],
    enabled: ready && !!provider && !!objectType,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    queryFn: () => get<SyncedRowsPage>(`/synced/${encodeURIComponent(provider)}/${encodeURIComponent(objectType)}/rows`, {
      limit: "50", offset: String(query.offset), dir: query.dir,
      ...(query.q ? { q: query.q } : {}), ...(query.sort ? { sort: query.sort } : {}),
    }),
  });
}
