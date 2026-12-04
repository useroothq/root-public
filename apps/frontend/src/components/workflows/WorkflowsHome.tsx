// Workflows (GET-1438): every plan and self-host build, test and run them here (GET-1722); no plan keeps the
// read-only list (AutomationsPanel), where workflows are set up by the user's own agent over MCP.
import { AutomationsPanel } from "@/components/AutomationsPanel";
import { TeamWorkflowsPage } from "./TeamWorkflowsList";
import { useCanBuildWorkflows } from "./useTeamWorkflows";

export default function WorkflowsHome() {
  const { canBuild } = useCanBuildWorkflows();
  return canBuild ? <TeamWorkflowsPage /> : <AutomationsPanel />;
}
