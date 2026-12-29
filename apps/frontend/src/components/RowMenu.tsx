import { useState } from "react";
import { Check, ChevronDown, MoreHorizontal } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

export type PersonRelationshipKind =
  | "prospect"
  | "client"
  | "team"
  | "partner"
  | "investor"
  | "network"
  | "vendor";

export const RELATIONSHIP_OPTIONS: {
  value: PersonRelationshipKind;
  label: string;
  shortLabel: string;
  pillCls: string;
  dotCls: string;
}[] = [
  {
    value: "prospect",
    label: "Prospect",
    shortLabel: "Prospect",
    pillCls: "border-border bg-muted/40 text-muted-foreground",
    dotCls: "bg-muted-foreground/60",
  },
  {
    value: "client",
    label: "Client",
    shortLabel: "Client",
    pillCls: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    dotCls: "bg-emerald-500",
  },
  {
    value: "team",
    label: "Team / Internal",
    shortLabel: "Team",
    pillCls: "border-indigo-500/25 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
    dotCls: "bg-indigo-500",
  },
  {
    value: "partner",
    label: "Partner",
    shortLabel: "Partner",
    pillCls: "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    dotCls: "bg-sky-500",
  },
  {
    value: "investor",
    label: "Investor",
    shortLabel: "Investor",
    pillCls: "border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300",
    dotCls: "bg-violet-500",
  },
  {
    value: "network",
    label: "Network",
    shortLabel: "Network",
    pillCls: "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    dotCls: "bg-amber-500",
  },
  {
    value: "vendor",
    label: "Vendor",
    shortLabel: "Vendor",
    pillCls: "border-border bg-card text-muted-foreground/80",
    dotCls: "bg-muted-foreground/40",
  },
];

export const RELATIONSHIP_BY_KIND = Object.fromEntries(
  RELATIONSHIP_OPTIONS.map((o) => [o.value, o]),
) as Record<PersonRelationshipKind, (typeof RELATIONSHIP_OPTIONS)[number]>;

export function normalizeRelationshipKind(raw: string | null | undefined): PersonRelationshipKind | null {
  const k = String(raw ?? "").toLowerCase().trim();
  if (k === "teammate" || k === "team" || k === "internal") return "team";
  if (k === "customer" || k === "client") return "client";
  if (k === "partner") return "partner";
  if (k === "investor") return "investor";
  if (k === "network" || k === "friend" || k === "personal") return "network";
  if (k === "vendor") return "vendor";
  if (k === "prospect") return "prospect";
  return null;
}

/** Compact inline relationship pill + portaled click-to-classify dropdown shared by People and Companies. */
export function RelationshipPill({
  current,
  onChange,
  disabled = false,
}: {
  current: PersonRelationshipKind;
  onChange: (next: PersonRelationshipKind) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const meta = RELATIONSHIP_BY_KIND[current] ?? RELATIONSHIP_BY_KIND.prospect;
  return (
    <span className="inline-block" onClick={(e) => e.stopPropagation()}>
      <Popover open={disabled ? false : open} onOpenChange={(next) => !disabled && setOpen(next)}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            className={cn(
              "inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[11.5px] font-medium transition-colors hover:opacity-85 disabled:cursor-default disabled:opacity-75",
              meta.pillCls,
            )}
          >
            <span className={cn("h-1.5 w-1.5 rounded-full", meta.dotCls)} />
            <span>{meta.shortLabel}</span>
            {!disabled && <ChevronDown className="h-3 w-3 opacity-60" />}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={4} className="w-44 rounded-xl p-1">
          <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">Set relationship</div>
          {RELATIONSHIP_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => { setOpen(false); onChange(opt.value); }}
              className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-hover"
            >
              <span className="flex items-center gap-2">
                <span className={cn("h-1.5 w-1.5 rounded-full", opt.dotCls)} />
                <span>{opt.label}</span>
              </span>
              {current === opt.value && <Check className="h-3.5 w-3.5 text-foreground" />}
            </button>
          ))}
        </PopoverContent>
      </Popover>
    </span>
  );
}

/** Compact 1-click Relationship filter popover shared by People and Companies toolbars. */
export function RelationshipFilterButton({
  value,
  onChange,
  counts,
}: {
  value: PersonRelationshipKind | "all";
  onChange: (next: PersonRelationshipKind | "all") => void;
  counts?: Partial<Record<PersonRelationshipKind, number>>;
}) {
  const [open, setOpen] = useState(false);
  const active = value !== "all" ? RELATIONSHIP_BY_KIND[value] : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] font-medium transition-colors",
            active
              ? active.pillCls
              : "border-border bg-card text-muted-foreground hover:bg-hover hover:text-foreground",
          )}
        >
          {active && <span className={cn("h-1.5 w-1.5 rounded-full", active.dotCls)} />}
          <span>{active ? active.shortLabel : "Relationship"}</span>
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} className="w-48 rounded-xl p-1">
        <button
          type="button"
          onClick={() => { setOpen(false); onChange("all"); }}
          className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-hover"
        >
          <span>All relationships</span>
          {value === "all" && <Check className="h-3.5 w-3.5 text-foreground" />}
        </button>
        <div className="-mx-1 my-1 h-px bg-hairline" />
        {RELATIONSHIP_OPTIONS.map((opt) => {
          const n = counts?.[opt.value] ?? 0;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => { setOpen(false); onChange(opt.value); }}
              className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-hover"
            >
              <span className="flex items-center gap-2">
                <span className={cn("h-1.5 w-1.5 rounded-full", opt.dotCls)} />
                <span>{opt.label}</span>
              </span>
              <span className="flex items-center gap-1.5">
                {n > 0 && <span className="text-[11px] tabular-nums text-muted-foreground">{n}</span>}
                {value === opt.value && <Check className="h-3.5 w-3.5 text-foreground" />}
              </span>
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}

// The quiet row kebab. Handoffs are automatic, so this is the manual layer the model
// can't decide: classify a person or company's relationship (Prospect, Client, Team,
// Partner, Investor, Network, Vendor), share with company, or delete.
export function RowMenu({ onMarkClient, onMarkPersonal, onDelete, isPersonal = false, share, team, relationship }: {
  /** Home's contacts: mark a teammate, in place of client and network. A teammate is never shared. */
  team?: { isTeam: boolean; onChange: (on: boolean) => void };
  /** Unified 7-relationship selector shared by People and Companies. */
  relationship?: { current: PersonRelationshipKind; onChange: (next: PersonRelationshipKind) => void };
  /** Home's lists (GET-1139). A record from the CRM is the company's already, so it has nothing to undo. */
  share?: { shared: boolean; inCrm: boolean; onChange: (on: boolean) => void };
  onMarkClient?: () => void; onMarkPersonal?: (on: boolean) => void; onDelete: () => void; isPersonal?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // The search popup's look: hairline border, 13px rows, the soft hover band.
  const item = "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[13px] text-foreground transition-colors duration-fast hover:bg-hover";
  return (
    <span className="inline-block" onClick={(e) => e.stopPropagation()}>
      <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setConfirming(false); }}>
        <PopoverTrigger asChild>
          <button aria-label={t("records.rowMenu.accountActions")}
            className={`flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/50 transition-colors hover:bg-muted/60 hover:text-foreground ${open ? "bg-muted/60 text-foreground" : "opacity-0 group-hover:opacity-100"}`}>
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" sideOffset={4} className="w-48 rounded-xl p-1">
          {relationship ? (
            <>
              <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">Relationship</div>
              {RELATIONSHIP_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  className={item}
                  onClick={() => { setOpen(false); relationship.onChange(opt.value); }}
                >
                  <span className="flex items-center gap-2">
                    <span className={cn("h-1.5 w-1.5 rounded-full", opt.dotCls)} />
                    <span>{opt.label}</span>
                  </span>
                  {relationship.current === opt.value && <Check className="h-3.5 w-3.5 text-foreground" />}
                </button>
              ))}
              {share && !share.inCrm && relationship.current !== "team" && (
                <>
                  <div className="-mx-1 my-1 h-px bg-hairline" />
                  <button className={item} onClick={() => { setOpen(false); share.onChange(!share.shared); }}>
                    {share.shared ? t("records.rowMenu.undoShare") : t("records.rowMenu.shareWithCompany")}
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              {share && !share.inCrm && !team?.isTeam && <button className={item} onClick={() => { setOpen(false); share.onChange(!share.shared); }}>{share.shared ? t("records.rowMenu.undoShare") : t("records.rowMenu.shareWithCompany")}</button>}
              {share?.inCrm && <div className="px-2 py-1.5 text-[13px] text-muted-foreground">{t("records.rowMenu.inCompanyFromCrm")}</div>}
              {share && !team?.isTeam && <div className="-mx-1 my-1 h-px bg-hairline" />}
              {team && <button className={item} onClick={() => { setOpen(false); team.onChange(!team.isTeam); }}>{team.isTeam ? t("records.rowMenu.removeFromTeam") : t("records.rowMenu.markAsTeam")}</button>}
              {!team && onMarkClient && <button className={item} onClick={() => { setOpen(false); onMarkClient(); }}>{t("records.rowMenu.markAsClient")}</button>}
              {/* Network is reversible (GET-1018): one already in it can be taken back out. */}
              {!team && onMarkPersonal && <button className={item} onClick={() => { setOpen(false); onMarkPersonal(!isPersonal); }}>{isPersonal ? t("records.rowMenu.removeFromNetwork") : t("records.rowMenu.markAsNetwork")}</button>}
            </>
          )}
          <div className="-mx-1 my-1 h-px bg-hairline" />
          {confirming ? (
            <button className="flex w-full items-center rounded-lg px-2 py-1.5 text-left text-[13px] font-medium text-risk transition-colors duration-fast hover:bg-risk/10"
              onClick={() => { setOpen(false); onDelete(); }}>{t("records.rowMenu.confirmDelete")}</button>
          ) : (
            <button className="flex w-full items-center rounded-lg px-2 py-1.5 text-left text-[13px] text-risk transition-colors duration-fast hover:bg-risk/10"
              onClick={() => setConfirming(true)}>{t("records.rowMenu.delete")}</button>
          )}
        </PopoverContent>
      </Popover>
    </span>
  );
}
