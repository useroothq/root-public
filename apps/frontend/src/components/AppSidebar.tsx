import React, { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { VersionWidget } from "@/components/VersionWidget";
import {
  Home as HomeIcon,
  Inbox,
  ListChecks,
  Search,
  PanelLeft,
  Building2,
  Workflow,
  UserRound,
  Layers,
  Brain,
  Database,
  ChevronRight,
  Settings as SettingsIcon,
  LogOut,
  Sun,
  Moon,
  Monitor,
  Check,
  SquareTerminal,
  UserPlus,
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useTheme } from "@/contexts/ThemeContext";
import { usePlan } from "@/hooks/usePlan";
import { InviteMemberButton } from "@/components/InviteMemberButton";
import { LogsRow } from "@/components/logdrawer/LogsRow";
import { useLogs } from "@/components/logdrawer/logsState";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { NavLink } from "@/components/NavLink";
import { useAuth } from "@/contexts/AuthContext";
import { SidebarWorkspaceSelector } from "@/components/SidebarWorkspaceSelector";
import { usePref } from "@/hooks/usePref";
import { useFields } from "@/hooks/useFields";
import { objectIcon } from "@/components/table/fieldIcons";
import { RAIL_STROKE, RAIL_TINT, railActive, railGroupLabel, railIcon, railIconActive, railIdle, railLabel, railLabelActive, railRow } from "@/components/shell/rail";
import { UserAvatar } from "@/components/ui/character-avatar";
import { useT, type TKey } from "@/i18n";
import { PLAYS_COMING_SOON } from "@/lib/comingSoon";

type NavItem = { title: string; url: string; icon: React.ElementType; end?: boolean; children?: NavItem[]; action?: React.ReactNode };

/** `settings`: the settings groups, drawn in place of the space's rows while Settings is open
 *  (GET-1154). Settings mounts the sidebar itself and hands them in; given the sidebar's
 *  collapsed state and tooltip so the rows collapse with it. */

/** The Database group (workspace tables) is hidden from the sidebar for now (Bennet, 2026-11-17). */
const SHOW_DATABASE = false;
/** Artifacts and Tasks are hidden from the sidebar for now, to keep the app to one job
 *  (Bennet, 2026-11-22, GET-1489). Nothing is removed: both pages still open at their own URLs,
 *  the docs still describe Artifacts, and each comes back by flipping its flag. */
export const SHOW_ARTIFACTS = false;
export const SHOW_TASKS = false;
export type SidebarSettingsSlot = (ctx: { collapsed: boolean; withTip: (node: React.ReactNode, label: string) => React.ReactNode }) => React.ReactNode;

const NAV_KEYS: Record<string, TKey> = {
  "/companies": "shell.nav.companies",
  "/contacts": "shell.nav.people",
  "/": "shell.nav.home",
  "/memory": "shell.nav.memory",
  // No "/brain" key: that row is named after the workspace, not translated (GET-1495).
  "/graph": "shell.nav.graph",
  "/wiki": "shell.nav.wiki",
  "/workflows": "shell.nav.workflows",
};

export function AppSidebar({ settings }: { settings?: SidebarSettingsSlot } = {}) {
  const { userData } = useAuth();
  const t = useT();
  const navTitle = (item: { title: string; url: string }) => (NAV_KEYS[item.url] ? t(NAV_KEYS[item.url]) : item.title);
  const location = useLocation();
  const navigate = useNavigate();

  // Custom (teams) plan gets the full in-app nav; everyone else is on the Core (plugin)
  // plan — Install + Workflows instead of Home + Chat, and no in-app agent.
  const { selfHosted, can } = usePlan();
  const settingsSpace = location.pathname.startsWith("/settings");
  // GET-1364: the Relationships group (Organizations, Contacts, Pipeline, custom objects) is hidden
  // from the rail for now; its routes still open by link. Home is a row; the Workspace group keeps its
  // foldable heading.
  // The main rail (Bennet, 2026-11-20, GET-1456): Home, Inbox, then
  // the Brain group: the workspace's own name (GTM Brain), then Companies and People. No Deals; Database,
  // Tasks and Artifacts stay hidden (GET-1489); Skills live inside Artifacts.
  const navItems: NavItem[] = [
    { title: "Home", url: "/", icon: HomeIcon, end: true },
    // Who to go back to, and why (GET-1399).
    { title: "Inbox", url: "/inbox", icon: Inbox },
    ...(SHOW_TASKS && can("tasks") ? [{ title: "Tasks", url: "/tasks", icon: ListChecks }] : []),
  ];
  // The Build group (GET-1612), under Brain and folding: what you build GTM systems on. The Data model
  // (GET-1617): every table the workspace has and its records, built-in, its own and synced; Plays
  // moved down from the top rows.
  const buildItems: NavItem[] = [
    { title: "Data model", url: "/data", icon: Database },
    ...(can("automations") ? [{ title: "Plays", url: "/workflows", icon: Workflow,
      // Behind Coming soon for now (GET-1658): the row stays, tagged, and opens the Coming soon page.
      action: PLAYS_COMING_SOON ? <span className="pointer-events-none rounded-full border border-border px-1.5 py-px text-[10.5px] leading-[16px] text-muted-foreground">Soon</span> : undefined }] : []),
  ];
  const [buildOpen, setBuildOpen] = usePref<boolean>("sidebar.build.open", true, (v): v is boolean => typeof v === "boolean");
  // The group is headed "Brain" and the row inside it carries the workspace's own company name
  // (Bennet, 2026-11-22, GET-1495) — the reverse of GET-1489, which headed the group with the
  // company name and called the row "Brain". The rail's top selector names the TEAM, so no two
  // lines say the same thing.
  const workspaceLabel: string = userData?.workspace?.name?.trim() || "Workspace";
  const workspaceItems: NavItem[] = [
    // The GTM Brain (GET-1400): opening it opens its own panel next to this rail (GET-1410).
    // The row is named after the workspace, under a group headed "Brain" (GET-1495).
    { title: workspaceLabel, url: "/brain", icon: Brain },
    // Companies and People live in the Brain group, right under the brain row: no separate
    // foldable Companies group any more (Bennet, 2026-11-25).
    { title: "Companies", url: "/companies", icon: Building2 },
    { title: "People", url: "/contacts", icon: UserRound },
    ...(SHOW_ARTIFACTS && (can("knowledge") || can("dashboards")) ? [{ title: "Artifacts", url: "/artifacts", icon: Layers }] : []),
  ];
  const { signOut } = useAuth();
  const { mode, setMode } = useTheme();
  // Database (GET-1372): the workspace's own tables (objects other than the built-in organizations,
  // contacts and deals), e.g. what a workflow saves rows to. Always shown (Bennet, 2026-11-16): with no
  // tables yet it says so, since tables are made by your agent's workflows, not here.
  const fieldsState = useFields();
  const databaseItems: NavItem[] = (can("accounts") ? fieldsState.data?.object_list ?? [] : [])
    .filter((o) => !o.standard && !o.archived_at && !["company", "companies", "organization", "organizations", "person", "contact", "contacts", "deal", "deals"].includes(o.key))
    .map((o) => ({ title: o.plural || o.label, url: `/objects/${o.key}`, icon: objectIcon(o.icon) }));
  const [databaseOpen, setDatabaseOpen] = usePref<boolean>("sidebar.database.open", true, (v): v is boolean => typeof v === "boolean");

  // A choice you made sticks. With no choice yet, a narrow window starts collapsed: the open rail
  // is 232px, which on a phone leaves the page about a third of the screen.
  const [storedCollapsed, setCollapsed] = useState(() => {
    const narrow = typeof window !== "undefined" && window.innerWidth < 900;
    try {
      const v = localStorage.getItem("root.sidebar.collapsed");
      return v === null ? narrow : v === "1";
    } catch { return narrow; }
  });
  // In the GTM Brain the rail folds to icons so the Brain panel has the room (GET-1410), without
  // touching your own choice; the toggle opens it for as long as you stay, and leaving puts it back.
  const inBrain = location.pathname === "/brain" || (location.pathname.startsWith("/brain/") && !location.pathname.startsWith("/brain/setup"));
  const [brainWide, setBrainWide] = useState(false);
  useEffect(() => { if (!inBrain) setBrainWide(false); }, [inBrain]);
  const collapsed = inBrain ? !brainWide : storedCollapsed;
  const toggleCollapsed = () => {
    if (inBrain) { setBrainWide((w) => !w); return; }
    setCollapsed((c) => {
      const next = !c;
      try { localStorage.setItem("root.sidebar.collapsed", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  const openSearch = () => window.dispatchEvent(new CustomEvent("open-command-palette"));

  const isItemActive = (target: string, end?: boolean) => {
    const url = target.split("?")[0];
    // Personal and workspace records share routes, but keep separate navigation states.
    if (["/companies", "/contacts"].includes(url)) {
      const companyTarget = new URLSearchParams(target.split("?")[1]).get("space") === "company";
      const companyCurrent = new URLSearchParams(location.search).get("space") === "company";
      if (companyTarget !== companyCurrent) return false;
    }
    if (end || url === "/") return location.pathname === url;
    return location.pathname === url || location.pathname.startsWith(url + "/");
  };

  // ── Item shells: the ⌘K palette's row language (GET-658, polish round 2; shell/rail.ts). The
  //    rail sits on the warm grey frame; the active row is one flat soft band, the way the palette
  //    marks its highlighted result, with no ring, shadow or bolding. Labels in full ink, icons a
  //    step quieter. Collapsed drops the label and rides a tooltip. ──
  const rowBase = railRow;
  const rowPad = collapsed ? "justify-center px-0 py-[8px]" : "gap-2.5 px-2 py-[7px]";
  const idleBg = railIdle;
  const activeBg = railActive;
  const iconIdle = railIcon;
  const iconActive = railIconActive;
  const labelIdle = railLabel;
  const labelActive = railLabelActive;

  const withTip = (node: React.ReactNode, label: string) =>
    collapsed ? (
      <Tooltip delayDuration={200}>
        <TooltipTrigger asChild>{node}</TooltipTrigger>
        <TooltipContent side="right" sideOffset={8}>{label}</TooltipContent>
      </Tooltip>
    ) : node;

  const renderOpenItem = (item: NavItem) => {
    const active = item.url === "/artifacts" ? ["/artifacts", "/wiki", "/knowledge", "/dashboards"].some(path => isItemActive(path)) : isItemActive(item.url, item.end);
    return (
      <li key={item.url} className={item.action && !collapsed ? "group relative" : undefined}>
        {withTip(
          <NavLink
            to={item.url}
            aria-current={active ? "page" : false}
            end={item.end || item.url === "/"}
            className={`${rowBase} ${rowPad} ${item.action && !collapsed ? "pr-8" : ""} ${active ? activeBg : idleBg}`}
            activeClassName=""
          >
            <item.icon className={`h-[15px] w-[15px] flex-shrink-0 transition-colors ${RAIL_TINT[item.url.split("?")[0]] ?? (active ? iconActive : iconIdle)}`} strokeWidth={RAIL_STROKE} />
            <span className={`truncate text-[13px] leading-tight transition-all duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${collapsed ? "w-0 opacity-0" : "opacity-100"} ${active ? labelActive : labelIdle}`}>{navTitle(item)}</span>
          </NavLink>,
          navTitle(item)
        )}
        {/* A row's own actions (a RevBox's ⋯ menu, GET-997), on the right edge, shown on hover. */}
        {item.action && !collapsed && <div className="absolute right-1 top-[3px]">{item.action}</div>}
        {/* Children hang off a thin guide line under the parent's icon, only while you are in that section. */}
        {item.children && !collapsed && (active || item.children.some((c) => isItemActive(c.url, c.end))) && (
          <ul className="ml-[15px] mt-0.5 flex flex-col gap-0.5 border-l border-hairline pl-1.5">
            {item.children.map((child) => {
              const ca = isItemActive(child.url, child.end);
              return (
                <li key={child.title}>
                  <NavLink to={child.url} className={`${rowBase} ${rowPad} ${ca ? activeBg : idleBg}`} activeClassName="">
                    <child.icon className={`h-[15px] w-[15px] flex-shrink-0 transition-colors ${RAIL_TINT[child.url.split("?")[0]] ?? (ca ? iconActive : iconIdle)}`} strokeWidth={RAIL_STROKE} />
                    <span className={`truncate text-[13px] leading-tight transition-colors ${ca ? labelActive : labelIdle}`}>{navTitle(child)}</span>
                  </NavLink>
                </li>
              );
            })}
          </ul>
        )}
      </li>
    );
  };

  // A plain group heading, no fold (GET-1496); collapsed, a hairline.
  const plainLabel = (text: string) =>
    collapsed ? (
      <div className="mx-2 my-3 border-t border-hairline" />
    ) : (
      <div className="flex items-center pb-1 pl-2 pr-2 pt-5">
        <span className={railGroupLabel}>{text}</span>
      </div>
    );

  // A group heading with a fold chevron that remembers its state; collapsed, a hairline.
  const sectionLabel = (text: string, fold: { open: boolean; toggle: () => void }) =>
    collapsed ? (
      <div className="mx-2 my-3 border-t border-hairline" />
    ) : (
      <div className="group/label flex items-center pb-1 pt-5">
        {/* Label left, fold chevron on the right edge (GET-1630), the way T3 draws "Working ⌄". */}
        <button
          onClick={fold.toggle}
          aria-expanded={fold.open}
          className={`flex flex-1 items-center justify-between rounded-md px-2 py-0.5 transition-colors duration-fast hover:text-foreground ${railGroupLabel}`}
        >
          {text}
          {/* The chevron stays on show while a group is open (GET-1495): hidden until hover, the
              heading read as plain text and nothing said the group folds. Dimmed open, full on hover. */}
          <ChevronRight className={`h-3 w-3 transition-[transform,opacity] duration-fast group-hover/label:opacity-100 ${fold.open ? "rotate-90 opacity-50" : "opacity-70"}`} strokeWidth={2} />
        </button>
      </div>
    );

  const userName = userData?.user?.name || userData?.user?.email?.split("@")[0] || t("shell.account");
  const userEmail = userData?.user?.email || "";



  return (
    <aside
      // THE WIDTH ANIMATES, slowly and on purpose. It used to jump, which reads as a redraw
      // rather than a move — you cannot tell whether the rail closed or the page reloaded.
      // 420ms on a long ease-out: the curve spends most of its time at the end, so it leaves
      // quickly and SETTLES, which is what makes a slow motion read as weight rather than
      // lag. The labels fade over the first half so they are gone before the edge reaches
      // them, rather than being clipped on the way past.
      className={`brand-rail flex h-screen flex-shrink-0 flex-col overflow-hidden bg-rail transition-[width] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
        collapsed ? "w-[52px]" : "w-[232px]"
      }`}
    >
      {/* Header: the workspace's logo and name (one team, one workspace: no picker, GET-1416) + collapse toggle. */}
      <div className={`flex items-center px-2.5 pb-1 pt-2.5 ${collapsed ? "flex-col gap-1.5" : "gap-1"}`}>
        {!collapsed && <div className="min-w-0 flex-1"><SidebarWorkspaceSelector picker={false} /></div>}
        <Tooltip delayDuration={200}>
          <TooltipTrigger asChild>
            <button
              onClick={toggleCollapsed}
              aria-label={collapsed ? t("shell.expandSidebar") : t("shell.collapseSidebar")}
              className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg ${iconIdle} transition-colors duration-fast hover:text-foreground ${idleBg}`}
            >
              <PanelLeft className="h-4 w-4" strokeWidth={RAIL_STROKE} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={8}>{collapsed ? t("shell.expand") : t("shell.collapse")}</TooltipContent>
        </Tooltip>
      </div>
      {collapsed && (
        <div className="flex justify-center px-2 pb-1">
          <SidebarWorkspaceSelector collapsed picker={false} />
        </div>
      )}

      {/* Search — opens the ⌘K command palette (people, accounts, jump-to). */}
      <div className="px-2.5 pb-1 pt-2">
        {collapsed ? (
          <Tooltip delayDuration={200}>
            <TooltipTrigger asChild>
              <button onClick={openSearch} aria-label={t("shell.search")}
                className={`mx-auto flex h-8 w-8 items-center justify-center rounded-lg ${iconIdle} transition-colors duration-fast hover:text-foreground ${idleBg}`}>
                <Search className="h-[15px] w-[15px]" strokeWidth={RAIL_STROKE} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>{t("shell.search")}</TooltipContent>
          </Tooltip>
        ) : (
          // A plain row, like the nav under it (GET-1630): no boxed input. The key shows on hover.
          <button onClick={openSearch}
            className={`${rowBase} ${rowPad} ${idleBg} text-left`}>
            <Search className={`h-[15px] w-[15px] flex-shrink-0 ${iconIdle}`} strokeWidth={RAIL_STROKE} />
            <span className={`flex-1 truncate text-[13px] ${iconIdle} group-hover:text-foreground`}>{t("shell.search")}</span>
            <kbd aria-hidden className="flex-shrink-0 font-sans text-[11px] text-muted-foreground/0 transition-colors duration-fast group-hover:text-muted-foreground">⌘K</kbd>
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 pb-2">
        {settingsSpace ? <>
          {/* Settings draws its own groups; Home stays on top as the way back. */}
          <ul className="flex flex-col gap-0.5 pt-1">{renderOpenItem({ title: "Home", url: "/", icon: HomeIcon, end: true })}</ul>
          {settings?.({ collapsed, withTip })}
        </> : <>
          <nav aria-label="Main" className="pt-1"><ul className="flex flex-col gap-0.5">{navItems.map(i => renderOpenItem(i))}</ul></nav>
          {workspaceItems.length > 0 && plainLabel("Brain")}
          {workspaceItems.length > 0 && <nav aria-label="Brain"><ul className="flex flex-col gap-0.5">{workspaceItems.map(i => renderOpenItem(i))}</ul></nav>}
          {/* Build folds and remembers it; the icon rail always shows its rows. */}
          {sectionLabel("Build", { open: buildOpen || collapsed, toggle: () => setBuildOpen(o => !o) })}
          {(buildOpen || collapsed) && <nav aria-label="Build"><ul className="flex flex-col gap-0.5">{buildItems.map(i => renderOpenItem(i))}</ul></nav>}
          {/* Database is hidden from the sidebar for now (Bennet, 2026-11-17); tables still open at /objects/:key. */}
          {SHOW_DATABASE && can("accounts") && sectionLabel("Database", { open: databaseOpen || collapsed, toggle: () => setDatabaseOpen(o => !o) })}
          {SHOW_DATABASE && can("accounts") && (databaseOpen || collapsed) && (databaseItems.length > 0
            ? <nav aria-label="Database"><ul className="flex flex-col gap-0.5">{databaseItems.map(i => renderOpenItem(i))}</ul></nav>
            : !collapsed && <p className="px-2 pb-1 pt-0.5 text-[12.5px] leading-tight text-muted-foreground">No tables yet</p>)}
        </>}

      </div>

      {/* Self-host version / update status (only renders when self_hosted) */}
      <VersionWidget collapsed={collapsed} />

      {/* FOOT (GET-1630): one line, you on the left and the small tools as icons on the right (invite,
          the Logs drawer), the way T3 ends its rail. Collapsed, they stack. */}
      <div className="px-2.5 pb-3 pt-1">
        {collapsed && <InviteMemberButton collapsed className="mt-1" />}
        {collapsed && !settingsSpace && <LogsRow collapsed />}
        <div className={`mt-1 flex items-center gap-0.5 ${collapsed ? "flex-col" : ""}`}>
          <DropdownMenu>
            {withTip(
              <DropdownMenuTrigger asChild>
                <button
                  aria-label={t("shell.account")}
                  className={`${rowBase} ${collapsed ? "justify-center px-0 py-1.5" : "min-w-0 flex-1 gap-[9px] px-1.5 py-1"} ${idleBg}`}
                >
                  <UserAvatar id={userData?.user?.id} email={userData?.user?.email} name={userName} src={userData?.user?.profile_picture_url} size={24} />
                  {!collapsed && (
                    <span className="truncate text-left text-[13px] leading-tight text-[hsl(var(--rail-ink))]">{userName}</span>
                  )}
                </button>
              </DropdownMenuTrigger>,
              userName
            )}
            <DropdownMenuContent side="top" align="start" sideOffset={6} className="w-56">
              {userEmail && <DropdownMenuLabel className="truncate text-[11.5px] font-normal text-muted-foreground" title={userEmail}>{userEmail}</DropdownMenuLabel>}
              <DropdownMenuItem onSelect={() => navigate("/settings")} className="gap-2 text-[13px]">
                <SettingsIcon className="h-3.5 w-3.5" />{t("shell.nav.settings")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11.5px] font-normal text-muted-foreground">{t("preferences.theme")}</DropdownMenuLabel>
              {([["light", Sun, t("preferences.light")], ["dark", Moon, t("preferences.dark")], ["system", Monitor, t("preferences.system")]] as const).map(([m, Icon, label]) => (
                <DropdownMenuItem key={m} onSelect={(e) => { e.preventDefault(); setMode(m); }} className="gap-2 text-[13px]">
                  <Icon className="h-3.5 w-3.5" /><span className="flex-1">{label}</span>{mode === m && <Check className="h-3.5 w-3.5" />}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => { void signOut().then(() => navigate("/")); }} className="gap-2 text-[13px]">
                <LogOut className="h-3.5 w-3.5" />{t("shell.signOut")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {!collapsed && (
            <InviteMemberButton trigger={(open) => open && (
              <FootIcon label={t("settings.invite.title")} onClick={open}><UserPlus className="h-[15px] w-[15px]" strokeWidth={RAIL_STROKE} /></FootIcon>
            )} />
          )}
          {!collapsed && !settingsSpace && <LogsIcon />}
        </div>
      </div>
    </aside>
  );
}

/** A footer tool: a 28px icon button with a tooltip, pressed when it is on. */
function FootIcon({ label, onClick, pressed, children }: { label: string; onClick: () => void; pressed?: boolean; children: React.ReactNode }) {
  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} aria-pressed={pressed} onClick={onClick}
          className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md transition-colors duration-fast hover:text-foreground ${pressed ? `${railActive} text-foreground` : `${railIcon} ${railIdle}`}`}>
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** The Logs drawer's switch (GET-1155) as a footer icon: pressed while the drawer is open. */
function LogsIcon() {
  const { open, setOpen } = useLogs();
  const t = useT();
  return (
    <FootIcon label={open ? t("logs.hideLogs") : t("logs.showLogs")} pressed={open} onClick={() => setOpen(!open)}>
      <SquareTerminal className="h-[15px] w-[15px]" strokeWidth={RAIL_STROKE} />
    </FootIcon>
  );
}
