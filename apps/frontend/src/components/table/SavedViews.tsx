// Saved views and sorts on a records page (GET-1167), like Twenty: the page's title is the view
// picker ("All Rockets", or a saved view), with Save as new view at the bottom; once a view is
// changed, Save changes and Reset sit beside it. Sort orders by several fields, first one first.
import { toolbarButtonCls } from "@/components/ui/button";
import { useState } from "react";
import {
  ArrowDownNarrowWide, ArrowUpDown, ArrowUpNarrowWide, Archive, Check, ChevronDown, Globe, Lock, Pencil, Plus, Search, X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SavedView } from "@/hooks/useSavedViews";
import type { RecordSort } from "@/lib/fieldsModel";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { t, useT } from "@/i18n";

const item = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover";
const quiet = "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-medium transition-colors hover:bg-hover";
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : t("records.views.couldNotSave"));

export function ViewPicker({ icon: Icon, allLabel, count, views, active, dirty, canShare, onPick, onCreate, onSave, onReset, onRename, onArchive }: {
  icon: LucideIcon; allLabel: string; count: number;
  views: SavedView[]; active: SavedView | null; dirty: boolean; canShare: boolean;
  onPick: (v: SavedView | null) => void;
  onCreate: (name: string, visibility: "workspace" | "private") => Promise<unknown>;
  onSave: () => Promise<unknown>; onReset: () => void;
  onRename: (v: SavedView, name: string) => Promise<unknown>; onArchive: (v: SavedView) => Promise<unknown>;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(canShare);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const shown = views.filter((v) => !q.trim() || v.name.toLowerCase().includes(q.trim().toLowerCase()));
  const close = (o: boolean) => { setOpen(o); if (!o) { setNaming(false); setRenaming(null); setQ(""); } };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try { await onCreate(name.trim(), shared && canShare ? "workspace" : "private"); setName(""); close(false); toast.success(tr("records.views.viewSaved")); }
    catch (err) { fail(err); } finally { setBusy(false); }
  };

  return (
    <span className="inline-flex items-center gap-1">
      <Popover open={open} onOpenChange={close}>
        <PopoverTrigger asChild>
          <button type="button" className={cn(toolbarButtonCls, "gap-2 pl-1.5 text-[13px] text-foreground")}>
            <Icon className="h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
            <span className="max-w-[220px] truncate">{active?.name ?? allLabel}</span>
            <span className="font-normal tabular-nums text-muted-foreground">{count.toLocaleString(appLocale())}</span>
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-1.5">
          {views.length > 5 && (
            <label className="mb-1 flex h-8 items-center gap-2 border-b border-hairline px-2 pb-1.5">
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("records.views.searchViews")}
                className="h-full w-full bg-transparent text-[13px] outline-none placeholder:text-muted-foreground/60" />
            </label>
          )}
          <div className="max-h-80 overflow-y-auto">
            <button type="button" className={item} onClick={() => { onPick(null); close(false); }}>
              <Icon className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.75} />
              <span className="flex-1 truncate">{allLabel}</span>
              {!active && <Check className="h-3.5 w-3.5 text-foreground" />}
            </button>
            {shown.map((v) => renaming === v.id ? (
              <form key={v.id} className="flex h-8 items-center gap-1 px-1" onSubmit={async (e) => {
                e.preventDefault();
                if (!draft.trim()) return;
                try { await onRename(v, draft.trim()); setRenaming(null); } catch (err) { fail(err); }
              }}>
                <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={80}
                  className="h-7 flex-1 rounded-md border border-border bg-card px-2 text-[13px] outline-none focus-visible:border-foreground/30" />
                <button type="submit" aria-label={tr("records.views.saveName")} className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-hover"><Check className="h-3.5 w-3.5" /></button>
              </form>
            ) : (
              <div key={v.id} className={cn(item, "group cursor-pointer")} onClick={() => { onPick(v); close(false); }}>
                {v.visibility === "private" ? <Lock className="h-3.5 w-3.5 text-muted-foreground" /> : <Globe className="h-3.5 w-3.5 text-muted-foreground" />}
                <span className="flex-1 truncate">{v.name}</span>
                <span className="hidden items-center gap-0.5 group-hover:inline-flex">
                  <button type="button" aria-label={tr("records.views.renameNamed", { name: v.name })} title={tr("records.views.rename")} onClick={(e) => { e.stopPropagation(); setRenaming(v.id); setDraft(v.name); }}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-card hover:text-foreground"><Pencil className="h-3 w-3" /></button>
                  <button type="button" aria-label={tr("records.views.archiveNamed", { name: v.name })} title={tr("records.views.archive")} onClick={async (e) => {
                    e.stopPropagation();
                    try { await onArchive(v); toast.success(tr("records.views.viewArchived")); } catch (err) { fail(err); }
                  }} className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-card hover:text-foreground"><Archive className="h-3 w-3" /></button>
                </span>
                {active?.id === v.id && <Check className="h-3.5 w-3.5 text-foreground group-hover:hidden" />}
              </div>
            ))}
          </div>
          <div className="mt-1 border-t border-hairline pt-1">
            {naming ? (
              <form onSubmit={create} className="flex flex-col gap-1.5 p-1">
                <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("records.views.viewName")} maxLength={80}
                  className="h-8 rounded-md border border-border bg-card px-2 text-[13px] outline-none focus-visible:border-foreground/30" />
                <div className="flex items-center gap-1">
                  {canShare && (
                    <div className="inline-flex rounded-md border border-border p-0.5 text-[12px]">
                      <button type="button" onClick={() => setShared(true)} className={cn("inline-flex h-6 items-center gap-1 rounded px-1.5", shared ? "bg-hover text-foreground" : "text-muted-foreground")}><Globe className="h-3 w-3" />{tr("records.views.workspace")}</button>
                      <button type="button" onClick={() => setShared(false)} className={cn("inline-flex h-6 items-center gap-1 rounded px-1.5", !shared ? "bg-hover text-foreground" : "text-muted-foreground")}><Lock className="h-3 w-3" />{tr("records.views.private")}</button>
                    </div>
                  )}
                  <span className="flex-1" />
                  <button type="submit" disabled={busy || !name.trim()} className="h-7 rounded-md bg-foreground px-2.5 text-[12px] font-medium text-background disabled:opacity-50">{tr("records.views.save")}</button>
                </div>
              </form>
            ) : (
              <button type="button" className={cn(item, "text-muted-foreground hover:text-foreground")} onClick={() => setNaming(true)}>
                <Plus className="h-3.5 w-3.5" /> {tr("records.views.saveAsNew")}
              </button>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {dirty && (
        <>
          {active && (
            <button type="button" className={cn(quiet, "text-foreground")} onClick={async () => {
              try { await onSave(); toast.success(tr("records.views.viewUpdated")); } catch (err) { fail(err); }
            }}>{tr("records.views.saveChanges")}</button>
          )}
          <button type="button" className={cn(quiet, "text-muted-foreground hover:text-foreground")} onClick={onReset}>{tr("records.views.reset")}</button>
        </>
      )}
    </span>
  );
}

/** Sort: several fields, the first decides and the next breaks ties. */
export function SortButton({ fields, sorts, onChange }: {
  fields: { key: string; label: string }[]; sorts: RecordSort[]; onChange: (s: RecordSort[]) => void;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const labelOf = (k: string) => fields.find((f) => f.key === k)?.label ?? k;
  const free = fields.filter((f) => !sorts.some((s) => s.key === f.key));
  const set = (i: number, patch: Partial<RecordSort>) => onChange(sorts.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setAdding(false); }}>
      <PopoverTrigger asChild>
        <button type="button" className={cn(quiet, "hover:text-foreground", sorts.length ? "text-foreground" : "text-muted-foreground")}>
          <ArrowUpDown className="h-3.5 w-3.5" /> {tr("records.views.sort")}
          {sorts.length > 0 && <span className="tabular-nums text-muted-foreground">{sorts.length}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-1.5">
        {sorts.length > 0 && !adding && (
          <div className="flex flex-col gap-0.5 pb-1">
            {sorts.map((s, i) => {
              const Dir = s.dir === "asc" ? ArrowUpNarrowWide : ArrowDownNarrowWide;
              return (
                <div key={s.key} className="flex h-8 items-center gap-1.5 px-1 text-[13px]">
                  <span className="w-10 shrink-0 text-[11.5px] text-muted-foreground">{i === 0 ? tr("records.views.sortBy") : tr("records.views.then")}</span>
                  <span className="flex-1 truncate text-foreground">{labelOf(s.key)}</span>
                  <button type="button" onClick={() => set(i, { dir: s.dir === "asc" ? "desc" : "asc" })}
                    className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground">
                    <Dir className="h-3.5 w-3.5" />{s.dir === "asc" ? tr("records.views.ascending") : tr("records.views.descending")}
                  </button>
                  <button type="button" aria-label={tr("records.views.removeSortBy", { label: labelOf(s.key) })} onClick={() => onChange(sorts.filter((_, j) => j !== i))}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
                </div>
              );
            })}
          </div>
        )}
        {adding || !sorts.length ? (
          <div className="max-h-72 overflow-y-auto">
            {free.map((f) => (
              <button key={f.key} type="button" className={item} onClick={() => { onChange([...sorts, { key: f.key, dir: "asc" }]); setAdding(false); }}>
                {f.label}
              </button>
            ))}
            {!free.length && <p className="px-2 py-1.5 text-[12.5px] text-muted-foreground">{tr("records.views.everyFieldSorted")}</p>}
          </div>
        ) : free.length > 0 && (
          <button type="button" className={cn(item, "border-t border-hairline text-muted-foreground hover:text-foreground")} onClick={() => setAdding(true)}>
            <Plus className="h-3.5 w-3.5" /> {tr("records.views.addSort")}
          </button>
        )}
      </PopoverContent>
    </Popover>
  );
}
