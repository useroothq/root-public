import { Routes, Route, Navigate, useParams, useLocation, useSearchParams, useNavigate } from "react-router-dom";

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

import React, { Suspense, useEffect } from "react";
import { ApiTopBarProvider } from "@/components/shell/ApiTopBar";
import { AppTopBar, TopBarProvider } from "@/components/shell/topBar";
import { AppShortcuts } from "@/components/shell/Shortcuts";
import { SystemBanner } from "@/components/shell/SystemBanner";
import { AppSidebar } from "@/components/AppSidebar";
import { TrialBanner } from "@/components/TrialBanner";
import { TrialEndedDialog, TrialWelcomeDialog } from "@/components/TrialWelcomeDialog";
import { TabsProvider } from "@/contexts/TabsContext";
import { useAuth } from "@/contexts/AuthContext";
import { usePlan } from "@/hooks/usePlan";
import { hosted } from "@/lib/hosted";
import { REMOVED_SECTIONS } from "@/components/settings/settingsNav";
import { lazyWithErrorBoundary, MinimalLoader, RequiresFeature, RequiresTeam } from "@/components/shell/routeKit";

// Self-host bills nothing, so it has no Billing or Usage page (GET-839).
// Billing and Usage are Settings sections (GET-1447), their query kept (?change, ?topup, ?upgrade).
function BillingRoute({ section }: { section: "billing" | "usage" }) {
  const { selfHosted, loading } = usePlan();
  if (loading) return <MinimalLoader />;
  if (selfHosted) return <Navigate to="/" replace />;
  return <ToSettingsSection section={section} />;
}

function HomeRoute() {
  const { search } = useLocation();
  if (new URLSearchParams(search).get("tab") === "changelog") {
    return <Navigate to="/changelog" replace />;
  }
  // The welcome after onboarding (GET-1735): once, the first time Home opens after /welcome.
  return <Suspense fallback={<MinimalLoader />}><HomeLanding /><TrialWelcomeDialog /></Suspense>;
}

const HomeLanding = lazyWithErrorBoundary(() => import("@/pages/HomeLanding"));
const ConnectSource   = lazyWithErrorBoundary(() => import("@/pages/ConnectSource"));
// An in-app operational workflow opens in TeamWorkflowEditor.
const WorkflowRoute   = lazyWithErrorBoundary(() => import("@/pages/WorkflowRoute"));
const ApiKeys         = lazyWithErrorBoundary(() => import("@/pages/ApiKeys"));
const KeyDetail       = lazyWithErrorBoundary(() => import("@/pages/KeyDetail"));
const People          = lazyWithErrorBoundary(() => import("@/pages/People"));
const Companies       = lazyWithErrorBoundary(() => import("@/pages/Companies"));
// One deal, inside its account (GET-262), on every plan and on self-host (GET-1722).
const Deal            = lazyWithErrorBoundary(() => import("@/pages/Deal"));
const DealRedirect    = lazyWithErrorBoundary(() => import("@/pages/Deal").then((m) => ({ default: m.DealRedirect })));
const ObjectRecords   = lazyWithErrorBoundary(() => import("@/pages/ObjectRecords"));
const RecordPage      = lazyWithErrorBoundary(() => import("@/pages/RecordPage"));
// Company Brain: markdown files, proposals, changelog, and Git sync.
const BrainPage         = lazyWithErrorBoundary(() => import("@/pages/BrainPage"));
const ChangelogPage     = lazyWithErrorBoundary(() => import("@/pages/ChangelogPage"));
const ActivitiesPage    = lazyWithErrorBoundary(() => import("@/pages/ActivitiesPage"));
const VoicePage         = lazyWithErrorBoundary(() => import("@/pages/VoicePage"));
const ReportsDocsPage   = lazyWithErrorBoundary(() => import("@/pages/ReportsDocsPage"));
const RelationshipsPage = lazyWithErrorBoundary(() => import("@/pages/RelationshipsPage"));
// Data model: tables and custom object records.
const DataModelPage   = lazyWithErrorBoundary(() => import("@/pages/DataModelPage"));
const NotFound        = lazyWithErrorBoundary(() => import("@/pages/NotFound"));

function SettingsRoute() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const raw = params.get("section") ?? "profile";
  const target = REMOVED_SECTIONS.has(raw) ? "profile" : raw;
  const passthrough = new URLSearchParams(params);
  passthrough.delete("section");
  const qs = passthrough.toString();
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("open-settings-modal", { detail: { section: target } }));
    navigate(qs ? `/?${qs}` : "/", { replace: true, state: { openSettings: target } });
  }, [target, qs, navigate]);
  return null;
}

function ToSettingsSection({ section }: { section: string }) {
  const { search, hash } = useLocation();
  const rest = search.replace(/^\?/, "");
  return <Navigate to={`/settings?section=${section}${rest ? `&${rest}` : ""}${hash}`} replace />;
}

// App shell — persistent workspace header + scrollable main pane. One shared layout for every
// plan (the API plan used to be a separate control plane; it now shares this shell).
function StandardLayout({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const split = /^\/(voice|inbox|documents|workflows|activities|brain|data|changelog|events|routing|relationships|companies|people|agents|settings)(\/|$)/.test(pathname);
  // No wall since GET-1869: an ended trial or plan is on Free, which keeps the GTM Brain, the audit
  // and the roadmap. The Team pages show the Team panel instead (RequiresTeam).
  return (
    <TopBarProvider>
    {/* `relative` + `overflow-clip` pin the frame to the viewport (GET-890): an absolutely
        positioned element with no positioned ancestor (an `sr-only` input, say) is laid out
        against this box instead of the document, so it can never make <body> taller than the
        screen and let a wheel scroll the whole frame up. `clip`, not `hidden`, so focus() and
        scrollIntoView() cannot scroll the frame itself either. */}
    <div className="repo-shell relative flex h-dvh w-full flex-row overflow-clip bg-[#F7F6F2] text-foreground dark:bg-[#121211]">
      <AppSidebar horizontal>
        <main className={`flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden ${split ? "" : "w-full"}`}>
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
            <SystemBanner />
            <TrialBanner />
            {/* Every page shares one top bar (GET-621); the provider draws it. */}
            <ApiTopBarProvider>
              <div className={`min-h-0 flex-1 ${pathname === "/" ? "overflow-hidden" : "overflow-auto overscroll-contain"}`}>{children}</div>
            </ApiTopBarProvider>
            {/* The Team trial ended and nothing was bought: Upgrade to Team, or continue on Free (GET-1871). */}
            <TrialEndedDialog />
          </div>
        </main>
      </AppSidebar>
      {/* G-then-letter and ? (GET-601). */}
      <AppShortcuts />
    </div>
    </TopBarProvider>
  );
}

export function AppRoutes() {
  // No first-run wizard (GET-1868): a new person lands on Home, which walks them into their agent.
  // Onboarding (the Brain, the audit, the roadmap) happens there; old /welcome links go to Home.
  const { isAuthenticated, userData } = useAuth();
  const wsId = (userData as { workspace?: { id?: string } })?.workspace?.id;
  const { loading: planLoading } = usePlan();
  // Wait for the plan, so nothing flashes on a cold load.
  if (isAuthenticated && wsId && planLoading) return <MinimalLoader />;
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

      {/* Connect one source from a link the user's agent handed them in the chat (GET-1676), full
          screen and open during first run. Before it, /connect/:tab was an old page's address. */}
      <Route path="/connect/:slug" element={<Suspense fallback={<MinimalLoader />}><ConnectSource /></Suspense>} />

      {/* A new person's first pages (GET-1189), full screen, before the app. */}
      <Route path="/welcome" element={<Navigate to="/" replace />} />

      {/* Standard layout — sidebar + conditional header */}
      <Route path="*" element={
        <StandardLayout>
          <Routes>
            <Route path="/" element={<HomeRoute />} />
            <Route path="/changelog" element={<Suspense fallback={<MinimalLoader />}><ChangelogPage /></Suspense>} />
            <Route path="/activities" element={<Suspense fallback={<MinimalLoader />}><ActivitiesPage /></Suspense>} />
            <Route path="/events" element={<Navigate to="/activities" replace />} />
            <Route path="/voice" element={<Suspense fallback={<MinimalLoader />}><VoicePage /></Suspense>} />
            <Route path="/voice/*" element={<Suspense fallback={<MinimalLoader />}><VoicePage /></Suspense>} />
            <Route path="/routing" element={<Navigate to="/people" replace />} />
            <Route path="/relationships" element={<Navigate to="/companies" replace />} />
            <Route path="/agents" element={<Navigate to="/" replace />} />
            <Route path="/settings" element={<SettingsRoute />} />
            {/* The GTM Brain (GET-1400), every file and folder by its own address (GET-1425):
                /brain/changelog, /brain/VALUE-PROP.md. /brain/setup is matched first (a static route outranks the splat). */}
            <Route path="/brain" element={<div className="relative h-full w-full overflow-hidden"><Suspense fallback={<MinimalLoader />}><BrainPage /></Suspense></div>} />
            <Route path="/brain/setup" element={<Navigate to="/brain" replace />} />
            <Route path="/brain/*" element={<div className="relative h-full w-full overflow-hidden"><Suspense fallback={<MinimalLoader />}><BrainPage /></Suspense></div>} />
            <Route path="/inbox" element={<Suspense fallback={<MinimalLoader />}><VoicePage /></Suspense>} />
            <Route path="/inbox/:id" element={<Suspense fallback={<MinimalLoader />}><VoicePage /></Suspense>} />
            <Route path="/configuration" element={<ToSettingsSection section="integrations" />} />
            <Route path="/documents" element={<Suspense fallback={<MinimalLoader />}><ReportsDocsPage /></Suspense>} />
            <Route path="/documents/:id" element={<Suspense fallback={<MinimalLoader />}><ReportsDocsPage /></Suspense>} />
            {/* The Build group: the Data model (GET-1617), every table the workspace has and its records. Every
                plan, self-host too. Its schema is configured in Settings › Data model. */}
            <Route path="/data" element={<RequiresTeam name="The data model"><Suspense fallback={<MinimalLoader />}><DataModelPage /></Suspense></RequiresTeam>} />
            <Route path="/data/:key" element={<RequiresTeam name="The data model"><RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><DataModelPage /></Suspense></RequiresFeature></RequiresTeam>} />

            {/* Operational Workflows (GET-1941). */}
            <Route path="/workflows" element={<Navigate to="/" replace />} />
            <Route path="/workflows/new" element={<Navigate to="/" replace />} />
            <Route path="/workflows/:id" element={<RequiresFeature feature="automations"><Suspense fallback={<MinimalLoader />}><WorkflowRoute /></Suspense></RequiresFeature>} />

            <Route path="/keys"       element={<KeysRoute />} />
            <Route path="/keys/:id"   element={<KeyDetailRoute />} />

            {/* Companies = the companies list + one company; People = the people. /accounts and /contacts
                were the old names and forward (GET-1357, GET-1818). */}
            <Route path="/companies"     element={<RequiresTeam name="Companies"><Suspense fallback={<MinimalLoader />}><RelationshipsPage initialTab="companies" /></Suspense></RequiresTeam>} />
            <Route path="/companies/:id" element={<RequiresTeam name="Companies"><RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><Companies /></Suspense></RequiresFeature></RequiresTeam>} />
            {/* A custom object's records (GET-1115): Settings > Data model defines the object. */}
            <Route path="/objects/:key"  element={<RequiresTeam name="The data model"><RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><ObjectRecords /></Suspense></RequiresFeature></RequiresTeam>} />
            <Route path="/objects/:key/:id" element={<RequiresTeam name="The data model"><RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><RecordPage /></Suspense></RequiresFeature></RequiresTeam>} />
            {/* One deal, inside its account (GET-262), opened from the account's deals. Its own address
                under Deals; the old one inside the account forwards to it. */}
            <Route path="/deals/:dealId" element={<RequiresTeam name="Companies"><RequiresFeature feature="accounts"><Suspense fallback={<MinimalLoader />}><Deal /></Suspense></RequiresFeature></RequiresTeam>} />
            <Route path="/accounts/:id/deals/:dealId" element={<Suspense fallback={<MinimalLoader />}><DealRedirect /></Suspense>} />
            <Route path="/people"      element={<RequiresTeam name="People"><Suspense fallback={<MinimalLoader />}><RelationshipsPage initialTab="people" /></Suspense></RequiresTeam>} />
            <Route path="/people/:id"  element={<RequiresTeam name="People"><Suspense fallback={<MinimalLoader />}><People /></Suspense></RequiresTeam>} />
            <Route path="/contacts"      element={<Navigate to="/people" replace />} />
            <Route path="/contacts/:id"  element={<ContactToPeople />} />
            <Route path="/accounts"      element={<AccountsToCompanies />} />
            <Route path="/accounts/*"    element={<AccountsToCompanies />} />

            {/* Addresses the API, the worker's emails and the docs still link to (GET-1766 kept these):
                Settings sections, the install page, and the Logs drawer's tabs. */}
            <Route path="/integrations"    element={<ToSettingsSection section="integrations" />} />
            <Route path="/company-sources" element={<ToSettingsSection section="integrations" />} />
            <Route path="/webhooks"        element={<ToSettingsSection section="webhooks" />} />
            <Route path="/billing"         element={<BillingRoute section="billing" />} />
            <Route path="/usage"           element={<BillingRoute section="usage" />} />
            {/* The in-app install page is /get-started, never /install: nginx proxies /install to the API's
                curl script, which sends a browser to /get-started. */}
            <Route path="/get-started" element={<Navigate to="/?getstarted=1" replace />} />
            <Route path="/install"     element={<Navigate to="/get-started" replace />} />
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
