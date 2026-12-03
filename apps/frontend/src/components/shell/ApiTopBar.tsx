// The API plan's top bar (GET-621): one bar on every API-plan page.
//
//   left  — the page's icon and title, with its parent as a breadcrumb link when it has one
//   right — the sync status | Book a guided setup (no refresh button)
//
// The shell (StandardLayout) renders it for the API plan and wraps the page in the provider, so a
// page only says what is its own:
//
//   useApiTopBar({ title: account.name, parent: { label: "Companies", href: "/companies" }, onRefresh: load, refreshing: loading });
//
// Title, icon and parent default from the route, so most pages pass nothing but their reload.
// A page's filter is its own: a ToolbarFilter in the page's toolbar, next to its search
// (2026-10-28), never up here. A page with no reload of its own refreshes every query on screen.
//
// Outside the provider (every other plan) the hooks are no-ops, so pages can call them
// unconditionally.

import * as React from "react";
import { matchPath, useLocation } from "react-router-dom";
import {
  Activity, BarChart3, Building2, Home as HomeIcon, KeyRound, Plug,
  Pencil, Users2, Webhook, Workflow, Network, Radio, Lightbulb, Inbox, Flag } from "lucide-react";
import { InlineEditInput } from "@/components/ui/inline-edit-input";
import { PageTopBar, type Crumb } from "@/components/ui/page-top-bar";
import { railTintFor } from "@/components/shell/rail";
import { useT } from "@/i18n";
import { shellLabel } from "./labels";
import { TrialChip } from "@/components/TrialBanner";
import { BookSetupButton } from "./BookSetupButton";
import { StarOnGitHubButton } from "./StarOnGitHubButton";
import { ApiTopBarContext, type ConnectKind, type Ctx, type Parent, type Slots } from "./apiTopBarContext";

export { useApiTopBar, useInApiShell, useOpenConnect, type ConnectKind } from "./apiTopBarContext";

// The sync's status button and its Sync done pop-up (GET-1205); the shell loads them when the bar first draws.
const SyncStatusButton = React.lazy(() => import("@/pages/GetStarted").then((m) => ({ default: m.SyncStatusButton })));
// The Connect agent dialogs load the first time one is asked for.
const ConnectDialogs = React.lazy(() => import("@/components/connect/ConnectDialogs").then((m) => ({ default: m.ConnectDialogs })));

type RouteMeta = { title: string; icon: React.ElementType; parent?: Parent };

const INTEGRATIONS: Parent = { label: "Integrations", href: "/integrations" };

// The API plan's pages, in the order the sidebar lists them. A path not here gets no bar.
const ROUTES: [pattern: string, meta: RouteMeta][] = [
  ["/",                { title: "Home",              icon: HomeIcon }],
  ["/activity",        { title: "Activity",          icon: Activity }],
  ["/inbox",           { title: "Inbox",             icon: Inbox }],
  ["/priorities",      { title: "Priorities",        icon: Flag }],
  ["/companies",       { title: "Companies",         icon: Building2 }],
  ["/companies/:id",   { title: "Company",           icon: Building2, parent: { label: "Companies", href: "/companies" } }],
  ["/events",          { title: "Events",            icon: Radio }],
  // The Workspace layer's page on this plan (GET-973); a build without it never routes here.
  ["/contacts",        { title: "Contacts",          icon: Users2 }],
  ["/contacts/:id",    { title: "Contact",           icon: Users2,    parent: { label: "Contacts", href: "/contacts" } }],
  ["/integrations",    { title: "Personal",          icon: Plug,      parent: INTEGRATIONS }],
  ["/company-sources", { title: "Shared",            icon: Users2,    parent: INTEGRATIONS }],
  ["/webhooks",        { title: "Webhooks",          icon: Webhook }],
  ["/keys",            { title: "API keys",          icon: KeyRound }],
  ["/keys/:id",        { title: "Key",               icon: KeyRound,  parent: { label: "API keys", href: "/settings?section=api-keys" } }],
  ["/workflows",     { title: "Plays",             icon: Workflow }],
  ["/workflows/:id", { title: "Play",              icon: Workflow,       parent: { label: "Plays", href: "/workflows" } }],
  ["/graph",           { title: "Context",           icon: Network }],
  ["/usage",           { title: "Usage and billing", icon: BarChart3 }],
  ["/billing",         { title: "Usage and billing", icon: BarChart3 }],
];

/** The bar's defaults for a path, or null when the path is not an API-plan page. */
export function apiTopBarRoute(pathname: string): RouteMeta | null {
  for (const [pattern, meta] of ROUTES) if (matchPath({ path: pattern, end: true }, pathname)) return meta;
  return null;
}

/** Wraps the API-plan page area. Renders the bar itself when the path is an API-plan page. */
export function ApiTopBarProvider({ children }: { children: React.ReactNode }) {
  const [slots, setSlots] = React.useState<Slots | null>(null);
  const [, setRefresh] = React.useState<(() => void) | null>(null);
  const [connect, setConnect] = React.useState<ConnectKind | null>(null);
  // Mounted from the first open on, so closing animates instead of vanishing.
  const [connectUsed, setConnectUsed] = React.useState(false);
  React.useEffect(() => { if (connect) setConnectUsed(true); }, [connect]);
  const { pathname } = useLocation();
  const route = apiTopBarRoute(pathname);
  const barShown = !!route;
  const ctx = React.useMemo<Ctx>(
    () => ({ setSlots, setRefresh, openConnect: setConnect, barShown }),
    [barShown],
  );

  return (
    <ApiTopBarContext.Provider value={ctx}>
      {route && (
        <ApiTopBar
          route={route}
          slots={slots}
        />
      )}
      {children}
      {connectUsed && (
        <React.Suspense fallback={null}>
          <ConnectDialogs open={connect} onClose={() => setConnect(null)} />
        </React.Suspense>
      )}
    </ApiTopBarContext.Provider>
  );
}

function ApiTopBar({ route, slots }: {
  route: RouteMeta;
  slots: Slots | null;
}) {
  const { pathname } = useLocation();
  const t = useT();
  const Icon = route.icon;
  // The route's own names are the shell's and are translated; a page's own title is its data.
  const routeParent = route.parent ? { ...route.parent, label: shellLabel(route.parent.label) } : null;
  const parent = slots?.parent === null ? null : slots?.parent ?? routeParent;
  const title = slots?.title || shellLabel(route.title);
  const rename = slots?.rename;
  // A page that lets its title be renamed (a key) gets it edited in place, right in the bar.
  const titleLabel: React.ReactNode = !rename ? title : rename.editing ? (
    <InlineEditInput
      value={title} label={t("shell.name")} validate={rename.validate} maxLength={80}
      onSave={rename.onSave} onCancel={rename.onCancel}
      className="w-[24vw] sm:w-[280px]"
    />
  ) : (
    <button
      type="button" onClick={rename.onEdit} title={t("shell.rename")}
      className="group inline-flex max-w-full items-center gap-1.5 rounded-md text-left font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="truncate">{title}</span>
      <Pencil aria-hidden className="h-3 w-3 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100" strokeWidth={1.8} />
      <span className="sr-only">{t("shell.rename")}</span>
    </button>
  );
  // While the title is being edited the parent crumb steps aside, so the field has the room on a phone.
  const crumbs: Crumb[] = parent && !rename?.editing ? [{ label: parent.label, href: parent.href }, { label: titleLabel }] : [{ label: titleLabel }];

  return (
    <PageTopBar
      className="bg-background pr-3 sm:pr-4"
      icon={<Icon strokeWidth={1.6} className={railTintFor(pathname) ?? undefined} />}
      crumbs={crumbs}
      actions={
        <>
          <React.Suspense fallback={null}><SyncStatusButton /></React.Suspense>
          <span aria-hidden className="mx-0.5 hidden h-[18px] w-px shrink-0 bg-border sm:block" />
          {/* Book a guided setup (GET-1421), where Connect agent was. Connecting an agent is Home and,
              soon, the last onboarding step (GET-1417); API keys live in Settings under Account. */}
          <TrialChip />
          <StarOnGitHubButton />
          <BookSetupButton />
        </>
      }
    />
  );
}
