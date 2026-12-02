// /knowledge with nothing open (GET-1082): the workspace's knowledge as a file explorer, full width,
// the same folders as the sidebar's tree. Name, type and date in columns; folders fold with the tree
// (one pref). A file Root keeps has its on/off switch at the end of its row. Permissions shows the
// faces of who can open a file and opens the picker; Created by shows the creator's photo (GET-1182).
// Drag a divider in the header to resize the column on its right; double-click puts it back (GET-1185).
import { Fragment, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, FileText, Folder, Loader2 } from 'lucide-react';
import { SWITCH } from '@/components/knowledge/LivingFilesGroup';
import { Switch } from '@/components/ui/switch';
import { usePref } from '@/hooks/usePref';
import { when } from '@/lib/format';
import { FOLDED_PREF, isFolded, knowledgeKey, knowledgeRequest, type KnowledgeRow } from '@/lib/knowledge';
import { cn } from '@/lib/utils';
import { PermissionsButton, PersonPhoto } from '@/components/knowledge/DocPermissions';
import { PageUpdates } from '@/components/knowledge/PageUpdates';
import { DEFAULT_WIKI_WIDTHS, WIKI_WIDTHS_PREF, dragColumn, isWikiWidths, wikiTemplate, wikiWidths, type WikiColumn, type WikiWidths } from '@/lib/wikiColumns';
import { appLocale } from "@/i18n/languages";

export type ExplorerFolder = { name: string; rows: KnowledgeRow[]; action?: ReactNode };

const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_44px] items-center gap-3 sm:grid-cols-[var(--wiki-cols)]';

const HEADERS: [WikiColumn, string][] = [['updates', 'Updates'], ['permissions', 'Permissions'], ['creator', 'Created by'], ['created', 'Created'], ['updated', 'Updated']];

export function KnowledgeExplorer({ ws, token, folders, manage, note, empty, onPermissions }: {
  ws: string; token: string; folders: ExplorerFolder[]; manage: boolean; note?: { text: string; error?: boolean } | null; empty?: string;
  /** Open the Permissions picker for a row the viewer may change. */
  onPermissions?: (key: string) => void;
}) {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [folded, setFolded] = usePref<string[]>(FOLDED_PREF, [], isFolded);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = usePref<Partial<WikiWidths>>(WIKI_WIDTHS_PREF, {}, isWikiWidths);
  // While a divider is dragged the widths live here; they are saved once, on release.
  const [live, setLive] = useState<WikiWidths | null>(null);
  const liveRef = useRef<WikiWidths | null>(null);
  const drag = useRef<{ col: WikiColumn; x: number; start: number; base: WikiWidths } | null>(null);
  const widths = live ?? wikiWidths(saved);
  const show = (w: WikiWidths | null) => { liveRef.current = w; setLive(w); };

  // A render helper, not a component: a component declared here would remount on every drag
  // frame and lose the pointer capture.
  function divider(col: WikiColumn, label: string) {
    const onDown = (e: PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { col, x: e.clientX, start: widths[col], base: widths };
    };
    const onMove = (e: PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (d) show(dragColumn(d.base, d.col, d.start, e.clientX - d.x));
    };
    const onUp = () => {
      if (!drag.current) return;
      drag.current = null;
      if (liveRef.current) setSaved(liveRef.current);
      show(null);
    };
    const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
      const dx = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
      if (!dx) return;
      e.preventDefault();
      setSaved(dragColumn(widths, col, widths[col], dx));
    };
    return <div role="separator" aria-orientation="vertical" aria-label={`Resize ${label}`} aria-valuenow={widths[col]} tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onKeyDown={onKey}
      onDoubleClick={() => setSaved({ ...widths, [col]: DEFAULT_WIKI_WIDTHS[col] })}
      className="group/div absolute -left-[10px] top-1/2 flex h-5 w-2 -translate-y-1/2 cursor-col-resize touch-none justify-center outline-none">
      <span className={cn('h-full w-px bg-border transition-colors duration-fast group-hover/div:bg-foreground/40 group-focus-visible/div:bg-ring', drag.current?.col === col && 'bg-foreground/50')} />
    </div>;
  }

  async function toggle(row: KnowledgeRow) {
    setBusy(row.key); setError(null);
    try {
      await knowledgeRequest(ws, token, `/living-files/${row.key}`, { method: 'POST', body: JSON.stringify({ enabled: !!row.off }) });
      await Promise.all([cache.invalidateQueries({ queryKey: ['living-files', ws] }), cache.invalidateQueries({ queryKey: knowledgeKey(ws) })]);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  }

  return <div className="h-full overflow-y-auto bg-background">
    {error && <p role="alert" className="px-6 pt-2 text-[12px] text-risk">{error}</p>}
    {note && <p role={note.error ? 'alert' : 'status'} className={cn('px-6 pt-2 text-[12px]', note.error ? 'text-risk' : 'text-muted-foreground')}>{note.text}</p>}
    <div className="px-6 pb-10 pt-2" style={{ '--wiki-cols': wikiTemplate(widths) } as CSSProperties}>
      <div className={cn(COLUMNS, 'select-none border-b border-border/70 py-2 text-[11.5px] font-medium text-muted-foreground/70')}>
        <span>Name</span>
        {HEADERS.map(([col, label]) => <span key={col} className="relative hidden min-w-0 sm:block">
          <span className="block truncate">{label}</span>{divider(col, label)}
        </span>)}
        <span />
      </div>
      {!folders.length && empty && <div className="flex flex-col items-center gap-3 py-16 text-center">
        <p className="text-[13px] text-muted-foreground">{empty}</p>
      </div>}
      {folders.map(f => {
        const open = !folded.includes(f.name);
        return <Fragment key={f.name}>
          <div className={cn(COLUMNS, 'border-b border-border/50 transition-colors duration-fast hover:bg-hover')}>
            <button type="button" aria-expanded={open} onClick={() => setFolded(open ? [...folded, f.name] : folded.filter(n => n !== f.name))}
              className="col-span-1 flex min-h-10 min-w-0 items-center gap-2 text-left sm:col-span-6">
              <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground/50 transition-transform duration-fast', open && 'rotate-90')} />
              <Folder className="h-4 w-4 shrink-0 text-muted-foreground/70" strokeWidth={1.75} />
              <span className="truncate text-[13.5px] font-medium text-foreground">{f.name}</span>
              <span className="text-[12px] tabular-nums text-muted-foreground/60">{f.rows.length}</span>
            </button>
            <span className="flex justify-end">{f.action}</span>
          </div>
          {open && f.rows.map(row => <div key={row.key} className={cn(COLUMNS, 'border-b border-border/50 transition-colors duration-fast hover:bg-hover')}>
            <button type="button" onClick={() => navigate(row.href)} className="flex min-h-10 min-w-0 items-center gap-2 pl-[22px] text-left">
              <FileText className="h-4 w-4 shrink-0 text-muted-foreground/50" strokeWidth={1.75} />
              <span className={cn('truncate text-[13.5px]', row.off ? 'text-muted-foreground/60' : 'text-foreground')}>{row.title}</span>
              {row.error && <span aria-label="Update failed" title={row.error} className="h-1.5 w-1.5 shrink-0 rounded-full bg-risk" />}
            </button>
            <span className="hidden min-w-0 sm:flex">
              {row.writers ? <PageUpdates writers={row.writers} /> : row.living ? <span className="text-[12.5px] text-muted-foreground">{row.off ? 'Off' : 'Live'}</span> : null}
            </span>
            <span className="hidden min-w-0 sm:flex">
              {row.readers ? <PermissionsButton people={row.readers} label={row.type} onClick={row.canEdit && onPermissions ? () => onPermissions(row.key) : undefined} />
                : <span className="truncate text-[12.5px] text-muted-foreground">{row.type}</span>}
            </span>
            <span className="hidden min-w-0 items-center gap-2 text-[12.5px] text-muted-foreground sm:flex">
              {row.creator && <PersonPhoto person={row.creator} size={20} />}
              <span className="truncate">{row.createdBy ?? ''}</span>
            </span>
            <span className="hidden truncate text-[12.5px] tabular-nums text-muted-foreground sm:block">{row.created ? new Date(row.created).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric', year: 'numeric' }) : ''}</span>
            <span className="hidden truncate text-[12.5px] tabular-nums text-muted-foreground sm:block">{row.updated ? when(row.updated) : ''}</span>
            <span className="flex justify-end">
              {row.living && manage && (busy === row.key
                ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                : <Switch checked={!row.off} onCheckedChange={() => void toggle(row)} aria-label={`${row.title}: ${row.off ? 'off' : 'on'}`} className={SWITCH} />)}
            </span>
          </div>)}
        </Fragment>;
      })}
    </div>
  </div>;
}
