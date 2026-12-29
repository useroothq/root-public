import React, { lazy, Suspense } from "react";
import { useSearchParams } from "react-router-dom";
import { Loader2 } from "lucide-react";

const AccountsIndex = lazy(() => import("@/pages/AccountsIndex"));
const PeopleList = lazy(() => import("@/pages/Accounts"));

type RelTab = "companies" | "people";

function PaneLoader() {
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
    </div>
  );
}

export default function RelationshipsPage({ initialTab }: { initialTab?: RelTab } = {}) {
  const [params] = useSearchParams();
  const paramTab = params.get("tab");
  // Only switch between Companies and People when ?tab is explicitly one of those two;
  // sub-tabs like ?tab=proposed or ?tab=duplicates belong to the active list page.
  const activeTab: RelTab =
    paramTab === "people" || paramTab === "companies"
      ? paramTab
      : initialTab ?? "companies";

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <div className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
        {activeTab === "companies" && (
          <Suspense fallback={<PaneLoader />}>
            <AccountsIndex hideSidebar />
          </Suspense>
        )}

        {activeTab === "people" && (
          <Suspense fallback={<PaneLoader />}>
            <PeopleList hideSidebar />
          </Suspense>
        )}
      </div>
    </div>
  );
}
