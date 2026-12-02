// The Workflows content, shared by the standalone page and the Settings section.
//
// Read-only since GET-1371: workflows are created and changed by the user's own agent over MCP, so
// this is the list of what runs (WorkflowsList), with no New button and no editor. The old list with
// templates and Run history (BuiltInAutomations) is kept in the tree but no longer routed here.
import { Navigate } from "react-router-dom";
import { WorkflowsPage } from "@/components/WorkflowsList";

export function AutomationsPanel() {
  const query = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  // Approvals are the Inbox's now (GET-1084): an old link lands there.
  if (query.get("view") === "approvals") {
    const run = query.get("run");
    return <Navigate to={run ? `/priorities?item=${encodeURIComponent(`run:${run}`)}` : "/priorities?tab=workflows"} replace />;
  }
  return <WorkflowsPage />;
}
