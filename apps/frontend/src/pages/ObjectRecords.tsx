// /objects/:key — the records of one of the workspace's own objects (GET-1115), in the same table
// as Accounts and Contacts: the name and every field edited in place, a column per relationship
// (GET-1114) with the linked records as chips, Filter, Options and the count footer. Rows tick like
// Accounts and Contacts, and a selection archives or restores in one go (GET-1188). A record is an
// entity like a company, so its history and links work the same way. Archiving keeps everything.
//
// Read from the server 100 at a time (GET-1247): the first 100 show at once, the next load as the
// table scrolls to its end. Search, filters and sorts run on the server; the header count is the
// server's total, and a grouping's counts come from the aggregate, so both count every record.
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Archive, Calendar, Link2, Plus, RotateCcw, Search, Type, X } from "lucide-react";
import { toast } from "sonner";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { EditableCell } from "@/components/table/EditableCell";
import { HeaderLabel, TYPE_ICON, inSentence, objectIcon } from "@/components/table/fieldIcons";
import { AddFieldDialog, useHiddenColumns } from "@/components/table/RecordColumns";
import { GroupLabel, GroupedChip, GroupedList, KanbanBoard, ViewOptions, layoutIcon, layoutLabel, useViewState } from "@/components/table/RecordViews";
import { canGroupBy, fieldGrouper, groupRows, linkGrouper, toggleFold, valueOfGroup, type Grouper } from "@/lib/recordGroups";
import { FilterButton, FilterChips, useRecordFilters, type FilterField } from "@/components/table/RecordFilter";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import type { Crumb } from "@/components/ui/page-top-bar";
import { useFields, useSetFieldValue, type LinkDef, type ObjectDef } from "@/hooks/useFields";
import { useLinkTargets, useRecordActions, useRecordGroupCounts, useRecordPages, type LinkedRef, type RecordRow } from "@/hooks/useRecords";
import { isComputed, valueTypeOf, type FieldDef, type RecordSort } from "@/lib/fieldsModel";
import { NO_VALUE } from "@/lib/recordGroups";
import { groupCounts, liveFilters } from "@/lib/recordPages";
import { SortButton, ViewPicker } from "@/components/table/SavedViews";
import { BLANK_VIEW, fullConfig, sameConfig, useSavedViews, type SavedView, type ViewConfig } from "@/hooks/useSavedViews";
import { day } from "@/lib/format";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";

const LOCKED = new Set(["name", "menu"]);
const NAME_FIELD: Pick<FieldDef, "type" | "label"> = { type: "text", label: "Name" };

/** One relationship as this object sees it: which way it points and what is on the other end. */
export interface LinkSide { link: LinkDef; dir: "out" | "in"; label: string; other: string; many: boolean }

export function sidesOf(object: string, links: LinkDef[]): LinkSide[] {
  const out: LinkSide[] = [];
  for (const l of links) {
    if (l.standard || l.archived_at) continue;
    if (l.from_object === object) out.push({ link: l, dir: "out", label: l.label, other: l.to_object, many: l.cardinality === "many" });
    if (l.to_object === object) out.push({ link: l, dir: "in", label: l.inverse_label, other: l.from_object, many: true });
  }
  return out;
}

export const hrefOf = (r: LinkedRef) =>
  r.object === "company" ? `/companies/${r.id}` : r.object === "person" ? `/people/${r.id}` : r.object && r.object !== "deal" ? `/objects/${r.object}` : null;

/** A value that settles once it stops changing for `ms` (a search box, so each key isn't a request). */
function useSettled<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const id = setTimeout(() => setSettled(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return settled;
}

/** Loads the next page when it scrolls into view; a button for the same, and how many are shown. */
function LoadMore({ shown, total, loading, onMore }: { shown: number; total: number; loading: boolean; onMore: () => void }) {
  const t = useT();
  const spot = useRef<HTMLDivElement>(null);
  const more = useRef(onMore);
  more.current = onMore;
  useEffect(() => {
    const el = spot.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) more.current(); }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={spot} className="flex items-center justify-center gap-3 py-4 text-[12.5px] text-muted-foreground">
      <span className="tabular-nums">{t("records.table.shownOf", { shown: shown.toLocaleString(appLocale()), total: total.toLocaleString(appLocale()) })}</span>
      <button type="button" disabled={loading} onClick={onMore}
        className="inline-flex h-7 items-center rounded-lg px-2 font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-50">
        {loading ? t("records.table.loadingMore") : t("records.table.loadMore")}
      </button>
    </div>
  );
}

/** The sorts a person picked on this page, kept for the session like its filters. */
function useStoredSorts(id: string) {
  const storageKey = `root.table.${id}.sorts`;
  const [sorts, setState] = useState<RecordSort[]>(() => { try { return JSON.parse(sessionStorage.getItem(storageKey) ?? "[]"); } catch { return []; } });
  const set = (next: RecordSort[]) => { setState(next); try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* storage off */ } };
  return [sorts, set] as const;
}

export default function ObjectRecords({ crumbsBefore, objectKey }: {
  /** Crumbs ahead of the object's name: the /data page's "Data model" (GET-1617). */
  crumbsBefore?: Crumb[];
  /** Explicit object key when embedded inside /data?object=... rather than /objects/:key. */
  objectKey?: string;
} = {}) {
  const t = useT();
  const { key: paramKey = "" } = useParams();
  const key = objectKey ?? paramKey;
  const navigate = useNavigate();
  const fields = useFields();
  const [showArchived, setShowArchived] = useState(false);
  const actions = useRecordActions(key);
  const setValue = useSetFieldValue();
  const [q, setQ] = useState("");
  const search = useSettled(q);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [addingField, setAddingField] = useState(false);
  const [hidden, toggleHidden, replaceHidden] = useHiddenColumns(`objects.${key}`);
  const [filters, setFilters] = useRecordFilters(`objects.${key}`);
  const [view, setView] = useViewState(`objects.${key}`);
  const [sorts, setSorts] = useStoredSorts(`objects.${key}`);
  const saved = useSavedViews(key);
  // The page as it stands, and opening a saved view (or "All") onto it (GET-1167).
  const current: ViewConfig = { ...view, filters, sorts, hidden: [...hidden] };
  const dirty = !sameConfig(current, saved.active?.config ?? BLANK_VIEW);
  const openView = (v: SavedView | null) => {
    const c = fullConfig(v?.config);
    setView({ layout: c.layout, groupBy: c.groupBy, hiddenGroups: c.hiddenGroups, hideEmpty: c.hideEmpty, folded: [] });
    setFilters(c.filters);
    setSorts(c.sorts);
    replaceHidden(c.hidden);
    saved.setActiveId(v?.id ?? null);
  };

  const objects = fields.data?.object_list ?? [];
  const object: ObjectDef | undefined = objects.find((o) => o.key === key && !o.standard);
  const isAdmin = !!fields.data?.is_admin;
  const own = useMemo(() => (object?.fields ?? []).filter((f) => !f.standard && !f.archived_at), [object]);
  const sides = useMemo(() => sidesOf(key, fields.data?.links ?? []), [key, fields.data]);
  const pluralOf = (k: string) => objects.find((o) => o.key === k)?.plural ?? k;
  const Icon = objectIcon(object?.icon);

  useTopBarCrumbs(object ? [...(crumbsBefore ?? []), { label: object.plural }] : null);

  // What the server reads: the search, the filters that apply, the sorts (GET-1247).
  const query = useMemo(() => ({ archived: showArchived, q: search.trim(), filters: liveFilters(filters), sorts }),
    [showArchived, search, filters, sorts]);
  const records = useRecordPages(key, query);
  const rows = useMemo(() => (records.data?.pages ?? []).flatMap((p) => p.records), [records.data]);
  const total = records.data?.pages[0]?.total ?? 0;
  const loadMore = () => { if (records.hasNextPage && !records.isFetchingNextPage) void records.fetchNextPage(); };

  const save = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { toast.error(e instanceof Error ? e.message : t("records.table.couldNotSave")); throw e; }
  };

  const columns: (Column<RecordRow> & { label: string })[] = useMemo(() => [
    {
      key: "name", label: t("records.table.name"), header: <HeaderLabel icon={Type}>{t("records.table.name")}</HeaderLabel>, width: "240px",
      value: (r) => r.name,
      // The name opens the record, like Twenty; it is renamed on the record's page.
      cell: (r) => (
        <EditableCell field={NAME_FIELD} value={r.name} copyText={r.name}>
          <button type="button" onClick={(e) => { e.stopPropagation(); navigate(`/objects/${key}/${r.id}`); }}
            className={cn("truncate text-left font-medium text-foreground hover:underline", r.archived && "text-muted-foreground line-through")}>
            {r.name || t("common.untitled")}
          </button>
        </EditableCell>
      ),
    },
    ...own.map((f): Column<RecordRow> & { label: string } => ({
      key: `field.${f.key}`, label: f.label,
      header: <HeaderLabel icon={TYPE_ICON[f.type]}>{f.label}</HeaderLabel>,
      width: "180px",
      numeric: ["number", "currency"].includes(valueTypeOf(f)),
      align: ["number", "currency"].includes(valueTypeOf(f)) ? "right" : undefined,
      value: (r) => r.values[f.key],
      cell: (r) => (
        <EditableCell field={f} value={r.values[f.key]}
          onSave={!isComputed(f) && (f.edit_policy ?? "editable") === "editable" ? async (v) => { await setValue(r.id, f.key, v); actions.valueSaved(r.id, f.key, v); } : undefined} />
      ),
    })),
    ...sides.map((s): Column<RecordRow> & { label: string } => ({
      key: `${s.dir}:${s.link.key}`, label: s.label,
      header: <HeaderLabel icon={Link2}>{s.label}</HeaderLabel>,
      width: "220px",
      value: (r) => (r.links[`${s.dir}:${s.link.key}`] ?? []).map((x) => x.name),
      cell: (r) => (
        <LinkCell side={s} record={r} otherLabel={pluralOf(s.other)}
          onOpen={(x) => { const h = hrefOf(x); if (h) navigate(h); }}
          onLink={(id) => save(() => s.dir === "out" ? actions.link(s.link.key, r.id, id) : actions.link(s.link.key, id, r.id))}
          onUnlink={(id) => save(() => s.dir === "out" ? actions.unlink(s.link.key, r.id, id) : actions.unlink(s.link.key, id, r.id))} />
      ),
    })),
    {
      key: "created", label: t("records.table.created"), header: <HeaderLabel icon={Calendar}>{t("records.table.created")}</HeaderLabel>, width: "130px",
      value: (r) => r.created_at,
      cell: (r) => <span className="text-muted-foreground">{day(r.created_at)}</span>,
    },
    {
      key: "menu", label: "", header: <span className="sr-only">{t("records.table.archive")}</span>, width: "48px",
      cell: (r) => (
        <button type="button" aria-label={r.archived ? t("records.table.restoreNamed", { name: r.name }) : t("records.table.archiveNamed", { name: r.name })} title={r.archived ? t("records.table.restore") : t("records.table.archive")}
          onClick={async (e) => {
            e.stopPropagation();
            try { await actions.archive(r.id, r.archived); toast.success(r.archived ? t("records.table.restored") : t("records.table.archivedKept")); }
            catch (err) { toast.error(err instanceof Error ? err.message : t("records.table.couldNotSave")); }
          }}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-hover hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100">
          {r.archived ? <RotateCcw className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
        </button>
      ),
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [own, sides, objects, actions, setValue, key, navigate, t]);

  const shownColumns = columns.filter((c) => LOCKED.has(c.key) || !hidden.has(c.key));
  const filterFields: FilterField[] = columns.filter((c) => c.value && c.key !== "menu").map((c) => {
    const custom = own.find((f) => `field.${f.key}` === c.key);
    return {
      key: c.key, label: c.label, type: custom ? valueTypeOf(custom) : c.key === "created" ? "date" : "text",
      options: custom?.options, config: custom?.config, hidden: hidden.has(c.key),
    };
  });
  // The server already searched, filtered and sorted.
  const filtered = rows;
  // What the rows group by (GET-1236): a Select or Yes/No field, or a relationship. Kanban by a field only.
  const groupers: Grouper[] = useMemo(() => [
    ...own.filter(canGroupBy).map(fieldGrouper),
    ...sides.map((s) => linkGrouper(`${s.dir}:${s.link.key}`, s.label)),
  ], [own, sides]);
  const grouper = groupers.find((g) => g.id === view.groupBy && (view.layout !== "kanban" || g.kind === "select" || g.kind === "boolean"));
  const groupValue = (r: RecordRow) => (grouper?.kind === "link" ? r.links[grouper.id] : grouper ? r.values[grouper.id] : null);
  // Every record's group count, from the server, when a row sits in exactly one group (a Select, a
  // Yes/No, a "one" relationship this object starts). Otherwise the loaded rows count, which is every
  // record once all pages are in.
  const single = !!grouper && (grouper.kind === "boolean"
    || (grouper.kind === "select" && valueTypeOf(own.find((f) => f.key === grouper.id) ?? ({ type: "select" } as FieldDef)) === "select")
    || (grouper.kind === "link" && sides.some((s) => `${s.dir}:${s.link.key}` === grouper.id && s.dir === "out" && !s.many)));
  const counted = useRecordGroupCounts(key, single && records.hasNextPage ? grouper!.id : null, query);
  const counts = single && records.hasNextPage ? groupCounts(counted.data, grouper!.kind, NO_VALUE) : null;
  const withCounts = <G extends { key: string; rows: RecordRow[] }>(gs: G[]) => (counts ? gs.map((g) => ({ ...g, count: counts.get(g.key) ?? 0 })) : gs);
  const allGroups = grouper ? withCounts(groupRows(filtered, grouper, groupValue)) : [];
  const groups = grouper ? withCounts(groupRows(filtered, grouper, groupValue, view)) : [];
  const folded = view.folded ?? [];
  const fold = (k: string) => setView({ folded: toggleFold(folded, k) });
  const groupField = grouper && grouper.kind !== "link" ? own.find((f) => f.key === grouper.id) : undefined;
  // What a card or a list row shows besides the name: the fields shown in the table, not the grouping.
  const cardFields = own.filter((f) => !hidden.has(`field.${f.key}`) && f.key !== groupField?.key);
  const LayoutIcon = layoutIcon(view.layout);
  const open = (r: RecordRow) => navigate(`/objects/${key}/${r.id}`);
  const move = async (r: RecordRow, group: string) => {
    if (!groupField || !grouper) return;
    const v = valueOfGroup(grouper, group);
    try { await setValue(r.id, groupField.key, v); actions.valueSaved(r.id, groupField.key, v); }
    catch (e) { toast.error(e instanceof Error ? e.message : t("records.table.couldNotMove")); throw e; }
  };

  // Only what is on screen counts as picked, so a filter or search never acts on hidden rows.
  const pickedRows = filtered.filter((r) => picked.has(r.id));
  const archiveSelected = async (restore: boolean) => {
    const ids = pickedRows.filter((r) => r.archived === restore).map((r) => r.id);
    if (!ids.length) return;
    setBulkBusy(true);
    try {
      await actions.archiveMany(ids, restore);
      toast.success(restore ? t("records.table.restoredCount", { count: ids.length }) : t("records.table.archivedCountKept", { count: ids.length }));
      setPicked(new Set());
    } catch (e) { toast.error(e instanceof Error ? e.message : t("records.table.couldNotSave")); }
    finally { setBulkBusy(false); }
  };

  if (fields.isSuccess && !object) {
    return (
      <div className="flex h-full items-center justify-center bg-card text-[13px] text-muted-foreground">
        {t("records.table.notInModel")}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-card">
      <div className="flex flex-shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-4 py-2.5">
        <ViewPicker icon={Icon} allLabel={t("records.table.allOf", { plural: inSentence(object?.plural ?? "") }).trim()} count={total}
          views={saved.views} active={saved.active} dirty={dirty} canShare
          onPick={openView}
          onCreate={(name, visibility) => saved.create(name, visibility, current)}
          onSave={() => saved.active ? saved.update(saved.active.id, { config: current }) : Promise.resolve()}
          onReset={() => openView(saved.active)}
          onRename={(v, name) => saved.update(v.id, { name })}
          onArchive={(v) => saved.archive(v.id)} />
        <span className="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 text-[12px] text-muted-foreground">
          <LayoutIcon className="h-3.5 w-3.5" />{layoutLabel(view.layout, t)}
        </span>
        {grouper && view.layout !== "kanban" && <GroupedChip label={grouper.label} onClear={() => setView({ groupBy: null, hiddenGroups: [], folded: [] })} />}
        <span className="flex-1" />
        <label className="relative flex h-7 w-full items-center sm:w-[200px]">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)}
            placeholder={t("records.table.searchOf", { plural: inSentence(object?.plural ?? "") }).trim()} aria-label={t("records.table.searchRecords")}
            className="h-7 w-full rounded-lg border border-border bg-card pl-8 pr-7 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-foreground/30 [&::-webkit-search-cancel-button]:hidden" />
          {q && (
            <button onClick={() => setQ("")} aria-label={t("records.table.clearSearch")} className="absolute right-2 text-muted-foreground hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </label>
        <FilterButton fields={filterFields} filters={filters} onChange={setFilters} />
        <SortButton fields={filterFields.map((f) => ({ key: f.key, label: f.label }))} sorts={sorts} onChange={setSorts} />
        <ViewOptions view={view} onChange={setView} groupers={groupers} groups={allGroups}
          columns={columns.filter((c) => !LOCKED.has(c.key)).map((c) => ({ key: c.key, label: c.label }))}
          hidden={hidden} onToggleColumn={toggleHidden} onAddField={isAdmin ? () => setAddingField(true) : undefined} />
        <button type="button" onClick={() => setShowArchived(!showArchived)} aria-pressed={showArchived}
          className={cn("inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-medium transition-colors hover:bg-hover",
            showArchived ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
          <Archive className="h-3.5 w-3.5" /> {t("records.table.archived")}
        </button>
        {object && <NewRecord label={object.label} onCreate={(name) => actions.create(name)} />}
      </div>

      <FilterChips fields={filterFields} filters={filters} onChange={setFilters} />
      {view.layout === "table" && pickedRows.length > 0 && (
        <div role="toolbar" aria-label={t("records.table.selection")} className="flex h-9 flex-shrink-0 items-center gap-3 border-b border-hairline px-5 text-[12.5px]">
          <span className="tabular-nums text-foreground">{t("records.table.selected", { n: pickedRows.length.toLocaleString(appLocale()) })}</span>
          {pickedRows.some((r) => !r.archived) && (
            <button type="button" disabled={bulkBusy} onClick={() => archiveSelected(false)}
              className="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-50">
              <Archive className="h-3.5 w-3.5" /> {t("records.table.archive")}
            </button>
          )}
          {pickedRows.some((r) => r.archived) && (
            <button type="button" disabled={bulkBusy} onClick={() => archiveSelected(true)}
              className="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-50">
              <RotateCcw className="h-3.5 w-3.5" /> {t("records.table.restore")}
            </button>
          )}
          <button type="button" onClick={() => setPicked(new Set())} className="text-muted-foreground hover:text-foreground">{t("records.table.clear")}</button>
        </div>
      )}
      {view.layout === "kanban" && groupField && grouper ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
          <KanbanBoard<RecordRow> groups={groups} fields={cardFields} onOpen={open} onMove={move}
            renderNew={(g) => object && (
              <NewRecord label={object.label} compact onCreate={async (name) => {
                const r = await actions.create(name);
                const v = valueOfGroup(grouper, g);
                if (v !== null) { await setValue(r.id, groupField.key, v); actions.valueSaved(r.id, groupField.key, v); }
                return r;
              }} />
            )} />
          </div>
          {records.hasNextPage && <LoadMore shown={rows.length} total={total} loading={records.isFetchingNextPage} onMore={loadMore} />}
        </div>
      ) : view.layout === "kanban" ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[13px] text-muted-foreground">
          {own.some(canGroupBy) ? t("records.table.pickGroupField") : t("records.table.boardNeedsSelect")}
        </div>
      ) : view.layout === "list" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <GroupedList<RecordRow> groups={grouper ? groups : null} rows={filtered} fields={cardFields} onOpen={open} folded={folded} onFold={(f) => setView({ folded: f })} />
          {records.hasNextPage && <LoadMore shown={rows.length} total={total} loading={records.isFetchingNextPage} onMore={loadMore} />}
          {!records.isLoading && filtered.length === 0 && (
            <div className="py-12 text-center text-[13px] text-muted-foreground">{q || filters.length ? t("records.table.nothingMatches") : t("records.table.noneYet", { plural: object ? inSentence(object.plural) : t("records.table.recordsLower") })}</div>
          )}
        </div>
      ) : (
      <div className="min-h-0 flex-1 overflow-auto">
        <DataTable<RecordRow>
          aria-label={object?.plural ?? t("records.table.records")}
          columns={shownColumns}
          {...(grouper
            ? { groups: groups.map((g) => ({ key: g.key, label: <GroupLabel group={g} />, meta: ("count" in g ? (g.count as number) : g.rows.length).toLocaleString(appLocale()), rows: g.rows })) }
            : { rows: filtered })}
          foldedGroups={folded}
          onFoldGroup={fold}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/objects/${key}/${r.id}`)}
          selection={{ selected: picked, onChange: setPicked, label: (r) => t("records.table.selectNamed", { name: r.name || t("records.table.recordLower") }) }}
          keyboard
          grid
          summaryId={`objects.${key}`}
          onAddColumn={isAdmin ? () => setAddingField(true) : undefined}
          minWidth={420 + 200 * (shownColumns.length - 2)}
          loading={records.isLoading}
          className="overflow-visible"
        />
        {!records.isLoading && filtered.length === 0 && (
          <div className="py-12 text-center text-[13px] text-muted-foreground">
            {q || filters.length ? t("records.table.nothingMatches") : t("records.table.noneYet", { plural: object ? inSentence(object.plural) : t("records.table.recordsLower") })}
          </div>
        )}
        {records.hasNextPage && <LoadMore shown={rows.length} total={total} loading={records.isFetchingNextPage} onMore={loadMore} />}
      </div>
      )}
      {object && <AddFieldDialog object={object.key} objectLabel={inSentence(object.plural)} open={addingField} onOpenChange={setAddingField} />}
    </div>
  );
}

/** "+ New": a name, then Enter. */
function NewRecord({ label, onCreate, compact = false }: { label: string; onCreate: (name: string) => Promise<unknown>; compact?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try { await onCreate(name.trim()); toast.success(t("records.table.added", { label })); setName(""); setOpen(false); }
    catch (err) { toast.error(err instanceof Error ? err.message : t("records.table.couldNotAdd")); }
    finally { setBusy(false); }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {compact ? (
          <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-muted-foreground transition-colors hover:bg-card hover:text-foreground">
            <Plus className="h-3.5 w-3.5" /> {t("records.table.new")}
          </button>
        ) : (
          <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-foreground px-2.5 text-[12.5px] font-medium text-background transition-opacity hover:opacity-90">
            <Plus className="h-3.5 w-3.5" /> {t("records.table.new")}
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-2">
        <form onSubmit={submit} className="flex flex-col gap-2">
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t("records.table.namePlaceholder", { label })} maxLength={200}
            className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/60 focus-visible:border-foreground/30" />
          <button type="submit" disabled={busy || !name.trim()}
            className="h-8 rounded-lg bg-foreground text-[12.5px] font-medium text-background disabled:opacity-50">
            {t("records.table.addNamed", { label: inSentence(label) })}
          </button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** The linked records as chips; hover shows "+" to link another, each chip an × to unlink. */
export function LinkCell({ side, record, otherLabel, onOpen, onLink, onUnlink }: {
  side: LinkSide; record: RecordRow; otherLabel: string;
  onOpen: (r: LinkedRef) => void; onLink: (id: string) => Promise<void>; onUnlink: (id: string) => Promise<void>;
}) {
  const t = useT();
  const linked = record.links[`${side.dir}:${side.link.key}`] ?? [];
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const targets = useLinkTargets(side.other, q.trim(), open);
  const taken = new Set(linked.map((l) => l.id));
  const canAdd = side.many || linked.length === 0 || side.dir === "out";
  const OtherIcon = Link2;

  return (
    <div className="group/link flex min-w-0 items-center gap-1">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
        {linked.map((l) => (
          <span key={l.id} className="inline-flex h-6 max-w-[160px] shrink-0 items-center gap-1 rounded-md border border-border bg-card pl-1.5 pr-0.5 text-[12px] text-foreground">
            <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(l); }} className="truncate hover:underline">{l.name}</button>
            <button type="button" aria-label={t("records.table.unlinkNamed", { name: l.name })} onClick={(e) => { e.stopPropagation(); onUnlink(l.id).catch(() => {}); }}
              className="inline-flex h-4 w-4 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-hover hover:text-foreground group-hover/link:opacity-100">
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
      </div>
      {canAdd && (
        <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ(""); }}>
          <PopoverTrigger asChild>
            <button type="button" aria-label={t("records.table.linkNamed", { label: inSentence(otherLabel) })} onClick={(e) => e.stopPropagation()}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-hover hover:text-foreground group-hover/link:opacity-100 data-[state=open]:opacity-100">
              <Plus className="h-3.5 w-3.5" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64 p-1.5" onClick={(e) => e.stopPropagation()}>
            <label className="mb-1 flex h-8 items-center gap-2 rounded-md border border-border px-2 text-muted-foreground focus-within:border-foreground/30">
              <Search className="h-3.5 w-3.5 shrink-0" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("records.table.searchOf", { plural: inSentence(otherLabel) })}
                className="h-full w-full bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground" />
            </label>
            <div className="max-h-64 overflow-y-auto">
              {(targets.data ?? []).filter((x) => x.id !== record.id && !taken.has(x.id)).map((x) => (
                <button key={x.id} type="button"
                  onClick={async () => { try { await onLink(x.id); setOpen(false); setQ(""); } catch { /* toasted */ } }}
                  className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover">
                  <OtherIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{x.name}</span>
                </button>
              ))}
              {targets.isFetched && !(targets.data ?? []).some((x) => x.id !== record.id && !taken.has(x.id)) && (
                <p className="px-2 py-2 text-[12.5px] text-muted-foreground">{t("records.table.nothingToLink")}</p>
              )}
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
