// Saved views (GET-1167): a records page under a name, the workspace's or one person's, like
// Twenty's views. The view a person has open is remembered in their browser; the views themselves
// live in the workspace.
import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFieldsApi } from "@/hooks/useFields";
import { BLANK_VIEW, fullConfig, sameConfig, type ViewConfig } from "@/lib/viewConfig";
import type { RecordFilter } from "@/lib/fieldsModel";

export { BLANK_VIEW, fullConfig, sameConfig, type ViewConfig };
export interface SavedView {
  id: string; object: string; name: string; icon: string | null; visibility: "workspace" | "private";
  owner_user_id: string | null; mine: boolean; config: Partial<ViewConfig>; updated_at: string;
}

export function useSavedViews(object: string) {
  const { call, workspaceId, ready } = useFieldsApi();
  const cache = useQueryClient();
  const queryKey = ["saved-views", workspaceId, object];
  const views = useQuery<SavedView[]>({
    queryKey, enabled: ready && !!object, staleTime: 30_000,
    queryFn: () => call<{ views: SavedView[] }>("GET", `/views/${encodeURIComponent(object)}`).then((r) => r.views),
  });
  const storeKey = `root.view.active.${object}`;
  const [activeId, setActiveIdState] = useState<string | null>(() => { try { return localStorage.getItem(storeKey); } catch { return null; } });
  const setActiveId = useCallback((id: string | null) => {
    setActiveIdState(id);
    try { if (id) localStorage.setItem(storeKey, id); else localStorage.removeItem(storeKey); } catch { /* storage off */ }
  }, [storeKey]);
  const refresh = () => cache.invalidateQueries({ queryKey });
  const active = (views.data ?? []).find((v) => v.id === activeId) ?? null;
  return {
    views: views.data ?? [], active, activeId: active?.id ?? null, setActiveId,
    create: async (name: string, visibility: "workspace" | "private", config: ViewConfig) => {
      const r = await call<{ view: SavedView }>("POST", `/views/${encodeURIComponent(object)}`, { name, visibility, config });
      await refresh();
      setActiveId(r.view.id);
      return r.view;
    },
    update: async (id: string, body: { name?: string; config?: ViewConfig; visibility?: "workspace" | "private" }) => {
      await call("PATCH", `/view/${id}`, body);
      await refresh();
    },
    archive: async (id: string) => {
      await call("DELETE", `/view/${id}`);
      if (id === activeId) setActiveId(null);
      await refresh();
    },
  };
}

/**
 * Saved views on a list page that keeps its own filters and columns (Accounts, Contacts, Deals):
 * a view holds the filters and the hidden columns, nothing more. Returns the ViewPicker's props.
 * `defaultHidden` is what "All" hides, so the page's first look is not a change.
 */
export function useListViews(object: string, { filters, setFilters, hidden = new Set<string>(), replaceHidden, defaultHidden = [] }: {
  filters: RecordFilter[]; setFilters: (f: RecordFilter[]) => void;
  hidden?: Set<string>; replaceHidden?: (keys: string[]) => void; defaultHidden?: string[];
}) {
  const saved = useSavedViews(object);
  const base: Partial<ViewConfig> = { hidden: defaultHidden };
  const current: Partial<ViewConfig> = { filters, hidden: [...hidden] };
  const open = (v: SavedView | null) => {
    const c = fullConfig(v?.config ?? base);
    setFilters(c.filters);
    replaceHidden?.(c.hidden);
    saved.setActiveId(v?.id ?? null);
  };
  return {
    views: saved.views, active: saved.active,
    dirty: !sameConfig(current, saved.active?.config ?? base),
    onPick: open,
    onCreate: (name: string, visibility: "workspace" | "private") => saved.create(name, visibility, fullConfig(current)),
    onSave: () => (saved.active ? saved.update(saved.active.id, { config: fullConfig(current) }) : Promise.resolve()),
    onReset: () => open(saved.active),
    onRename: (v: SavedView, name: string) => saved.update(v.id, { name }),
    onArchive: (v: SavedView) => saved.archive(v.id),
  };
}
