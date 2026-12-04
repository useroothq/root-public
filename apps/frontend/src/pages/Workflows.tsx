// Workflows, shown as Plays (GET-1468). Built, tested and run in the app (GET-1438), on every plan
// and on self-host (GET-1722); with no plan, the read-only list, where workflows are set up by the
// user's own agent over MCP (AutomationsPanel).
//
// Interface refresh (GET-616): the top bar names the page; the panel draws its own toolbar row.
import WorkflowsHome from "@/components/workflows/WorkflowsHome";

export default function Workflows() {
  return (
    <div className="h-full overflow-y-auto bg-background">
      <WorkflowsHome />
    </div>
  );
}
