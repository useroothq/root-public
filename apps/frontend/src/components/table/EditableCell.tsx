// A table cell you can work in (GET-1113). Hover shows a box around the cell with copy and edit;
// clicking an editable cell opens its editor over the cell. Enter or clicking away saves, Esc puts it
// back. A cell that can't be edited still offers copy, and lets the row's click through.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Check, Copy, Pencil } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { displayValue, draftOf, hrefOf, isEmpty, valueTypeOf, type FieldDef } from "@/lib/fieldsModel";
import { Checkbox } from "@/components/ui/checkbox";
import { OptionTag, OptionTags } from "@/components/table/Tag";
import { useT } from "@/i18n";

export interface EditableCellProps {
  field: Pick<FieldDef, "type" | "options" | "label" | "config">;
  value: unknown;
  /** Absent: the cell is read-only. Throws to say the save failed (its message is shown). */
  onSave?: (value: unknown) => Promise<void>;
  /** How the value reads, when the plain text isn't enough. */
  children?: ReactNode;
  /** What copy puts on the clipboard; the displayed text by default. */
  copyText?: string;
  className?: string;
}

const boxBtn = "inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground";

export function EditableCell({ field, value: stored, onSave, children, copyText, className }: EditableCellProps) {
  const t = useT();
  // What the person just set shows at once (GET-1237); the stored value takes over when it comes back.
  const [pending, setPending] = useState<{ v: unknown } | null>(null);
  useEffect(() => { setPending(null); }, [stored]);
  const value = pending ? pending.v : stored;
  // The open editor's "save what I typed", so closing it by clicking away saves instead of dropping it.
  const commit = useRef<(() => void) | null>(null);
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(32);
  const text = displayValue(field, value);
  // An email opens a mail draft, a phone number a call (GET-1217). The rest of the cell still edits.
  const href = children ? null : hrefOf(field, value);
  const clip = copyText ?? text;
  const editable = !!onSave;
  // Yes/No shows a checkbox in every row, ticked or not; Select and Multi-select show coloured tags (GET-1236).
  const kind = valueTypeOf(field);
  const checked = value === true || value === "true";

  useLayoutEffect(() => {
    if (editing && anchor.current) setHeight(anchor.current.getBoundingClientRect().height);
  }, [editing]);

  async function save(next: unknown) {
    commit.current = null;
    setEditing(false);
    if (!onSave || JSON.stringify(next ?? null) === JSON.stringify(isEmpty(value) ? null : value)) return;
    setPending({ v: next });
    setSaving(true);
    try { await onSave(next); } catch (e) {
      setPending(null);
      toast.error(e instanceof Error ? e.message : t("records.cell.couldNotSave"));
    } finally { setSaving(false); }
  }

  async function copy(e: React.MouseEvent) {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(clip); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* no clipboard */ }
  }

  const open = (e: React.MouseEvent) => {
    if (!editable) return;
    e.stopPropagation();
    if (field.type === "boolean") { void save(!(value === true)); return; }
    setEditing(true);
  };

  return (
    <PopoverPrimitive.Root open={editing} onOpenChange={(o) => { if (o) return; if (commit.current) commit.current(); else setEditing(false); }}>
      <PopoverPrimitive.Anchor asChild>
        <div
          ref={anchor}
          onClick={open}
          className={cn(
            "group/cell relative -mx-1.5 flex min-h-7 min-w-0 items-center rounded-md px-1.5",
            editable && "cursor-text",
            className,
          )}
        >
          <span className={cn("min-w-0 flex-1 truncate", isEmpty(value) && !children && "text-muted-foreground/50")}>
            {children ?? (kind === "boolean"
              ? <Checkbox checked={checked} disabled={!editable} aria-label={field.label}
                  onClick={(e) => { e.stopPropagation(); if (editable) void save(!checked); }}
                  className="block h-4 w-4 cursor-pointer rounded-[4px] border-border data-[state=checked]:border-primary disabled:cursor-default disabled:opacity-100" />
              : (kind === "select" || kind === "multi_select") && !isEmpty(value)
              ? <OptionTags field={field} value={value} />
              : href
              ? <a href={href} onClick={(e) => e.stopPropagation()} className="text-link underline-offset-2 hover:underline">{text}</a>
              : (text || ""))}
          </span>
          {(editable || clip) && (
            <span
              aria-hidden={false}
              className="pointer-events-none absolute -inset-y-1 -inset-x-0.5 hidden rounded-md border border-border bg-transparent shadow-[0_1px_2px_rgba(20,20,18,0.06)] group-hover/cell:block"
            />
          )}
          {(editable || clip) && (
            <span className="absolute right-0.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded-md bg-card pl-1 group-hover/cell:inline-flex">
              {clip && (
                <button type="button" onClick={copy} className={boxBtn} aria-label={t("records.cell.copyNamed", { label: field.label })} title={t("records.cell.copy")}>
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
              )}
              {editable && field.type !== "boolean" && (
                <button type="button" onClick={open} className={boxBtn} aria-label={t("records.cell.editNamed", { label: field.label })} title={t("records.cell.edit")}>
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </span>
          )}
        </div>
      </PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom" align="start" sideOffset={-height} avoidCollisions={false}
          onClick={(e) => e.stopPropagation()}
          // React passes a portal's events up its tree: Enter here must not reach the row's own
          // Enter (open the record), nor any other key the table listens for.
          onKeyDown={(e) => e.stopPropagation()}
          className="z-50 min-w-[var(--radix-popover-trigger-width)] rounded-lg border border-border bg-popover text-[13px] shadow-pop outline-none"
          style={{ minWidth: anchor.current?.getBoundingClientRect().width ?? 180 }}
        >
          {editing && <Editor field={field} value={value} onDone={save} onCancel={() => { commit.current = null; setEditing(false); }} commit={commit} />}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

type CommitRef = React.MutableRefObject<(() => void) | null>;

function Editor({ field, value, onDone, onCancel, commit }: {
  field: EditableCellProps["field"]; value: unknown; onDone: (v: unknown) => void; onCancel: () => void; commit: CommitRef;
}) {
  const t = useT();
  if (field.type === "select") {
    return (
      <div role="listbox" aria-label={field.label} className="max-h-64 overflow-y-auto p-1">
        {(field.options ?? []).map((o) => (
          <button key={o} type="button" role="option" aria-selected={value === o} onClick={() => onDone(o)}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-hover">
            <span className="min-w-0 flex-1"><OptionTag field={field} option={o} /></span>
            {value === o && <Check className="h-3.5 w-3.5 text-muted-foreground" />}
          </button>
        ))}
        {!isEmpty(value) && (
          <button type="button" onClick={() => onDone(null)} className="flex h-8 w-full items-center rounded-md px-2 text-left text-muted-foreground hover:bg-hover">
            {t("records.cell.clear")}
          </button>
        )}
      </div>
    );
  }
  if (field.type === "multi_select") return <MultiEditor field={field} value={value} onDone={onDone} commit={commit} />;
  return <TextEditor field={field} value={value} onDone={onDone} onCancel={onCancel} commit={commit} />;
}

function MultiEditor({ field, value, onDone, commit }: { field: EditableCellProps["field"]; value: unknown; onDone: (v: unknown) => void; commit: CommitRef }) {
  const t = useT();
  const [picked, setPicked] = useState<string[]>(Array.isArray(value) ? value.map(String) : []);
  const latest = useRef(picked);
  latest.current = picked;
  commit.current = () => onDone(latest.current.length ? latest.current : null);
  return (
    <div className="p-1" onKeyDown={(e) => { if (e.key === "Enter") onDone(latest.current.length ? latest.current : null); }}>
      <div role="listbox" aria-multiselectable aria-label={field.label} className="max-h-64 overflow-y-auto">
        {(field.options ?? []).map((o) => {
          const on = picked.includes(o);
          return (
            <button key={o} type="button" role="option" aria-selected={on}
              onClick={() => setPicked(on ? picked.filter((p) => p !== o) : [...picked, o])}
              className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-hover">
              <span className={cn("flex h-3.5 w-3.5 items-center justify-center rounded border border-border", on && "border-foreground bg-foreground text-background")}>
                {on && <Check className="h-2.5 w-2.5" />}
              </span>
              <span className="min-w-0 flex-1"><OptionTag field={field} option={o} /></span>
            </button>
          );
        })}
      </div>
      <div className="mt-1 flex justify-end border-t border-hairline pt-1">
        <button type="button" onClick={() => onDone(picked.length ? picked : null)}
          className="h-7 rounded-md px-2.5 text-[12.5px] font-medium hover:bg-hover">{t("records.cell.done")}</button>
      </div>
    </div>
  );
}

function TextEditor({ field, value, onDone, onCancel, commit }: {
  field: EditableCellProps["field"]; value: unknown; onDone: (v: unknown) => void; onCancel: () => void; commit: CommitRef;
}) {
  const t = useT();
  const [start] = useState(() => draftOf(field, value));
  const [draft, setDraft] = useState(start);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    // An untouched draft is not a change, even when it reads differently from what is stored (a phone number).
    if (save && draft.trim() !== start.trim()) onDone(draft.trim() === "" ? null : draft.trim()); else onCancel();
  };
  // Clicking away closes the popover before the input blurs: save the draft then too.
  const latestFinish = useRef(finish);
  latestFinish.current = finish;
  commit.current = () => latestFinish.current(true);
  const type = field.type === "date" ? "date" : field.type === "url" ? "url" : field.type === "email" ? "email" : field.type === "phone" ? "tel" : "text";
  const placeholder = field.type === "url" ? t("records.cell.url") : field.type === "email" ? t("records.cell.emailExample") : field.type === "phone" ? t("records.cell.phoneExample") : field.label;
  return (
    <input
      autoFocus
      type={type}
      inputMode={field.type === "number" || field.type === "currency" ? "decimal" : undefined}
      autoComplete="off"
      value={draft}
      placeholder={placeholder}
      aria-label={field.label}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); finish(true); }
        if (e.key === "Escape") { e.preventDefault(); finish(false); }
      }}
      onBlur={() => finish(true)}
      className="h-9 w-full min-w-[180px] rounded-lg bg-transparent px-2.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/60"
    />
  );
}
