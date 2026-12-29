// Adapter mapping real backend `/api/team-workflows` & `/api/team-workflows/runs` rows
// onto `RootWorkflow` / `WorkflowRunEntry` shapes for WorkflowsBuilderPage + WorkflowCanvas.
import type {
  RootWorkflow,
  StepExecutionStatus,
  TriggerType,
  WorkflowEdge,
  WorkflowRunEntry,
  WorkflowStep,
} from "./workflowsStore";

export type BackendWorkflow = {
  id: string;
  name: string;
  description?: string | null;
  runtime: "team" | "agent";
  status: "live" | "draft";
  enabled: boolean;
  visibility: "company" | "personal";
  owner?: { id: string; name: string | null } | null;
  trigger: {
    kind: string;
    frequency?: string | null;
    at?: string | null;
    day_of_week?: number | null;
    day_of_month?: number | null;
    timezone?: string | null;
    call_scope?: string | null;
    topics?: string[];
  };
  runs_30d?: number;
  last_run_at?: string | null;
  last_status?: string | null;
  action_kind?: string | null;
  prompt?: string | null;
  channels?: Record<string, any> | null;
  graph?: {
    steps?: WorkflowStep[];
    edges?: WorkflowEdge[];
    governance?: "approval" | "readonly";
    connectors?: Record<string, boolean>;
  } | null;
  can_edit?: boolean;
  can_delete?: boolean;
};

export type BackendWorkflowRun = {
  id: string;
  workflow_id: string;
  workflow_name: string;
  trigger?: string | null;
  status: string;
  error?: string | null;
  summary?: string | null;
  step_log?: Array<{ node_id?: string; status?: string; durationMs?: number; summary?: string }>;
  started_at: string;
  finished_at?: string | null;
  duration_ms?: number | null;
};

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "Never";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "Never";
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days === 1) return "Yesterday";
  return `${days}d ago`;
}

function triggerTypeOf(kind?: string): TriggerType {
  if (kind === "clock") return "on_schedule";
  if (kind === "call_ended") return "on_root_event";
  return "on_demand";
}

function scheduleFreqLabel(freq?: string | null, dow?: number | null): string {
  if (freq === "daily") return "Daily";
  if (freq === "monthly") return "Monthly";
  if (freq === "weekly") {
    const days = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
    return `Weekly, ${days[dow ?? 1] ?? "Mondays"}`;
  }
  return "Daily";
}

function rootEventLabel(w: BackendWorkflow): string {
  if (w.trigger.kind === "call_ended") {
    const scope = w.trigger.call_scope === "external" ? "External call" : w.trigger.call_scope === "internal" ? "Internal call" : "Call";
    return `${scope} ended`;
  }
  if (w.trigger.kind === "clock") {
    return `${scheduleFreqLabel(w.trigger.frequency, w.trigger.day_of_week)} · ${w.trigger.at || "20:00"}`;
  }
  return "Manual run";
}

/** Synthesize a clean visual DAG for backend workflows that don't yet have a stored `draft.graph`. */
function fallbackGraphFor(w: BackendWorkflow): { steps: WorkflowStep[]; edges: WorkflowEdge[]; connectors: Record<string, boolean> } {
  const ch = w.channels ?? {};
  const linearOn = ch?.linear?.on === true || w.action_kind === "linear_reality_sync";
  const slackOn = ch?.slack?.on === true;
  const emailOn = ch?.email?.on === true;

  const steps: WorkflowStep[] = [
    {
      id: "s1",
      kind: "trigger",
      app: w.trigger.kind === "clock" ? "schedule" : "root",
      appLabel: w.trigger.kind === "clock" ? "Schedule" : "Root",
      title: rootEventLabel(w),
      subtitle: w.trigger.kind === "clock" ? `Runs in ${w.trigger.timezone || "UTC"}` : "Starts workflow execution",
      permission: "Trigger",
      position: { x: 40, y: 150 },
      config: [],
      outputs: ["Trigger.context"],
      guardrail: "Deduplicated per occurrence.",
      executionMode: "auto",
      sampleInput: {},
      sampleOutput: { trigger: w.trigger.kind },
    },
    {
      id: "s2",
      kind: "ai",
      app: "ai",
      appLabel: "Root",
      title: "Run agent instructions",
      subtitle: (w.prompt || w.description || "Analyze workspace context").slice(0, 56),
      permission: "Read-only",
      position: { x: 330, y: 150 },
      config: [{ key: "prompt", label: "Instructions", type: "textarea", value: w.prompt || "" }],
      outputs: ["Agent.report"],
      guardrail: "Scoped to workspace permissions.",
      executionMode: "auto",
      sampleInput: {},
      sampleOutput: {},
    },
  ];

  const edges: WorkflowEdge[] = [{ id: "e-s1-s2", source: "s1", target: "s2" }];
  const outputs: WorkflowStep[] = [];
  let y = 60;

  if (linearOn) {
    outputs.push({
      id: "s3-linear",
      kind: "action",
      app: "linear",
      appLabel: "Linear",
      title: "Sync Linear issues",
      subtitle: "Cross-check or update workspace issues",
      permission: "External send",
      position: { x: 640, y },
      config: [],
      outputs: ["Linear.issues"],
      guardrail: "Approval-gated unless configured.",
      executionMode: "approval",
      sampleInput: {},
      sampleOutput: {},
    });
    y += 140;
  }
  if (slackOn) {
    outputs.push({
      id: "s3-slack",
      kind: "action",
      app: "slack",
      appLabel: "Slack",
      title: "Post to Slack",
      subtitle: ch?.slack?.channel ? String(ch.slack.channel) : "Configured Slack channel",
      permission: "Output",
      position: { x: 640, y },
      config: [],
      outputs: ["Slack.message_ts"],
      guardrail: "Skips empty digests.",
      executionMode: "auto",
      sampleInput: {},
      sampleOutput: {},
    });
    y += 140;
  }
  if (emailOn) {
    outputs.push({
      id: "s3-email",
      kind: "action",
      app: "email",
      appLabel: "Email",
      title: "Send email summary",
      subtitle: "Email configured recipients",
      permission: "External send",
      position: { x: 640, y },
      config: [],
      outputs: ["Email.sent"],
      guardrail: "Verified recipients only.",
      executionMode: "auto",
      sampleInput: {},
      sampleOutput: {},
    });
  }

  if (outputs.length === 0) {
    outputs.push({
      id: "s3-doc",
      kind: "action",
      app: "root",
      appLabel: "Root",
      title: "Save output page",
      subtitle: "Recorded in workflow run history",
      permission: "Output",
      position: { x: 640, y: 150 },
      config: [],
      outputs: ["Root.document_id"],
      guardrail: "Private runs remain owner-only.",
      executionMode: "auto",
      sampleInput: {},
      sampleOutput: {},
    });
  }

  for (const out of outputs) {
    steps.push(out);
    edges.push({ id: `e-s2-${out.id}`, source: "s2", target: out.id });
  }

  return {
    steps,
    edges,
    connectors: {
      linear: linearOn,
      slack: slackOn,
      hubspot: false,
      notion: false,
      web_search: false,
      salesforce: false,
    },
  };
}

export function mapBackendWorkflow(w: BackendWorkflow): RootWorkflow {
  const stored = w.graph && Array.isArray(w.graph.steps) && w.graph.steps.length > 0 ? w.graph : null;
  const graph = stored
    ? {
        steps: stored.steps!,
        edges: Array.isArray(stored.edges) ? stored.edges : [],
        connectors: stored.connectors ?? {},
      }
    : fallbackGraphFor(w);

  return {
    id: w.id,
    name: w.name,
    description: w.description || "Workspace workflow powered by Root.",
    enabled: Boolean(w.enabled),
    unpublished: !w.enabled && !w.last_run_at,
    governance: stored?.governance ?? "approval",
    governanceLabel: stored?.governance === "readonly" ? "Recommend only" : "Approval required",
    trigger: triggerTypeOf(w.trigger?.kind),
    scheduleFreq: scheduleFreqLabel(w.trigger?.frequency, w.trigger?.day_of_week),
    scheduleTime: w.trigger?.at || "20:00",
    scheduleTz: w.trigger?.timezone || "UTC",
    rootEvent: rootEventLabel(w),
    prompt: w.prompt || "",
    attachedChips: [
      ...(w.channels?.linear?.on || w.action_kind === "linear_reality_sync" ? ["Linear Issues"] : []),
      "Root Activity",
      ...(w.channels?.slack?.on ? ["Slack"] : []),
    ],
    linkedDocs: [],
    connectors: graph.connectors,
    lastRunAgo: formatRelativeTime(w.last_run_at),
    runsCount: Number(w.runs_30d ?? 0),
    members: w.owner?.name
      ? [{ name: w.owner.name, role: "Full access" }]
      : [{ name: "Root Workspace", subtitle: "Workspace members", role: "Full access" }],
    steps: graph.steps,
    edges: graph.edges,
    evaluations: { passRate: "—", totalCases: 0, avgLatency: "—", avgCost: "—", cases: [] },
  };
}

export function mapBackendRun(r: BackendWorkflowRun): WorkflowRunEntry {
  const status: WorkflowRunEntry["status"] =
    r.status === "error" || r.status === "failed"
      ? "failed"
      : r.status === "running"
        ? "running"
        : r.status === "skipped" || r.status === "waiting"
          ? "waiting"
          : "completed";

  const stepStates: Record<string, { status: StepExecutionStatus; durationMs?: number; summary?: string }> = {};
  for (const s of r.step_log ?? []) {
    if (!s?.node_id) continue;
    const st: StepExecutionStatus =
      s.status === "success" || s.status === "failed" || s.status === "waiting" || s.status === "running" || s.status === "skipped"
        ? s.status
        : "success";
    stepStates[s.node_id] = {
      status: st,
      durationMs: Number.isFinite(Number(s.durationMs)) ? Number(s.durationMs) : undefined,
      summary: s.summary,
    };
  }

  return {
    id: r.id,
    workflowId: r.workflow_id,
    workflowName: r.workflow_name,
    trigger: r.trigger || "schedule",
    status,
    ranAt: formatRelativeTime(r.started_at),
    duration: r.duration_ms != null ? `${(r.duration_ms / 1000).toFixed(1)}s` : "—",
    summary: r.summary || r.error || (status === "completed" ? "Completed successfully." : status === "waiting" ? "Skipped." : "Run failed."),
    errorMessage: r.error || undefined,
    stepStates: Object.keys(stepStates).length ? stepStates : undefined,
  };
}
