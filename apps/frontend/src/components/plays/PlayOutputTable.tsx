// The rows a Play's run saved, on the Play page (GET-1538): only the table. A checkbox on every row
// and a select-all in the header; with rows picked, "Export N as CSV" under it. Columns drag wider at
// their right edge and the name stays put on the left while the table scrolls sideways. People read
// as First name / Last name, then Email, then the rest, with LinkedIn and the domain last; links open
// in a new tab. The thumbs (GET-1524) stay on every row. What a column is and what a cell reads lives
// in lib/playTable; this only draws it.
import { useMemo, useRef, useState } from "react";
import { Download, ThumbsDown, ThumbsUp } from "lucide-react";
import { useRecordPages } from "@/hooks/useRecords";
import { usePref } from "@/hooks/usePref";
import { useLeadFeedback, type LeadVerdict, type Thumb } from "@/hooks/useLeadFeedback";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { PickBox } from "@/components/ui/data-table";
import { isColumnWidths, resizeColumn, type ColumnWidths } from "@/lib/columnWidths";
import { cellLink, cellText, csvFileName, playColumns, toCsv, type PlayColumn, type PlayField } from "@/lib/playTable";
import { cn } from "@/lib/utils";

/** A thumb up and a thumb down on one lead (GET-1524). A thumb down asks why, in one optional line:
 *  "too big", "healthcare". That sentence is what the Brain learns most from, so it is asked for,
 *  never required. Clicking a thumb that is already on takes it back. */
function ThumbCell({ current, onSet }: { current: LeadVerdict | undefined; onSet: (v: Thumb | null, note?: string | null) => void }) {
  const [asking, setAsking] = useState(false);
  const [why, setWhy] = useState("");
  const up = current?.verdict === "up", down = current?.verdict === "down";
  const close = () => { const note = why.trim(); if (note) onSet("down", note); setAsking(false); };
  const btn = "flex size-6 items-center justify-center rounded-md transition-colors";
  return (
    <span className="inline-flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label="A good lead" aria-pressed={up} title={up ? "Take back" : "A good lead"}
        onClick={() => onSet(up ? null : "up")}
        className={cn(btn, up ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "text-muted-foreground/55 hover:bg-hover hover:text-foreground")}>
        <ThumbsUp className="size-3.5" strokeWidth={up ? 2.25 : 1.75} />
      </button>
      <Popover open={asking} onOpenChange={(o) => { if (!o) close(); }}>
        <PopoverAnchor asChild>
          <button type="button" aria-label="Not a fit" aria-pressed={down} title={down ? (current?.note ? `Not a fit: ${current.note}. Click to take back` : "Take back") : "Not a fit"}
            onClick={() => { if (down) { onSet(null); return; } setWhy(""); onSet("down", null); setAsking(true); }}
            className={cn(btn, down ? "bg-rose-500/15 text-rose-600 dark:text-rose-400" : "text-muted-foreground/55 hover:bg-hover hover:text-foreground")}>
            <ThumbsDown className="size-3.5" strokeWidth={down ? 2.25 : 1.75} />
          </button>
        </PopoverAnchor>
        <PopoverContent align="end" className="w-64 p-2.5" onOpenAutoFocus={(e) => e.preventDefault()}>
          <form onSubmit={(e) => { e.preventDefault(); close(); }}>
            <label htmlFor="thumb-why" className="mb-1.5 block text-[11.5px] leading-snug text-muted-foreground">Why not? Optional, and what your Brain learns the most from.</label>
            <Input id="thumb-why" autoFocus value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Too big, wrong industry, an agency…" className="h-8 text-[12.5px]" />
          </form>
        </PopoverContent>
      </Popover>
    </span>
  );
}

/** Where a column's values come from, for its header's logo: the CRM's own fields, else what the AI wrote. */
const CRM_COLUMN = /amount|won_lost|crm|closed|stage|owner|close_date|deal/;
const PICK_W = 36;
const THUMBS_W = 76;
const NO_WIDTHS: ColumnWidths = {};

/** A column's width before anyone drags it. */
function defaultWidth(c: PlayColumn): number {
  if (c.kind === "first" || c.kind === "last") return 120;
  if (c.kind === "name") return 200;
  if (/e_?mail|linkedin/.test(c.key)) return 200;
  if (/domain|website/.test(c.key)) return 150;
  return 160;
}

// Sticky cells sit over the rows scrolling under them, so their background is solid: the card,
// with the header's or the selection's tint laid over it as an image.
const HEAD_TINT = "bg-card bg-[linear-gradient(hsl(var(--muted)/0.4),hsl(var(--muted)/0.4))]";
const PICKED_TINT = "bg-[linear-gradient(hsl(var(--accent)/0.7),hsl(var(--accent)/0.7))]";

export function PlayOutputTable({ objectKey, label, fields, recordIds, crmLogo, aiLogo, playId = null, runId = null }: {
  objectKey: string; label: string | null; fields: PlayField[]; recordIds: string[]; crmLogo: string | null; aiLogo: string | null;
  playId?: string | null; runId?: string | null;
}) {
  const pages = useRecordPages(objectKey, {});
  const all = pages.data?.pages[0]?.records ?? [];
  // The rows this run saved; a run that logged no ids shows the table's latest rows.
  const mine = recordIds.length ? all.filter(r => recordIds.includes(String(r.id))) : [];
  const rows = (mine.length ? mine : all).slice(0, 25);
  const columns = useMemo(() => playColumns(fields), [fields]);
  const fb = useLeadFeedback(playId, rows.map((r) => String(r.id)));
  const judge = (r: (typeof rows)[number], verdict: Thumb | null, note?: string | null) =>
    fb.set({ id: String(r.id), verdict, note: note ?? null, runId, row: { name: r.name, ...(r.values ?? {}) } });

  // Selection: only rows on screen count, so a row that left the table is never exported.
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const ids = rows.map(r => String(r.id));
  const chosen = ids.filter(id => picked.has(id));
  const allPicked = ids.length > 0 && chosen.length === ids.length;
  const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(ids));
  const exportCsv = () => {
    const csv = toCsv(columns, rows.filter(r => picked.has(String(r.id))));
    // A BOM so a spreadsheet reads names with accents as UTF-8.
    const url = URL.createObjectURL(new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = csvFileName(label); a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  // Widths: dragged at a header's right edge, remembered per table in this browser.
  const [saved, setSaved] = usePref<ColumnWidths>(`play.${objectKey}.widths`, NO_WIDTHS, isColumnWidths);
  const [live, setLive] = useState<ColumnWidths | null>(null);
  const drag = useRef<{ key: string; x: number; base: ColumnWidths; last: ColumnWidths } | null>(null);
  const widths = live ?? saved;
  const widthOf = (c: PlayColumn) => widths[c.key] ?? defaultWidth(c);
  const startResize = (c: PlayColumn) => (e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault(); e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const base = { ...widths, [c.key]: widthOf(c) };
    drag.current = { key: c.key, x: e.clientX, base, last: base };
  };
  const moveResize = (e: React.PointerEvent<HTMLSpanElement>) => {
    const d = drag.current;
    if (!d) return;
    d.last = resizeColumn(d.base, d.key, e.clientX - d.x);
    setLive(d.last);
  };
  const endResize = () => {
    const d = drag.current;
    drag.current = null;
    if (d) setSaved(d.last);
    setLive(null);
  };

  // The name column(s) stay on the left: the checkbox, then First and Last name (or Name).
  const sticky = columns.filter(c => c.kind !== "field");
  const leftOf = (c: PlayColumn) => PICK_W + sticky.slice(0, sticky.indexOf(c)).reduce((n, s) => n + widthOf(s), 0);
  const lastSticky = sticky[sticky.length - 1];
  const tableWidth = PICK_W + columns.reduce((n, c) => n + widthOf(c), 0) + (playId ? THUMBS_W : 0);

  const logoOf = (c: PlayColumn) => (c.kind !== "field" || CRM_COLUMN.test(c.key) ? crmLogo : aiLogo);
  const edge = "shadow-[inset_-1px_0_0_hsl(var(--border))]";

  if (pages.isLoading) return <p className="text-[12px] text-muted-foreground">Loading…</p>;
  if (!rows.length) return <p className="text-[12px] text-muted-foreground">No rows yet.</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto rounded-[10px] border border-border bg-card">
        <table style={{ width: tableWidth, minWidth: "100%" }} className="table-fixed border-separate border-spacing-0 text-left text-[12.5px]">
          <colgroup>
            <col style={{ width: PICK_W }} />
            {columns.map(c => <col key={c.key} style={{ width: widthOf(c) }} />)}
            {/* The room left over when the table is narrower than the panel, so no column stretches. */}
            <col />
            {playId && <col style={{ width: THUMBS_W }} />}
          </colgroup>
          <thead>
            <tr className="text-muted-foreground">
              <th className={cn("sticky left-0 z-[2] border-b border-border py-2 pl-3", HEAD_TINT)}>
                <PickBox checked={allPicked} mixed={chosen.length > 0 && !allPicked} onChange={toggleAll} label="Select all rows" />
              </th>
              {columns.map(c => {
                const logo = logoOf(c);
                const isSticky = c.kind !== "field";
                return (
                  <th key={c.key} style={isSticky ? { left: leftOf(c) } : undefined}
                    className={cn("relative truncate whitespace-nowrap border-b border-border px-3 py-2 font-normal",
                      isSticky ? cn("sticky z-[2]", HEAD_TINT) : "bg-muted/40", c === lastSticky && edge)}>
                    <span className="inline-flex max-w-full items-center gap-1.5">
                      {/* Root's mark is dark: lightened on a dark page so it stays readable. */}
                      {logo && <img src={logo} alt="" className={cn("size-3.5 flex-shrink-0 object-contain", logo === aiLogo && "dark:invert")} />}
                      <span className="truncate">{c.label}</span>
                    </span>
                    <span role="separator" aria-orientation="vertical" aria-label={`Resize ${c.label}`}
                      onPointerDown={startResize(c)} onPointerMove={moveResize} onPointerUp={endResize} onPointerCancel={endResize}
                      className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize touch-none hover:bg-foreground/15" />
                  </th>
                );
              })}
              <th className="border-b border-border bg-muted/40" aria-hidden />
              {playId && <th className="whitespace-nowrap border-b border-border bg-muted/40 px-3 py-2 text-right font-normal">Fit?</th>}
            </tr>
          </thead>
          <tbody>{rows.map((r, i) => {
            const id = String(r.id);
            const on = picked.has(id);
            const line = i > 0 ? "border-t border-border/60" : "";
            return (
              <tr key={id} aria-selected={on} className={cn(on && "bg-accent/70")}>
                <td className={cn("sticky left-0 z-[1] bg-card py-2 pl-3", line, on && PICKED_TINT)}>
                  <PickBox checked={on} onChange={() => toggle(id)} label={`Select ${r.name || "row"}`} />
                </td>
                {columns.map(c => {
                  const value = cellText(r, c);
                  const link = value ? cellLink(c, value) : null;
                  const isSticky = c.kind !== "field";
                  return (
                    <td key={c.key} title={value || undefined} style={isSticky ? { left: leftOf(c) } : undefined}
                      className={cn("truncate whitespace-nowrap px-3 py-2", line,
                        isSticky ? cn("sticky z-[1] bg-card text-foreground", on && PICKED_TINT) : "text-ink-2", c === lastSticky && edge)}>
                      {link
                        ? <a href={link.href} target="_blank" rel="noreferrer" title={link.href} className="hover:text-foreground hover:underline">{link.text}</a>
                        : value}
                    </td>
                  );
                })}
                <td className={line} aria-hidden />
                {playId && <td className={cn("px-3 py-1.5 text-right", line)}><ThumbCell current={fb.data.verdicts[id]} onSet={(v, note) => judge(r, v, note)} /></td>}
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      {/* Below the table, so picking a row never moves the rows under the pointer; it floats at the
          bottom of the panel while a long table runs past it. */}
      {chosen.length > 0 && (
        <div className="sticky bottom-3 z-[3] flex w-fit items-center gap-3 self-start rounded-lg border border-border bg-popover px-3 py-1.5 text-[12.5px] shadow-md">
          <span className="tabular-nums text-muted-foreground">{chosen.length} selected</span>
          <button type="button" onClick={exportCsv}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-foreground transition-colors hover:bg-hover">
            <Download className="size-3.5" strokeWidth={1.75} />Export {chosen.length} as CSV
          </button>
          <button type="button" onClick={() => setPicked(new Set())} className="text-muted-foreground hover:text-foreground">Clear</button>
        </div>
      )}
      {fb.failed && <p className="text-[12px] text-risk">That thumb didn't save. Try again.</p>}
    </div>
  );
}
