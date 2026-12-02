// Settings › Data model (GET-1113, GET-1114, GET-1115), in Twenty's layout: configuring the schema.
// Open source and on every plan since GET-1617 (it was the Workspace layer's section); working with
// the records themselves is the /data page (pages/DataModelPage.tsx). Three tabs on top: Schema,
// Visualizer and History. Schema lists every table, one list with a Source column: Built-in
// (Companies, People, Deals), Yours (custom objects, from people, a CSV, the API or a Play) and the
// synced tables (one per object type the CRM sync keeps in the warehouse, read-only). One click opens
// a table: an object's fields and relationships, or a synced table's last sync and properties.
// Visualizer draws the model. Admins add objects, fields and relationships, and archive what they
// added; members read. Archiving hides a thing and keeps its values.
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Archive, ArrowUpRight, Box, Cloud, Database, FileUp, ChevronRight, History, LayoutGrid, ListFilter, Lock, Network, Plug, Plus, RotateCcw, Search, Table2,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AddFieldDialog } from "@/components/table/RecordColumns";
import { ColorPicker, CurrencyInput } from "@/components/table/Tag";
import { TAG_CLS, cleanOptionColors, optionColor, type TagColor } from "@/lib/fieldTags";
import { OBJECT_ICON, TYPE_ICON } from "@/components/table/fieldIcons";
import { SchemaDiagram } from "@/components/dataModel/SchemaDiagram";
import { FieldPrompt } from "@/components/dataModel/FieldPrompt";
import { DataModelHistory } from "@/components/dataModel/DataModelHistory";
import { ImportCsvDialog } from "@/components/dataModel/ImportCsv";
import { useFieldAdmin, useFields, type LinkDef, type ObjectDef } from "@/hooks/useFields";
import { useSyncedTables } from "@/hooks/useSyncedTables";
import { parseSyncedId, syncedRows, type SyncedRow, type SyncLine } from "@/lib/syncedTables";
import {
  EDIT_POLICY_LABEL, FILLED_BY_LABEL, TYPE_LABEL, isComputed, whereBody, whereCandidates, type EditPolicy, type FieldDef, type FilledBy,
} from "@/lib/fieldsModel";
import { cn } from "@/lib/utils";
import { SettingsTabBar } from "@/components/settings/SettingsRail";
import { SettingsChips, SettingsDetailHead, SettingsIcon, SettingsSelect, headingButtonCls, sectionHintCls, sectionTitleCls, settingsCardCls } from "@/components/settings/SettingsKit";
import { appLocale, getAppLanguage } from "@/i18n/languages";
import { useT } from "@/i18n";

/** A data name inside a sentence: lower-cased in English ("each product"), kept in German, where nouns are capitalised. */
const lc = (s: string) => (getAppLanguage() === "de" ? s : s.toLowerCase());

const NO_WHERE = "__all__";
const CUSTOM_ICONS = ["box", "package", "map", "flag", "star", "folder", "tag", "briefcase", "calendar", "file", "layers", "target"];
const POLICY_TONE: Record<EditPolicy, string> = {
  editable: "text-emerald-600 dark:text-emerald-400",
  ai_only: "text-amber-600 dark:text-amber-400",
  read_only: "text-rose-600 dark:text-rose-400",
};
const iconOf = (o?: { icon?: string }) => OBJECT_ICON[o?.icon ?? "box"] ?? Box;
const badge = (standard: boolean) => cn("inline-flex h-5 items-center rounded-md px-1.5 text-[11.5px] font-medium",
  standard ? "bg-hover text-muted-foreground" : "bg-blue-500/10 text-blue-600 dark:text-blue-400");

/** The Source cell (Twenty's "App" cell): a small tile and the word. Built-in, Yours, or the CRM a
 *  synced table comes from ("HubSpot"). */
function Origin({ standard, synced }: { standard: boolean; synced?: string }) {
  const t = useT();
  const Icon = synced ? Cloud : standard ? LayoutGrid : Box;
  return (
    <span className="inline-flex items-center gap-1.5 text-foreground/85">
      <span className={cn("inline-flex h-4 w-4 items-center justify-center rounded",
        synced ? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
          : standard ? "bg-blue-500/15 text-blue-600 dark:text-blue-400" : "bg-amber-500/15 text-amber-600 dark:text-amber-400")}>
        <Icon className="h-2.5 w-2.5" strokeWidth={2.25} />
      </span>
      {synced ?? (standard ? t("dataModel.builtIn") : t("dataModel.yours"))}
    </span>
  );
}

const LINE_TONE: Record<SyncLine["tone"], string> = {
  ok: "text-muted-foreground",
  warn: "text-amber-600 dark:text-amber-400",
  bad: "text-rose-600 dark:text-rose-400",
};

/** A synced table's sync line: "Synced 2h ago", "Last sync failed". */
function SyncText({ line, className, strong }: { line: SyncLine | null; className?: string; strong?: boolean }) {
  const t = useT();
  const tone = line?.tone ?? "ok";
  return <span className={cn("text-[12px]", strong && tone === "ok" ? "text-foreground" : LINE_TONE[tone], className)}>{line?.text ?? t("dataModel.synced.notYet")}</span>;
}

/** One row of the objects table: an object (built-in or yours) or a synced table. */
type TableRow = { kind: "object"; o: ObjectDef } | { kind: "synced"; s: SyncedRow };

type View = "schema" | "visualizer" | "history";
const VIEWS: { id: View; label: "schema" | "visualizer" | "history"; icon: LucideIcon }[] = [
  { id: "schema", label: "schema", icon: Table2 },
  { id: "visualizer", label: "visualizer", icon: Network },
  { id: "history", label: "history", icon: History },
];

/** The views, as Settings' own tab bar. */
function ViewTabs({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  const t = useT();
  const tabs = VIEWS.map((v) => ({ ...v, label: t(`dataModel.views.${v.label}`) }));
  return <SettingsTabBar tabs={tabs} active={view} onSelect={onChange} label={t("dataModel.views.label")} />;
}

/** A plain Twenty table: quiet header, hairline rows, hover tint. `cols` is a CSS grid template. */
function Grid<T>({ cols, head, rows, rowKey, cell, onRow, empty, loading }: {
  cols: string; head: ReactNode[]; rows: T[]; rowKey: (r: T) => string; cell: (r: T) => ReactNode[];
  onRow?: (r: T) => void; empty?: ReactNode; loading?: boolean;
}) {
  const t = useT();
  return (
    <div role="table" className={cn(settingsCardCls, "w-full text-[13px]")}>
      <div role="row" className="grid h-10 items-center border-b border-border/60 bg-muted/30 px-5 text-[12px] font-medium text-muted-foreground" style={{ gridTemplateColumns: cols }}>
        {head.map((h, i) => <div key={i} role="columnheader" className="truncate pr-3">{h}</div>)}
      </div>
      {loading && !rows.length && <div className="px-5 py-5 text-[13px] text-muted-foreground">{t("dataModel.loading")}</div>}
      {!loading && !rows.length && empty}
      {rows.map((r) => (
        <div key={rowKey(r)} role="row" onClick={onRow ? () => onRow(r) : undefined}
          className={cn("grid h-[52px] items-center border-b border-border/50 px-5 transition-colors duration-fast last:border-b-0 hover:bg-hover/60", onRow && "cursor-pointer")}
          style={{ gridTemplateColumns: cols }}>
          {cell(r).map((c, i) => <div key={i} role="cell" className="min-w-0 truncate pr-3">{c}</div>)}
        </div>
      ))}
    </div>
  );
}

function SearchBar({ value, onChange, placeholder, filterOn, onFilter, filterLabel }: {
  value: string; onChange: (v: string) => void; placeholder: string;
  filterOn?: boolean; onFilter?: () => void; filterLabel?: string;
}) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <label className="flex h-9 flex-1 items-center gap-2 rounded-lg border border-border/70 bg-card px-3 text-muted-foreground focus-within:border-foreground/30">
        <Search className="h-3.5 w-3.5 shrink-0" />
        <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
          className="h-full w-full bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground" />
      </label>
      {onFilter && (
        <button type="button" onClick={onFilter} aria-pressed={filterOn} title={filterLabel} aria-label={filterLabel}
          className={cn("inline-flex h-9 w-9 items-center justify-center rounded-lg border transition-colors",
            filterOn ? "border-foreground/30 bg-hover text-foreground" : "border-border/70 bg-card text-muted-foreground hover:text-foreground")}>
          <ListFilter className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/** A settings section (GET-1158): the kit's title and grey line, the action on the right. */
function Section({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-11 last:mb-0">
      <div className="mb-4 flex items-end gap-4">
        <div className="min-w-0 flex-1">
          <h2 className={sectionTitleCls}>{title}</h2>
          {description && <p className={sectionHintCls}>{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** The left-aligned settings column every page uses (SettingsPage's). */
const pageCls = "w-full px-4 py-8 sm:px-10 sm:py-11";
/** Where a CRM is connected: Settings › Integrations, the Shared tab, with HubSpot's connect open. */
const CONNECT_HUBSPOT = "/settings?section=company-sources&connect=hubspot";

const count = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString(appLocale()));
const live = (o: ObjectDef) => o.fields.filter((f) => !f.archived_at).length;

export function DataModel({ workspaceId }: { workspaceId: string }) {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const view: View = params.get("view") === "visualizer" ? "visualizer" : params.get("view") === "history" ? "history" : "schema";
  const open = params.get("object");
  const navigate = useNavigate();
  const go = (next: { view?: View; object?: string | null }) => {
    const p = new URLSearchParams(params);
    const v = next.view ?? view;
    if (v === "schema") p.delete("view"); else p.set("view", v);
    const o = next.object === undefined ? open : next.object;
    if (o) p.set("object", o); else p.delete("object");
    setParams(p);
  };

  const [adding, setAdding] = useState<"field" | "object" | "link" | null>(null);
  const [editing, setEditing] = useState<FieldDef | null>(null);
  // A CSV into a new object, or into the one that is open (GET-1186).
  const [importing, setImporting] = useState<"new" | ObjectDef | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [q, setQ] = useState("");
  const [fq, setFq] = useState("");
  const state = useFields({ archived: true, counts: true });
  const admin = useFieldAdmin();
  const isAdmin = !!state.data?.is_admin;
  // New objects are off (2026-11-11): admins add fields and relationships to the objects that exist.
  const canAddObject = isAdmin && state.data?.can_add_objects === true;
  const allObjects = state.data?.object_list ?? [];
  const objects = useMemo(() => allObjects.filter((o) => showArchived || !o.archived_at), [allObjects, showArchived]);
  const links = useMemo(() => (state.data?.links ?? []).filter((l) => !l.archived_at), [state.data]);
  const current = open ? allObjects.find((o) => o.key === open) : undefined;
  const plural = (key: string) => allObjects.find((o) => o.key === key)?.plural ?? key;
  // Synced tables (GET-1617): one per CRM object type the sync keeps, after the objects.
  const synced = useSyncedTables();
  const syncedList = useMemo(() => syncedRows(synced.data), [synced.data]);
  const openSynced = parseSyncedId(open) ? syncedList.find((s) => s.id === open) : undefined;

  const needle = q.trim().toLowerCase();
  const listed: TableRow[] = [
    ...objects
      .filter((o) => !needle || `${o.plural} ${o.label}`.toLowerCase().includes(needle))
      // Built-in first, then yours, each by name.
      .sort((a, b) => Number(b.standard) - Number(a.standard) || a.plural.localeCompare(b.plural))
      .map((o): TableRow => ({ kind: "object", o })),
    ...syncedList
      .filter((s) => !needle || s.label.toLowerCase().includes(needle))
      .map((s): TableRow => ({ kind: "synced", s })),
  ];
  const noSynced = synced.isSuccess && syncedList.length === 0 && !needle;

  return (
    <div className="flex min-h-full flex-col">
      <ViewTabs view={view} onChange={(v) => go({ view: v, object: v === "schema" ? open : null })} />

      {view === "history" ? (
        <div className={cn(pageCls, "max-w-[1080px]")}>
          <Section title={t("dataModel.views.history")}>
            <DataModelHistory isAdmin={isAdmin} />
          </Section>
        </div>
      ) : view === "visualizer" ? (
        <div className={cn(pageCls, "max-w-none")}>
          <Section title={t("dataModel.title")} description={t("dataModel.summary", { objects: objects.filter((o) => !o.archived_at).length, relationships: links.length })}
            action={canAddObject && <button type="button" className={headingButtonCls} onClick={() => setAdding("object")}><Plus /> {t("dataModel.addObject")}</button>}>
            <div className={cn(settingsCardCls, "overflow-hidden")}>
              {state.isSuccess ? (
                <SchemaDiagram objects={objects.filter((o) => !o.archived_at)} links={links}
                  layoutKey={`root.datamodel.layout.${workspaceId}`}
                  onOpen={(key) => go({ view: "schema", object: key })} />
              ) : <div className="h-[680px]" />}
            </div>
          </Section>
        </div>
      ) : openSynced ? (
        <SyncedDetail table={openSynced} onBack={() => go({ object: null })} />
      ) : current ? (
        <ObjectDetail key={current.key} object={current} objects={allObjects} links={links} isAdmin={isAdmin}
          fq={fq} setFq={setFq} showArchived={showArchived} setShowArchived={setShowArchived}
          plural={plural} onBack={() => go({ object: null })}
          onAddField={() => setAdding("field")} onAddLink={() => setAdding("link")} onEdit={setEditing} onImport={() => setImporting(current)} />
      ) : (
        <div className={cn(pageCls, "max-w-[1080px]")}>
          <Section title={t("dataModel.objects")} description={t("dataModel.objectsHint")} action={canAddObject && <button type="button" className={headingButtonCls} onClick={() => setAdding("object")}><Plus /> {t("dataModel.addObject")}</button>}>
            <SearchBar value={q} onChange={setQ} placeholder={t("dataModel.searchObject")}
              filterOn={showArchived} onFilter={() => setShowArchived(!showArchived)} filterLabel={showArchived ? t("dataModel.hideArchived") : t("dataModel.showArchived")} />
            <Grid cols="minmax(0,1fr) 140px 80px 90px 64px"
              head={[t("dataModel.col.name"), t("dataModel.col.source"), <span key="f" className="block text-right">{t("dataModel.col.fields")}</span>, <span key="r" className="block text-right">{t("dataModel.col.records")}</span>, ""]}
              rows={listed} rowKey={(r) => (r.kind === "object" ? r.o.key : r.s.id)} loading={state.isLoading}
              onRow={(r) => go({ object: r.kind === "object" ? r.o.key : r.s.id })}
              empty={<p className="px-5 py-5 text-[13px] text-muted-foreground">{t("dataModel.noObjectsMatch")}</p>}
              cell={(r) => {
                // A synced table is read-only: no archive, no fields to add.
                if (r.kind === "synced") {
                  const s = r.s;
                  return [
                    <span className="flex min-w-0 items-center gap-2 text-foreground">
                      <Database className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                      <span className="truncate">{s.label}</span>
                      <SyncText line={s.line} className="hidden truncate sm:inline" />
                    </span>,
                    <Origin standard={false} synced={s.providerName} />,
                    <span className="block text-right tabular-nums text-foreground/85">{count(s.fields)}</span>,
                    <span className="block text-right tabular-nums text-foreground/85">{count(s.rows)}</span>,
                    <span className="flex items-center justify-end gap-1"><ChevronRight className="h-3.5 w-3.5 text-muted-foreground" /></span>,
                  ];
                }
                const o = r.o;
                const Icon = iconOf(o);
                return [
                  <span className={cn("inline-flex items-center gap-2 text-foreground", o.archived_at && "text-muted-foreground line-through")}>
                    <Icon className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />{o.plural}
                  </span>,
                  <Origin standard={o.standard} />,
                  <span className="block text-right tabular-nums text-foreground/85">{live(o)}</span>,
                  <span className="block text-right tabular-nums text-foreground/85">{count(o.records)}</span>,
                  // Archive (or restore) one of the workspace's own objects from its row (GET-1187).
                  <span className="flex items-center justify-end gap-1">
                    {isAdmin && !o.standard && (
                      <button type="button" aria-label={o.archived_at ? t("dataModel.restoreNamed", { name: o.plural }) : t("dataModel.archiveNamed", { name: o.plural })} title={o.archived_at ? t("dataModel.restore") : t("dataModel.archive")}
                        onClick={async (e) => {
                          e.stopPropagation();
                          try { await admin.archiveObject(o.key, !!o.archived_at); toast.success(o.archived_at ? t("dataModel.objectRestored", { name: o.plural }) : t("dataModel.objectArchived", { name: o.plural })); }
                          catch (err) { toast.error(err instanceof Error ? err.message : t("dataModel.couldNotSave")); }
                        }}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground">
                        {o.archived_at ? <RotateCcw className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                      </button>
                    )}
                    <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                  </span>,
                ];
              }} />
            {/* No CRM synced yet (most workspaces): where to connect one. */}
            {noSynced && (
              <div className="mt-3 flex flex-col items-start gap-3 rounded-xl border border-dashed border-border/80 px-5 py-4 sm:flex-row sm:items-center">
                <SettingsIcon className="h-9 w-9 shrink-0 bg-muted/50"><Plug className="h-4 w-4 text-muted-foreground" /></SettingsIcon>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-foreground">{t("dataModel.synced.emptyTitle")}</p>
                  <p className="text-[12.5px] text-muted-foreground">{t("dataModel.synced.emptyHint")}</p>
                </div>
                <button type="button" className={headingButtonCls} onClick={() => navigate(CONNECT_HUBSPOT)}><Plug /> {t("dataModel.synced.connect")}</button>
              </div>
            )}
          </Section>

        </div>
      )}
      {state.error && <p className="px-4 text-[13px] text-muted-foreground sm:px-10">{t("dataModel.couldNotLoad")}</p>}

      {current && <AddFieldDialog object={current.key} objectLabel={lc(current.plural)} open={adding === "field"} onOpenChange={(o) => setAdding(o ? "field" : null)}
        onCreated={(f) => { if (f.filled_by === "ai") setEditing(f); }} />}
      {adding === "object" && <AddObjectDialog onClose={() => setAdding(null)} onCreated={(key) => go({ view: "schema", object: key })}
        onCsv={() => { setAdding(null); setImporting("new"); }} />}
      {importing && <ImportCsvDialog into={importing === "new" ? undefined : importing} onClose={() => setImporting(null)} />}
      {adding === "link" && current && <AddLinkDialog from={current} objects={allObjects.filter((o) => !o.archived_at)} onClose={() => setAdding(null)} />}
      {editing && current && (
        <EditFieldDialog object={current.key} field={editing} onClose={() => setEditing(null)}
          targetFields={editing.type === "rollup" ? allObjects.find((o) => o.key === editing.config?.to)?.fields ?? [] : []}
          onSave={(body) => admin.update(current.key, editing.key, body)}
          onArchive={(restore) => admin.archive(current.key, editing.key, restore)} />
      )}
    </div>
  );
}

/** One object: its header, its fields, its relationships. */
function ObjectDetail({ object: o, links, isAdmin, fq, setFq, showArchived, setShowArchived, plural, onBack, onAddField, onAddLink, onEdit, onImport }: {
  object: ObjectDef; objects: ObjectDef[]; links: LinkDef[]; isAdmin: boolean;
  fq: string; setFq: (v: string) => void; showArchived: boolean; setShowArchived: (v: boolean) => void;
  plural: (key: string) => string; onBack: () => void; onAddField: () => void; onAddLink: () => void; onEdit: (f: FieldDef) => void;
  onImport: () => void;
}) {
  const t = useT();
  const admin = useFieldAdmin();
  const navigate = useNavigate();
  const Icon = iconOf(o);
  const archivedCount = o.fields.filter((f) => f.archived_at).length;
  const fields = o.fields
    .filter((f) => showArchived || !f.archived_at)
    .filter((f) => !fq.trim() || f.label.toLowerCase().includes(fq.trim().toLowerCase()));
  const own = links.filter((l) => l.from_object === o.key || l.to_object === o.key);

  return (
    <div className={cn(pageCls, "max-w-[1080px]")}>
      <SettingsDetailHead parent={t("dataModel.objects")} onBack={onBack} title={o.plural} icon={<Icon strokeWidth={1.75} />}
        badge={<Origin standard={o.standard} />}
        meta={<span className="tabular-nums">{t("dataModel.objectMeta", { fields: live(o), records: count(o.records) })}</span>}
        actions={<>
          <button type="button" className={headingButtonCls} onClick={() => navigate(`/data/${o.key}`)}>
            <ArrowUpRight /> {t("dataModel.openRecords")}
          </button>
          {isAdmin && !o.standard && !o.archived_at && <button type="button" className={headingButtonCls} onClick={onImport}><FileUp /> {t("dataModel.importCsv")}</button>}
          {isAdmin && !o.standard && (
          <button type="button" className={headingButtonCls} onClick={async () => {
            try { await admin.archiveObject(o.key, !!o.archived_at); toast.success(o.archived_at ? t("dataModel.restored") : t("dataModel.archivedFieldsKept")); }
            catch (e) { toast.error(e instanceof Error ? e.message : t("dataModel.couldNotSave")); }
          }}>
            {o.archived_at ? <><RotateCcw /> {t("dataModel.restore")}</> : <><Archive /> {t("dataModel.archive")}</>}
          </button>
          )}
        </>} />

      <Section title={t("dataModel.fields")} description={t("dataModel.fieldsHint")} action={isAdmin && <button type="button" className={headingButtonCls} onClick={onAddField}><Plus /> {t("dataModel.addField")}</button>}>
        <SearchBar value={fq} onChange={setFq} placeholder={t("dataModel.searchField")}
          filterOn={showArchived} onFilter={archivedCount ? () => setShowArchived(!showArchived) : undefined}
          filterLabel={showArchived ? t("dataModel.hideArchived") : t("dataModel.showArchivedCount", { count: archivedCount })} />
        <Grid cols="minmax(0,1.4fr) 120px 130px 90px 100px 28px"
          head={[t("dataModel.col.name"), t("dataModel.col.source"), t("dataModel.col.dataType"), t("dataModel.col.filledBy"), t("dataModel.col.editPolicy"), ""]}
          rows={fields} rowKey={(f) => `${f.standard ? "s" : "c"}.${f.key}`}
          onRow={isAdmin ? (f) => { if (!f.standard) onEdit(f); } : undefined}
          empty={<p className="px-5 py-5 text-[13px] text-muted-foreground">{t("dataModel.noFieldsMatch")}</p>}
          cell={(f) => {
            const T = TYPE_ICON[f.type];
            const p = (f.edit_policy ?? "editable") as EditPolicy;
            return [
              <span title={f.description} className={cn("inline-flex items-center gap-2 text-foreground", f.archived_at && "text-muted-foreground line-through")}>
                <T className="h-3.5 w-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} />{f.label}
              </span>,
              <Origin standard={!!f.standard} />,
              <span className="text-foreground/85">{TYPE_LABEL[f.type]}</span>,
              <span className="text-foreground/85">{FILLED_BY_LABEL[(f.filled_by ?? "person") as FilledBy]}</span>,
              <span className={cn("text-[12.5px] font-medium", POLICY_TONE[p])}>{EDIT_POLICY_LABEL[p]}</span>,
              isAdmin && !f.standard ? <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" /> : null,
            ];
          }} />
      </Section>

      <Section title={t("dataModel.relationships")} description={t("dataModel.relationshipsHint")} action={isAdmin && <button type="button" className={headingButtonCls} onClick={onAddLink}><Plus /> {t("dataModel.addRelationship")}</button>}>
        <Grid cols="minmax(0,1fr) 120px 110px 36px"
          head={[t("dataModel.col.name"), t("dataModel.col.source"), t("dataModel.col.howMany"), ""]}
          rows={own} rowKey={(l) => l.key}
          empty={<p className="px-5 py-5 text-[13px] text-muted-foreground">{t("dataModel.noRelationships")}</p>}
          cell={(l) => {
            const out = l.from_object === o.key;
            const other = out ? l.to_object : l.from_object;
            return [
              <span className="inline-flex items-center gap-2">
                <span className="text-foreground">{out ? l.label : l.inverse_label}</span>
                <span className="text-muted-foreground">→</span>
                <span className="text-foreground/85">{plural(other)}</span>
              </span>,
              <Origin standard={l.standard} />,
              <span className="text-foreground/85">{out ? (l.cardinality === "many" ? t("dataModel.many") : t("dataModel.one")) : t("dataModel.many")}</span>,
              isAdmin && !l.standard ? (
                <button type="button" aria-label={t("dataModel.archiveNamed", { name: l.label })} title={t("dataModel.archive")}
                  onClick={async (e) => { e.stopPropagation(); try { await admin.archiveLink(l.key); toast.success(t("dataModel.archived")); } catch (err) { toast.error(err instanceof Error ? err.message : t("dataModel.couldNotArchive")); } }}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground">
                  <Archive className="h-3.5 w-3.5" />
                </button>
              ) : null,
            ];
          }} />
      </Section>
    </div>
  );
}

/** A synced table, read-only (GET-1617): its last sync, how many rows, and the property keys it carries. */
function SyncedDetail({ table: s, onBack }: { table: SyncedRow; onBack: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const [pq, setPq] = useState("");
  const keys = s.keys.filter((k) => !pq.trim() || k.toLowerCase().includes(pq.trim().toLowerCase()));
  return (
    <div className={cn(pageCls, "max-w-[1080px]")}>
      <SettingsDetailHead parent={t("dataModel.objects")} onBack={onBack} title={s.label} icon={<Database strokeWidth={1.75} />}
        badge={<Origin standard={false} synced={s.providerName} />}
        meta={<span className="tabular-nums">{t("dataModel.synced.meta", { fields: count(s.fields), records: count(s.rows) })}</span>}
        actions={<button type="button" className={headingButtonCls} onClick={() => navigate(`/data/${s.id}`)}><ArrowUpRight /> {t("dataModel.openRecords")}</button>} />

      <p className="-mt-4 mb-9 flex items-center gap-1.5 text-[13px] text-muted-foreground">
        <Lock className="h-3.5 w-3.5 shrink-0" />{t("dataModel.synced.readOnly", { provider: s.providerName })}
      </p>

      <div className={cn(settingsCardCls, "mb-11 grid grid-cols-2 divide-x divide-border/60")}>
        <div className="px-5 py-4">
          <p className="text-[12px] text-muted-foreground">{t("dataModel.synced.lastSync")}</p>
          <SyncText line={s.line} strong className="mt-1 block text-[14px] font-medium" />
        </div>
        <div className="px-5 py-4">
          <p className="text-[12px] text-muted-foreground">{t("dataModel.synced.rows")}</p>
          <p className="mt-1 text-[14px] font-medium tabular-nums text-foreground">{count(s.rows)}</p>
        </div>
      </div>

      <Section title={t("dataModel.synced.properties")} description={t("dataModel.synced.propertiesHint", { count: Math.min(200, s.rows) })}>
        {s.keys.length > 8 && <SearchBar value={pq} onChange={setPq} placeholder={t("dataModel.synced.searchProperty")} />}
        <Grid cols="minmax(0,1fr)" head={[t("dataModel.col.name")]} rows={keys} rowKey={(k) => k}
          empty={<p className="px-5 py-5 text-[13px] text-muted-foreground">{t("dataModel.synced.noProperties")}</p>}
          cell={(k) => [<span className="font-mono text-[12.5px] text-foreground/85">{k}</span>]} />
      </Section>
    </div>
  );
}

// ── Dialogs ──────────────────────────────────────────────────────────────────────────────────

const inputCls = "h-8 w-full rounded-lg border border-border bg-card px-2.5 text-[13px] text-foreground outline-none focus-visible:border-foreground/30";

export function AddObjectDialog({ onClose, onCreated, onCsv }: { onClose: () => void; onCreated: (key: string) => void; onCsv: () => void }) {
  const t = useT();
  const { createObject } = useFieldAdmin();
  const [label, setLabel] = useState("");
  const [plural, setPlural] = useState("");
  const [icon, setIcon] = useState("box");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const o = await createObject({ label, plural, icon, description });
      toast.success(t("dataModel.objectAdded", { name: o.label }));
      onCreated(o.key);
      onClose();
    } catch (err) { toast.error(err instanceof Error ? err.message : t("dataModel.couldNotAddObject")); } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-[440px]">
        <DialogHeader><DialogTitle>{t("dataModel.newObject")}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3 text-[12px] text-muted-foreground">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">{t("dataModel.name")}<input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("dataModel.objectNamePlaceholder")} maxLength={40} className={inputCls} /></label>
            <label className="flex flex-col gap-1">{t("dataModel.plural")}<input value={plural} onChange={(e) => setPlural(e.target.value)} placeholder={label ? t("dataModel.pluralPlaceholder", { name: label }) : t("dataModel.objectPluralPlaceholder")} maxLength={40} className={inputCls} /></label>
          </div>
          <div className="flex flex-col gap-1">{t("dataModel.icon")}
            <div className="flex flex-wrap gap-1">
              {CUSTOM_ICONS.map((k) => {
                const Icon = OBJECT_ICON[k];
                return (
                  <button key={k} type="button" onClick={() => setIcon(k)} aria-label={k} aria-pressed={icon === k}
                    className={cn("inline-flex h-8 w-8 items-center justify-center rounded-lg border", icon === k ? "border-foreground/40 bg-hover text-foreground" : "border-border hover:bg-hover")}>
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                );
              })}
            </div>
          </div>
          <label className="flex flex-col gap-1">{t("dataModel.description")}
            <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder={t("dataModel.objectDescriptionPlaceholder")} className={cn(inputCls, "h-auto py-2")} />
          </label>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button type="button" onClick={onCsv} className="mr-auto inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground hover:text-foreground"><FileUp className="h-3.5 w-3.5" />{t("dataModel.startFromCsv")}</button>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" size="sm" disabled={busy || !label.trim()}>{t("dataModel.addObject")}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddLinkDialog({ from, objects, onClose }: { from: ObjectDef; objects: ObjectDef[]; onClose: () => void }) {
  const t = useT();
  const { createLink } = useFieldAdmin();
  const others = objects;
  const [to, setTo] = useState(others.find((o) => o.key !== from.key)?.key ?? from.key);
  const target = objects.find((o) => o.key === to);
  const [labelText, setLabel] = useState("");
  const [inverse, setInverse] = useState("");
  const [many, setMany] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await createLink({ from_object: from.key, to_object: to, label: labelText || (many ? target?.plural : target?.label), inverse_label: inverse || from.plural, cardinality: many ? "many" : "one" });
      toast.success(t("dataModel.relationshipAdded"));
      onClose();
    } catch (err) { toast.error(err instanceof Error ? err.message : t("dataModel.couldNotAddRelationship")); } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-[440px]">
        <DialogHeader><DialogTitle>{t("dataModel.newRelationshipFrom", { name: lc(from.plural) })}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3 text-[12px] text-muted-foreground">
          <label className="flex flex-col gap-1">{t("dataModel.linksTo")}
            <select value={to} onChange={(e) => setTo(e.target.value)} className={inputCls}>
              {others.map((o) => <option key={o.key} value={o.key}>{o.plural}</option>)}
            </select>
          </label>
          <div className="flex flex-col gap-1">{t("dataModel.eachHas", { name: lc(from.label) })}
            <div className="grid grid-cols-2 gap-1">
              {[false, true].map((m) => (
                <button key={String(m)} type="button" onClick={() => setMany(m)} aria-pressed={many === m}
                  className={cn("h-8 rounded-lg border text-[12.5px]", many === m ? "border-foreground/40 bg-hover text-foreground" : "border-border hover:bg-hover")}>
                  {m ? t("dataModel.manyOf", { name: target ? lc(target.plural) : "" }) : t("dataModel.oneOf", { name: target ? lc(target.label) : "" })}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">{t("dataModel.nameOn", { name: lc(from.plural) })}
              <input value={labelText} onChange={(e) => setLabel(e.target.value)} placeholder={many ? target?.plural : target?.label} maxLength={40} className={inputCls} />
            </label>
            <label className="flex flex-col gap-1">{t("dataModel.nameOn", { name: target ? lc(target.plural) : t("dataModel.them") })}
              <input value={inverse} onChange={(e) => setInverse(e.target.value)} placeholder={from.plural} maxLength={40} className={inputCls} />
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" size="sm" disabled={busy}>{t("dataModel.addRelationship")}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditFieldDialog({ object, field, targetFields = [], onClose, onSave, onArchive }: {
  object: string; field: FieldDef; targetFields?: FieldDef[]; onClose: () => void;
  onSave: (body: Record<string, unknown>) => Promise<void>; onArchive: (restore: boolean) => Promise<void>;
}) {
  const t = useT();
  const [label, setLabel] = useState(field.label);
  const [description, setDescription] = useState(field.description ?? "");
  const [filledBy, setFilledBy] = useState<FilledBy>((field.filled_by ?? "person") as FilledBy);
  const [policy, setPolicy] = useState<EditPolicy>((field.edit_policy ?? "editable") as EditPolicy);
  const [options, setOptions] = useState((field.options ?? []).join("\n"));
  // Option colours and a currency (GET-1236).
  const [colors, setColors] = useState<Record<string, TagColor>>(() => cleanOptionColors(field.options ?? [], field.config?.option_colors));
  const [currency, setCurrency] = useState(field.config?.currency ?? "");
  const [busy, setBusy] = useState(false);
  const choice = field.type === "select" || field.type === "multi_select";
  // A rollup's "Only where" (GET-1234): count or sum only the linked records whose select is one of these.
  const whereFields = field.type === "rollup" ? whereCandidates(targetFields) : [];
  const [whereField, setWhereField] = useState(field.config?.where?.field ?? "");
  const [whereIn, setWhereIn] = useState<string[]>(field.config?.where?.in ?? []);
  const whereOptions = whereFields.find((f) => f.key === whereField)?.options ?? [];
  // Sent only when it changed, so saving a rename never re-checks an old condition.
  const whereChanged = JSON.stringify([whereField, whereIn]) !== JSON.stringify([field.config?.where?.field ?? "", field.config?.where?.in ?? []]);
  const where = field.type === "rollup" && whereChanged ? whereBody(whereField, whereIn) : {};
  const optionList = options.split("\n").map((o) => o.trim()).filter(Boolean);

  async function run(fn: () => Promise<void>, done: string) {
    setBusy(true);
    try { await fn(); toast.success(done); onClose(); } catch (e) {
      toast.error(e instanceof Error ? e.message : t("dataModel.couldNotSave"));
    } finally { setBusy(false); }
  }
  const body = () => ({
    label, description, filled_by: filledBy, edit_policy: policy,
    ...(choice ? { options: optionList, option_colors: Object.fromEntries(optionList.map((o) => [o, colors[o] ?? null])) } : {}),
    ...(field.type === "currency" ? { currency: currency.trim() ? currency.trim().toUpperCase() : null } : {}),
    ...(where ?? {}),
  });
  const save = () => run(() => onSave(body()), t("dataModel.saved"));
  // An AI field's description is its prompt (GET-1165): written, tested, then run over past calls.
  const ai = filledBy === "ai" && !isComputed(field);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className={ai ? "max-w-[560px]" : "max-w-[440px]"}>
        <DialogHeader><DialogTitle>{field.label}</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-3 text-[12px] text-muted-foreground">
          <label className="flex flex-col gap-1">{t("dataModel.name")}<input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} className={inputCls} /></label>
          <div className="flex items-center gap-1.5">{t("dataModel.type")} <span className="text-foreground">{TYPE_LABEL[field.type]}</span></div>
          {choice && (
            <label className="flex flex-col gap-1">{t("dataModel.optionsPerLine")}
              <textarea rows={4} value={options} onChange={(e) => setOptions(e.target.value)} className={cn(inputCls, "h-auto py-2")} />
            </label>
          )}
          {field.type === "rollup" && whereFields.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {t("dataModel.onlyWhere")}
              <SettingsSelect value={whereField || NO_WHERE} label={t("dataModel.onlyWhere")}
                onChange={(v) => { setWhereField(v === NO_WHERE ? "" : v); setWhereIn([]); }}
                options={[{ value: NO_WHERE, label: t("dataModel.onlyWhereAll") }, ...whereFields.map((f) => ({ value: f.key, label: f.label }))]} />
              {whereField && <SettingsChips value={whereIn} onChange={setWhereIn} options={whereOptions} label={t("dataModel.onlyWhere")} />}
              {whereField && !whereIn.length && <span className="text-[11.5px]">{t("dataModel.onlyWherePick")}</span>}
            </div>
          )}
          {choice && optionList.length > 0 && (
            <div className="flex flex-col gap-1">{t("records.tags.color")}
              <div className="flex flex-wrap gap-1">
                {[...new Set(optionList)].map((o) => (
                  <span key={o} className={cn("inline-flex h-6 items-center gap-0.5 rounded-md pl-0.5 pr-2 text-[12px] font-medium", TAG_CLS[optionColor({ config: { option_colors: colors } }, o)])}>
                    <ColorPicker option={o} value={colors[o]} onChange={(c) => setColors((m) => { const n = { ...m }; if (c) n[o] = c; else delete n[o]; return n; })} />
                    {o}
                  </span>
                ))}
              </div>
            </div>
          )}
          {field.type === "currency" && (
            <label className="flex flex-col gap-1">{t("records.tags.currency")}
              <CurrencyInput value={currency} onChange={setCurrency} className={inputCls} />
            </label>
          )}
          <label className="flex flex-col gap-1">{ai ? t("dataModel.prompt") : t("dataModel.description")}
            <textarea rows={ai ? 4 : 2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={ai ? 2000 : 500}
              placeholder={ai ? t("dataModel.promptPlaceholder") : undefined}
              className={cn(inputCls, "h-auto py-2")} />
          </label>
          {ai && <FieldPrompt object={object} field={field} prompt={description} onSaveFirst={() => onSave(body())} />}
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">{t("dataModel.col.filledBy")}
              <select value={filledBy} onChange={(e) => setFilledBy(e.target.value as FilledBy)} className={inputCls}>
                {(Object.keys(FILLED_BY_LABEL) as FilledBy[]).map((k) => <option key={k} value={k}>{FILLED_BY_LABEL[k]}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1">{t("dataModel.col.editPolicy")}
              <select value={policy} onChange={(e) => setPolicy(e.target.value as EditPolicy)} className={inputCls}>
                {(Object.keys(EDIT_POLICY_LABEL) as EditPolicy[]).map((k) => <option key={k} value={k}>{EDIT_POLICY_LABEL[k]}</option>)}
              </select>
            </label>
          </div>
          <div className="flex items-center gap-2 pt-1">
            {field.archived_at ? (
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => run(() => onArchive(true), t("dataModel.restored"))}>
                <RotateCcw className="h-3.5 w-3.5" /> {t("dataModel.restore")}
              </Button>
            ) : (
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => run(() => onArchive(false), t("dataModel.archivedValuesKept"))}>
                <Archive className="h-3.5 w-3.5" /> {t("dataModel.archive")}
              </Button>
            )}
            <span className="flex-1" />
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="button" size="sm" disabled={busy || !label.trim() || where === null} onClick={save}>{t("common.save")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
