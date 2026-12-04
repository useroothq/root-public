// /workflows/:id (GET-1438). A workflow built in the app opens in its editor on every plan and self-host
// (GET-1722); one an agent made, and every workflow with no plan, opens on the read-only page (WorkflowPage).
import { lazy, Suspense, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { TeamWorkflowEditor } from "./TeamWorkflowEditor";
import { useCanBuildWorkflows, useTeamFetch } from "./useTeamWorkflows";

const WorkflowPage = lazy(() => import("@/pages/WorkflowPage"));
const Loading = () => <div className="py-16 text-center text-[13px] text-muted-foreground">Loading…</div>;

export default function WorkflowRoute() {
  const { id = "" } = useParams();
  const { canBuild, ready } = useCanBuildWorkflows();
  const call = useTeamFetch();
  const [kind, setKind] = useState<"team" | "agent" | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (!canBuild) { setKind("agent"); return; }
    let alive = true;
    void call<{ runtime?: string }>(`/${id}`).then(r => { if (alive) setKind(r.ok && r.body.runtime === "team" ? "team" : "agent"); }).catch(() => alive && setKind("agent"));
    return () => { alive = false; };
  }, [id, canBuild, ready, call]);
  if (!kind) return <Loading />;
  if (kind === "team") return <TeamWorkflowEditor id={id} />;
  // One the person's agent made over MCP opens on its read-only page (Diagram | Code), on every plan (GET-1470).
  return <Suspense fallback={<Loading />}><WorkflowPage /></Suspense>;
}
