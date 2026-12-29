import React, { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { VersionWidget } from "@/components/VersionWidget";
import {
  Home as HomeIcon,
  Inbox,
  Search,
  PanelLeft,
  AudioLines,
  Building2,
  UserRound,
  Users,
  Activity,
  Brain,
  ChevronsUpDown,
  Database,
  FileText,
  MoreHorizontal,
  Share,
  SlidersHorizontal,
  Workflow,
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
import { LivePulsePill, useLivePulse } from "@/components/shell/LivePulse";
import { useActiveRecordCrumb } from "@/components/shell/topBar";
import { SettingsModal } from "@/components/settings/SettingsModal";
import { type SettingsTab } from "@/components/mind/shared";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useTheme } from "@/contexts/ThemeContext";
import { usePlan } from "@/hooks/usePlan";
import { InviteMemberButton } from "@/components/InviteMemberButton";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { NavLink } from "@/components/NavLink";
import { useAuth } from "@/contexts/AuthContext";
import { SidebarWorkspaceSelector, WorkspaceLogo } from "@/components/SidebarWorkspaceSelector";
import { usePref } from "@/hooks/usePref";
import { RAIL_STROKE, RAIL_TINT, railActive, railGroupLabel, railIcon, railIconActive, railIdle, railLabel, railLabelActive, railRow } from "@/components/shell/rail";
import { UserAvatar } from "@/components/ui/character-avatar";
import { BookSetupButton } from "@/components/shell/BookSetupButton";
import { TrialChip } from "@/components/TrialBanner";
import { StarOnGitHubButton } from "@/components/shell/StarOnGitHubButton";
import { useT, type TKey } from "@/i18n";

type NavItem = { title: string; url: string; icon: React.ElementType; end?: boolean; children?: NavItem[]; action?: React.ReactNode };

/** `settings`: the settings groups, drawn in place of the space's rows while Settings is open
 *  (GET-1154). Settings mounts the sidebar itself and hands them in; given the sidebar's
 *  collapsed state and tooltip so the rows collapse with it. */

export type SidebarSettingsSlot = (ctx: { collapsed: boolean; withTip: (node: React.ReactNode, label: string) => React.ReactNode }) => React.ReactNode;

const NAV_KEYS: Record<string, TKey> = {
  "/companies": "shell.nav.companies",
  "/people": "shell.nav.people",
  "/": "shell.nav.home",
  // No "/brain" key: that row is named after the workspace, not translated (GET-1495).
  "/workflows": "shell.nav.workflows",
};

export function AppSidebar({
  settings,
  horizontal = false,
  children,
}: {
  settings?: SidebarSettingsSlot;
  horizontal?: boolean;
  children?: React.ReactNode;
} = {}) {
  const { userData } = useAuth();
  const t = useT();
  const navTitle = (item: { title: string; url: string }) => (NAV_KEYS[item.url] ? t(NAV_KEYS[item.url]) : item.title);
  const location = useLocation();
  const navigate = useNavigate();

  // Custom (teams) plan gets the full in-app nav; everyone else is on the Core (plugin)
  // plan — Install + Workflows instead of Home + Chat, and no in-app agent.
  const { selfHosted, can, onFree } = usePlan();
  // On Free (GET-1869) the Team pages carry a small Team tag; they open the Team panel.
  const TEAM_ROWS = new Set(["/inbox", "/data", "/relationships", "/companies", "/people"]);
  const settingsSpace = location.pathname.startsWith("/settings");
  // GET-1364: the Relationships group (Organizations, Contacts, Pipeline, custom objects) is hidden
  // from the rail for now; its routes still open by link. Home is a row; the Workspace group keeps its
  // foldable heading.
  // The main rail (Bennet, 2026-11-20, GET-1456): Home, Inbox, then
  // the Brain group: the workspace's own name (GTM Brain), then Companies and People.
  const navItems: NavItem[] = [
    { title: "Home", url: "/", icon: HomeIcon, end: true },
    // Signals and personal briefs/pages in one split-view inbox (GET-1946).
    { title: "Inbox", url: "/inbox", icon: Inbox },
  ];
  // Workflows live directly in Home's right sidebar; Data model is hidden from the sidebar for now.
  const buildItems: NavItem[] = [];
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
    { title: "People", url: "/people", icon: UserRound },
  ];
  const { signOut } = useAuth();
  const { mode, setMode } = useTheme();

  // A choice you made sticks. With no choice yet, a narrow window starts collapsed: the open rail
  // is 232px, which on a phone leaves the page about a third of the screen.
  const [storedCollapsed, setCollapsed] = useState(() => {
    const narrow = typeof window !== "undefined" && window.innerWidth < 900;
    try {
      const v = localStorage.getItem("root.sidebar.collapsed");
      return v === null ? narrow : v === "1";
    } catch { return narrow; }
  });
  // In the GTM Brain, Inbox, and Data model the rail folds to icons so the secondary panel has the room (GET-1410, GET-1948),
  // without touching your own choice; the toggle opens it for as long as you stay, and leaving puts it back.
  const inBrain = location.pathname === "/brain" || location.pathname.startsWith("/brain/");
  const inInbox = location.pathname === "/inbox" || location.pathname.startsWith("/inbox/");
  const inData = location.pathname === "/data" || location.pathname.startsWith("/data/");
  const inSplitSpace = inBrain || inInbox || inData;
  const [splitWide, setSplitWide] = useState(false);
  useEffect(() => { if (!inSplitSpace) setSplitWide(false); }, [inSplitSpace]);
  const collapsed = inSplitSpace ? !splitWide : storedCollapsed;
  const toggleCollapsed = () => {
    if (inSplitSpace) { setSplitWide((w) => !w); return; }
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
    if (["/companies", "/people"].includes(url)) {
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
    const active = isItemActive(item.url, item.end);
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
            {onFree && !collapsed && TEAM_ROWS.has(item.url.split("?")[0]) && (
              <span className="ml-auto shrink-0 rounded px-1.5 py-px text-[10.5px] font-medium text-muted-foreground ring-1 ring-hairline">{t("shell.trial.teamBadge")}</span>
            )}
          </NavLink>,
          navTitle(item)
        )}
        {/* A row's own actions (a ⋯ menu, GET-997), on the right edge, shown on hover. */}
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



  const accountTip = horizontal ? (node: React.ReactNode) => node : withTip;
  const accountMenu = (
          <DropdownMenu>
            {accountTip(
              <DropdownMenuTrigger asChild>
                <button
                  aria-label={t("shell.account")}
                  className={horizontal ? "flex size-8 items-center justify-center rounded-full hover:bg-hover" : `${rowBase} ${collapsed ? "justify-center px-0 py-1.5" : "min-w-0 flex-1 gap-[9px] px-1.5 py-1"} ${idleBg}`}
                >
                  <UserAvatar id={userData?.user?.id} email={userData?.user?.email} name={userName} src={userData?.user?.profile_picture_url} size={24} />
                  {!horizontal && !collapsed && (
                    <span className="truncate text-left text-[13px] leading-tight text-[hsl(var(--rail-ink))]">{userName}</span>
                  )}
                </button>
              </DropdownMenuTrigger>,
              userName
            )}
            <DropdownMenuContent side={horizontal ? "bottom" : "top"} align={horizontal ? "end" : "start"} sideOffset={6} className="w-56">
              {userEmail && <DropdownMenuLabel className="truncate text-[11.5px] font-normal text-muted-foreground" title={userEmail}>{userEmail}</DropdownMenuLabel>}
              <DropdownMenuItem onSelect={() => openSettings("profile")} className="gap-2 text-[13px]">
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
  );

  // Permanent left icon-rail sidebar state: sleek 46px icon rail on the left (starts at top:0),
  // expands smoothly to 204px on hover or when pinned with ⌘\.
  const [hoverOpen, setHoverOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [voiceFiltersOpen, setVoiceFiltersOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsTab>("profile");
  const openSettings = (sec: SettingsTab = "profile") => {
    setSettingsSection(sec);
    setSettingsOpen(true);
    if (!pinnedOpen) setHoverOpen(false);
  };
  useEffect(() => {
    const onOpen = (e: Event) => {
      const sec = (e as CustomEvent<{ section?: SettingsTab }>).detail?.section ?? "profile";
      setSettingsSection(sec);
      setSettingsOpen(true);
    };
    window.addEventListener("open-settings-modal", onOpen);
    return () => window.removeEventListener("open-settings-modal", onOpen);
  }, []);
  // Cold-load /settings deep link hands the section via router state so child-before-parent effect order never drops it.
  useEffect(() => {
    const st = location.state as { openSettings?: SettingsTab } | null;
    if (st?.openSettings) {
      setSettingsSection(st.openSettings);
      setSettingsOpen(true);
      navigate(location.pathname + location.search, { replace: true, state: null });
    }
  }, [location.state, location.pathname, location.search, navigate]);
  // Close Settings modal automatically when navigating to another page (e.g. "Review diff" from Sync conflicts),
  // unless this navigation is itself opening the modal via router state (e.g. /settings -> /).
  const prevPathnameRef = useRef(location.pathname);
  useEffect(() => {
    if (prevPathnameRef.current !== location.pathname) {
      prevPathnameRef.current = location.pathname;
      if (!(location.state as { openSettings?: SettingsTab } | null)?.openSettings) {
        setSettingsOpen(false);
      }
    }
  }, [location.pathname, location.state]);
  const { proposed } = useLivePulse();
  const activeRecordCrumb = useActiveRecordCrumb();
  const [pinnedOpen, setPinnedOpen] = usePref<boolean>("root.sidebar.pinned", false, (v): v is boolean => typeof v === "boolean");
  const closeTimerRef = useRef<number | null>(null);
  const openDrawer = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setHoverOpen(true);
  };
  const scheduleCloseDrawer = () => {
    if (pinnedOpen) return;
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => setHoverOpen(false), 110);
  };
  useEffect(() => {
    if (!horizontal) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setPinnedOpen((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [horizontal, setPinnedOpen]);

  if (horizontal) {
    const primaryLinks: NavItem[] = [
      { title: "Home", url: "/", icon: HomeIcon, end: true },
      { title: "Voice", url: "/voice", icon: AudioLines },
      { title: "Brain", url: "/brain", icon: Brain },
    ];
    const bottomLinks: NavItem[] = [
      { title: "Companies", url: "/companies", icon: Building2 },
      { title: "People", url: "/people", icon: Users },
      { title: "Documents", url: "/documents", icon: FileText },
    ];

    const isTabActive = (url: string, end?: boolean) => {
      if (url === "/voice") {
        return (
          location.pathname === "/voice" ||
          location.pathname.startsWith("/voice/") ||
          location.pathname === "/inbox" ||
          location.pathname.startsWith("/inbox/")
        );
      }
      if (url === "/activities") {
        return (
          location.pathname === "/activities" ||
          location.pathname.startsWith("/activities/") ||
          location.pathname === "/events" ||
          location.pathname.startsWith("/events/")
        );
      }
      return isItemActive(url, end);
    };

    // Centered page header tabs per section (Dovetail / Notion aesthetic).
    const sp = new URLSearchParams(location.search);
    const currentTab = sp.get("tab") ?? "";
    type CenterTab = { label: string; to: string; active: boolean };
    const getCenterTabs = (): { title?: string; tabs: CenterTab[] } => {
      const p = location.pathname;
      if (p === "/") {
        return {
          tabs: [
            { label: "Overview", to: "/", active: true },
            { label: "Changelog", to: "/changelog", active: false },
          ],
        };
      }
      if (p === "/changelog") {
        return {
          tabs: [
            { label: "Overview", to: "/", active: false },
            { label: "Changelog", to: "/changelog", active: true },
          ],
        };
      }
      if (p === "/voice" || p.startsWith("/voice/") || p === "/inbox" || p.startsWith("/inbox/")) {
        const isFacts = currentTab === "facts" || currentTab === "evidence";
        const isGraph = currentTab === "graph";
        return {
          tabs: [
            { label: "Themes", to: "/voice", active: !isFacts && !isGraph },
            { label: "Facts", to: "/voice?tab=facts", active: isFacts },
            { label: "Graph", to: "/voice?tab=graph", active: isGraph },
          ],
        };
      }
      if (p === "/companies" || p.startsWith("/companies/")) {
        return { tabs: [], title: "" };
      }
      if (p === "/people" || p.startsWith("/people/")) {
        return { tabs: [], title: "" };
      }
      if (p === "/documents" || p.startsWith("/documents/")) {
        return {
          tabs: [{ label: "Documents", to: "/documents", active: true }],
        };
      }
      if (p === "/workflows" || p.startsWith("/workflows/")) {
        const isHistory = currentTab === "history";
        const wfId = !isHistory ? sp.get("id") : null;
        if (wfId) {
          const modeParam = sp.get("mode");
          const activeMode = modeParam === "runs" ? "runs" : modeParam === "evals" ? "evals" : "editor";
          const base = `/workflows?id=${encodeURIComponent(wfId)}`;
          return {
            tabs: [
              { label: "Editor", to: base, active: activeMode === "editor" },
              { label: "Executions", to: `${base}&mode=runs`, active: activeMode === "runs" },
              { label: "Evaluations", to: `${base}&mode=evals`, active: activeMode === "evals" },
            ],
          };
        }
        return {
          tabs: [
            { label: "Workflows", to: "/workflows", active: !isHistory },
            { label: "History", to: "/workflows?tab=history", active: isHistory },
          ],
        };
      }
      if (p === "/brain" || p.startsWith("/brain/")) {
        return {
          tabs: [
            { label: "Brain", to: "/brain", active: true },
            { label: "Changelog", to: "/changelog", active: false },
          ],
        };
      }
      if (p === "/data" || p.startsWith("/data/")) {
        const isSynced = sp.get("group") === "synced";
        return {
          tabs: [
            { label: "Custom", to: "/data?group=custom", active: !isSynced },
            { label: "Synced CRM", to: "/data?group=synced", active: isSynced },
          ],
        };
      }
      if (p === "/activities" || p.startsWith("/activities/") || p === "/events" || p.startsWith("/events/")) {
        return { title: "Activities", tabs: [] };
      }
      if (p === "/agents" || p.startsWith("/agents/")) {
        return { title: "Governed Agents", tabs: [] };
      }
      if (p === "/settings" || p.startsWith("/settings/")) {
        return { title: "Settings", tabs: [] };
      }
      return { title: workspaceLabel, tabs: [] };
    };

    const centerHeader = getCenterTabs();
    const copyPageLink = () => {
      void navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    };
    const activeSectionItem =
      location.pathname.startsWith("/companies")
        ? { title: "Companies", url: "/companies", icon: Building2 }
        : location.pathname.startsWith("/people")
          ? { title: "People", url: "/people", icon: Users }
          : primaryLinks.find((i) => isTabActive(i.url, i.end)) ??
            bottomLinks.find((i) => isTabActive(i.url, i.end)) ??
            (location.pathname.startsWith("/activities")
              ? { title: "Activities", url: "/activities", icon: Activity }
              : location.pathname.startsWith("/settings")
                ? { title: "Settings", url: "/settings", icon: SettingsIcon }
                : primaryLinks[0]);
    const activeSectionLabel =
      activeSectionItem.url === "/voice" ? "Voice of Customer" : activeSectionItem.title;
    const isVoiceRoute = isTabActive("/voice");
    const toggleVoiceFilters = () => {
      setVoiceFiltersOpen((prev) => {
        const next = !prev;
        window.dispatchEvent(new CustomEvent("root-voice-filters-toggle", { detail: { open: next } }));
        return next;
      });
    };

    const railExpanded = pinnedOpen || hoverOpen;
    const wsWebsite = (userData?.workspace as { website?: string | null } | undefined)?.website ?? null;
    const wsIcon = (userData?.workspace as { branding?: { icon?: string | null } } | undefined)?.branding?.icon ?? null;
    const settingsActive = settingsOpen || location.pathname.startsWith("/settings");

    return (
      <>
        {/* Granola-inspired narrow warm-stone sidebar: 46px icon rail, expands smoothly to 204px on hover or pin (⌘\) */}
        <aside
          aria-label="Workspace navigation"
          onMouseEnter={openDrawer}
          onMouseLeave={scheduleCloseDrawer}
          className={`z-30 flex h-dvh shrink-0 flex-col overflow-hidden bg-[#F7F6F2] transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] dark:bg-[#121211] ${
            railExpanded ? "w-[204px]" : "w-[46px]"
          }`}
        >
          {/* Top bar: brand mark when collapsed; workspace switcher + search when expanded */}
          <div className={`flex h-11 shrink-0 items-center ${railExpanded ? "gap-1 px-2" : "justify-center px-1"}`}>
            {!railExpanded ? (
              <Tooltip delayDuration={180}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => navigate("/")}
                    aria-label={workspaceLabel}
                    className="flex size-8 shrink-0 items-center justify-center rounded-[8px] transition-colors hover:bg-[#ECEAE3] dark:hover:bg-white/[0.07]"
                  >
                    <WorkspaceLogo name={workspaceLabel} website={wsWebsite} icon={wsIcon} size={20} />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8} className="text-[11.5px]">
                  {workspaceLabel}
                </TooltipContent>
              </Tooltip>
            ) : (
              <>
                <div className="min-w-0 flex-1 pr-1">
                  <SidebarWorkspaceSelector collapsed={false} />
                </div>
                <Tooltip delayDuration={180}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={openSearch}
                      aria-label="Search"
                      className="flex size-6 shrink-0 items-center justify-center rounded-[6px] text-[#8A8780] transition-colors hover:bg-[#EFECE6] hover:text-[#181715] dark:text-muted-foreground dark:hover:bg-white/[0.06] dark:hover:text-foreground"
                    >
                      <Search className="size-[13.5px]" strokeWidth={1.7} />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={6} className="text-[11.5px]">
                    Search (⌘K)
                  </TooltipContent>
                </Tooltip>
              </>
            )}
          </div>

          {/* Primary Top Navigation: Home, Voice, Brain, Workflows */}
          <nav aria-label="Primary navigation" className={`pt-1 ${railExpanded ? "px-2" : "px-1.5"}`}>
            <ul className="space-y-0.5">
              {primaryLinks.map((item) => {
                const active = isTabActive(item.url, item.end);
                const hasBadge = item.url === "/brain" && proposed > 0;
                const linkNode = (
                  <NavLink
                    to={item.url}
                    end={item.end}
                    className={`group relative flex items-center whitespace-nowrap rounded-[8px] text-[13px] tracking-[-0.008em] no-underline transition-colors ${
                      railExpanded ? "h-8 gap-2.5 px-2" : "mx-auto size-8 justify-center px-0"
                    } ${
                      active
                        ? "bg-[#EAE8E1] font-medium text-[#181715] dark:bg-white/[0.085] dark:text-foreground"
                        : "font-normal text-[#3B3934] hover:bg-[#EFECE6] hover:text-[#181715] dark:text-foreground/75 dark:hover:bg-white/[0.05] dark:hover:text-foreground"
                    }`}
                    activeClassName=""
                  >
                    <item.icon
                      className={`shrink-0 transition-colors ${railExpanded ? "size-[15px]" : "size-[15.5px]"} ${
                        active
                          ? "text-[#066B39] dark:text-[#3DD68C]"
                          : "text-[#7A776F] group-hover:text-[#3B3934] dark:text-muted-foreground/85 dark:group-hover:text-foreground/90"
                      }`}
                      strokeWidth={active ? 1.85 : 1.65}
                    />
                    {railExpanded && <span className="min-w-0 flex-1 truncate">{item.title}</span>}
                    {hasBadge && (
                      <span
                        aria-label={`${proposed} pending proposals`}
                        className={
                          railExpanded
                            ? "size-1.5 shrink-0 rounded-full bg-[#066B39] dark:bg-[#3DD68C]"
                            : "absolute right-1.5 top-1.5 size-1.5 rounded-full bg-[#066B39] dark:bg-[#3DD68C]"
                        }
                      />
                    )}
                  </NavLink>
                );

                return (
                  <li key={item.url}>
                    {railExpanded ? (
                      linkNode
                    ) : (
                      <Tooltip delayDuration={150}>
                        <TooltipTrigger asChild>{linkNode}</TooltipTrigger>
                        <TooltipContent side="right" sideOffset={8} className="text-[11.5px]">
                          {item.title}
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>

          {/* Calm breathing room between top primary links and bottom utility dock */}
          <div className="min-h-4 flex-1" />

          {/* Granola-inspired Bottom Icon Dock: Documents, Companies, People, Data, Settings */}
          <nav
            aria-label="Workspace spaces and tools"
            className={
              railExpanded
                ? "flex items-center justify-between px-2.5 pb-2 pt-1"
                : "flex flex-col items-center gap-0.5 px-1.5 pb-2 pt-1"
            }
          >
            {bottomLinks.map((item) => {
              const active = isTabActive(item.url, item.end);
              return (
                <Tooltip key={item.url} delayDuration={150}>
                  <TooltipTrigger asChild>
                    <NavLink
                      to={item.url}
                      end={item.end}
                      aria-label={item.title}
                      className={`group flex size-8 shrink-0 items-center justify-center rounded-[8px] no-underline transition-colors ${
                        active
                          ? "bg-[#EAE8E1] text-[#066B39] dark:bg-white/[0.085] dark:text-[#3DD68C]"
                          : "text-[#7A776F] hover:bg-[#EFECE6] hover:text-[#181715] dark:text-muted-foreground/85 dark:hover:bg-white/[0.06] dark:hover:text-foreground"
                      }`}
                      activeClassName=""
                    >
                      <item.icon className="size-[15px]" strokeWidth={active ? 1.85 : 1.65} />
                    </NavLink>
                  </TooltipTrigger>
                  <TooltipContent side={railExpanded ? "top" : "right"} sideOffset={7} className="text-[11.5px]">
                    {item.title}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </nav>

          {/* Self-host version / update status (renders only on self-hosted installs) */}
          <VersionWidget collapsed={!railExpanded} />

          {/* Footer: Hairline + Compact User Profile Row (opens unified Settings modal) */}
          <div className="border-t border-black/[0.06] px-1.5 py-2 dark:border-white/[0.07]">
            {railExpanded ? (
              <button
                type="button"
                onClick={() => openSettings("profile")}
                aria-label={`${userName} — Settings`}
                className={`flex w-full items-center gap-2 rounded-[8px] px-1.5 py-1 text-left transition-colors ${
                  settingsActive
                    ? "bg-[#EAE8E1] dark:bg-white/[0.085]"
                    : "hover:bg-[#EFECE6] dark:hover:bg-white/[0.06]"
                }`}
              >
                <UserAvatar
                  id={userData?.user?.id}
                  email={userData?.user?.email}
                  name={userName}
                  src={userData?.user?.profile_picture_url}
                  size={22}
                  className="ring-1 ring-black/10 dark:ring-white/15"
                />
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium leading-tight text-[#22211E] dark:text-foreground">
                  {userName}
                </span>
                <ChevronsUpDown className="size-3.5 shrink-0 text-[#8A8780] dark:text-muted-foreground/70" strokeWidth={1.7} />
              </button>
            ) : (
              <Tooltip delayDuration={150}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => openSettings("profile")}
                    aria-label={`${userName} — Settings`}
                    className={`mx-auto flex size-8 items-center justify-center rounded-[8px] transition-colors ${
                      settingsActive
                        ? "bg-[#EAE8E1] dark:bg-white/[0.085]"
                        : "hover:bg-[#EFECE6] dark:hover:bg-white/[0.06]"
                    }`}
                  >
                    <UserAvatar
                      id={userData?.user?.id}
                      email={userData?.user?.email}
                      name={userName}
                      src={userData?.user?.profile_picture_url}
                      size={22}
                      className="ring-1 ring-black/10 dark:ring-white/15"
                    />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8} className="text-[11.5px]">
                  {userName} · Settings
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </aside>

        {/* Right Main Column: Crisp Inset Framed Panel */}
        <div className="my-1.5 mr-1.5 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[11px] border border-black/[0.065] bg-background shadow-[0_1px_2px_rgba(20,20,18,0.03)] dark:border-white/[0.07]">
          <header className="relative z-20 flex h-11 shrink-0 items-center justify-between border-b border-hairline/70 bg-background/95 px-4 backdrop-blur-sm">
            {/* Top-Left: Breadcrumb */}
            <div className="flex min-w-0 items-center gap-1.5">
              {location.pathname === "/" || location.pathname === "/changelog" ? (
                <div className="flex min-w-0 items-center gap-1.5">
                  <HomeIcon className="size-[14px] shrink-0 text-muted-foreground" strokeWidth={1.8} />
                  <span className="truncate text-[13px] font-medium tracking-[-0.01em] text-foreground">
                    Home
                  </span>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => navigate("/")}
                    aria-label="Home"
                    className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                  >
                    <HomeIcon className="size-[15px]" strokeWidth={1.75} />
                  </button>
                  <span className="text-[13px] text-muted-foreground/45">/</span>
                  <button
                    type="button"
                    onClick={() => navigate(activeSectionItem.url.split("?")[0])}
                    className="flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-hover"
                  >
                    <span className="flex size-[20px] shrink-0 items-center justify-center rounded-md bg-[#066B39]/12 text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                      <activeSectionItem.icon className="size-[12px]" strokeWidth={2} />
                    </span>
                    <span className="truncate text-[13px] font-medium tracking-[-0.01em] text-foreground">
                      {activeSectionLabel}
                    </span>
                  </button>
                  {activeRecordCrumb && (location.pathname.startsWith("/companies/") || location.pathname.startsWith("/people/") || location.pathname === "/workflows") && (
                    <>
                      <span className="text-[13px] text-muted-foreground/45">/</span>
                      <span className="max-w-[280px] truncate text-[13px] font-medium text-foreground">
                        {activeRecordCrumb}
                      </span>
                    </>
                  )}
                  {location.pathname.startsWith("/brain/") &&
                    location.pathname
                      .slice("/brain/".length)
                      .split("/")
                      .filter(Boolean)
                      .map((seg, idx, arr) => {
                        const decoded = decodeURIComponent(seg);
                        const isLast = idx === arr.length - 1;
                        const label =
                          decoded === "changelog"
                            ? "History"
                            : isLast
                              ? decoded
                              : decoded.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
                        const targetHref = `/brain/${arr.slice(0, idx + 1).join("/")}`;
                        return (
                          <React.Fragment key={targetHref}>
                            <span className="text-[13px] text-muted-foreground/45">/</span>
                            {isLast ? (
                              <span className="max-w-[220px] truncate text-[13px] font-medium text-foreground">
                                {label}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => navigate(targetHref)}
                                className="max-w-[140px] truncate rounded px-1 py-0.5 text-[13px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                              >
                                {label}
                              </button>
                            )}
                          </React.Fragment>
                        );
                      })}
                </>
              )}
            </div>

            {/* Top-Center: Page view switcher */}
            <div className="pointer-events-auto absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
              {centerHeader.tabs.length > 0 ? (
                <nav aria-label="Page views" className="flex items-center gap-1">
                  {centerHeader.tabs.map((tab) => (
                    <button
                      key={tab.label}
                      type="button"
                      onClick={() => navigate(tab.to)}
                      aria-current={tab.active ? "page" : undefined}
                      className={`rounded-md px-2.5 py-1 text-[13px] transition-colors ${
                        tab.active
                          ? "bg-[#EAF6EE] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                          : "font-medium text-foreground/75 hover:bg-hover/70 hover:text-foreground"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </nav>
              ) : (
                <span className="text-[13.5px] font-medium tracking-[-0.01em] text-foreground">
                  {centerHeader.title}
                </span>
              )}
            </div>

            {/* Top-Right: Page actions slot · Activities · Filter · Share · ⋯ */}
            <div className="flex shrink-0 items-center gap-1.5">
              <div id="root-header-actions" className="flex items-center gap-1.5" />
              {!(location.pathname === "/workflows" && new URLSearchParams(location.search).get("tab") !== "history" && new URLSearchParams(location.search).get("id")) && (
                <LivePulsePill />
              )}
              {isVoiceRoute && (
                <button
                  type="button"
                  onClick={toggleVoiceFilters}
                  aria-label="Toggle filters"
                  title={voiceFiltersOpen ? "Hide filters" : "Show filters"}
                  className={`flex size-7 items-center justify-center rounded-md transition-colors ${
                    voiceFiltersOpen
                      ? "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                      : "text-muted-foreground hover:bg-hover hover:text-foreground"
                  }`}
                >
                  <SlidersHorizontal className="size-[14px]" strokeWidth={1.8} />
                </button>
              )}
              <button
                type="button"
                onClick={copyPageLink}
                aria-label="Share page link"
                title={copiedLink ? "Link copied" : "Copy link"}
                className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
              >
                {copiedLink ? (
                  <Check className="size-[14px] text-emerald-600 dark:text-emerald-400" strokeWidth={2} />
                ) : (
                  <Share className="size-[14px]" strokeWidth={1.75} />
                )}
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="More options"
                    title="More"
                    className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
                  >
                    <MoreHorizontal className="size-[15px]" strokeWidth={1.75} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" sideOffset={6} className="w-52 rounded-xl p-1.5">
                  <DropdownMenuItem onSelect={openSearch} className="gap-2 rounded-lg text-[12.5px]">
                    <Search className="size-3.5 text-muted-foreground" />
                    <span className="flex-1">Search or ask</span>
                    <kbd className="text-[10.5px] text-muted-foreground">⌘K</kbd>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openSettings("profile")} className="gap-2 rounded-lg text-[12.5px]">
                    <SettingsIcon className="size-3.5 text-muted-foreground" />
                    <span>Workspace settings</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                    {t("preferences.theme")}
                  </DropdownMenuLabel>
                  {([["light", Sun, t("preferences.light")], ["dark", Moon, t("preferences.dark")], ["system", Monitor, t("preferences.system")]] as const).map(([m, Icon, label]) => (
                    <DropdownMenuItem key={m} onSelect={(e) => { e.preventDefault(); setMode(m); }} className="gap-2 rounded-lg text-[12.5px]">
                      <Icon className="size-3.5 text-muted-foreground" />
                      <span className="flex-1">{label}</span>
                      {mode === m && <Check className="size-3.5" />}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => { void signOut().then(() => navigate("/")); }} className="gap-2 rounded-lg text-[12.5px]">
                    <LogOut className="size-3.5 text-muted-foreground" />
                    <span>{t("shell.signOut")}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          {children}
        </div>

        {/* Notion-style Settings Popup Modal */}
        <SettingsModal
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          initialSection={settingsSection}
        />
      </>
    );
  }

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
        </>}

      </div>

      {/* Self-host version / update status (only renders when self_hosted) */}
      <VersionWidget collapsed={collapsed} />

      {/* FOOT (GET-1630): one line, you on the left and the small tools as icons on the right (invite,
          the Logs drawer), the way T3 ends its rail. Collapsed, they stack. */}
      <div className="px-2.5 pb-3 pt-1">
        {collapsed && <InviteMemberButton collapsed className="mt-1" />}
        <div className={`mt-1 flex items-center gap-0.5 ${collapsed ? "flex-col" : ""}`}>
          {accountMenu}
          {!collapsed && (
            <InviteMemberButton trigger={(open) => open && (
              <FootIcon label={t("settings.invite.title")} onClick={open}><UserPlus className="h-[15px] w-[15px]" strokeWidth={RAIL_STROKE} /></FootIcon>
            )} />
          )}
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
