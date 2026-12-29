// Data model (/data): unified centered minimalist layout split into Custom objects vs Synced CRM.
// Controlled by the centered top-header switcher (?group=custom | ?group=synced) and sidebar links.
import { lazy, Suspense, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Database, Loader2, Plug, Plus, Search, SlidersHorizontal } from "lucide-react";
import { objectIcon } from "@/components/table/fieldIcons";
import { SyncedRecords } from "@/components/dataModel/SyncedRecords";
import { AddObjectDialog } from "@/components/dataModel/DataModel";
import { ImportCsvDialog } from "@/components/dataModel/ImportCsv";
import { useFields, type ObjectDef } from "@/hooks/useFields";
import { useSyncedTables } from "@/hooks/useSyncedTables";
import { syncedRows, type SyncedRow } from "@/lib/syncedTables";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";

const ObjectRecords = lazy(() => import("@/pages/ObjectRecords"));

const CONNECT_HUBSPOT = "/settings?section=integrations&connect=hubspot";
const SCHEMA_SETTINGS = "/settings?section=data-model";
const num = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString(appLocale()));

export default function DataModelPage() {
  const { key } = useParams();
  return <DataModelWorkspace routeKey={key} />;
}

function DataModelWorkspace({ routeKey }: { routeKey?: string }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const groupParam = params.get("group") === "synced" ? "synced" : "custom";
  const selectedKey = routeKey ?? params.get("object");
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState<"model" | "csv" | null>(null);

  const fields = useFields({ counts: true });
  const synced = useSyncedTables();

  const custom = useMemo(
    () => (fields.data?.object_list ?? []).filter((o) => !o.archived_at && !o.standard),
    [fields.data?.object_list],
  );
  const syncedList = useMemo(() => syncedRows(synced.data), [synced.data]);
  const isAdmin = !!fields.data?.is_admin;

  const selectObject = (key: string, targetGroup: "custom" | "synced" = groupParam) => {
    const p = new URLSearchParams(params);
    p.set("group", targetGroup);
    p.set("object", key);
    if (routeKey) navigate(`/data?${p.toString()}`, { replace: true });
    else setParams(p, { replace: true });
  };

  const needle = q.trim().toLowerCase();
  const filteredCustom = useMemo(
    () => custom.filter((o) => !needle || `${o.plural} ${o.label} ${o.key}`.toLowerCase().includes(needle)),
    [custom, needle],
  );
  const filteredSynced = useMemo(
    () => syncedList.filter((s) => !needle || `${s.label} ${s.providerName}`.toLowerCase().includes(needle)),
    [syncedList, needle],
  );

  // Resolve active table strictly within the active group (unless routeKey explicitly matched the other)
  const activeCustom: ObjectDef | null =
    groupParam === "custom"
      ? (custom.find((o) => o.key === selectedKey) ?? custom[0] ?? null)
      : routeKey
        ? (custom.find((o) => o.key === routeKey) ?? null)
        : null;

  const activeSynced: SyncedRow | null =
    !activeCustom && groupParam === "synced"
      ? (syncedList.find((s) => s.id === selectedKey) ?? syncedList[0] ?? null)
      : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex min-h-0 w-full flex-1 flex-col px-4 pb-5 pt-3 sm:px-6">
        {/* Clean Minimalist Object Switcher Bar */}
        <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {groupParam === "custom" ? (
              filteredCustom.length > 0 ? (
                filteredCustom.map((o) => {
                  const Icon = objectIcon(o.icon);
                  const active = activeCustom?.key === o.key;
                  return (
                    <button
                      key={o.key}
                      type="button"
                      onClick={() => selectObject(o.key, "custom")}
                      className={cn(
                        "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] transition-colors",
                        active
                          ? "border-[#066B39]/35 bg-[#EAF6EE] font-medium text-[#066B39] dark:border-[#3DD68C]/35 dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                          : "border-hairline bg-card font-normal text-foreground/80 hover:bg-hover hover:text-foreground",
                      )}
                    >
                      <Icon className="size-3.5 shrink-0 opacity-80" strokeWidth={1.65} />
                      <span>{o.plural}</span>
                      <span className="text-[11.5px] tabular-nums opacity-70">{num(o.records)}</span>
                    </button>
                  );
                })
              ) : (
                <span className="text-[12.5px] text-muted-foreground">
                  {fields.isLoading ? "Loading custom objects…" : "No custom objects yet"}
                </span>
              )
            ) : filteredSynced.length > 0 ? (
              filteredSynced.map((s) => {
                const active = activeSynced?.id === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => selectObject(s.id, "synced")}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] transition-colors",
                      active
                        ? "border-[#066B39]/35 bg-[#EAF6EE] font-medium text-[#066B39] dark:border-[#3DD68C]/35 dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                        : "border-hairline bg-card font-normal text-foreground/80 hover:bg-hover hover:text-foreground",
                    )}
                  >
                    <Database className="size-3.5 shrink-0 opacity-80" strokeWidth={1.65} />
                    <span>{s.label}</span>
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        s.line?.tone === "bad"
                          ? "bg-rose-500"
                          : s.line?.tone === "warn"
                            ? "bg-amber-500"
                            : "bg-[#22A055]",
                      )}
                    />
                    <span className="text-[11.5px] tabular-nums opacity-70">{num(s.rows)}</span>
                  </button>
                );
              })
            ) : (
              <Link
                to={CONNECT_HUBSPOT}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-card px-3 text-[12.5px] font-medium text-foreground no-underline hover:bg-hover"
              >
                <Plug className="size-3.5 text-[#066B39]" />
                <span>Connect HubSpot CRM</span>
              </Link>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <div className="relative hidden sm:block">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Filter tables…"
                className="h-8 w-36 rounded-lg border border-hairline bg-card pl-8 pr-2.5 text-[12px] text-foreground placeholder:text-muted-foreground/70 focus:border-[#066B39]/40 focus:outline-none"
              />
            </div>
            {isAdmin && groupParam === "custom" && (
              <button
                type="button"
                onClick={() => setAdding("model")}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#066B39] px-2.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
              >
                <Plus className="size-3.5" />
                <span>New object</span>
              </button>
            )}
            <Link
              to={SCHEMA_SETTINGS}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline bg-card px-2.5 text-[12px] font-medium text-foreground no-underline transition-colors hover:bg-hover"
            >
              <SlidersHorizontal className="size-3.5 text-muted-foreground" />
              <span className="hidden md:inline">Schema</span>
            </Link>
          </div>
        </div>

        {/* Unified Rounded Table Card */}
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-hairline bg-card">
          {activeCustom ? (
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              }
            >
              <ObjectRecords key={activeCustom.key} objectKey={activeCustom.key} />
            </Suspense>
          ) : activeSynced ? (
            <SyncedRecords
              key={activeSynced.id}
              provider={activeSynced.provider}
              objectType={activeSynced.object_type}
              label={activeSynced.label}
              providerName={activeSynced.providerName}
              line={activeSynced.line}
              keys={activeSynced.keys ?? []}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
              <p className="text-[13px] font-medium text-foreground">
                {fields.isLoading || synced.isLoading
                  ? "Loading data model…"
                  : groupParam === "synced"
                    ? "No synced CRM tables connected yet"
                    : "No custom objects yet"}
              </p>
              <p className="max-w-[360px] text-[12.5px] text-muted-foreground">
                {groupParam === "synced"
                  ? "Connect HubSpot or Salesforce to mirror live deals, tickets, and CRM tables into Root."
                  : "Create a custom object to track structured RevOps records alongside your companies and people."}
              </p>
              {groupParam === "synced" ? (
                <Link
                  to={CONNECT_HUBSPOT}
                  className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#066B39] px-3 text-[12.5px] font-medium text-white no-underline hover:opacity-90"
                >
                  <Plug className="size-3.5" />
                  Connect HubSpot
                </Link>
              ) : isAdmin ? (
                <button
                  type="button"
                  onClick={() => setAdding("model")}
                  className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#066B39] px-3 text-[12.5px] font-medium text-white hover:opacity-90"
                >
                  <Plus className="size-3.5" />
                  Create custom object
                </button>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {adding === "model" && (
        <AddObjectDialog
          onClose={() => setAdding(null)}
          onCreated={(key) => {
            setAdding(null);
            selectObject(key, "custom");
          }}
          onCsv={() => setAdding("csv")}
        />
      )}
      {adding === "csv" && <ImportCsvDialog onClose={() => setAdding(null)} />}
    </div>
  );
}
