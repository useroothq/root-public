import { Routes, Route, Navigate, useParams, useLocation, useNavigate, useSearchParams } from "react-router-dom";

// Pages live only in Artifacts (GET-1379). An old /pages/:id or /docs/:id link lands on the same
// page at /artifacts/pages/:id, query and section anchor kept; /pages and /docs land on the list.
function RedirectToPage() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={legacyPageTarget(pathname, search, hash)} replace />;
}
// An old deal URL on a build without deal pages lands on its company, keeping the id.
function RedirectToAccount() {
  const { id } = useParams();
  return <Navigate to={`/companies/${id ?? ""}`} replace />;
}
// The companies list was /accounts until GET-1357. Old links and bookmarks (/accounts,
// /accounts/:id and anything under it) land on the same place under /companies, query and hash kept.
function AccountsToCompanies() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={`${pathname.replace(/^\/accounts/, "/companies")}${search}${hash}`} replace />;
}
// The space's old Admin URLs (/workspace/:tab) → the same panel in Settings › Workspace (GET-430).
// Billing and Usage are their own Settings pages (GET-1447).
// On the API plan the keys live in Settings under Account (GET-1030); every old "/keys" link lands
// there. Self-hosting and the other plans keep the page.
// API keys live in Settings on every hosted plan; self-host keeps the standalone pages.
function KeysRoute() {
  const { selfHosted } = usePlan();
  if (!selfHosted) return <Navigate to="/settings?section=api-keys" replace />;
  return <Suspense fallback={<MinimalLoader />}><ApiKeys /></Suspense>;
}

/** /people/:id, the old address of a contact. */
function PeopleToContact() {
  const { id = "" } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/contacts/${id}${search}`} replace />;
}

function KeyDetailRoute() {
  const { id = "" } = useParams();
  const { selfHosted } = usePlan();
  if (!selfHosted) return <Navigate to={`/settings?section=api-keys&key=${encodeURIComponent(id)}`} replace />;
  return <Suspense fallback={<MinimalLoader />}><KeyDetail /></Suspense>;
}

function WorkspaceToSettings({ tab: fixed }: { tab?: string }) {
  const { tab } = useParams();
  const t = fixed ?? tab ?? "general";
  return <Navigate to={`/settings?section=${t}`} replace />;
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
import { cloud } from "@/lib/cloud";
import { legacyPageTarget } from "@/lib/pageLinks";
import { firstRunAllows } from "@/lib/connectSources";
import { REMOVED_SECTIONS } from "@/components/settings/settingsNav";
import { lazyWithErrorBoundary, MinimalLoader, TableLoader, RequiresFeature } from "@/components/shell/routeKit";

/**
 * "/" means different things to the two audiences. With the in-app agent it's
 * Threads, the front door. Without it — an operator living in Claude Code — there
 * is no chat to land on, so home is the graph itself.
 *
 * DELIBERATE EXCEPTION to the rule above: this redirects, it does not render
 * FeatureUpgrade. "/" is the post-login landing route, so paywalling it means every
 * Free and Start login opens on an upgrade card with nothing behind it — the most
 * punitive placement available — and it makes "/" un-bookmarkable for most of the
 * user base. The Threads NAV ITEM still renders locked with its tooltip, which is
 * where the discovery actually happens. Don't "fix" this.
 */
// Self-host bills nothing, so it has no Billing or Usage page (GET-839).
// Billing and Usage are Settings sections (GET-1447), their query kept (?change, ?topup, ?upgrade).
function BillingRoute({ section }: { section: "billing" | "usage" }) {
  const { selfHosted, loading } = usePlan();
  if (loading) return <MinimalLoader />;
  if (selfHosted) return <Navigate to="/" replace />;
  return <ToSettingsSection section={section} />;
}

function HomeRoute() {
  // Home opens on the worklist (2026-11-03). There is no in-app agent (2026-11-17), so an old chat
  // link (?thread / ?chat / ?ask / ?setup) lands on the same Home. The Workspace layer draws it
  // (cloud.variants.home, GET-754); without it, the public Home.
  const Landing = cloud.variants?.home ?? HomeLanding;
  // The Inference pop-up (GET-1453) is part of the Sync complete pop-up since GET-1464.
  // The welcome after onboarding (GET-1735): once, the first time Home opens after /welcome.
  return <Suspense fallback={<MinimalLoader />}><Landing /><TrialWelcomeDialog /></Suspense>;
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
const Artifacts = lazyWithErrorBoundary(() => import("@/pages/Artifacts"));
const Settings        = lazyWithErrorBoundary(() => import("@/pages/Settings"));
const Welcome         = lazyWithErrorBoundary(() => import("@/pages/Welcome"));
const ConnectSource   = lazyWithErrorBoundary(() => import("@/pages/ConnectSource"));
const Activity        = lazyWithErrorBoundary(() => import("@/pages/Activity"));
const Workflows       = lazyWithErrorBoundary(() => import("@/pages/Workflows"));
// GET-1371: editing moved to the user's own agent over MCP (rev_plays get/update); the app only shows a
// workflow. pages/AutomationEditor.tsx (the canvas editor) stays in the tree but is no longer routed.
// An in-app workflow opens in its editor on Team (GET-1438), anything else on WorkflowPage.
const WorkflowRoute   = lazyWithErrorBoundary(() => import("@/pages/WorkflowRoute"));
const DocPage         = lazyWithErrorBoundary(() => import("@/pages/DocPage"));
const IntelligenceReportPage = lazyWithErrorBoundary(() => import("@/pages/IntelligenceReport"));
const Dashboard = lazyWithErrorBoundary(() => import("@/pages/Dashboard"));
const ApiKeys         = lazyWithErrorBoundary(() => import("@/pages/ApiKeys"));
const KeyDetail       = lazyWithErrorBoundary(() => import("@/pages/KeyDetail"));
const People          = lazyWithErrorBoundary(() => import("@/pages/People"));
const Companies       = lazyWithErrorBoundary(() => import("@/pages/Companies"));
const Accounts        = lazyWithErrorBoundary(() => import("@/pages/Accounts"));
const AccountsIndex   = lazyWithErrorBoundary(() => import("@/pages/AccountsIndex"));
const ObjectRecords   = lazyWithErrorBoundary(() => import("@/pages/ObjectRecords"));
const RecordPage      = lazyWithErrorBoundary(() => import("@/pages/RecordPage"));
const MemoryPage      = lazyWithErrorBoundary(() => import("@/pages/MemoryPage"));
// The GTM Brain (GET-1400): market, personas, pillars, objections, competitors, signals, keywords, voice.
const BrainPage       = lazyWithErrorBoundary(() => import("@/pages/BrainPage"));
// The sidebar's Build group: the Data model (GET-1617), the tables and their records.
const DataModelPage   = lazyWithErrorBoundary(() => import("@/pages/DataModelPage"));
// The Inbox (GET-1399), public since GET-1743: its route sat in the Cloud-only route file, so a
// self-host had the sidebar link and a 404. Its API (/api/inbox) was always open source.
const InboxPage       = lazyWithErrorBoundary(() => import("@/components/inbox/SignalInbox"));

function InboxRoute() {
  // Priorities' old links (?item=, ?tab=) land there.
  const { search } = useLocation();
  const q = new URLSearchParams(search);
  if (q.has("item") || q.has("tab")) return <Navigate to={`/priorities${search}`} replace />;
  return <Suspense fallback={<TableLoader />}><InboxPage /></Suspense>;
}
const BrainSetup      = lazyWithErrorBoundary(() => import("@/pages/BrainSetup"));
// Lists / triggers / reports / tasks / skills are headless — backends live, no pages.
// The Vault retired 2026-07-31: only the ICP survived, and it lives on /icp now.
const Note            = lazyWithErrorBoundary(() => import("@/pages/Note"));
const NotFound        = lazyWithErrorBoundary(() => import("@/pages/NotFound"));

/** An old standalone page's address → its Settings section, query and hash kept (GET-1043). */
/** Settings, except an old ?section=context link: Knowledge is the Context sidebar's now (GET-1082). */
/** /knowledge?… → /wiki?…, query and hash kept (GET-1183). */
function WikiRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={`/wiki${search}${hash}`} replace />;
}

function SettingsRoute() {
  const [params] = useSearchParams();
  // A section removed on 2026-11-17 lands on the Settings home.
  if (REMOVED_SECTIONS.has(params.get("section") ?? "")) return <Navigate to="/settings" replace />;
  if (params.get("section") === "context") {
    const rest = new URLSearchParams(params);
    rest.delete("section");
    return <Navigate to={`/wiki${rest.size ? `?${rest}` : ""}`} replace />;
  }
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
      {/* The Workspace layer's full-screen pages (the admin tools), when this build has it. */}
      {cloud.fullScreenRoutes}

      {/* The Playground became the agent on Home — it's the product now, not a
          sandbox, so it lives inside the app shell like every other surface. */}
      <Route path="/playground" element={<Navigate to="/" replace />} />

      {/* The graph — two tabs (GET-472): GTM (the brain) and Relationships (accounts and people),
          inside the app shell so the sidebar stays on the left. */}
      {/* Memory (GET-1276): topics, each with its page, and the memory graph. */}
      <Route path="/memory" element={
        <StandardLayout>
          <div className="relative h-full w-full overflow-hidden">
            <Suspense fallback={<MinimalLoader />}><MemoryPage /></Suspense>
          </div>
        </StandardLayout>
      } />

      {/* The full graph page is retired (2026-11-17): the Context Graph's graph view, and the sidebar's
          Graph panel on any page, cover it. */}
      <Route path="/graph" element={<Navigate to="/memory?view=graph" replace />} />

      {/* Settings — the Attio-style full-screen takeover. Renders its own sidebar
          and replaces the app shell, so it lives OUT here with /graph rather than
          inside StandardLayout. The active section is driven by ?section=… */}
      <Route path="/settings" element={<SettingsRoute />} />

      {/* Connect one source from a link the user's agent handed them in the chat (GET-1676), full
          screen and open during first run. Before it, /connect/:tab was an old page's address. */}
      <Route path="/connect/:slug" element={<Suspense fallback={<MinimalLoader />}><ConnectSource /></Suspense>} />

      {/* A new person's first pages (GET-1189), full screen, before the app. */}
      <Route path="/welcome" element={<Suspense fallback={<MinimalLoader />}><Welcome /></Suspense>} />

      {/* Standalone note + report pages — opened in a new tab, clean full-page markdown. */}
      <Route path="/note/:id" element={<Suspense fallback={<MinimalLoader />}><Note /></Suspense>} />

      {/* Standard layout — sidebar + conditional header */}
      <Route path="*" element={
        <StandardLayout>
          <Routes>
            {/* Admin lives in Settings › Workspace (GET-430). Every URL it had before — the
                /workspace root and the older /company/… ones — lands on the same panel there. */}
            <Route path="/workspace"      element={<WorkspaceToSettings />} />
            <Route path="/workspace/:tab" element={<WorkspaceToSettings />} />
            <Route path="/company/usage"    element={<BillingRoute section="usage" />} />
            <Route path="/company/adoption" element={<Navigate to="/" replace />} />
            <Route path="/company/general"  element={<WorkspaceToSettings tab="general" />} />
            <Route path="/company/members"  element={<WorkspaceToSettings tab="members" />} />
            <Route path="/company/billing"  element={<BillingRoute section="billing" />} />
            {/* Personal workspace — the member's private vault (settings + folders),
                in the app shell. The sidebar item shows the first name. */}
            {/* The personal workspace surface is retired — its config panes moved into
                Settings (Connections group). Send any old /connect link there. */}
            <Route path="/connect"       element={<Navigate to="/settings" replace />} />
            {/* The in-app Install / CLI-setup page lives at /get-started. It must NOT be at
                /install: nginx proxies /install to the API's curl-script endpoint, so a browser
                loading /install gets the raw shell script instead of this page. Old /install
                links bounce here (client-side); a hard reload of /install is caught by the API,
                which redirects browsers to /get-started. */}
            <Route path="/get-started" element={<Navigate to="/?getstarted=1" replace />} />
            <Route path="/install"    element={<Navigate to="/get-started" replace />} />
            {/* Integrations and Webhooks live in Settings (GET-1043): Personal and Shared as tabs of one
                page. The old addresses forward there with their query, so ?connect= links still connect. */}
            <Route path="/integrations"    element={<ToSettingsSection section="integrations" />} />
            <Route path="/company-sources" element={<ToSettingsSection section="company-sources" />} />
            {/* /playground and /graph are mounted above as full-screen routes — no sidebar */}
            {/* The GTM Brain (GET-1400), in the sidebar in place of the Context Graph (/memory still opens by link). */}
            <Route path="/brain" element={<div className="relative h-full w-full overflow-hidden"><Suspense fallback={<MinimalLoader />}><BrainPage /></Suspense></div>} />
            {/* The brain's Changelog (GET-1423) and every file and folder by its own address, like Swan's
                (GET-1425): /brain/changelog, /brain/VALUE-PROP.md, /brain/personas/gtm-engineer.md. /brain/setup
                below is matched first (a static route outranks the splat). */}
            <Route path="/brain/*" element={<div className="relative h-full w-full overflow-hidden"><Suspense fallback={<MinimalLoader />}><BrainPage /></Suspense></div>} />
            {/* The Build group: the Data model (GET-1617), every table the workspace has and its records. Every
                plan, self-host too. Its schema is configured in Settings › Data model. */}
            <Route path="/inbox" element={<InboxRoute />} />
            <Route path="/data" element={<Suspense fallback={<MinimalLoader />}><DataModelPage /></Suspense>} />
            <Route path="/data/:key" element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><DataModelPage /></Suspense></RequiresFeature>} />
            {/* The research setup (GET-1400 PR 2): from an empty brain and the welcome flow. */}
            <Route path="/brain/setup" element={<Suspense fallback={<MinimalLoader />}><BrainSetup /></Suspense>} />
            {/* Skills live in Artifacts. */}
            <Route path="/skills"     element={<Navigate to="/artifacts?tab=skills" replace />} />
            {/* Workflows — trigger, steps, destination (called Automations until GET-1041/1043, then
                Workflows, then Rev Plays from 2026-10-29, and Workflows again since GET-1203).
                /automations and /rev-plays were their addresses; both keep resolving, id and query
                string included, so links in email, Slack and open tabs land on the same page. */}
            <Route path="/workflows" element={PLAYS_COMING_SOON ? <PlaysComingSoon /> : <RequiresFeature feature="automations"><Suspense fallback={<MinimalLoader />}><Workflows /></Suspense></RequiresFeature>} />
            {/* One workflow, read-only (GET-1371): its flow or its code, the latest output and its runs.
                Workflows are made and changed by the user's own agent; /workflows/new has nothing to open. */}
            <Route path="/workflows/new" element={<Navigate to="/workflows" replace />} />
            <Route path="/workflows/:id" element={PLAYS_COMING_SOON ? <PlaysComingSoon /> : <RequiresFeature feature="automations"><Suspense fallback={<MinimalLoader />}><WorkflowRoute /></Suspense></RequiresFeature>} />
            {/* Shown as Plays since GET-1468; /plays opens the same pages. */}
            <Route path="/plays"           element={<LegacyAutomationsRedirect />} />
            <Route path="/plays/:id"       element={PLAYS_COMING_SOON ? <PlaysComingSoon /> : <RequiresFeature feature="automations"><PlayRoute /></RequiresFeature>} />
            <Route path="/rev-plays"       element={<LegacyAutomationsRedirect />} />
            <Route path="/rev-plays/:id"   element={<LegacyAutomationsRedirect />} />
            <Route path="/automations"     element={<LegacyAutomationsRedirect />} />
            <Route path="/automations/:id" element={<LegacyAutomationsRedirect />} />
            <Route path="/keys"       element={<KeysRoute />} />
            <Route path="/keys/:id"   element={<KeyDetailRoute />} />
            {/* Integrations + Webhooks live inside Settings now (2026-07-31). The old
                standalone paths redirect into their section so nothing 404s. */}
            <Route path="/webhooks"   element={<ToSettingsSection section="webhooks" />} />
            {/* Events moved into the Logs drawer's Signals tab (GET-1155); old links open it there. */}
            <Route path="/events"     element={<OpenSignals />} />
            <Route path="/routing"    element={<OpenRouting />} />
            {/* Who the open mentions are (GET-1152): reached from Settings and the end of a backfill. */}
            {/* Review lives in the Logs drawer (GET-1155); the CLI's end-of-backfill link still lands here. */}
            <Route path="/review"     element={<Navigate to="/companies" replace />} />
            {/* What the Context Graph sidebar's Intelligence tree opens (GET-1082). */}
            <Route path="/artifacts" element={<Suspense fallback={<TableLoader />}><Artifacts /></Suspense>} />
            <Route path="/wiki" element={<Suspense fallback={<MinimalLoader />}><Artifacts /></Suspense>} />
            <Route path="/dashboards" element={<Navigate to="/artifacts?tab=dashboards" replace />} />
            <Route path="/dashboards/:id" element={<RequiresFeature feature="dashboards"><Suspense fallback={<MinimalLoader />}><Dashboard /></Suspense></RequiresFeature>} />
            <Route path="/knowledge" element={<WikiRedirect />} />
            {/* Triggers are headless (2026-07-14): the engine and MCP tools stay live, but
                there's no page. Old links redirect so nothing 404s. */}
            <Route path="/triggers"   element={<Navigate to="/companies" replace />} />

            <Route path="/billing" element={<BillingRoute section="billing" />} />
            <Route path="/usage" element={<BillingRoute section="usage" />} />
            {/* Adoption had a Settings section until 2026-11-17; old links land on Settings. */}
            <Route path="/adoption"  element={<Navigate to="/settings" replace />} />
            {/* A page an agent or a workflow wrote, read inside Artifacts (GET-1379). The Pages
                area (/pages, the three-column wiki) is gone; its old addresses redirect here. */}
            <Route path="/artifacts/pages/:id" element={<Suspense fallback={<MinimalLoader />}><DocPage /></Suspense>} />
            <Route path="/pages" element={<RedirectToPage />} />
            <Route path="/pages/:id" element={<RedirectToPage />} />
            {/* The private Intelligence report after `root backfill` (GET-1199): the latest, or one. */}
            <Route path="/report" element={<Suspense fallback={<MinimalLoader />}><IntelligenceReportPage /></Suspense>} />
            <Route path="/report/:id" element={<Suspense fallback={<MinimalLoader />}><IntelligenceReportPage /></Suspense>} />
            <Route path="/docs" element={<RedirectToPage />} />
            <Route path="/docs/:id" element={<RedirectToPage />} />
            {/* Studio (formerly "Focus") — the account-grouped "needs attention"
                worklist. Open to all. The old My Studio rep queue is retired; its
                /studio URL now belongs to this page, and /focus redirects here so
                existing links survive. */}
            {/* Studio is folded into Home (GET-476): its worklist became Needs attention, and each
                recommendation opens at /home/:id (GET-478). The address still lands. */}
            <Route path="/studio" element={<Navigate to="/" replace />} />
            {/* Legacy /focus links → /studio. */}
            <Route path="/focus" element={<Navigate to="/" replace />} />
            <Route path="/focus/draft" element={<Navigate to="/" replace />} />

            <Route path="/" element={<HomeRoute />} />
            {/* There is no in-app agent (2026-11-17): old chat links land on Home, query dropped. */}
            <Route path="/chat" element={<Navigate to="/" replace />} />
            {/* Pages removed on 2026-11-17: Customers, Meetings, the shared-with-you list and the empty
                workspace. Old links land on a live page. Tasks came back on 2026-11-20 (GET-1456). */}
            <Route path="/customers" element={<Navigate to="/companies" replace />} />
            <Route path="/meetings"  element={<Navigate to="/" replace />} />
            <Route path="/shared"    element={<Navigate to="/" replace />} />
            <Route path="/empty"     element={<Navigate to="/" replace />} />
            {/* Activity — the member's own observation stream (footer icon). */}
            <Route path="/activity" element={<Suspense fallback={<MinimalLoader />}><Activity mine /></Suspense>} />
            {/* /settings is a full-screen takeover mounted OUTSIDE StandardLayout
                (next to /graph) — it is not routed here. */}

            {/* Companies = the companies list + one company; People = the contacts list + people.
                URLs match the nav names: /companies, /companies/:id, /contacts, /contacts/:id. People was the
                old name: /people and /people/:id forward, and /accounts forwards to /companies (GET-1357). */}
            <Route path="/companies"     element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><AccountsIndex /></Suspense></RequiresFeature>} />
            {/* A custom object's records (GET-1115): Settings > Data model defines the object. */}
            <Route path="/objects/:key"  element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><ObjectRecords /></Suspense></RequiresFeature>} />
            <Route path="/objects/:key/:id" element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><RecordPage /></Suspense></RequiresFeature>} />
            <Route path="/companies/:id" element={<RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><Companies /></Suspense></RequiresFeature>} />
            {/* One deal's page is Cloud's, on the workspace plans only (cloud.dealPages, GET-1008). Without
                it a deal is listed on its account and never opens, so an old deal link lands on the account. */}
            {!cloud.dealPages && <Route path="/accounts/:id/deals/:dealId" element={<RedirectToAccount />} />}
            <Route path="/contacts"      element={<Suspense fallback={<MinimalLoader />}><Accounts /></Suspense>} />
            <Route path="/contacts/:id"  element={<Suspense fallback={<MinimalLoader />}><People /></Suspense>} />
            <Route path="/people"        element={<Navigate to="/contacts" replace />} />
            <Route path="/people/:id"    element={<PeopleToContact />} />
            {/* Back-compat redirects for the old paths. (/pipeline is now the Pipeline
                page itself — see below — so it no longer redirects to the board.) */}
            <Route path="/accounts"      element={<AccountsToCompanies />} />
            <Route path="/accounts/*"    element={<AccountsToCompanies />} />
            {/* Lists (lead database) now lives in Partner OS — routes removed from the graph app. */}
            <Route path="/settings/*" element={<Navigate to="/settings" replace />} />

            {/* The Workspace layer's pages, when this build has it (GET-754). */}
            {cloud.routes}

            <Route path="*" element={<Suspense fallback={<MinimalLoader />}><NotFound /></Suspense>} />
          </Routes>
        </StandardLayout>
      } />
    </Routes>
    </TabsProvider>
  );
}
