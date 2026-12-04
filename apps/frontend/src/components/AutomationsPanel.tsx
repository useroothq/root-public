// The Workflows content, shared by the standalone page and the Settings section.
//
// Read-only since GET-1371: workflows are created and changed by the user's own agent over MCP, so
// this is the list of what runs (WorkflowsList), with no New button and no editor. The old list with
// templates and Run history (BuiltInAutomations) is kept in the tree but no longer routed here.
import { WorkflowsPage } from "@/components/WorkflowsList";

export function AutomationsPanel() {
  return <WorkflowsPage />;
}
