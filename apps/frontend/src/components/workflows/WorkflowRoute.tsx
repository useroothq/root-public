// /workflows/:id (GET-1438): open the operational workflow in TeamWorkflowEditor.
import { useParams } from "react-router-dom";
import { TeamWorkflowEditor } from "./TeamWorkflowEditor";

export default function WorkflowRoute() {
  const { id = "" } = useParams();
  return <TeamWorkflowEditor id={id} />;
}
