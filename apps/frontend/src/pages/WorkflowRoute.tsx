// /workflows/:id. Cloud may open an in-app workflow in its editor (GET-1438, cloud.workflows.Route);
// otherwise, and in the open-source app, the read-only page (WorkflowPage).
import { lazy, Suspense } from "react";
import { cloud } from "@/lib/cloud";

const Route = lazy(cloud.workflows?.Route ?? (() => import("@/pages/WorkflowPage")));

export default function WorkflowRoute() {
  return <Suspense fallback={<div className="py-16 text-center text-[13px] text-muted-foreground">Loading…</div>}><Route /></Suspense>;
}
