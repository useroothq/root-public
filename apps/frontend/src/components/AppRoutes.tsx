import { Routes, Route, Navigate, useParams, useLocation, useSearchParams } from "react-router-dom";

// The companies list was /accounts until GET-1357. Old links and bookmarks (/accounts,
// /accounts/:id and anything under it) land on the same place under /companies, query and hash kept.
function AccountsToCompanies() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={`${pathname.replace(/^\/accounts/, "/companies")}${search}${hash}`} replace />;
}
// API keys live in Settings on every hosted plan; self-host keeps the standalone pages.
function KeysRoute() {
  const { selfHosted } = usePlan();
  if (!selfHosted) return <Navigate to="/settings?section=api-keys" replace />;
  return <Suspense fallback={<MinimalLoader />}><ApiKeys /></Suspense>;
}

/** /contacts/:id, the old address of a person (GET-1818). */
function ContactToPeople() {
  const { id = "" } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/people/${id}${search}`} replace />;
}

function KeyDetailRoute() {
  const { id = "" } = useParams();
  const { selfHosted } = usePlan();
  if (!selfHosted) return <Navigate to={`/settings?section=api-keys&key=${encodeURIComponent(id)}`} replace />;
  return <Suspense fallback={<MinimalLoader />}><KeyDetail /></Suspense>;
}

import React, { Suspense } from "react";
import { ApiTopBarProvider } from "@/components/shell/ApiTopBar";
import { AppTopBar, TopBarProvider } from "@/components/shell/topBar";
import { AppShortcuts } from "@/components/shell/Shortcuts";
import { SystemBanner } from "@/components/shell/SystemBanner";
import { AppSidebar } from "@/components/AppSidebar";
import { LogsDrawer } from "@/components/logdrawer/LogsDrawer";
import { LogsProvider, OpenSignals, OpenRouting } from "@/components/logdrawer/logsState";
import { TrialBanner } from "@/components/TrialBanner";
import { TrialWelcomeDialog } from "@/components/TrialWelcomeDialog";
import { READY_PLAYS } from "@/lib/plays";
import { PLAYS_COMING_SOON } from "@/lib/comingSoon";
import { PlaysComingSoon } from "@/components/PlaysComingSoon";
import { TrialWall } from "@/components/TrialWall";
import { useBillingState } from "@/hooks/useBilling";
import { trialEnded, trialWallApplies } from "@/lib/billingModel";
import { TabsProvider } from "@/contexts/TabsContext";
import { useAuth } from "@/contexts/AuthContext";
import { usePlan } from "@/hooks/usePlan";
import { hosted } from "@/lib/hosted";
import { firstRunAllows } from "@/lib/connectSources";
import { REMOVED_SECTIONS } from "@/components/settings/settingsNav";
import { lazyWithErrorBoundary, MinimalLoader, TableLoader, RequiresFeature } from "@/components/shell/routeKit";

// Self-host bills nothing, so it has no Billing or Usage page (GET-839).
// Billing and Usage are Settings sections (GET-1447), their query kept (?change, ?topup, ?upgrade).
function BillingRoute({ section }: { section: "billing" | "usage" }) {
  const { selfHosted, loading } = usePlan();
  if (loading) return <MinimalLoader />;
  if (selfHosted) return <Navigate to="/" replace />;
  return <ToSettingsSection section={section} />;
}

function HomeRoute() {
  // The welcome after onboarding (GET-1735): once, the first time Home opens after /welcome.
  return <Suspense fallback={<MinimalLoader />}><HomeLanding /><TrialWelcomeDialog /></Suspense>;
}

/** /automations and /rev-plays[/:id][?…] → the same place under /workflows (GET-1043, GET-1203). */
/** /plays/:id: a ready-made Play opens its page (GET-1469); any other id is a built Play. */
function PlayRoute() {
  const { id = "" } = useParams();
  if (!READY_PLAYS.includes(id)) return <LegacyAutomationsRedirect />;
  return <Suspense fallback={<MinimalLoader />}><PlayPage /></Suspense>;
}

function LegacyAutomationsRedirect() {
  const { id } = useParams();
  const location = useLocation();
  return <Navigate to={`/workflows${id ? `/${id}` : ""}${location.search}${location.hash}`} replace />;
}

const HomeLanding = lazyWithErrorBoundary(() => import("@/pages/HomeLanding"));
const PlayPage = lazyWithErrorBoundary(() => import("@/pages/PlayPage"));
const Settings        = lazyWithErrorBoundary(() => import("@/pages/Settings"));
const Welcome         = lazyWithErrorBoundary(() => import("@/pages/Welcome"));
const ConnectSource   = lazyWithErrorBoundary(() => import("@/pages/ConnectSource"));
const Workflows       = lazyWithErrorBoundary(() => import("@/pages/Workflows"));
// An in-app workflow opens in its editor on Team (GET-1438), anything else on WorkflowPage.
const WorkflowRoute   = lazyWithErrorBoundary(() => import("@/pages/WorkflowRoute"));
const ApiKeys         = lazyWithErrorBoundary(() => import("@/pages/ApiKeys"));
const KeyDetail       = lazyWithErrorBoundary(() => import("@/pages/KeyDetail"));
const People          = lazyWithErrorBoundary(() => import("@/pages/People"));
const Companies       = lazyWithErrorBoundary(() => import("@/pages/Companies"));
// One deal, inside its account (GET-262), on every plan and on self-host (GET-1722).
const Deal            = lazyWithErrorBoundary(() => import("@/pages/Deal"));
const DealRedirect    = lazyWithErrorBoundary(() => import("@/pages/Deal").then((m) => ({ default: m.DealRedirect })));
const Accounts        = lazyWithErrorBoundary(() => import("@/pages/Accounts"));
const AccountsIndex   = lazyWithErrorBoundary(() => import("@/pages/AccountsIndex"));
const ObjectRecords   = lazyWithErrorBoundary(() => import("@/pages/ObjectRecords"));
const RecordPage      = lazyWithErrorBoundary(() => import("@/pages/RecordPage"));
// The GTM Brain (GET-1400): market, personas, pillars, objections, competitors, signals, keywords, voice.
const BrainPage       = lazyWithErrorBoundary(() => import("@/pages/BrainPage"));
// The sidebar's Build group: the Data model (GET-1617), the tables and their records.
const DataModelPage   = lazyWithErrorBoundary(() => import("@/pages/DataModelPage"));
// The Inbox (GET-1399), public since GET-1743: its route sat in the Cloud-only route file, so a
// self-host had the sidebar link and a 404. Its API (/api/inbox) was always open source.
const InboxPage       = lazyWithErrorBoundary(() => import("@/components/inbox/SignalInbox"));

function InboxRoute() {
  return <Suspense fallback={<TableLoader />}><InboxPage /></Suspense>;
}
const BrainSetup      = lazyWithErrorBoundary(() => import("@/pages/BrainSetup"));
const NotFound        = lazyWithErrorBoundary(() => import("@/pages/NotFound"));

function SettingsRoute() {
  const [params] = useSearchParams();
  // A section removed on 2026-11-17 lands on the Settings home.
  if (REMOVED_SECTIONS.has(params.get("section") ?? "")) return <Navigate to="/settings" replace />;
  return <Suspense fallback={<MinimalLoader />}><Settings /></Suspense>;
}

function ToSettingsSection({ section }: { section: string }) {
  const { search, hash } = useLocation();
  const rest = search.replace(/^\?/, "");
  return <Navigate to={`/settings?section=${section}${rest ? `&${rest}` : ""}${hash}`} replace />;
}

// App shell — persistent sidebar + scrollable main pane. One shared layout for every
// plan (the API plan used to be a sidebar-less control plane; it now shares this shell).
function StandardLayout({ children }: { children: React.ReactNode }) {
  const { selfHosted } = usePlan();
  const { pathname } = useLocation();
  // A trial that ended: a subscribe screen, with billing, settings and admin still open (GET-1087).
  const billing = useBillingState(!selfHosted).data;
  const walled = !selfHosted && (trialEnded(billing) || !!billing?.access?.blocked) && trialWallApplies(pathname);
  return (
    // Flat shell (GET-1630): the page sits straight on the ground beside the sidebar, one hairline
    // between them, no floating panel. It carries the top bar (GET-598): breadcrumb left, actions right.
    <TopBarProvider>
    <LogsProvider>
    {/* `relative` + `overflow-clip` pin the frame to the viewport (GET-890): an absolutely
        positioned element with no positioned ancestor (an `sr-only` input, say) is laid out
        against this box instead of the document, so it can never make <body> taller than the
        screen and let a wheel scroll the whole frame up. `clip`, not `hidden`, so focus() and
        scrollIntoView() cannot scroll the frame itself either. */}
    <div className="relative flex h-screen w-full overflow-clip bg-rail">
      <AppSidebar />
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden border-l border-hairline bg-background">
          <AppTopBar />
          <SystemBanner />
          <TrialBanner />
          {/* Every page shares one top bar (GET-621); the provider draws it. */}
          {walled ? (
            <div className="flex-1 overflow-auto"><TrialWall reason={billing?.access?.blocked ?? "trial_ended"} /></div>
          ) : (
            <ApiTopBarProvider>
              <div className="flex-1 overflow-auto">{children}</div>
            </ApiTopBarProvider>
          )}
          {/* The Logs drawer (GET-1155), switched on from the sidebar's Logs row. */}
          {!walled && <LogsDrawer />}
        </div>
      </main>
      {/* G-then-letter and ? (GET-601). */}
      <AppShortcuts />
    </div>
    </LogsProvider>
    </TopBarProvider>
  );
}

export function AppRoutes() {
  // First-run gate: a new person goes to /welcome until account_setup_completed_at is set (below).
  // The August activation wizard and its /api/onboarding/status check are gone (GET-1421).
  const { isAuthenticated, userData } = useAuth();
  const location = useLocation();
  const wsId = (userData as { workspace?: { id?: string } })?.workspace?.id;
  const { loading: planLoading } = usePlan();
  // Wait for the plan before gating, so nothing flashes on a cold load.
  if (isAuthenticated && wsId && planLoading) return <MinimalLoader />;
  // First run (GET-1189): a new person's first pages, full screen, until they are through. Everyone who
  // was here before it was marked through. Self-host goes through the same pages (GET-1737).
  const me = userData as { user?: { account_setup_completed_at?: string | null } } | null;
  const firstRun = isAuthenticated && !!wsId && !!me?.user && !me.user.account_setup_completed_at;
  // A connect link from the chat (/connect/:slug, GET-1676) gets through: whoever is handed one is
  // usually still in setup, and /welcome would drop the source they came to connect.
  if (firstRun && !firstRunAllows(location.pathname)) return <Navigate to="/welcome" replace />;
  // /welcome?preview=1 shows the same pages to anyone, with nothing saved.
  if (!firstRun && location.pathname === "/welcome" && me?.user && !new URLSearchParams(location.search).has("preview")) return <Navigate to="/" replace />;

  // No setup nudge into a chat: there is no in-app agent (2026-11-17). A new person is sent to
  // /welcome by the first-run gate above, then lands on Home.
  //
  // ONE gate: is the workspace activated. Past it, EVERY plan lands in its own home —
  // api users route to the /connect control plane (HomeRoute), which already carries the
  // CLI/MCP install + ICP surfaces. There is no second full-screen "CLI handoff" blocker:
  // it duplicated /connect and re-trapped activated api users on a new browser (their
  // agent may never write the ICP, so the old `!hasIcp` gate never cleared).

  return (
    <TabsProvider>
    <Routes>
      {/* Root Cloud's full-screen pages (the operator's admin tools), when this build has them. */}
      {hosted.fullScreenRoutes}

      {/* Settings — the Attio-style full-screen takeover. Renders its own sidebar
          and replaces the app shell, so it lives OUT here rather than
          inside StandardLayout. The active section is driven by ?section=… */}
      <Route path="/settings" element={<SettingsRoute />} />

      {/* Connect one source from a link the user's agent handed them in the chat (GET-1676), full
          screen and open during first run. Before it, /connect/:tab was an old page's address. */}
      <Route path="/connect/:slug" element={<Suspense fallback={<MinimalLoader />}><ConnectSource /></Suspense>} />

      {/* A new person's first pages (GET-1189), full screen, before the app. */}
      <Route path="/welcome" element={<Suspense fallback={<MinimalLoader />}><Welcome /></Suspense>} />

      {/* Standard layout — sidebar + conditional header */}
      <Route path="*" element={
        <StandardLayout>
          <Routes>
            <Route path="/" element={<HomeRoute />} />
            {/* The GTM Brain (GET-1400), every file and folder by its own address (GET-1425):
                /brain/changelog, /brain/VALUE-PROP.md. /brain/setup is matched first (a static route outranks the splat). */}
            <Route path="/brain" element={<div className="relative h-full w-full overflow-hidden"><Suspense fallback={<MinimalLoader />}><BrainPage /></Suspense></div>} />
            <Route path="/brain/*" element={<div className="relative h-full w-full overflow-hidden"><Suspense fallback={<MinimalLoader />}><BrainPage /></Suspense></div>} />
            {/* The research setup (GET-1400 PR 2): from an empty brain and the welcome flow. */}
            <Route path="/brain/setup" element={<Suspense fallback={<MinimalLoader />}><BrainSetup /></Suspense>} />
            <Route path="/inbox" element={<InboxRoute />} />
            <Route path="/inbox/:id" element={<InboxRoute />} />
            {/* The Build group: the Data model (GET-1617), every table the workspace has and its records. Every
                plan, self-host too. Its schema is configured in Settings › Data model. */}
            <Route path="/data" element={<Suspense fallback={<MinimalLoader />}><DataModelPage /></Suspense>} />
            <Route path="/data/:key" element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><DataModelPage /></Suspense></RequiresFeature>} />

            {/* Workflows, shown as Plays since GET-1468. /plays, /rev-plays and /automations were their
                addresses; they keep resolving, id and query string included. */}
            <Route path="/workflows" element={PLAYS_COMING_SOON ? <PlaysComingSoon /> : <RequiresFeature feature="automations"><Suspense fallback={<MinimalLoader />}><Workflows /></Suspense></RequiresFeature>} />
            <Route path="/workflows/new" element={<Navigate to="/workflows" replace />} />
            <Route path="/workflows/:id" element={PLAYS_COMING_SOON ? <PlaysComingSoon /> : <RequiresFeature feature="automations"><Suspense fallback={<MinimalLoader />}><WorkflowRoute /></Suspense></RequiresFeature>} />
            <Route path="/plays"           element={<LegacyAutomationsRedirect />} />
            <Route path="/plays/:id"       element={PLAYS_COMING_SOON ? <PlaysComingSoon /> : <RequiresFeature feature="automations"><PlayRoute /></RequiresFeature>} />
            <Route path="/rev-plays"       element={<LegacyAutomationsRedirect />} />
            <Route path="/rev-plays/:id"   element={<LegacyAutomationsRedirect />} />
            <Route path="/automations"     element={<LegacyAutomationsRedirect />} />
            <Route path="/automations/:id" element={<LegacyAutomationsRedirect />} />

            <Route path="/keys"       element={<KeysRoute />} />
            <Route path="/keys/:id"   element={<KeyDetailRoute />} />

            {/* Companies = the companies list + one company; People = the people. /accounts and /contacts
                were the old names and forward (GET-1357, GET-1818). */}
            <Route path="/companies"     element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><AccountsIndex /></Suspense></RequiresFeature>} />
            <Route path="/companies/:id" element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><Companies /></Suspense></RequiresFeature>} />
            {/* A custom object's records (GET-1115): Settings > Data model defines the object. */}
            <Route path="/objects/:key"  element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><ObjectRecords /></Suspense></RequiresFeature>} />
            <Route path="/objects/:key/:id" element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><RecordPage /></Suspense></RequiresFeature>} />
            {/* One deal, inside its account (GET-262), opened from the account's deals. Its own address
                under Deals; the old one inside the account forwards to it. */}
            <Route path="/deals/:dealId" element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><Deal /></Suspense></RequiresFeature>} />
            <Route path="/accounts/:id/deals/:dealId" element={<Suspense fallback={<MinimalLoader />}><DealRedirect /></Suspense>} />
            <Route path="/people"      element={<Suspense fallback={<MinimalLoader />}><Accounts /></Suspense>} />
            <Route path="/people/:id"  element={<Suspense fallback={<MinimalLoader />}><People /></Suspense>} />
            <Route path="/contacts"      element={<Navigate to="/people" replace />} />
            <Route path="/contacts/:id"  element={<ContactToPeople />} />
            <Route path="/accounts"      element={<AccountsToCompanies />} />
            <Route path="/accounts/*"    element={<AccountsToCompanies />} />

            {/* Addresses the API, the worker's emails and the docs still link to (GET-1766 kept these):
                Settings sections, the install page, and the Logs drawer's tabs. */}
            <Route path="/integrations"    element={<ToSettingsSection section="integrations" />} />
            <Route path="/company-sources" element={<ToSettingsSection section="company-sources" />} />
            <Route path="/webhooks"        element={<ToSettingsSection section="webhooks" />} />
            <Route path="/billing"         element={<BillingRoute section="billing" />} />
            <Route path="/usage"           element={<BillingRoute section="usage" />} />
            {/* The in-app install page is /get-started, never /install: nginx proxies /install to the API's
                curl script, which sends a browser to /get-started. */}
            <Route path="/get-started" element={<Navigate to="/?getstarted=1" replace />} />
            <Route path="/install"     element={<Navigate to="/get-started" replace />} />
            {/* Events and routing are tabs of the Logs drawer (GET-1155); the worker's emails link here. */}
            <Route path="/events"      element={<OpenSignals />} />
            <Route path="/routing"     element={<OpenRouting />} />
            {/* The CLI's end-of-backfill link. */}
            <Route path="/review"      element={<Navigate to="/companies" replace />} />
            {/* The app hosts no reports or pages any more (GET-1766), but the API still answers with
                these addresses, so they land on Home rather than a 404. */}
            <Route path="/artifacts/*" element={<Navigate to="/" replace />} />
            <Route path="/report/*"    element={<Navigate to="/" replace />} />
            <Route path="/settings/*"  element={<Navigate to="/settings" replace />} />

            <Route path="*" element={<Suspense fallback={<MinimalLoader />}><NotFound /></Suspense>} />
          </Routes>
        </StandardLayout>
      } />
    </Routes>
    </TabsProvider>
  );
}
