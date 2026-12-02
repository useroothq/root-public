// Custom data model 1 (GET-1113): a workspace's fields and their values, for the tables and
// Settings > Data model. Values are read for the rows on screen only, in one call.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import type { FieldDef, FieldObject } from "@/lib/fieldsModel";
import { t, type TKey } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

export interface ObjectDef {
  key: string; label: string; plural: string; icon: string; description?: string;
  standard: boolean; fields: FieldDef[]; records: number | null; archived_at?: string | null;
}
export interface LinkDef {
  key: string; from_object: string; to_object: string; label: string; inverse_label: string;
  cardinality: "one" | "many"; standard: boolean; archived_at?: string | null;
}
export interface FieldsState {
  objects: Record<FieldObject, FieldDef[]> & Record<string, FieldDef[]>;
  object_list: ObjectDef[];
  links: LinkDef[];
  is_admin: boolean;
  /** False while new objects are off: fields and relationships go on the objects that exist. */
  can_add_objects?: boolean;
}
export type FieldValues = Record<string, Record<string, unknown>>;

export class FieldError extends Error {}

// Server error codes in the app's language (GET-1216); English in records.fieldErrors.
const MESSAGES: Record<string, TKey> = {
  not_a_number: "records.fieldErrors.not_a_number",
  field_not_found: "records.fieldErrors.field_not_found",
  not_a_date: "records.fieldErrors.not_a_date",
  not_a_url: "records.fieldErrors.not_a_url",
  not_an_email: "records.fieldErrors.not_an_email",
  not_a_phone: "records.fieldErrors.not_a_phone",
  not_an_option: "records.fieldErrors.not_an_option",
  bad_color: "records.fieldErrors.bad_color",
  bad_currency: "records.fieldErrors.bad_currency",
  not_editable: "records.fieldErrors.not_editable",
  read_only: "records.fieldErrors.read_only",
  not_set_up: "records.fieldErrors.not_set_up",
  label_required: "records.fieldErrors.label_required",
  bad_object: "records.fieldErrors.bad_object",
  options_required: "records.fieldErrors.options_required",
  admin_required: "records.fieldErrors.admin_required",
  key_taken: "records.fieldErrors.key_taken",
  name_required: "records.fieldErrors.name_required",
  wrong_object: "records.fieldErrors.wrong_object",
  same_record: "records.fieldErrors.same_record",
  link_not_found: "records.fieldErrors.link_not_found",
  not_found: "records.fieldErrors.not_found",
  changed_since: "records.fieldErrors.changed_since",
  already_undone: "records.fieldErrors.already_undone",
  no_plan: "records.fieldErrors.no_plan",
  prompt_required: "records.fieldErrors.prompt_required",
};

export function useFieldsApi() {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const call = useCallback(async <T,>(method: string, path: string, body?: Record<string, unknown>): Promise<T> => {
    const sep = path.includes("?") ? "&" : "?";
    const res = await fetch(`${apiUrl}/api/fields${path}${sep}workspaceId=${encodeURIComponent(workspaceId)}`, {
      method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify({ workspaceId, ...body }) : undefined,
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new FieldError(MESSAGES[out.error] ? t(MESSAGES[out.error]) : (typeof out.message === "string" ? out.message : t("records.fieldErrors.couldNotSave")));
    return out as T;
  }, [token, workspaceId]);
  return { call, token, workspaceId, ready: !!token && !!workspaceId };
}

export function useFields(opts: { archived?: boolean; counts?: boolean } = {}) {
  const { call, workspaceId, ready } = useFieldsApi();
  const qs = [opts.archived && "archived=1", opts.counts && "counts=1"].filter(Boolean).join("&");
  return useQuery<FieldsState>({
    queryKey: ["fields", workspaceId, !!opts.archived, !!opts.counts],
    enabled: ready,
    staleTime: 60_000,
    queryFn: () => call<FieldsState>("GET", qs ? `?${qs}` : ""),
  });
}

/** The values of the workspace's own fields for these records, keyed by record then field. */
export function useFieldValues(ids: string[], enabled = true) {
  const { call, workspaceId, ready } = useFieldsApi();
  const sorted = useMemo(() => [...new Set(ids)].sort(), [ids]);
  return useQuery<FieldValues>({
    queryKey: ["field-values", workspaceId, sorted],
    enabled: ready && enabled && sorted.length > 0,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
    queryFn: async () => (await call<{ values: FieldValues }>("POST", "/values/read", { ids: sorted })).values,
  });
}

/** Set one value, shown at once and put back if the save fails. */
export function useSetFieldValue() {
  const { call, workspaceId } = useFieldsApi();
  const cache = useQueryClient();
  return useCallback(async (entityId: string, key: string, value: unknown) => {
    const touched = cache.getQueriesData<FieldValues>({ queryKey: ["field-values", workspaceId] });
    for (const [qk, data] of touched) {
      if (!data) continue;
      cache.setQueryData(qk, { ...data, [entityId]: { ...(data[entityId] ?? {}), [key]: value } });
    }
    try {
      const out = await call<{ value: unknown }>("PUT", "/values", { entityId, key, value });
      for (const [qk, data] of cache.getQueriesData<FieldValues>({ queryKey: ["field-values", workspaceId] })) {
        if (data?.[entityId]) cache.setQueryData(qk, { ...data, [entityId]: { ...data[entityId], [key]: out.value } });
      }
    } catch (e) {
      for (const [qk, data] of touched) cache.setQueryData(qk, data);
      throw e;
    }
  }, [cache, call, workspaceId]);
}

export function useFieldAdmin() {
  const { call, workspaceId } = useFieldsApi();
  const cache = useQueryClient();
  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey: ["fields", workspaceId] }),
    cache.invalidateQueries({ queryKey: ["fields-versions", workspaceId] }),
  ]);
  return {
    create: async (body: Record<string, unknown>) => {
      const out = await call<{ field: FieldDef }>("POST", "", body);
      await refresh();
      return out.field;
    },
    update: async (object: string, key: string, body: Record<string, unknown>) => {
      await call("PATCH", `/${object}/${key}`, body);
      await refresh();
    },
    archive: async (object: string, key: string, restore = false) => {
      await call("DELETE", `/${object}/${key}${restore ? "?restore=1" : ""}`);
      await refresh();
    },
    createObject: async (body: Record<string, unknown>) => {
      const out = await call<{ object: { key: string; label: string } }>("POST", "/objects", body);
      await refresh();
      return out.object;
    },
    updateObject: async (key: string, body: Record<string, unknown>) => { await call("PATCH", `/objects/${key}`, body); await refresh(); },
    archiveObject: async (key: string, restore = false) => { await call("DELETE", `/objects/${key}${restore ? "?restore=1" : ""}`); await refresh(); },
    createLink: async (body: Record<string, unknown>) => { await call("POST", "/links", body); await refresh(); },
    archiveLink: async (key: string, restore = false) => { await call("DELETE", `/links/${key}${restore ? "?restore=1" : ""}`); await refresh(); },
    /** One call that makes objects and their fields (an agent's or a CSV's), keys back. */
    scaffold: async (body: Record<string, unknown>) => {
      const out = await call<{ made: { objects: { key: string; label: string }[]; fields: { object: string; key: string; label: string }[] }; errors: unknown[] }>("POST", "/scaffold", body);
      await refresh();
      return out;
    },
    /** A chunk of a CSV's rows as records (GET-1186). Records views refresh once, after the last chunk. */
    importRecords: (object: string, rows: { name: string; values: Record<string, string> }[]) =>
      call<{ created: number; skipped_values: number; ignored_rows: number }>("POST", `/records/${object}/import`, { rows }),
    refreshRecords: () => Promise.all([
      cache.invalidateQueries({ queryKey: ["records", workspaceId] }),
      cache.invalidateQueries({ queryKey: ["fields", workspaceId] }),
    ]),
  };
}

// ---- A field's prompt over past calls (GET-1165): test it on 3 records, then fill every record ----
export interface FillResult {
  record: { id: string; name: string | null; object: string };
  value: unknown; quote?: string | null; reason?: string | null;
  call?: { title: string | null; date: string | null; ref: string | null } | null;
  calls?: number; current?: unknown; by_person?: boolean; error?: boolean;
}
export interface FillJob { status: "running" | "done" | "failed" | "out_of_credits"; total: number; done: number; filled: number; skipped: number; failed: number; finished_at: string | null }

export function useFieldFill(object: string, key: string) {
  const { call } = useFieldsApi();
  const cache = useQueryClient();
  const [job, setJob] = useState<FillJob | null>(null);
  const test = (description: string) => call<{ results: FillResult[] }>("POST", "/fill/test", { object, key, description }).then((r) => r.results);
  const run = async () => { const r = await call<{ job: FillJob }>("POST", "/fill/run", { object, key }); setJob(r.job); };
  // While a fill runs, ask how far it is every two seconds; when it ends, the tables read again.
  useEffect(() => {
    let live = true;
    call<{ job: FillJob | null }>("GET", `/fill/status?object=${encodeURIComponent(object)}&key=${encodeURIComponent(key)}`)
      .then((r) => { if (live && r.job) setJob(r.job); }).catch(() => {});
    return () => { live = false; };
  }, [call, object, key]);
  useEffect(() => {
    if (job?.status !== "running") return;
    const t = setTimeout(() => {
      call<{ job: FillJob | null }>("GET", `/fill/status?object=${encodeURIComponent(object)}&key=${encodeURIComponent(key)}`)
        .then((r) => {
          setJob(r.job);
          if (r.job?.status !== "running") cache.invalidateQueries();
        }).catch(() => {});
    }, 2000);
    return () => clearTimeout(t);
  }, [job, call, object, key, cache]);
  return { test, run, job };
}

// ---- History (GET-1173): every change to the model is a version; Undo puts it back ----
export interface ModelChange { kind: "object" | "field" | "link"; object?: string; key: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }
export interface ModelVersion {
  id: string; created_at: string; summary: string; note: string | null; via: "settings" | "agent";
  actor_user_id: string | null; changes: ModelChange[]; reverts: string | null; undone_by: string | null; undoable: boolean;
}

export function useModelVersions() {
  const { call, workspaceId, ready } = useFieldsApi();
  return useQuery<{ versions: ModelVersion[]; set_up: boolean }>({
    queryKey: ["fields-versions", workspaceId],
    enabled: ready,
    staleTime: 10_000,
    queryFn: () => call("GET", "/versions?limit=100"),
  });
}

export function useUndoVersion() {
  const { call, workspaceId } = useFieldsApi();
  const cache = useQueryClient();
  return useCallback(async (id: string) => {
    await call("POST", `/versions/${id}/undo`, {});
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["fields", workspaceId] }),
      cache.invalidateQueries({ queryKey: ["fields-versions", workspaceId] }),
    ]);
  }, [cache, call, workspaceId]);
}

// ---- Describe a change in words (GET-1175): preview, then apply as one version ----
export interface ScaffoldPlan { objects: Record<string, unknown>[]; fields: Record<string, unknown>[]; links: Record<string, unknown>[] }
export interface Proposal {
  plan?: ScaffoldPlan; summary?: string | null; question?: string;
  made?: { objects: { key: string; label: string; plural: string }[]; fields: { object: string; key: string; label: string; type: string }[]; links: { from_object: string; to_object: string; label: string }[] };
  skipped?: { kind: string; object?: string; name: string }[];
  errors?: { kind: string; object?: string; name: string | null; error: string }[];
}

export function useModelAsk() {
  const { call, workspaceId } = useFieldsApi();
  const cache = useQueryClient();
  const propose = useCallback((prompt: string) => call<Proposal>("POST", "/propose", { prompt }), [call]);
  const apply = useCallback(async (plan: ScaffoldPlan, note: string) => {
    const out = await call<{ version_id: string | null }>("POST", "/scaffold", { ...plan, note });
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["fields", workspaceId] }),
      cache.invalidateQueries({ queryKey: ["fields-versions", workspaceId] }),
    ]);
    return out.version_id;
  }, [cache, call, workspaceId]);
  return { propose, apply };
}
