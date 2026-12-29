import { useState, type ReactNode } from "react";
import {
  User, Bell, Shield, ShieldCheck, Plug, Users, Webhook, KeyRound, FolderGit2, Slack, SlidersHorizontal,
  Atom, Brain, Sparkles, CalendarClock, Building2, Cpu, History, PieChart, Activity, CreditCard, Tags, Wrench, Zap, ScrollText,
  ChevronDown, ScanText, Server, Inbox, Waypoints, CircleUser, Gauge, WandSparkles, Radar, LockKeyhole, type LucideIcon} from "lucide-react";
import { cn } from "@/lib/utils";
import { useT, type TKey } from "@/i18n";
import { groupNav, type SettingsNavItem } from "./settingsNav";
import { RAIL_STROKE, railActive, railGroupLabel, railIcon, railIconActive, railIdle, railLabel, railLabelActive } from "@/components/shell/rail";

// Settings in the app sidebar (GET-1154, after GET-625's rail): the sidebar's Settings tab shows
// these groups where Home and Company Brain show their rows. A page with more than one view gets
// SettingsTabs on top, under the breadcrumb.

const ICONS: Record<string, LucideIcon> = {
  preferences: SlidersHorizontal, profile: CircleUser, capture: Radar, notifications: Bell, security: Shield, review: Inbox,
  integrations: Plug, webhooks: Webhook, "import-history": History, "team-skills": Sparkles, "api-keys": KeyRound, repo: FolderGit2, repository: FolderGit2, approvals: ShieldCheck, config: Slack,
  memory: Atom, skills: Sparkles, sequences: CalendarClock, extraction: ScanText, instance: Server,
  context: Brain, signals: Zap, general: Building2, permissions: LockKeyhole, members: Users, "activity-log": ScrollText, models: Cpu, changes: History, spend: PieChart, adoption: Activity, billing: CreditCard, "billing-usage": CreditCard,
  categories: Tags, admin: Wrench, "data-model": Waypoints,
  usage: Gauge, "ai-models": Cpu, ai: WandSparkles, inference: WandSparkles, "inference-logs": ScrollText,
};
// A tab whose icon differs from its rail row's (none since Integrations became one page, GET-1934).
const TAB_ICONS: Record<string, LucideIcon> = {};

const activeRow = cn(railActive, railLabelActive);
const FOLD_KEY = "root.settings.folded";
const idleRow = cn(railIdle, railLabel);

/** The settings groups, drawn in the sidebar's own row language. */
export function SettingsNavList({ items, active, onSelect, collapsed = false, withTip }: {
  items: SettingsNavItem[];
  /** The rail row to light (a tab lights its page). */
  active: string;
  onSelect: (item: SettingsNavItem) => void;
  collapsed?: boolean;
  withTip?: (node: ReactNode, label: string) => ReactNode;
}) {
  const t = useT();
  const tip = withTip ?? ((n: ReactNode) => n);
  // Each group folds like a dropdown (GET-1158), remembered per browser. A folded group still
  // shows the row you are on, so where you are never disappears.
  const [folded, setFolded] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]") as string[]); } catch { return new Set(); }
  });
  const toggle = (group: string) => setFolded((prev) => {
    const next = new Set(prev);
    if (next.has(group)) next.delete(group); else next.add(group);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...next])); } catch { /* private window */ }
    return next;
  });
  return (
    <nav aria-label={t("settings.rail.label")} className="flex flex-col gap-0.5">
      {groupNav(items).map((g, gi) => {
        const open = collapsed || !folded.has(g.group);
        const rows = open ? g.items : g.items.filter((it) => it.id === active);
        const listId = `settings-group-${g.group.toLowerCase()}`;
        return (
        <div key={g.group} className="flex flex-col gap-0.5">
          {collapsed
            ? gi > 0 && <div className="mx-2 my-3 border-t border-hairline" />
            : (
              <div className={cn("pb-1", gi === 0 ? "pt-3" : "pt-5")}>
                <button type="button" onClick={() => toggle(g.group)} aria-expanded={open} aria-controls={listId}
                  className={cn("group flex w-full items-center justify-between rounded-md px-2 py-0.5 transition-colors duration-fast hover:text-foreground", railGroupLabel)}>
                  {t(`settings.groups.${g.group}` as TKey, { defaultValue: g.group })}
                  <ChevronDown className={cn("h-3 w-3 opacity-50 transition-[transform,opacity] duration-fast group-hover:opacity-100", !open && "-rotate-90 opacity-70")} strokeWidth={2} />
                </button>
              </div>
            )}
          <div id={listId} className="flex flex-col gap-0.5">
          {rows.map((it) => {
            const on = it.id === active;
            const Icon = ICONS[it.id] ?? User;
            return (
              <div key={it.id}>
                {tip(
                  <button
                    type="button"
                    onClick={() => onSelect(it)}
                    aria-current={on ? "page" : undefined}
                    aria-label={collapsed ? it.label : undefined}
                    className={cn(
                      "group flex w-full items-center rounded-lg text-left text-[13px] leading-tight transition-colors duration-fast",
                      collapsed ? "justify-center px-0 py-[8px]" : "gap-2.5 px-2 py-[7px]",
                      on ? activeRow : idleRow,
                    )}
                  >
                    <Icon className={cn("h-[15px] w-[15px] shrink-0", on ? railIconActive : railIcon)} strokeWidth={RAIL_STROKE} />
                    {!collapsed && <span className="min-w-0 flex-1 truncate">{it.label}</span>}
                  </button>,
                  it.label,
                )}
              </div>
            );
          })}
          </div>
        </div>
        );
      })}
    </nav>
  );
}

/** A tab row under the top bar: left-aligned with the page, an underline on the open tab. Every
 *  settings tab row is this one (the nav's tabs, Data model's views, an installed app's tabs). */
export function SettingsTabBar<T extends string>({ tabs, active, onSelect, label }: {
  tabs: { id: T; label: string; icon?: LucideIcon }[];
  active: T;
  onSelect: (id: T) => void;
  label?: string;
}) {
  const tr = useT();
  return (
    <div role="tablist" aria-label={label ?? tr("settings.rail.views")} className="flex shrink-0 gap-1 overflow-x-auto border-b border-hairline px-2 sm:px-[30px]">
      {tabs.map((t) => {
        const on = t.id === active;
        const Icon = t.icon;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onSelect(t.id)}
            className={cn(
              "relative flex h-10 items-center gap-1.5 whitespace-nowrap px-2.5 text-[13px] transition-colors duration-fast",
              on ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {Icon && <Icon className="h-[14px] w-[14px] shrink-0" strokeWidth={RAIL_STROKE} />}
            {t.label}
            {on && <span aria-hidden className="absolute inset-x-1 -bottom-px h-[1.5px] rounded-full bg-foreground" />}
          </button>
        );
      })}
    </div>
  );
}

/** A page's views from the nav (rows with `page:`), as the tab bar. */
export function SettingsTabs({ tabs, active, onSelect }: {
  tabs: SettingsNavItem[];
  active: string;
  onSelect: (item: SettingsNavItem) => void;
}) {
  return (
    <SettingsTabBar
      tabs={tabs.map((t) => ({ id: t.id, label: t.tabLabel ?? t.label, icon: TAB_ICONS[t.id] ?? ICONS[t.id] ?? User }))}
      active={active}
      onSelect={(id) => { const t = tabs.find((x) => x.id === id); if (t) onSelect(t); }}
    />
  );
}
