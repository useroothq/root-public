// The Data model (GET-1617), the sidebar's Build › Data model: working with the workspace's data.
// /data lists every table, grouped Built-in (Companies, People, Deals), Yours (custom objects) and
// Synced (what the CRM sync keeps); /data/<key> opens one table's records. Configuring the schema is
// Settings › Data model (components/dataModel/DataModel.tsx); this page never edits it.
//
// An index that opens a full-width table, rather than a list of tables beside the open one: at
// 1280px the app sidebar already takes 232px, and a second rail would leave a records grid about
// 800px, which is three or four columns before it scrolls sideways. The crumb leads back.
//
// The built-in and custom tables are the app's own record tables (the Companies, People and Deals
// lists, and ObjectRecords), so filter, sort, columns, saved views and opening a record work as they
// do there. A synced table is a read-only grid of its rows (components/dataModel/SyncedRecords.tsx).
import { lazy, Suspense, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ChevronRight, Database, Loader2, Plug, Plus } from "lucide-react";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { COMPANY_PARAM } from "@/components/shell/spaces";
import { recordNavState } from "@/components/record/listOrder";
import { objectIcon } from "@/components/table/fieldIcons";
import { SettingsIcon, headingButtonCls, sectionHintCls, sectionTitleCls, settingsCardCls } from "@/components/settings/SettingsKit";
import { SyncedRecords } from "@/components/dataModel/SyncedRecords";
import { AddObjectDialog } from "@/components/dataModel/DataModel";
import { ImportCsvDialog } from "@/components/dataModel/ImportCsv";
import { useFields } from "@/hooks/useFields";
import { useSyncedTables } from "@/hooks/useSyncedTables";
import { parseSyncedId, syncedRows, tableIndex, type IndexGroup, type IndexTable, type SyncLine } from "@/lib/syncedTables";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";

const AccountsList = lazy(() => import("@/components/account/AccountsList"));
const People = lazy(() => import("@/pages/People"));
const ObjectRecords = lazy(() => import("@/pages/ObjectRecords"));

const SCHEMA = "/settings?section=data-model";
const CONNECT_HUBSPOT = "/settings?section=company-sources&connect=hubspot";
const num = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString(appLocale()));

const LINE_TONE: Record<SyncLine["tone"], string> = {
  ok: "text-muted-foreground",
  warn: "text-amber-600 dark:text-amber-400",
  bad: "text-rose-600 dark:text-rose-400",
};

export default function DataModelPage() {
  const { key } = useParams();
  return key ? <TablePage tableKey={key} /> : <TableIndex />;
}

// ── /data: every table ────────────────────────────────────────────────────────────────────────

function TableIndex() {
  const t = useT();
  const navigate = useNavigate();
  const fields = useFields({ counts: true });
  const synced = useSyncedTables();
  useTopBarCrumbs([{ label: t("dataModel.title") }]);
  const groups = tableIndex(fields.data?.object_list, synced.data);
  const isAdmin = !!fields.data?.is_admin;
  // New model (GET-1641): a custom table, blank or from a CSV. The schema itself is edited in Settings › Data model.
  const [adding, setAdding] = useState<"model" | "csv" | null>(null);
  const GROUP: Record<IndexGroup["source"], { title: string; hint: string }> = {
    builtIn: { title: t("dataModel.page.builtIn"), hint: t("dataModel.page.builtInHint") },
    yours: { title: t("dataModel.page.yours"), hint: t("dataModel.page.yoursHint") },
    synced: { title: t("dataModel.page.synced"), hint: t("dataModel.page.syncedHint") },
  };

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="w-full max-w-[1080px] px-4 py-8 sm:px-10 sm:py-11">
        <div className="mb-10 flex items-end gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-[19px] font-semibold tracking-[-0.015em] text-foreground">{t("dataModel.title")}</h1>
            <p className={sectionHintCls}>{t("dataModel.objectsHint")}</p>
          </div>
          {isAdmin && <button type="button" className={headingButtonCls} onClick={() => setAdding("model")}><Plus /> {t("dataModel.page.newModel")}</button>}
        </div>

        {fields.isLoading && <p className="text-[13px] text-muted-foreground">{t("dataModel.page.loading")}</p>}
        {fields.error && <p className="text-[13px] text-muted-foreground">{t("dataModel.couldNotLoad")}</p>}

        {fields.isSuccess && groups.map((g) => (
          <section key={g.source} className="mb-11 last:mb-0">
            <div className="mb-4">
              <h2 className={sectionTitleCls}>{GROUP[g.source].title}</h2>
              <p className={sectionHintCls}>{GROUP[g.source].hint}</p>
            </div>
            {g.tables.length > 0 ? (
              <div className={settingsCardCls}>
                {g.tables.map((tb) => <TableRow key={tb.key} table={tb} onOpen={() => navigate(`/data/${tb.key}`)} />)}
              </div>
            ) : g.source === "synced" ? (
              synced.isSuccess && (
                <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-border/80 px-5 py-4 sm:flex-row sm:items-center">
                  <SettingsIcon className="h-9 w-9 shrink-0 bg-muted/50"><Plug className="h-4 w-4 text-muted-foreground" /></SettingsIcon>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-foreground">{t("dataModel.synced.emptyTitle")}</p>
                    <p className="text-[12.5px] text-muted-foreground">{t("dataModel.synced.emptyHint")}</p>
                  </div>
                  <button type="button" className={headingButtonCls} onClick={() => navigate(CONNECT_HUBSPOT)}><Plug /> {t("dataModel.synced.connect")}</button>
                </div>
              )
            ) : (
              <p className="rounded-xl border border-dashed border-border/80 px-5 py-4 text-[13px] text-muted-foreground">{t("dataModel.page.noYours")}</p>
            )}
          </section>
        ))}
      </div>
      {adding === "model" && <AddObjectDialog onClose={() => setAdding(null)} onCreated={(key) => { setAdding(null); navigate(`/data/${key}`); }}
        onCsv={() => setAdding("csv")} />}
      {adding === "csv" && <ImportCsvDialog onClose={() => setAdding(null)} />}
    </div>
  );
}

function TableRow({ table: tb, onOpen }: { table: IndexTable; onOpen: () => void }) {
  const t = useT();
  const Icon = tb.source === "synced" ? Database : objectIcon(tb.icon);
  return (
    <button type="button" onClick={onOpen}
      className="flex h-[56px] w-full items-center gap-3 border-b border-border/50 px-5 text-left transition-colors duration-fast last:border-b-0 hover:bg-hover/60">
      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate">
        <span className="text-[13.5px] font-medium text-foreground">{tb.label}</span>
        {tb.source === "synced" && (
          <span className={cn("ml-2 text-[12px]", LINE_TONE[tb.line?.tone ?? "ok"])}>{tb.line?.text ?? t("dataModel.synced.notYet")}</span>
        )}
      </span>
      <span className="hidden w-[120px] shrink-0 text-right text-[12.5px] tabular-nums text-foreground/85 sm:block">
        {tb.records == null ? "—" : t("dataModel.page.records", { count: tb.records, n: num(tb.records) })}
      </span>
      <span className="hidden w-[100px] shrink-0 text-right text-[12.5px] tabular-nums text-muted-foreground sm:block">
        {t("dataModel.page.columns", { count: tb.columns, n: num(tb.columns) })}
      </span>
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}

// ── /data/<key>: one table's records ──────────────────────────────────────────────────────────

const Loading = () => (
  <div className="flex h-full items-center justify-center bg-card"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>
);

function TablePage({ tableKey }: { tableKey: string }) {
  const t = useT();
  const fields = useFields({ counts: true });
  const synced = useSyncedTables();
  const home = { label: t("dataModel.title"), href: "/data" };
  const ids = parseSyncedId(tableKey);
  const syncedTable = ids ? syncedRows(synced.data).find((s) => s.id === tableKey) : undefined;
  const object = ids ? undefined : fields.data?.object_list.find((o) => o.key === tableKey && !o.archived_at);
  // The custom object's table names itself in the crumbs; every other table is named here.
  const named = syncedTable?.label ?? (object?.standard ? object.plural : null);
  useTopBarCrumbs(named ? [home, { label: named }] : object ? null : [home]);

  if (ids) {
    if (synced.isLoading) return <Loading />;
    if (!syncedTable) return <NotFound />;
    return (
      <SyncedRecords key={tableKey} provider={syncedTable.provider} objectType={syncedTable.object_type} label={syncedTable.label}
        providerName={syncedTable.providerName} line={syncedTable.line} keys={syncedTable.keys} />
    );
  }
  if (fields.isLoading) return <Loading />;
  if (!object) return <NotFound />;
  return (
    <Suspense fallback={<Loading />}>
      {object.key === "company" ? <Companies />
        : object.key === "person" ? <PeopleTable />
        : object.key === "deal" ? <Deals />
        : <ObjectRecords crumbsBefore={[home]} />}
    </Suspense>
  );
}

function NotFound() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-card text-[13px] text-muted-foreground">
      {t("dataModel.page.notFound")}
      <button type="button" className={headingButtonCls} onClick={() => navigate("/data")}>{t("dataModel.page.allTables")}</button>
    </div>
  );
}

/** The Company Brain lists, as Companies and People show them under ?space=company. */
function Shell({ children }: { children: ReactNode }) {
  return <div className="flex h-full flex-col overflow-hidden bg-background">{children}</div>;
}

function useOpenCompany() {
  const navigate = useNavigate();
  return (id: string, name?: string, order?: string[]) => {
    if (!id) return;
    const path = `/companies/${id}?${COMPANY_PARAM}`;
    navigate(path, { state: { ...(name ? { accountName: name } : {}), ...recordNavState((order ?? []).map((p) => `${p}?${COMPANY_PARAM}`), path) } });
  };
}

function Companies() {
  const open = useOpenCompany();
  return <Shell><AccountsList onOpen={open} only={["accounts"]} company /></Shell>;
}

/** Deals: the companies list's deal view (open deals by stage), the app's one deals table. */
function Deals() {
  const open = useOpenCompany();
  return <Shell><AccountsList onOpen={open} only={["sales_pipeline"]} defaultView="sales_pipeline" company /></Shell>;
}

function PeopleTable() {
  const navigate = useNavigate();
  return <Shell><People embedded company onOpen={(c) => { if (c.id) navigate(`/contacts/${c.id}?${COMPANY_PARAM}`); }} /></Shell>;
}
