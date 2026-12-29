// A synced table's records (GET-1617): the rows the CRM sync keeps in the warehouse, read-only, in
// the app's own table. Columns are the property keys (the names a person looks for first, the rest
// in the Columns picker), a search over the name-like properties, a sort by one column, 50 a page.
// Records change in the CRM; nothing here edits them. Bodies never reach this grid (the API strips
// them, packages/core/src/db/syncedTables.ts BODY_KEYS).
import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Database, Search, X } from "lucide-react";
import { DataTable, type Column } from "@/components/ui/data-table";
import { ColumnPicker, useHiddenColumns } from "@/components/table/RecordColumns";
import { SortButton } from "@/components/table/SavedViews";
import { useSyncedRows, type SyncedRecord } from "@/hooks/useSyncedTables";
import { cellText, syncedColumns, type SyncLine } from "@/lib/syncedTables";
import type { RecordSort } from "@/lib/fieldsModel";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";

const PAGE = 50;
const num = (n: number) => n.toLocaleString(appLocale());

function useSettled<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const id = setTimeout(() => setSettled(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return settled;
}

export function SyncedRecords({ provider, objectType, label, keys: knownKeys = [] }: {
  provider: string; objectType: string; label: string; providerName: string; line: SyncLine | null;
  /** The keys the index already knows, so the columns are right before the first page lands. */
  keys: string[];
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const search = useSettled(q.trim());
  const [sorts, setSorts] = useState<RecordSort[]>([]);
  const [offset, setOffset] = useState(0);
  const sort = sorts[0] ?? null;
  // A new search or sort starts at the first page.
  useEffect(() => { setOffset(0); }, [search, sort?.key, sort?.dir]);
  const rows = useSyncedRows(provider, objectType, { offset, q: search, sort: sort?.key ?? null, dir: sort?.dir === "asc" ? "asc" : "desc" });
  const keys = rows.data?.keys?.length ? rows.data.keys : knownKeys;
  const { order, shown } = useMemo(() => syncedColumns(keys), [keys]);
  const [hidden, toggleHidden] = useHiddenColumns(`data.${provider}.${objectType}`, order.filter((k) => !shown.includes(k)));
  const total = rows.data?.total ?? 0;
  const page = rows.data?.rows ?? [];

  const columns: Column<SyncedRecord>[] = order.filter((k) => !hidden.has(k)).map((k, i) => ({
    key: k,
    header: <span className="font-mono text-[11.5px]">{k}</span>,
    width: i === 0 ? "240px" : "180px",
    cell: (r) => {
      const text = cellText(r.properties[k]);
      return <span title={text} className={cn("block truncate", i === 0 ? "text-foreground" : "text-foreground/85")}>{text}</span>;
    },
  }));

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex flex-shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-4 py-2.5">
        {/* One view: every record, as the CRM sent it. */}
        <span className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-foreground">
          <Database className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.75} />
          {t("dataModel.page.allRecords")}
          <span className="tabular-nums text-muted-foreground">{num(total)}</span>
        </span>
        <span className="flex-1" />
        <label className="relative flex h-7 w-full items-center sm:w-[200px]">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("dataModel.page.search")} aria-label={t("dataModel.page.search")}
            className="h-7 w-full rounded-lg border border-border bg-card pl-8 pr-7 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-foreground/30 [&::-webkit-search-cancel-button]:hidden" />
          {q && (
            <button onClick={() => setQ("")} aria-label={t("records.table.clearSearch")} className="absolute right-2 text-muted-foreground hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </label>
        {/* One sort at a time: the server sorts by one property. */}
        <SortButton fields={order.map((k) => ({ key: k, label: k }))} sorts={sorts} onChange={(s) => setSorts(s.slice(-1))} />
        <ColumnPicker columns={order.map((k) => ({ key: k, label: k }))} hidden={hidden} onToggle={toggleHidden} />
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <DataTable<SyncedRecord>
          aria-label={label}
          columns={columns}
          rows={page}
          rowKey={(r) => r.id}
          grid
          stickyHeader
          resizeId={`data.${provider}.${objectType}`}
          minWidth={240 + 180 * Math.max(0, columns.length - 1)}
          loading={rows.isLoading}
          className="overflow-visible"
        />
        {!rows.isLoading && page.length === 0 && (
          <div className="py-12 text-center text-[13px] text-muted-foreground">{search ? t("dataModel.page.noMatch") : t("dataModel.page.noRows")}</div>
        )}
      </div>

      {total > PAGE && (
        <div className="flex flex-shrink-0 items-center gap-2 border-t border-hairline px-5 py-2 text-[12.5px] text-muted-foreground">
          <span className="mr-1 tabular-nums">{t("dataModel.page.range", { from: num(offset + 1), to: num(Math.min(offset + PAGE, total)), total: num(total) })}</span>
          <button type="button" disabled={offset === 0 || rows.isFetching} onClick={() => setOffset(Math.max(0, offset - PAGE))} aria-label={t("dataModel.page.previous")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg hover:bg-hover hover:text-foreground disabled:opacity-40"><ChevronLeft className="h-4 w-4" /></button>
          <button type="button" disabled={offset + PAGE >= total || rows.isFetching} onClick={() => setOffset(offset + PAGE)} aria-label={t("dataModel.page.next")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg hover:bg-hover hover:text-foreground disabled:opacity-40"><ChevronRight className="h-4 w-4" /></button>
        </div>
      )}
    </div>
  );
}
