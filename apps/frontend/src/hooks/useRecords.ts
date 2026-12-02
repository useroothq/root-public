// Custom data model 3 (GET-1115): the records of a workspace's own objects, and the links between
// records (GET-1114). Read through /api/fields/records; every change refreshes the object's list.
import { useCallback } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { useFieldsApi } from "@/hooks/useFields";
import { recordsSearch, nextOffset, RECORDS_PAGE, type RecordPage, type RecordsQuery, type AggregateGroup } from "@/lib/recordPages";

export interface LinkedRef { id: string; name: string; object: string | null }
export interface RecordRow {
  id: string;
  name: string;
  created_at: string;
  archived: boolean;
  values: Record<string, unknown>;
  /** "out:<link key>" for links this record starts, "in:<link key>" for links that point at it. */
  links: Record<string, LinkedRef[]>;
}

export function useRecords(object: string | undefined, opts: { archived?: boolean } = {}) {
  const { call, workspaceId, ready } = useFieldsApi();
  return useQuery<RecordRow[]>({
    queryKey: ["records", workspaceId, object, !!opts.archived],
    enabled: ready && !!object,
    staleTime: 30_000,
    queryFn: async () => (await call<{ records: RecordRow[] }>("GET", `/records/${object}${opts.archived ? "?archived=1" : ""}`)).records,
  });
}

/**
 * A records page read 100 at a time (GET-1247): search, filters and sorts run on the server, the
 * header count is `total`, and the next 100 load when asked. Same "records" cache key family, so
 * every refresh below reaches it.
 */
export function useRecordPages(object: string | undefined, query: RecordsQuery) {
  const { call, workspaceId, ready } = useFieldsApi();
  return useInfiniteQuery<RecordPage<RecordRow>, Error, InfiniteData<RecordPage<RecordRow>>, unknown[], number>({
    queryKey: ["records", workspaceId, object, "pages", query],
    enabled: ready && !!object,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => call<RecordPage<RecordRow>>("GET", `/records/${object}?${recordsSearch(query, pageParam, RECORDS_PAGE)}`),
    getNextPageParam: (_last, pages) => nextOffset(pages),
  });
}

/** Counts per group, over every record that matches (GET-1247), for the "Grouped" counts. */
export function useRecordGroupCounts(object: string | undefined, groupBy: string | null, query: RecordsQuery) {
  const { call, workspaceId, ready } = useFieldsApi();
  return useQuery<AggregateGroup[]>({
    queryKey: ["records", workspaceId, object, "groups", groupBy, query],
    enabled: ready && !!object && !!groupBy,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    queryFn: async () => (await call<{ groups: AggregateGroup[] }>("POST", `/aggregate/${object}`, {
      group_by: groupBy, filters: query.filters ?? [], q: query.q ?? "", archived: !!query.archived,
    })).groups,
  });
}

/**
 * Put a change into every cached list that holds this record, the whole-list and the paged ones, so
 * a cell shows the saved value without reading the list again (GET-1237).
 */
export function patchCachedRecord(cache: QueryClient, workspaceId: string, id: string, patch: (r: RecordRow) => RecordRow) {
  for (const [key, data] of cache.getQueriesData<RecordRow[] | InfiniteData<RecordPage<RecordRow>>>({ queryKey: ["records", workspaceId] })) {
    if (!data) continue;
    if (Array.isArray(data)) {
      if (data.some((r) => r.id === id)) cache.setQueryData(key, data.map((r) => (r.id === id ? patch(r) : r)));
    } else if ("pages" in data) {
      if (data.pages.some((p) => p.records.some((r) => r.id === id))) {
        cache.setQueryData(key, { ...data, pages: data.pages.map((p) => ({ ...p, records: p.records.map((r) => (r.id === id ? patch(r) : r)) })) });
      }
    }
  }
}

export function useRecordActions(object: string | undefined) {
  const { call, workspaceId } = useFieldsApi();
  const cache = useQueryClient();
  // Links show on both ends, so a change refreshes every object's records.
  const refresh = useCallback(async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["records", workspaceId] }),
      cache.invalidateQueries({ queryKey: ["record-history", workspaceId] }),
    ]);
  }, [cache, workspaceId]);
  /** A value saved on a record shows in every list at once; the lists read again in the background. */
  const valueSaved = useCallback((id: string, key: string, value: unknown) => {
    patchCachedRecord(cache, workspaceId, id, (r) => ({ ...r, values: { ...r.values, [key]: value } }));
    void refresh();
  }, [cache, workspaceId, refresh]);
  return {
    valueSaved,
    create: async (name: string) => {
      const out = await call<{ record: RecordRow }>("POST", `/records/${object}`, { name });
      await refresh();
      return out.record;
    },
    rename: async (id: string, name: string) => { await call("PATCH", `/record/${id}`, { name }); await refresh(); },
    archive: async (id: string, restore = false) => { await call("DELETE", `/record/${id}${restore ? "?restore=1" : ""}`); await refresh(); },
    /** Archive (or restore) a selection, a few at a time, then refresh once. */
    archiveMany: async (ids: string[], restore = false) => {
      try {
        for (let i = 0; i < ids.length; i += 10) {
          await Promise.all(ids.slice(i, i + 10).map((id) => call("DELETE", `/record/${id}${restore ? "?restore=1" : ""}`)));
        }
      } finally { await refresh(); }
    },
    link: async (link: string, from: string, to: string) => { await call("POST", "/record-links", { link, from, to }); await refresh(); },
    unlink: async (link: string, from: string, to: string) => { await call("POST", "/record-links/remove", { link, from, to }); await refresh(); },
    refresh,
  };
}

/** Records of one object a person can link to, by name. */
export function useLinkTargets(object: string | undefined, q: string, enabled: boolean) {
  const { call, workspaceId, ready } = useFieldsApi();
  return useQuery<{ id: string; name: string }[]>({
    queryKey: ["link-targets", workspaceId, object, q],
    enabled: ready && enabled && !!object,
    staleTime: 15_000,
    placeholderData: (prev) => prev,
    queryFn: async () => (await call<{ targets: { id: string; name: string }[] }>("GET", `/targets/${object}?q=${encodeURIComponent(q)}`)).targets,
  });
}

export interface HistoryEntry {
  id: string;
  at: string;
  key: string;
  value: unknown;
  by: { kind: "person"; name: string | null } | { kind: "ai"; call: string | null; source_ref: string | null; quote: string | null } | { kind: "source"; name: string }
    // A workflow's step or its webhook (GET-1215).
    | { kind: "workflow"; id: string; name: string | null; via: "workflow" | "webhook" };
}

/** What changed on a record's name and fields, newest first. */
export function useRecordHistory(id: string | undefined) {
  const { call, workspaceId, ready } = useFieldsApi();
  return useQuery<HistoryEntry[]>({
    queryKey: ["record-history", workspaceId, id],
    enabled: ready && !!id,
    staleTime: 15_000,
    queryFn: async () => (await call<{ history: HistoryEntry[] }>("GET", `/history/${id}`)).history,
  });
}

// ---- A record's notes and calls (GET-1168) ----
export interface RecordNote { id: string; text: string; at: string; by: string | null; by_name: string | null; mine: boolean }
export interface RecordCall { ref: string; title: string | null; date: string | null }

export function useRecordNotes(id: string | undefined) {
  const { call, workspaceId, ready } = useFieldsApi();
  const cache = useQueryClient();
  const queryKey = ["record-notes", workspaceId, id];
  const notes = useQuery<RecordNote[]>({
    queryKey, enabled: ready && !!id, staleTime: 15_000,
    queryFn: async () => (await call<{ notes: RecordNote[] }>("GET", `/notes/${id}`)).notes,
  });
  return {
    notes,
    add: async (text: string) => { await call("POST", `/notes/${id}`, { text }); await cache.invalidateQueries({ queryKey }); },
    archive: async (noteId: string) => { await call("DELETE", `/notes/${id}/${noteId}`); await cache.invalidateQueries({ queryKey }); },
  };
}

export function useRecordCalls(id: string | undefined) {
  const { call, workspaceId, ready } = useFieldsApi();
  return useQuery<RecordCall[]>({
    queryKey: ["record-calls", workspaceId, id], enabled: ready && !!id, staleTime: 60_000,
    queryFn: async () => (await call<{ calls: RecordCall[] }>("GET", `/calls/${id}`)).calls,
  });
}
