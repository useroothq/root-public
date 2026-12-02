// The Pulse's toolbar and topic blocks, shared by the workspace Memory page and a record's Profile
// (GET-1358): Groups picks which topics show, Tags picks which kinds of point, Find narrows by text.
// The topic pane's sections (Where it stands, Key people, Timeline) are drawn with the same blocks.
import type { ReactNode } from "react";
import { Check, ListFilter, Search, Tag, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PULSE_TAGS, tagDotClass, tagLabel } from "@/components/memory/pulseTagList";
import { cn } from "@/lib/utils";
import { toggleGroup } from "@/components/memory/pulseFilters";
import { useT } from "@/i18n";

const FILTER_BTN = "inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-[12.5px] hover:text-foreground";

function CheckRow({ on, onClick, children, count }: { on: boolean; onClick: () => void; children: ReactNode; count?: number }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] hover:bg-hover">
      <span className={cn("flex size-3.5 items-center justify-center rounded border", on ? "border-foreground bg-foreground text-background" : "border-border")}>{on && <Check className="size-2.5" />}</span>
      {children}
      {count != null && <span className="tabular-nums text-muted-foreground">{count}</span>}
    </button>
  );
}

/** Which groups show. `names` is [group, topic count]; null is every group. */
export function GroupFilter({ names, value, onChange }: { names: [string, number][]; value: Set<string> | null; onChange: (v: Set<string> | null) => void }) {
  const t = useT();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={t("recordPage.pulse.groups")} className={cn(FILTER_BTN, value ? "text-foreground" : "text-muted-foreground")}>
          <ListFilter className="size-3.5" />{t("recordPage.pulse.groups")}{value ? <span className="tabular-nums">· {value.size}</span> : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-56 overflow-y-auto p-1.5">
        {names.map(([g, n]) => (
          <CheckRow key={g} on={!value || value.has(g)} count={n} onClick={() => onChange(toggleGroup(value, names.map(([x]) => x), g))}>
            <span className="flex-1 text-foreground">{g}</span>
          </CheckRow>
        ))}
        {value && <button type="button" onClick={() => onChange(null)} className="mt-1 w-full rounded-md px-2 py-1 text-left text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground">{t("recordPage.pulse.showAll")}</button>}
      </PopoverContent>
    </Popover>
  );
}

/** Which kinds of point show. `counts` is tag key to points carrying it; empty `value` is every point. */
export function TagFilter({ counts, value, onChange }: { counts: Map<string, number>; value: Set<string>; onChange: (v: Set<string>) => void }) {
  const t = useT();
  const toggle = (k: string) => { const next = new Set(value); if (next.has(k)) next.delete(k); else next.add(k); onChange(next); };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={t("recordPage.pulse.tags")} className={cn(FILTER_BTN, value.size ? "text-foreground" : "text-muted-foreground")}>
          <Tag className="size-3.5" />
          {value.size === 1 ? <><span className={cn("size-1.5 rounded-full", tagDotClass([...value][0]))} aria-hidden />{tagLabel([...value][0])}</>
            : <>{t("recordPage.pulse.tags")}{value.size ? <span className="tabular-nums">· {value.size}</span> : null}</>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-56 overflow-y-auto p-1.5">
        {(["them", "us"] as const).map((side) => {
          const list = PULSE_TAGS.filter((x) => x.side === side && counts.get(x.key));
          if (!list.length) return null;
          return (
            <div key={side} className="pb-1">
              <p className="px-2 pb-0.5 pt-1 text-[11px] font-medium text-muted-foreground">{side === "them" ? t("recordPage.pulse.whatTheySaid") : t("recordPage.pulse.ours")}</p>
              {list.map((x) => (
                <CheckRow key={x.key} on={value.has(x.key)} count={counts.get(x.key)} onClick={() => toggle(x.key)}>
                  <span className={cn("size-1.5 shrink-0 rounded-full", tagDotClass(x.key))} aria-hidden />
                  <span className="flex-1 text-foreground">{x.label}</span>
                </CheckRow>
              ))}
            </div>
          );
        })}
        {!counts.size && <p className="px-2 py-1 text-[12px] text-muted-foreground">{t("recordPage.pulse.noTags")}</p>}
        {value.size > 0 && <button type="button" onClick={() => onChange(new Set())} className="mt-1 w-full rounded-md px-2 py-1 text-left text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground">{t("recordPage.pulse.showAll")}</button>}
      </PopoverContent>
    </Popover>
  );
}

/** The Find box. */
export function FindBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <label className="inline-flex h-7 w-full items-center gap-[7px] rounded-lg border border-border bg-card px-[9px] text-muted-foreground focus-within:border-foreground/30 sm:w-[200px]">
      <Search className="size-3.5 flex-shrink-0" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={t("recordPage.pulse.find")} aria-label={t("recordPage.pulse.findLabel")}
        className="h-full w-full min-w-0 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground" />
      {value && <button type="button" onClick={() => onChange("")} aria-label={t("recordPage.pulse.clear")} className="flex-shrink-0 hover:text-foreground"><X className="size-3.5" /></button>}
    </label>
  );
}

/** A titled section of a topic pane. */
export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="pb-1.5 text-[13px] font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

/** Plain bullet lines. */
export function Lines({ items }: { items: ReactNode[] }) {
  return <ul className="space-y-1">{items.map((x, i) => <li key={i} className="flex gap-2.5 text-[13.5px] leading-relaxed text-foreground/85"><span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-muted-foreground/50" />{x}</li>)}</ul>;
}

export type KeyPerson = { id: string; name: string | null; email?: string | null; left?: boolean };

/** The people a topic came up with most, each opening their page. Hidden under two people. */
export function KeyPeople<P extends KeyPerson>({ people, open }: { people: { person: P; count: number }[]; open: (p: P) => void }) {
  const t = useT();
  if (people.length < 2) return null;
  return (
    <Block title={t("recordPage.pulse.keyPeople")}>
      <ul className="space-y-1">
        {people.map(({ person, count }) => (
          <li key={person.id} className="text-[13.5px]">
            <button type="button" onClick={() => open(person)} className="text-foreground hover:underline">{person.name ?? person.email ?? t("recordPage.pulse.someone")}</button>
            <span className="text-muted-foreground"> · {count}{person.left ? ` · ${t("recordPage.pulse.left")}` : ""}</span>
          </li>
        ))}
      </ul>
    </Block>
  );
}
