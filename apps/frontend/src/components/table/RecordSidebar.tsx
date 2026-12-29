// Secondary sidebar for Companies & People: matches Inbox, Brain, and Data model (248px, bg-rail,
// h-12 header + PanelLeftClose, h-8 Search, inline Filter/Sort/Options tools, Quick filters, Saved views).
import { useState, type ReactNode } from "react";
import { Activity, Building2, CircleDashed, Globe, Lock, PanelLeftClose, PanelLeftOpen, Search, UserRound, X } from "lucide-react";
import type { RecordFilter } from "@/lib/fieldsModel";
import type { useListViews } from "@/hooks/useSavedViews";
import { cn } from "@/lib/utils";

type Props = {
  kind: "companies" | "people";
  label: string;
  count?: number | null;
  search?: string;
  onSearch?: (q: string) => void;
  searchPlaceholder?: string;
  tools?: ReactNode;
  filters: RecordFilter[];
  setFilters: (filters: RecordFilter[]) => void;
  views: ReturnType<typeof useListViews>;
  proposedActive?: boolean;
  proposedCount?: number;
  onSelectProposed?: () => void;
  onSelectAll?: () => void;
};

const navRowCls =
  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors duration-fast";

export function RecordSidebar({
  kind,
  label,
  count,
  search,
  onSearch,
  searchPlaceholder,
  tools,
  filters,
  setFilters,
  views,
  proposedActive = false,
  proposedCount = 0,
  onSelectProposed,
  onSelectAll,
}: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const companies = kind === "companies";
  const Icon = companies ? Building2 : UserRound;
  const quick = [
    { key: "activity", type: "date", op: "not_empty", label: "With activity", icon: Activity },
    { key: "activity", type: "date", op: "empty", label: "No activity", icon: CircleDashed },
    {
      key: companies ? "website" : "company",
      type: "text",
      op: "empty",
      label: companies ? "Missing website" : "Missing company",
      icon: companies ? Globe : Building2,
    },
    {
      key: companies ? "industry" : "title",
      type: "text",
      op: "empty",
      label: companies ? "Missing industry" : "Missing job title",
      icon: CircleDashed,
    },
  ] as const;

  if (collapsed) {
    return (
      <aside aria-label={label} className="hidden w-11 shrink-0 flex-col items-center border-r border-hairline bg-rail pt-2.5 md:flex">
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label={`Expand ${label} sidebar`}
          title={`Expand ${label} sidebar`}
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
        >
          <PanelLeftOpen className="size-4" />
        </button>
      </aside>
    );
  }

  return (
    <aside aria-label={label} className="hidden h-full w-[248px] shrink-0 flex-col border-r border-hairline bg-rail md:flex">
      {/* Header matching Inbox, Brain & Data model */}
      <div className="flex h-12 items-center gap-1 px-3">
        <span className="flex flex-1 items-center gap-2 px-1 text-[13px] font-medium text-foreground">
          <Icon className="size-4 text-muted-foreground" strokeWidth={1.6} aria-hidden />
          {companies ? "Companies" : "People"}
        </span>
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          aria-label={`Collapse ${label} sidebar`}
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
        >
          <PanelLeftClose className="size-4" />
        </button>
      </div>

      {/* Search right in the sidebar (matching Inbox, Brain & Data model) */}
      {onSearch && (
        <div className="px-3 pb-2">
          <label className="flex h-8 items-center gap-2 rounded-md border border-border/70 bg-background px-2 text-[13px] focus-within:border-foreground/30">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              value={search ?? ""}
              onChange={(e) => onSearch(e.target.value)}
              placeholder={searchPlaceholder ?? "Search"}
              aria-label={searchPlaceholder ?? "Search"}
              className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => onSearch("")}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            )}
          </label>
        </div>
      )}

      {/* Compact Filter / Sort / Options controls right in the sidebar */}
      {tools && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2.5">
          {tools}
        </div>
      )}

      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
        <div className="flex flex-col gap-px">
          <button
            type="button"
            aria-pressed={!proposedActive && !views.active && !filters.length}
            onClick={() => {
              onSelectAll?.();
              views.onPick(null);
            }}
            className={cn(
              navRowCls,
              !proposedActive && !views.active && !filters.length ? "bg-hover font-medium text-foreground" : "text-ink-2 hover:bg-hover/60",
            )}
          >
            <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.6} />
            <span className="flex-1 truncate">{label}</span>
            {count != null && <span className="text-[12px] tabular-nums text-muted-foreground">{count.toLocaleString()}</span>}
          </button>
          {onSelectProposed && (
            <button
              type="button"
              aria-pressed={proposedActive}
              onClick={onSelectProposed}
              className={cn(
                navRowCls,
                proposedActive ? "bg-hover font-medium text-foreground" : "text-ink-2 hover:bg-hover/60",
              )}
            >
              <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
                <span
                  className={cn(
                    "size-2 rounded-full",
                    proposedCount > 0 ? "bg-amber-500" : "bg-muted-foreground/35",
                  )}
                />
              </span>
              <span className="flex-1 truncate">Proposed</span>
              {proposedCount > 0 && (
                <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-amber-700 dark:text-amber-400">
                  {proposedCount}
                </span>
              )}
            </button>
          )}
        </div>

        <section className="mt-4">
          <h2 className="px-2 pb-1 text-[11px] font-medium text-muted-foreground/75">Quick filters</h2>
          <div className="flex flex-col gap-px">
            {quick.map(({ label: qLabel, icon: Glyph, ...filter }) => {
              const active = filters.some((f) => f.key === filter.key && f.op === filter.op);
              const rest = filters.filter((f) => f.key !== filter.key || (f.op !== "empty" && f.op !== "not_empty"));
              return (
                <button
                  key={qLabel}
                  type="button"
                  aria-pressed={!proposedActive && active}
                  onClick={() => {
                    onSelectAll?.();
                    setFilters(active ? rest : [...rest, filter]);
                  }}
                  className={cn(
                    navRowCls,
                    !proposedActive && active ? "bg-hover font-medium text-foreground" : "text-ink-2 hover:bg-hover/60",
                  )}
                >
                  <Glyph className={cn("size-3.5 shrink-0", active ? "text-[#066B39]" : "text-muted-foreground")} strokeWidth={1.6} />
                  <span className="flex-1 truncate">{qLabel}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="mt-4">
          <h2 className="px-2 pb-1 text-[11px] font-medium text-muted-foreground/75">Saved views</h2>
          <div className="flex flex-col gap-px">
            {views.views.map((v) => {
              const Glyph = v.visibility === "private" ? Lock : Globe;
              const active = views.active?.id === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={!proposedActive && active}
                  onClick={() => {
                    onSelectAll?.();
                    views.onPick(v);
                  }}
                  className={cn(
                    navRowCls,
                    !proposedActive && active ? "bg-hover font-medium text-foreground" : "text-ink-2 hover:bg-hover/60",
                  )}
                >
                  <Glyph className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.6} />
                  <span className="flex-1 truncate">{v.name}</span>
                </button>
              );
            })}
            {!views.views.length && (
              <p className="px-2 py-1 text-[12px] leading-5 text-muted-foreground">No saved views yet.</p>
            )}
          </div>
        </section>
      </nav>
    </aside>
  );
}
