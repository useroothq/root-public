import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/view-tabs";
import { Check } from "lucide-react";

// The settings page kit (GET-625, restyled GET-1154 and GET-1158 after Twenty's settings). EVERY page
// in Settings is built from these pieces — page, section, row, icon tile, empty state, card, table —
// and a new page must be too: no page-local headings, paddings, cards or table styles. If a page
// needs something the kit lacks, add it here and use it everywhere. The rules are in the repo's
// CLAUDE.md ("Settings pages: one kit, no one-offs").

/** A section: a left-aligned column of groups, flush with the tabs above it (GET-1154). Every page
 *  is one width, 1080px, the width of Members and Data model (GET-1297); `wide` stays so callers
 *  need not change. The settings top bar names the section, so the page draws no title or grey line
 *  of its own (polish pass, GET-657); the title labels the region. */
export function SettingsPage({ title, description, children }: {
  title?: string; description?: string; children: ReactNode; wide?: boolean;
}) {
  return (
    <section aria-label={title} className="w-full max-w-[720px] px-6 py-7 sm:px-9 sm:py-8">
      {(title || description) && (
        <header className="mb-6">
          {title && <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-foreground">{title}</h1>}
          {description && <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{description}</p>}
        </header>
      )}
      {children}
    </section>
  );
}

/** A section inspired by Google/Antigravity settings: a compact 13px semibold heading with an
 *  optional 1-line hint above a clean hairline card divided between rows. */
export function SettingsGroup({ title, description, action, children, className, bodyClassName }: {
  title?: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string;
}) {
  return (
    <section className={cn("mb-7 last:mb-0", className)}>
      {(title || action) && (
        <div className="mb-2.5 flex items-end justify-between gap-4">
          <div className="min-w-0">
            {title && <h2 className={sectionTitleCls}>{title}</h2>}
            {description && <p className={sectionHintCls}>{description}</p>}
          </div>
          {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
        </div>
      )}
      <div className={cn("relative divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-background", bodyClassName)}>
        {children}
      </div>
    </section>
  );
}

/** The bordered 36px square a row leads with: a logo or one quiet icon. */
export function SettingsIcon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] border border-border/70 bg-card text-muted-foreground [&_svg]:h-[17px] [&_svg]:w-[17px]", className)}>
      {children}
    </span>
  );
}

/** One row: (icon) label with a grey line under it on the left, the control on the right. Wraps
 *  under the label on a phone. */
export function SettingsRow({ label, hint, htmlFor, leading, icon, children, className }: {
  label: ReactNode; hint?: ReactNode; htmlFor?: string; leading?: ReactNode; icon?: ReactNode; children?: ReactNode; className?: string;
}) {
  const Label = htmlFor ? "label" : "div";
  return (
    <div className={cn("flex min-h-[56px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3", className)}>
      {leading}
      {icon && <SettingsIcon>{icon}</SettingsIcon>}
      <Label {...(htmlFor ? { htmlFor } : {})} className="flex min-w-[140px] flex-1 flex-col gap-0.5">
        <span className="text-[13.5px] font-medium text-foreground">{label}</span>
        {hint && <span className="text-[12px] leading-snug text-muted-foreground">{hint}</span>}
      </Label>
      {children !== undefined && <div className="flex max-w-full flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** A section's title and its grey line, shared by SettingsGroup and SettingsField. */
export const sectionTitleCls = "text-[13px] font-semibold tracking-[-0.01em] text-foreground";
export const sectionHintCls = "mt-0.5 text-[12px] leading-snug text-muted-foreground";

/** The small pill button a section heading carries (+ New signal, + Add). */
export const headingButtonCls =
  "inline-flex h-8 items-center gap-1.5 rounded-full border border-border/60 bg-background px-3 text-[12.5px] font-medium text-foreground " +
  "transition-colors duration-fast hover:bg-hover disabled:opacity-40 [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-muted-foreground";

/** A card's empty state: a quiet icon, one line, and the action that fills it. */
export function SettingsEmpty({ icon, title, children }: { icon: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <SettingsIcon className="h-10 w-10 bg-muted/50">{icon}</SettingsIcon>
      <p className="text-[13.5px] text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

/** The 32px field the rows use. */
export const fieldCls =
  "h-8 w-full min-w-0 rounded-lg border border-border/70 bg-card px-2.5 text-[13px] text-foreground outline-none " +
  "transition-colors duration-fast placeholder:text-muted-foreground/45 focus:border-foreground/25 disabled:opacity-60 sm:w-[260px]";

/** The small 28×16 switch of the boards, on the shared Switch primitive. */
export const smallSwitchCls =
  "h-4 w-7 border-0 px-0.5 [&>span]:h-3 [&>span]:w-3 [&>span]:shadow-none [&>span]:data-[state=checked]:translate-x-3";

/** A form section after Twenty's Profile (GET-1158): a heading, an optional grey line, then the
 *  field itself at full width rather than squeezed into a row. */
export function SettingsField({ title, hint, children, className }: {
  title: ReactNode; hint?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={cn("mb-11 last:mb-0", className)}>
      <h2 className={sectionTitleCls}>{title}</h2>
      {hint && <p className={sectionHintCls}>{hint}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** A choice from a short list inside a SettingsField (Language, GET-1216): the shared Select at the
 *  36px field height, 260px wide. */
export function SettingsSelect<V extends string>({ value, onChange, options, label, disabled }: {
  value: V; onChange: (v: V) => void; options: { value: V; label: ReactNode }[]; label: string; disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as V)} disabled={disabled}>
      <SelectTrigger
        aria-label={label}
        className="h-9 w-full max-w-[260px] rounded-lg bg-card px-3 text-[13px] focus:ring-0 focus:ring-offset-0 focus:border-foreground/30"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/** The full-width 36px input of a SettingsField. */
export const wideFieldCls =
  "h-9 w-full min-w-0 rounded-lg border border-border/70 bg-card px-3 text-[13px] text-foreground outline-none " +
  "transition-colors duration-fast placeholder:text-muted-foreground/45 focus:border-foreground/25 disabled:cursor-default disabled:bg-muted/40 disabled:text-muted-foreground";

// ── Tables and plain cards (GET-1158). Every settings table — Members, Skills, API keys, Invoices,
// Data model — is a SettingsGroup (`bodyClassName="overflow-x-auto"`) holding a table drawn with these,
// so the header band, the 20px gutters and the row height match the rows above them.
export const settingsTableCls = "w-full border-collapse text-[13px] [&>tbody>tr:last-child>td]:border-b-0";
export const settingsThCls = "h-10 whitespace-nowrap border-b border-border/60 bg-muted/30 px-5 text-left text-[12px] font-medium text-muted-foreground";
export const settingsTdCls = "h-[52px] border-b border-border/50 px-5 text-[13px] text-ink-2";
export const settingsTrCls = "transition-colors duration-fast hover:bg-hover/60";
/** A card with no rows of its own (a chart, a diagram, stats): the same edge as SettingsGroup's. */
export const settingsCardCls = "overflow-hidden rounded-xl border border-border/70 bg-card";

/** A detail page's head (GET-1158): the way back ("Groups / Customers"), then the thing's tile, name,
 *  one muted line and its actions. Data model's objects, Extraction's groups and Endpoints use it. */
export function SettingsDetailHead({ parent, onBack, title, icon, tile, meta, badge, actions }: {
  parent: string; onBack: () => void; title: ReactNode; icon?: ReactNode;
  /** In place of the icon tile: a tile of its own (an app's coloured one). */
  tile?: ReactNode; meta?: ReactNode; badge?: ReactNode; actions?: ReactNode;
}) {
  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-5 flex items-center gap-1.5 text-[13px]">
        <button type="button" onClick={onBack} className="text-muted-foreground transition-colors duration-fast hover:text-foreground">{parent}</button>
        <span className="text-muted-foreground/60">/</span>
        <span className="truncate text-foreground">{title}</span>
      </nav>
      <div className="mb-9 flex items-center gap-3.5">
        {tile ?? (icon && <SettingsIcon className="h-10 w-10 text-foreground/80">{icon}</SettingsIcon>)}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-[19px] font-semibold tracking-[-0.015em] text-foreground">{title}</h1>
            {badge}
          </div>
          {meta && <p className="truncate text-[12.5px] text-muted-foreground">{meta}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
    </>
  );
}

// ── Choices and images (GET-1231, Branding). Kept here so the next page with a short choice, a
// colour or an image slot draws it the same way.

/** Two to four mutually exclusive options, in a row's control slot (Sidebar: Light / Tinted / Dark). */
export function SettingsSegmented<V extends string>({ value, onChange, options, label }: {
  value: V; onChange: (v: V) => void; options: { value: V; label: string }[]; label: string;
}) {
  return <SegmentedControl aria-label={label} value={value} onChange={onChange} options={options} />;
}

/** Several values picked from a short list, as toggle chips (a rollup's "Only where", GET-1234). */
export function SettingsChips({ value, onChange, options, label }: {
  value: string[]; onChange: (v: string[]) => void; options: string[]; label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o);
        return (
          <button key={o} type="button" aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== o) : [...value, o])}
            className={cn("inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[12.5px] transition-colors duration-fast",
              on ? "border-primary/40 bg-primary/10 text-foreground" : "border-border/70 bg-card text-muted-foreground hover:bg-hover")}>
            {on && <Check className="h-3 w-3" />}{o}
          </button>
        );
      })}
    </div>
  );
}

/** A row of colour swatches; the chosen one carries a check in the colour's own contrast. */
export function SettingsSwatches({ value, onChange, colors, label, onColor }: {
  value: string | null; onChange: (hex: string) => void; colors: readonly string[]; label: string;
  /** The tick's colour on a swatch (black or white). */
  onColor: (hex: string) => string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      {colors.map((c) => {
        const on = value?.toLowerCase() === c.toLowerCase();
        return (
          <button
            key={c} type="button" role="radio" aria-checked={on} aria-label={c} title={c}
            onClick={() => onChange(c)}
            className={cn(
              "flex h-6 w-6 items-center justify-center rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)] transition-transform duration-fast hover:scale-110",
              on && "ring-2 ring-foreground/70 ring-offset-2 ring-offset-card",
            )}
            style={{ backgroundColor: c }}
          >
            {on && <Check className="h-3.5 w-3.5" style={{ color: onColor(c) }} strokeWidth={2.5} />}
          </button>
        );
      })}
    </div>
  );
}

/** An image slot: the image on its tile (a white plate, or a dark tile, when asked). */
export function SettingsImage({ src, alt = "", square, plate, dark, fallback }: {
  src: string | null; alt?: string; square?: boolean; plate?: boolean;
  /** A dark tile, for an image meant for dark mode. */
  dark?: boolean; fallback?: ReactNode;
}) {
  return (
    <span className={cn(
      "flex h-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/70",
      square ? "w-10" : "w-24 px-2",
      dark ? "bg-[hsl(60_2.4%_8%)]" : plate ? "bg-white" : "bg-card",
    )}>
      {src ? <img src={src} alt={alt} className="max-h-7 max-w-full object-contain" /> : fallback}
    </span>
  );
}

// ── Numbers, meters and charts (GET-1447, Billing and Usage). Monochrome on purpose: the foreground
// colour carries the data, amber and red only say "low" and "stopped".

/** A headline number with its label above and an optional quiet line under it ("$23.40 spent"). */
export function SettingsStat({ label, value, sub, size = "md", className }: {
  label: ReactNode; value: ReactNode; sub?: ReactNode; size?: "md" | "lg"; className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <span className="text-[12.5px] text-muted-foreground">{label}</span>
      <span className={cn("font-semibold tabular-nums tracking-[-0.02em] text-foreground", size === "lg" ? "text-[34px] leading-[1.1]" : "text-[20px] leading-tight")}>{value}</span>
      {sub && <span className="text-[12.5px] tabular-nums text-muted-foreground">{sub}</span>}
    </div>
  );
}

/** Stats side by side in one card, a hairline between them; they stack on a phone. */
export function SettingsStats({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid grid-cols-1 divide-y divide-border/60 sm:auto-cols-fr sm:grid-flow-col sm:divide-x sm:divide-y-0", "[&>*]:px-5 [&>*]:py-4", className)}>
      {children}
    </div>
  );
}

/** A thin bar for how much of a balance is used. `tone` low turns it amber, stopped red. */
export function SettingsMeter({ pct, tone = "ok", label }: { pct: number; tone?: "ok" | "low" | "stopped"; label: string }) {
  const v = Math.max(0, Math.min(100, pct));
  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v}
      className="block h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <span className={cn("block h-full rounded-full transition-[width] duration-500",
        tone === "stopped" ? "bg-risk" : tone === "low" ? "bg-amber-500" : "bg-foreground")} style={{ width: `${v}%` }} />
    </span>
  );
}

/** A small label pill: Current, Trial, Paused, Connected. */
export function SettingsBadge({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "positive" | "warning" | "risk" | "solid" }) {
  return (
    <span className={cn("inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-md px-2 text-[11.5px] font-medium",
      tone === "muted" && "bg-muted text-muted-foreground",
      tone === "positive" && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
      tone === "warning" && "bg-amber-500/10 text-amber-700 dark:text-amber-400",
      tone === "risk" && "bg-risk/10 text-risk",
      tone === "solid" && "bg-foreground text-background")}>
      {children}
    </span>
  );
}

/** Daily bars: one bar per value, the foreground colour, hover for the day. Monochrome. */
export function SettingsBars({ data, format, height = 168, label }: {
  data: { key: string; label: string; value: number }[]; format: (v: number) => string; height?: number; label: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(0, ...data.map((d) => d.value));
  const top = max > 0 ? max * 1.1 : 1;
  const tick = Math.max(1, Math.ceil(data.length / 6));
  return (
    <div className="relative px-5 pb-4 pt-5">
      <div role="img" aria-label={label} className="flex items-end gap-[3px]" style={{ height }}
        onMouseLeave={() => setHover(null)}>
        {data.map((d, i) => (
          <div key={d.key} className="flex h-full min-w-0 flex-1 items-end" onMouseEnter={() => setHover(i)}>
            <span className={cn("block w-full rounded-[3px] bg-foreground transition-opacity duration-fast",
              hover !== null && hover !== i ? "opacity-30" : "opacity-85", d.value === 0 && "bg-muted opacity-100")}
              style={{ height: d.value > 0 ? `${Math.max(2, (d.value / top) * 100)}%` : "2px" }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-[3px] text-[10.5px] text-muted-foreground/80">
        {data.map((d, i) => (
          <span key={d.key} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">{i % tick === 0 ? d.label : ""}</span>
        ))}
      </div>
      {hover !== null && data[hover] && (
        <div className="pointer-events-none absolute right-5 top-3 rounded-lg border border-border bg-background px-2.5 py-1.5 text-[12px] shadow-md">
          <span className="text-muted-foreground">{data[hover].label}</span>
          <span className="ml-2 font-medium tabular-nums text-foreground">{format(data[hover].value)}</span>
        </div>
      )}
    </div>
  );
}

/** Two or three mutually exclusive options as cards, each with an icon and a short name. */
export function SettingsChoice<V extends string>({ value, onChange, options, label, disabled }: {
  value: V; onChange: (v: V) => void; label: string; disabled?: boolean;
  options: { value: V; label: ReactNode; icon?: ReactNode; hint?: ReactNode; disabled?: boolean }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} disabled={disabled || o.disabled}
            onClick={() => onChange(o.value)}
            className={cn("flex items-center gap-3 rounded-lg border px-4 py-3 text-left transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-50",
              on ? "border-foreground/60 bg-muted/40" : "border-border/70 bg-card hover:bg-hover")}>
            {o.icon && <SettingsIcon>{o.icon}</SettingsIcon>}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[13.5px] font-medium text-foreground">{o.label}</span>
              {o.hint && <span className="text-[12.5px] text-muted-foreground">{o.hint}</span>}
            </span>
            <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border", on ? "border-foreground bg-foreground" : "border-border")}>
              {on && <span className="h-1.5 w-1.5 rounded-full bg-background" />}
            </span>
          </button>
        );
      })}
    </div>
  );
}
