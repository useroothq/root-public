// Workflows. Cloud may draw its own list (GET-1438, cloud.workflows.List): on the Team plan that is
// where workflows are built, tested and run in the app. Otherwise, and in the open-source app, the
// read-only list as before: workflows are set up by the user's own agent over MCP (AutomationsPanel).
//
// Interface refresh (GET-616): the top bar names the page; the panel draws its own toolbar row.
import { lazy, Suspense } from "react";
import { AutomationsPanel } from "@/components/AutomationsPanel";
import { cloud } from "@/lib/cloud";

const CloudList = cloud.workflows?.List ? lazy(cloud.workflows.List) : null;

export default function Workflows() {
  return (
    <div className="h-full overflow-y-auto bg-background">
      {CloudList ? <Suspense fallback={null}><CloudList /></Suspense> : <AutomationsPanel />}
    </div>
  );
}
