// The records tables' shared parts (GET-1113): the workspace's own fields as columns you can edit
// in place, the Options menu that shows and hides columns, and the dialog that adds a field.
import { toolbarButtonCls } from "@/components/ui/button";
import { useCallback, useMemo, useState } from "react";
import { Plus, Settings2, Sparkles, User, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import type { Column } from "@/components/ui/data-table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { EditableCell } from "@/components/table/EditableCell";
import { HeaderLabel, RELATION_ICON, TYPE_ICON, inSentence } from "@/components/table/fieldIcons";
import { getAppLanguage } from "@/i18n/languages";
import { useFieldAdmin, useFields, useSetFieldValue, type FieldValues } from "@/hooks/useFields";
import {
  isComputed, parseHidden, valueTypeOf, toggleHidden, type FieldDef, type FieldType, type RollupFn,
} from "@/lib/fieldsModel";
import { cn } from "@/lib/utils";
import { ColorPicker, CurrencyInput } from "@/components/table/Tag";
import { TAG_CLS, normalizeCurrency, optionColor, type TagColor } from "@/lib/fieldTags";
import { useT, type TFn, type TKey } from "@/i18n";
import type { Catalog } from "@/i18n/locales/en/index";

/** Which columns this person hid on this table, remembered in the browser. */
export function useHiddenColumns(tableId: string, initiallyHidden: string[] = []) {
  const storageKey = `root.table.${tableId}.hidden`;
  const [hidden, setHidden] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw === null ? new Set(initiallyHidden) : parseHidden(raw);
    } catch { return new Set(initiallyHidden); }
  });
  const toggle = useCallback((key: string) => {
    setHidden((prev) => {
      const next = toggleHidden(prev, key);
      try { localStorage.setItem(storageKey, JSON.stringify([...next])); } catch { /* storage off */ }
      return next;
    });
  }, [storageKey]);
  /** Every hidden column at once: a saved view being opened (GET-1167). */
  const replace = useCallback((keys: string[]) => {
    const next = new Set(keys);
    setHidden(next);
    try { localStorage.setItem(storageKey, JSON.stringify([...next])); } catch { /* storage off */ }
  }, [storageKey]);
  return [hidden, toggle, replace] as const;
}

/** The workspace's own fields as columns: icon header, value from `values`, edited in place. */
export function useCustomFieldColumns<T>({ fields, values, idOf }: {
  fields: FieldDef[]; values: FieldValues | undefined; idOf: (row: T) => string;
}): Column<T>[] {
  const setValue = useSetFieldValue();
  return useMemo(() => fields.filter((f) => !f.standard && !f.archived_at).map((f): Column<T> => ({
    key: `field.${f.key}`,
    header: <HeaderLabel icon={TYPE_ICON[f.type]}>{f.label}</HeaderLabel>,
    width: "180px",
    numeric: ["number", "currency"].includes(valueTypeOf(f)),
    align: ["number", "currency"].includes(valueTypeOf(f)) ? "right" : undefined,
    value: (row) => values?.[idOf(row)]?.[f.key],
    cell: (row) => (
      <EditableCell
        field={f}
        value={values?.[idOf(row)]?.[f.key]}
        onSave={!isComputed(f) && (f.edit_policy ?? "editable") === "editable" ? (v) => setValue(idOf(row), f.key, v) : undefined}
      />
    ),
  })), [fields, values, idOf, setValue]);
}

/** Options: show or hide each column; admins add a field from here too. */
export function ColumnPicker({ columns, hidden, onToggle, onAddField }: {
  columns: { key: string; label: string; locked?: boolean }[];
  hidden: Set<string>;
  onToggle: (key: string) => void;
  onAddField?: () => void;
}) {
  const t = useT();
  const navigate = useNavigate();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={toolbarButtonCls}>
          <Settings2 className="h-3.5 w-3.5" /> {t("records.options.options")}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-1.5">
        <div className="px-2 pb-1 pt-1 text-[11.5px] text-muted-foreground/70">{t("records.options.fields")}</div>
        <div className="max-h-80 overflow-y-auto">
          {columns.map((c) => {
            const shown = !hidden.has(c.key);
            return (
              <label key={c.key} className={cn("flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[13px] hover:bg-hover", c.locked && "cursor-default opacity-60")}>
                <input type="checkbox" checked={shown} disabled={c.locked} onChange={() => onToggle(c.key)} className="h-3.5 w-3.5 accent-foreground" />
                <span className="truncate">{c.label}</span>
              </label>
            );
          })}
        </div>
        <div className="mt-1 border-t border-hairline pt-1">
          {onAddField && (
            <button type="button" onClick={onAddField} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] hover:bg-hover">
              <Plus className="h-3.5 w-3.5" /> {t("records.options.addField")}
            </button>
          )}
          <button type="button" onClick={() => navigate("/settings?section=data-model")} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-hover hover:text-foreground">
            <Settings2 className="h-3.5 w-3.5" /> {t("records.options.dataModel")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

const TYPES: FieldType[] = ["text", "number", "currency", "date", "boolean", "select", "multi_select", "url", "email", "phone"];
// Fields that point at or read through another object (GET-1113, GET-1114), like Airtable and Twenty.
type Kind = FieldType | "relation";
const LINKED_KINDS: Kind[] = ["relation", "lookup", "rollup"];
const KIND_KEY = { relation: "relation", lookup: "lookup", rollup: "rollup" } as const;
const isKind = (k: string): k is keyof typeof KIND_KEY => k in KIND_KEY;
const OBJECT_LABEL: Record<string, TKey> = { company: "records.addField.objectCompany", person: "records.addField.objectPerson", deal: "records.addField.objectDeal" };
const inputCls = "h-8 w-full rounded-lg border border-border bg-card px-2.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/60 focus-visible:border-foreground/30";
// The standard fields a lookup or rollup can read (the API keeps the same list).
const READABLE_STANDARD: Record<string, string[]> = {
  company: ["name", "industry", "location", "employee_count"], person: ["name", "job_title", "country"], deal: ["name", "amount", "stage", "close_date"],
};
const FNS: RollupFn[] = ["count", "sum", "avg", "min", "max", "latest", "earliest"];

/** A new field on one object. Its description is what the AI reads when it fills it later. */
// Ready-made AI fields (GET-1165): a click fills the name, the type and the prompt.
// The examples are the app's suggestions, so they are written in the reader's language; once picked,
// the name, prompt and options are the workspace's own field and are kept as typed.
type ExampleId = keyof Catalog["records"]["addField"]["examples"];
type AiExampleDef = { id: ExampleId; type: "text" | "number" | "currency" | "date" | "boolean" | "select"; options?: number };
type AiExample = { label: string; type: AiExampleDef["type"]; prompt: string; options?: string[] };
// Not what every call already yields (budget, competitors, pain, goals, timeline, decision makers,
// tech stack, objections, next step: those are on Intel). These are a business's own questions.
const AI_EXAMPLES: Record<string, AiExampleDef[]> = {
  company: [
    { id: "seatsNeeded", type: "number" },
    { id: "contractEnds", type: "date" },
    { id: "useCase", type: "select", options: 3 },
  ],
  deal: [
    { id: "pilotAgreed", type: "boolean" },
    { id: "contractLength", type: "select", options: 3 },
    { id: "securityReview", type: "boolean" },
  ],
  person: [
    { id: "bestChannel", type: "select", options: 4 },
    { id: "reportsTo", type: "text" },
  ],
  custom: [
    { id: "partnerType", type: "select", options: 3 },
    { id: "commission", type: "number" },
  ],
};
const exampleOf = (tr: TFn, d: AiExampleDef): AiExample => ({
  label: tr(`records.addField.examples.${d.id}.label` as TKey),
  prompt: tr(`records.addField.examples.${d.id}.prompt` as TKey),
  type: d.type,
  ...(d.options ? { options: Array.from({ length: d.options }, (_, i) => tr(`records.addField.examples.${d.id}.o${i + 1}` as TKey)) } : {}),
});

export function AddFieldDialog({ object, objectLabel, open, onOpenChange, onCreated }: {
  object: string; objectLabel?: string; open: boolean; onOpenChange: (open: boolean) => void; onCreated?: (f: FieldDef) => void;
}) {
  const t = useT();
  const { create, createLink } = useFieldAdmin();
  const model = useFields();
  const [label, setLabel] = useState("");
  const [type, setType] = useState<Kind>("text");
  // relation
  const [to, setTo] = useState("");
  const [many, setMany] = useState(false);
  const [inverse, setInverse] = useState("");
  // lookup, rollup
  const [through, setThrough] = useState("");
  const [readField, setReadField] = useState("");
  const [fn, setFn] = useState<RollupFn>("count");
  const [description, setDescription] = useState("");
  // Filled by the AI from calls (GET-1165): the description becomes the prompt it follows.
  const [ai, setAi] = useState(false);
  const [options, setOptions] = useState<string[]>([]);
  const [option, setOption] = useState("");
  // Option colours and a currency (GET-1236): an option left alone keeps its automatic colour.
  const [colors, setColors] = useState<Record<string, TagColor>>({});
  const [currency, setCurrency] = useState("");
  const [busy, setBusy] = useState(false);
  const choice = type === "select" || type === "multi_select";
  const aiable = type !== "relation" && type !== "lookup" && type !== "rollup";
  const byAi = ai && aiable;
  const examples = (AI_EXAMPLES[object] ?? AI_EXAMPLES.custom).map((d) => exampleOf(t, d));
  // A workspace object is read through the accounts, deals and people it links to; with no link, there are no calls to read.
  const builtIn = object === "company" || object === "person" || object === "deal";
  const readsCalls = builtIn || (model.data?.links ?? []).some((l) => !l.archived_at &&
    ((l.from_object === object && ["company", "person", "deal"].includes(l.to_object)) || (l.to_object === object && ["company", "person", "deal"].includes(l.from_object))));
  const useExample = (x: AiExample) => { setLabel(x.label); setType(x.type); setDescription(x.prompt); setOptions(x.options ?? []); };

  const reset = () => {
    setLabel(""); setType("text"); setDescription(""); setOptions([]); setOption(""); setAi(false); setColors({}); setCurrency("");
    setTo(""); setMany(false); setInverse(""); setThrough(""); setReadField(""); setFn("count");
  };
  const objects = model.data?.object_list ?? [];
  const pluralOf = (k: string) => objects.find((o) => o.key === k)?.plural ?? k;
  // The relationships this object has, each way, that a lookup or rollup can read through.
  const sides = (model.data?.links ?? []).flatMap((l) => [
    ...(l.from_object === object ? [{ id: `out:${l.key}`, key: l.key, name: l.label, other: l.to_object }] : []),
    ...(l.to_object === object ? [{ id: `in:${l.key}`, key: l.key, name: l.inverse_label, other: l.from_object }] : []),
  ].filter(() => !l.standard && !l.archived_at));
  const side = sides.find((x) => x.id === through) ?? null;
  const readable = (objects.find((o) => o.key === side?.other)?.fields ?? [])
    .filter((f) => !f.archived_at && !isComputed(f) && (!f.standard || READABLE_STANDARD[side?.other ?? ""]?.includes(f.key) || f.key === "name"))
    .filter((f) => type !== "rollup" || !["sum", "avg"].includes(fn) || f.type === "number" || f.type === "currency");
  const ready = !!label.trim() && (
    type === "relation" ? !!to
    : type === "lookup" ? !!side && !!readField
    : type === "rollup" ? !!side && (fn === "count" || !!readField)
    : type === "currency" ? !currency.trim() || !!normalizeCurrency(currency)
    : !choice || options.length > 0);
  const addOption = () => {
    const v = option.trim();
    if (v && !options.some((o) => o.toLowerCase() === v.toLowerCase())) setOptions([...options, v]);
    setOption("");
  };
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (type === "relation") {
        await createLink({ from_object: object, to_object: to, label, inverse_label: inverse || undefined, cardinality: many ? "many" : "one" });
        toast.success(t("records.addField.added", { label }));
      } else {
        const extra = type === "lookup" || type === "rollup"
          ? { config: { link: side?.key, dir: side?.id.startsWith("in:") ? "in" : "out", field: readField || null, fn: type === "rollup" ? fn : undefined } }
          : {};
        const style = {
          ...(choice ? { option_colors: Object.fromEntries(options.filter((o) => colors[o]).map((o) => [o, colors[o]])) } : {}),
          ...(type === "currency" && currency.trim() ? { currency: normalizeCurrency(currency) } : {}),
        };
        const field = await create({ object, label, type, description, options: choice ? options : [], ...(byAi ? { filled_by: "ai" } : {}), ...extra, ...style });
        toast.success(byAi ? t("records.addField.addedAi", { label: field.label }) : t("records.addField.added", { label: field.label }));
        onCreated?.(field);
      }
      reset();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("records.addField.couldNotAdd"));
    } finally { setBusy(false); }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }}>
      <DialogContent className="max-w-[440px]">
        <DialogHeader><DialogTitle>{t("records.addField.title", { object: objectLabel ?? (OBJECT_LABEL[object] ? t(OBJECT_LABEL[object]) : object) })}</DialogTitle></DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
            {t("records.addField.name")}
            <input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("records.addField.namePlaceholder")} maxLength={60} className={inputCls} />
          </label>
          <div className="flex flex-col gap-1 text-[12px] text-muted-foreground">
            {t("records.addField.type")}
            <div className="grid grid-cols-4 gap-1">
              {([...TYPES, ...LINKED_KINDS] as Kind[]).map((k) => {
                const Icon = k === "relation" ? RELATION_ICON : TYPE_ICON[k];
                return (
                  <button key={k} type="button" onClick={() => setType(k)} aria-pressed={type === k}
                    className={cn("flex h-14 flex-col items-center justify-center gap-1 rounded-lg border text-[11.5px] transition-colors",
                      type === k ? "border-foreground/40 bg-hover text-foreground" : "border-border text-muted-foreground hover:bg-hover")}>
                    <Icon className="h-3.5 w-3.5" />{isKind(k) ? t(`records.addField.kinds.${k}`) : t(`records.addField.types.${k as FieldType}`)}
                  </button>
                );
              })}
            </div>
          </div>
          {choice && (
            <div className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              {t("records.addField.options")}
              <div className="flex flex-wrap gap-1">
                {options.map((o) => (
                  <span key={o} className={cn("inline-flex h-6 items-center gap-0.5 rounded-md pl-0.5 pr-2 text-[12px] font-medium", TAG_CLS[optionColor({ config: { option_colors: colors } }, o)])}>
                    <ColorPicker option={o} value={colors[o]} onChange={(c) => setColors((m) => { const n = { ...m }; if (c) n[o] = c; else delete n[o]; return n; })} />
                    {o}
                    <button type="button" aria-label={t("records.addField.removeNamed", { name: o })} onClick={() => setOptions(options.filter((x) => x !== o))}><X className="h-3 w-3" /></button>
                  </span>
                ))}
              </div>
              <input value={option} onChange={(e) => setOption(e.target.value)} placeholder={t("records.addField.optionPlaceholder")}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addOption(); } }} className={inputCls} />
            </div>
          )}
          {type === "currency" && (
            <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              {t("records.tags.currency")}
              <CurrencyInput value={currency} onChange={setCurrency} className={inputCls} />
            </label>
          )}
          {type === "relation" && (
            <div className="grid grid-cols-2 gap-3 text-[12px] text-muted-foreground">
              <label className="flex flex-col gap-1">{t("records.addField.linksTo")}
                <select value={to} onChange={(e) => setTo(e.target.value)} className={inputCls}>
                  <option value="">{t("records.addField.pickObject")}</option>
                  {objects.filter((o) => !o.archived_at).map((o) => <option key={o.key} value={o.key}>{o.plural}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1">{t("records.addField.eachOneHas")}
                <select value={many ? "many" : "one"} onChange={(e) => setMany(e.target.value === "many")} className={inputCls}>
                  <option value="one">{t("records.addField.one", { name: to ? (getAppLanguage() === "de" ? objects.find((o) => o.key === to)?.label ?? pluralOf(to) : pluralOf(to).toLowerCase().replace(/s$/, "")) : "" }).trim()}</option>
                  <option value="many">{t("records.addField.many", { name: to ? inSentence(pluralOf(to)) : "" }).trim()}</option>
                </select>
              </label>
              <label className="col-span-2 flex flex-col gap-1">{t("records.addField.itsNameOn", { name: to ? inSentence(pluralOf(to)) : t("records.addField.otherSide") })}
                <input value={inverse} onChange={(e) => setInverse(e.target.value)} placeholder={objectLabel ? objectLabel.replace(/^./, (c) => c.toUpperCase()) : t("records.addField.recordsPlaceholder")} maxLength={40} className={inputCls} />
              </label>
            </div>
          )}
          {(type === "lookup" || type === "rollup") && (
            <div className="flex flex-col gap-3 text-[12px] text-muted-foreground">
              {sides.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-2.5 text-[12.5px]">{t("records.addField.relationFirst", { kind: t(`records.addField.kindsLower.${type}`) })}</p>
              ) : (
                <div className={cn("grid gap-3", type === "rollup" ? "grid-cols-3" : "grid-cols-2")}>
                  <label className="flex flex-col gap-1">{t("records.addField.through")}
                    <select value={through} onChange={(e) => { setThrough(e.target.value); setReadField(""); }} className={inputCls}>
                      <option value="">{t("records.addField.relationship")}</option>
                      {sides.map((x) => <option key={x.id} value={x.id}>{x.name} ({pluralOf(x.other)})</option>)}
                    </select>
                  </label>
                  {type === "rollup" && (
                    <label className="flex flex-col gap-1">{t("records.addField.workOut")}
                      <select value={fn} onChange={(e) => { setFn(e.target.value as RollupFn); setReadField(""); }} className={inputCls}>
                        {FNS.map((f) => <option key={f} value={f}>{t(`records.addField.rollups.${f}`)}</option>)}
                      </select>
                    </label>
                  )}
                  {(type === "lookup" || fn !== "count") && (
                    <label className="flex flex-col gap-1">{t("records.addField.field")}
                      <select value={readField} onChange={(e) => setReadField(e.target.value)} disabled={!side} className={inputCls}>
                        <option value="">{t("records.addField.pickField")}</option>
                        {readable.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                      </select>
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
          {aiable && (
            <div className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              {t("records.addField.filledBy")}
              <div className="grid grid-cols-2 gap-1.5">
                {([[false, t("records.addField.typedIn"), User], [true, t("records.addField.aiFills"), Sparkles]] as const).map(([v, name, Icon]) => (
                  <button key={String(v)} type="button" onClick={() => setAi(v)} aria-pressed={ai === v}
                    className={cn("inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border text-[12.5px] transition-colors",
                      ai === v ? "border-foreground/40 bg-hover text-foreground" : "border-border text-muted-foreground hover:text-foreground")}>
                    <Icon className={cn("h-3.5 w-3.5", v && "text-violet-500")} />{name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
            {byAi ? t("records.addField.prompt") : t("records.addField.description")}
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={byAi ? 4 : 2} maxLength={byAi ? 2000 : 500}
              placeholder={byAi ? t("records.addField.promptPlaceholder") : t("records.addField.descriptionPlaceholder")}
              className={cn(inputCls, "h-auto py-2")} />
          </label>
          {byAi && (
            <div className="flex flex-col gap-1.5 text-[12px] text-muted-foreground">
              <div className="flex flex-wrap items-center gap-1.5">
                {t("records.addField.try")}
                {examples.map((x) => (
                  <button key={x.label} type="button" onClick={() => useExample(x)}
                    className="h-6 rounded-full border border-border px-2 text-[12px] text-foreground/80 transition-colors hover:bg-hover hover:text-foreground">{x.label}</button>
                ))}
              </div>
              {builtIn && (
                <span className="text-[11.5px] text-muted-foreground/70">{t("records.addField.alreadyRead")}</span>
              )}
              {readsCalls ? (
                <span className="text-[11.5px] text-muted-foreground/70">{t("records.addField.afterEachCall")}</span>
              ) : (
                <span className="text-[11.5px] text-amber-700 dark:text-amber-400">{t("records.addField.notLinked")}</span>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>{t("records.addField.cancel")}</Button>
            <Button type="submit" size="sm" disabled={busy || !ready}>{t("records.addField.addField")}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
