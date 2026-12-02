// Coloured tags for Select and Multi-select options, and the pickers that set an option's colour and
// a currency field's currency (GET-1236). The pure rules are in lib/fieldTags.ts.
import { Check } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { COMMON_CURRENCIES, SWATCH_CLS, TAG_CLS, TAG_COLORS, autoColor, currencySymbol, optionColor, type TagColor } from "@/lib/fieldTags";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

type WithConfig = Parameters<typeof optionColor>[0];

/** One option as a coloured tag. `color` wins over the field's. */
export function Tag({ children, color, className }: { children: React.ReactNode; color: TagColor | null; className?: string }) {
  return (
    <span className={cn("inline-flex h-5 max-w-full shrink-0 items-center truncate rounded-md px-1.5 text-[12px] font-medium leading-5",
      color ? TAG_CLS[color] : "border border-dashed border-border text-muted-foreground", className)}>
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A field's option as its tag. */
export function OptionTag({ field, option, className }: { field: WithConfig; option: string; className?: string }) {
  return <Tag color={optionColor(field, option)} className={className}>{option}</Tag>;
}

/** A value of a Select or Multi-select field as tags. */
export function OptionTags({ field, value }: { field: WithConfig; value: unknown }) {
  const list = Array.isArray(value) ? value.map(String) : value === null || value === undefined || value === "" ? [] : [String(value)];
  if (!list.length) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
      {list.map((o) => <OptionTag key={o} field={field} option={o} />)}
    </span>
  );
}

/** A swatch button that opens the palette; picking "Auto" clears it. */
export function ColorPicker({ option, value, onChange }: { option: string; value: TagColor | null | undefined; onChange: (c: TagColor | null) => void }) {
  const t = useT();
  const shown = value ?? autoColor(option);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={t("records.tags.colorOf", { option })} title={t("records.tags.color")}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md hover:bg-hover">
          <span className={cn("h-3 w-3 rounded-full", SWATCH_CLS[shown])} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-1.5">
        <div className="grid grid-cols-5 gap-1">
          {TAG_COLORS.map((c) => (
            <button key={c} type="button" onClick={() => onChange(c)} aria-label={t(`records.tags.colors.${c}`)} title={t(`records.tags.colors.${c}`)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-hover">
              <span className={cn("flex h-4 w-4 items-center justify-center rounded-full text-white", SWATCH_CLS[c])}>
                {value === c && <Check className="h-3 w-3" />}
              </span>
            </button>
          ))}
          <button type="button" onClick={() => onChange(null)}
            className={cn("col-span-5 mt-0.5 h-7 rounded-md text-[12px] hover:bg-hover", !value ? "text-foreground" : "text-muted-foreground")}>
            {t("records.tags.auto")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** A currency: the common ones offered, any ISO code typed. */
export function CurrencyInput({ value, onChange, className }: { value: string; onChange: (code: string) => void; className?: string }) {
  const t = useT();
  return (
    <>
      <input list="ownable-currencies" value={value} maxLength={3} onChange={(e) => onChange(e.target.value.toUpperCase())}
        aria-label={t("records.tags.currency")} placeholder="USD" title={t("records.tags.currencyHint")}
        className={className} />
      <datalist id="ownable-currencies">
        {COMMON_CURRENCIES.map((c) => <option key={c} value={c}>{`${c} ${currencySymbol(c)}`}</option>)}
      </datalist>
    </>
  );
}
