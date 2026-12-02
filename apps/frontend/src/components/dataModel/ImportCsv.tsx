// Import a CSV (GET-1186): a table becomes a new object, or more records of one that exists. Pick
// the file, check the columns (which one names each record, what type the others are), import.
// New columns become fields; rows go in chunks so a big file shows its progress.
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useFieldAdmin, type ObjectDef } from "@/hooks/useFields";
import { isComputed } from "@/lib/fieldsModel";
import {
  IMPORT_CHUNK, IMPORT_TYPES, MAX_IMPORT_ROWS, csvColumns, importRows, nameColumn, objectNameOf, parseCsv,
  type CsvColumn, type ImportType,
} from "@/lib/csvImport";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";

const inputCls = "h-8 w-full rounded-lg border border-border bg-card px-2.5 text-[13px] text-foreground outline-none focus-visible:border-foreground/30";

type Col = CsvColumn & { on: boolean };

export function ImportCsvDialog({ into, onClose }: { into?: ObjectDef; onClose: () => void }) {
  const t = useT();
  const n = (x: number) => x.toLocaleString(appLocale());
  const typeLabel: Record<ImportType, string> = {
    text: t("dataModel.csv.typeText"), number: t("dataModel.csv.typeNumber"), date: t("dataModel.csv.typeDate"),
    boolean: t("dataModel.csv.typeBoolean"), url: t("dataModel.csv.typeUrl"),
    email: t("dataModel.csv.typeEmail"), phone: t("dataModel.csv.typePhone"),
  };
  const admin = useFieldAdmin();
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [cols, setCols] = useState<Col[]>([]);
  const [nameAt, setNameAt] = useState(0);
  const [label, setLabel] = useState("");
  const [plural, setPlural] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // On an existing object, a column whose header matches a field fills that field.
  const existing = useMemo(() => new Map((into?.fields ?? [])
    .filter((f) => !f.archived_at && !isComputed(f) && f.key !== "name")
    .map((f) => [f.label.toLowerCase(), f])), [into]);

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    const parsed = parseCsv(await file.text());
    if (parsed.length < 2) return setError(t("dataModel.csv.noRows"));
    if (parsed.length - 1 > MAX_IMPORT_ROWS) return setError(t("dataModel.csv.tooMany", { max: n(MAX_IMPORT_ROWS), n: n(parsed.length - 1) }));
    const c = csvColumns(parsed);
    setRows(parsed);
    setCols(c.map((x) => ({ ...x, on: true })));
    setNameAt(nameColumn(c));
    if (!into) setLabel(objectNameOf(file.name).replace(/s$/i, ""));
  }

  const set = (i: number, patch: Partial<Col>) => setCols((cs) => cs.map((c) => (c.index === i ? { ...c, ...patch } : c)));
  const body = rows ? rows.length - 1 : 0;
  const busy = !!progress;

  async function run() {
    if (!rows) return;
    setError(null);
    setProgress({ done: 0, total: body });
    try {
      const fieldCols = cols.filter((c) => c.on && c.index !== nameAt);
      const keyOf = new Map<number, string>();
      // Dates go in as YYYY-MM-DD, whichever way the file wrote them.
      const typeOf = new Map<number, string>(fieldCols.map((c) => [c.index, existing.get(c.label.toLowerCase())?.type ?? c.type]));
      let object = into?.key;
      if (!into) {
        // "Name" is every custom record's own field: a second Name column gets a number.
        const fields = fieldCols.map((c) => ({ label: c.label.toLowerCase() === "name" ? `${c.label} 2` : c.label, type: c.type }));
        const out = await admin.scaffold({ objects: [{ label: label.trim(), ...(plural.trim() ? { plural: plural.trim() } : {}), icon: "layers", fields }] });
        object = out.made.objects[0]?.key;
        if (!object) throw new Error(t("dataModel.csv.exists"));
        fieldCols.forEach((c, i) => {
          const f = out.made.fields.find((m) => m.object === object && m.label === fields[i].label);
          if (f) keyOf.set(c.index, f.key);
        });
      } else {
        for (const c of fieldCols) {
          const hit = existing.get(c.label.toLowerCase());
          keyOf.set(c.index, hit ? hit.key : (await admin.create({ object: into.key, label: c.label, type: c.type })).key);
        }
      }
      const records = importRows(rows, nameAt, keyOf, typeOf);
      let created = 0, skipped = 0;
      setProgress({ done: 0, total: records.length });
      for (let i = 0; i < records.length; i += IMPORT_CHUNK) {
        const out = await admin.importRecords(object!, records.slice(i, i + IMPORT_CHUNK));
        created += out.created; skipped += out.skipped_values;
        setProgress({ done: Math.min(i + IMPORT_CHUNK, records.length), total: records.length });
      }
      await admin.refreshRecords();
      const left = body - records.length;
      toast.success(t("dataModel.csv.imported", { n: n(created) }), {
        description: [left && t("dataModel.csv.noName", { count: left }), skipped && t("dataModel.csv.didNotFit", { count: skipped })].filter(Boolean).join(" · ") || undefined,
      });
      onClose();
      navigate(`/objects/${object}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("dataModel.csv.couldNotImport"));
      setProgress(null);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-[640px]">
        <DialogHeader>
          <DialogTitle>{into ? t("dataModel.csv.importInto", { name: into.plural }) : t("dataModel.csv.newFromCsv")}</DialogTitle>
          <DialogDescription>{into ? t("dataModel.csv.intoHint") : t("dataModel.csv.newHint")}</DialogDescription>
        </DialogHeader>
        <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,text/csv" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />

        {!rows ? (
          <button type="button" onClick={() => fileRef.current?.click()}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files?.[0]); }}
            className="flex h-36 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border text-[13px] text-muted-foreground transition-colors hover:bg-hover">
            <FileUp className="h-5 w-5" strokeWidth={1.75} />
            {t("dataModel.csv.drop")}
          </button>
        ) : (
          <div className="flex flex-col gap-3 text-[12px] text-muted-foreground">
            {!into && <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">{t("dataModel.csv.name")}<input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} className={inputCls} disabled={busy} /></label>
              <label className="flex flex-col gap-1">{t("dataModel.plural")}<input value={plural} onChange={(e) => setPlural(e.target.value)} placeholder={label ? t("dataModel.pluralPlaceholder", { name: label }) : ""} maxLength={40} className={inputCls} disabled={busy} /></label>
            </div>}
            <div className="max-h-[320px] overflow-y-auto rounded-xl border border-border">
              <div className="sticky top-0 grid grid-cols-[28px_minmax(0,1fr)_150px_64px] items-center gap-2 border-b border-border bg-card px-3 py-2 text-[11.5px] font-medium">
                <span /><span>{t("dataModel.csv.column")}</span><span>{t("dataModel.csv.type")}</span><span className="text-center">{t("dataModel.csv.name")}</span>
              </div>
              {cols.map((c) => {
                const isName = c.index === nameAt;
                const hit = into && !isName ? existing.get(c.label.toLowerCase()) : undefined;
                const sample = rows.slice(1, 4).map((r) => r[c.index]).filter(Boolean).join(", ");
                return <div key={c.index} className={cn("grid grid-cols-[28px_minmax(0,1fr)_150px_64px] items-center gap-2 border-b border-border/60 px-3 py-1.5 last:border-0", !c.on && !isName && "opacity-50")}>
                  <input type="checkbox" checked={c.on || isName} disabled={isName || busy} onChange={(e) => set(c.index, { on: e.target.checked })} aria-label={t("dataModel.csv.importColumn", { name: c.label })} />
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] text-foreground">{c.label}</span>
                    {sample && <span className="block truncate text-[11.5px]">{sample}</span>}
                  </span>
                  {isName ? <span className="text-[12px]">{t("dataModel.csv.recordName")}</span>
                    : hit ? <span className="truncate text-[12px]">{t("dataModel.csv.fills", { name: hit.label })}</span>
                    : <select value={c.type} disabled={busy || !c.on} onChange={(e) => set(c.index, { type: e.target.value as ImportType })} className={cn(inputCls, "h-7 px-1.5 text-[12.5px]")}>
                        {IMPORT_TYPES.map(([v, l]) => <option key={v} value={v}>{typeLabel[v] ?? l}</option>)}
                      </select>}
                  <span className="flex justify-center">
                    <input type="radio" name="csv-name" checked={isName} disabled={busy} onChange={() => setNameAt(c.index)} aria-label={t("dataModel.csv.namesEach", { name: c.label })} />
                  </span>
                </div>;
              })}
            </div>
            <p>{t("dataModel.csv.rowsNote", { n: n(body) })}</p>
          </div>
        )}

        {error && <p role="alert" className="text-[12.5px] text-risk">{error}</p>}
        <div className="flex items-center justify-end gap-2 pt-1">
          {progress && <span className="mr-auto inline-flex items-center gap-2 text-[12.5px] text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />{t("dataModel.csv.importing", { done: n(progress.done), total: n(progress.total) })}
          </span>}
          {rows && !busy && <Button type="button" variant="ghost" size="sm" onClick={() => { setRows(null); setCols([]); }}>{t("dataModel.csv.otherFile")}</Button>}
          <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
          <Button type="button" size="sm" onClick={() => void run()} disabled={!rows || busy || (!into && !label.trim())}>
            {t("dataModel.csv.importRows", { n: body ? n(body) : "" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
