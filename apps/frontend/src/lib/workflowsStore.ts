import { useEffect, useState } from "react";

export type TriggerType = "on_demand" | "on_schedule" | "on_root_event" | "on_external_event";
export type AccessRole = "Full access" | "Can run" | "View only";

export type StepKind = "trigger" | "data" | "ai" | "condition" | "approval" | "action";
export type StepApp =
  | "hubspot"
  | "root"
  | "ai"
  | "logic"
  | "approval"
  | "slack"
  | "linear"
  | "email"
  | "schedule";
export type StepExecutionStatus = "idle" | "running" | "success" | "waiting" | "failed" | "skipped";

export type WorkflowStepField = {
  key: string;
  label: string;
  type: "text" | "select" | "textarea";
  value: string;
  options?: string[];
  placeholder?: string;
};

export type WorkflowStep = {
  id: string;
  kind: StepKind;
  app: StepApp;
  appLabel: string;
  title: string;
  subtitle: string;
  permission: "Trigger" | "Read-only" | "Rule" | "Needs approval" | "CRM write" | "Output" | "External send";
  position: { x: number; y: number };
  config: WorkflowStepField[];
  outputs: string[];
  schema?: { field: string; type: string }[];
  guardrail: string;
  executionMode: "auto" | "approval" | "dry_run";
  sampleInput: Record<string, unknown>;
  sampleOutput: Record<string, unknown>;
  avgDuration?: string;
};

export type WorkflowEdge = {
  id: string;
  source: string;
  target: string;
  label?: string;
};

export type WorkflowEvalCase = {
  id: string;
  name: string;
  input: string;
  expected: string;
  actual: string;
  pass: boolean;
};

export type WorkflowRunEntry = {
  id: string;
  workflowId: string;
  workflowName: string;
  label?: string;
  trigger: string;
  status: "completed" | "running" | "waiting" | "failed";
  ranAt: string;
  duration: string;
  costUsd?: string;
  summary: string;
  errorNodeId?: string;
  errorCode?: string;
  errorMessage?: string;
  stepStates?: Record<string, { status: StepExecutionStatus; durationMs?: number; summary?: string }>;
};

export type RootWorkflow = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  unpublished?: boolean;
  governance: "approval" | "readonly";
  governanceLabel: string;
  trigger: TriggerType;
  scheduleFreq: string;
  scheduleTime: string;
  scheduleTz: string;
  rootEvent: string;
  prompt: string;
  attachedChips: string[];
  linkedDocs: string[];
  connectors: Record<string, boolean>;
  lastRunAgo: string;
  runsCount: number;
  members: { name: string; subtitle?: string; avatar?: string; role: AccessRole }[];
  steps: WorkflowStep[];
  edges: WorkflowEdge[];
  evaluations: {
    passRate: string;
    totalCases: number;
    avgLatency: string;
    avgCost: string;
    cases: WorkflowEvalCase[];
  };
};

export type NodeTemplate = {
  category: "Triggers" | "Data & Context" | "AI & Structuring" | "Logic & Approvals" | "Actions & Outputs";
  kind: StepKind;
  app: StepApp;
  appLabel: string;
  title: string;
  subtitle: string;
  permission: WorkflowStep["permission"];
  config: WorkflowStepField[];
  outputs: string[];
  schema?: { field: string; type: string }[];
  guardrail: string;
};

export const NODE_TEMPLATES: NodeTemplate[] = [
  {
    category: "Triggers",
    kind: "trigger",
    app: "hubspot",
    appLabel: "HubSpot",
    title: "Contact created",
    subtitle: "Fires when a new inbound lead creates a HubSpot contact",
    permission: "Trigger",
    config: [
      { key: "object", label: "HubSpot object", type: "select", value: "Contact", options: ["Contact", "Company", "Deal"] },
      { key: "form", label: "Form filter", type: "select", value: "Demo Request & Pricing", options: ["All inbound forms", "Demo Request & Pricing", "Partner referral"] },
    ],
    outputs: ["Contact.email", "Contact.full_name", "Contact.company_domain"],
    guardrail: "Idempotent on HubSpot webhook event ID.",
  },
  {
    category: "Triggers",
    kind: "trigger",
    app: "hubspot",
    appLabel: "HubSpot",
    title: "Deal stage changed",
    subtitle: "Fires when a deal enters Closed Won, Commit, or another stage",
    permission: "Trigger",
    config: [
      { key: "pipeline", label: "Pipeline", type: "select", value: "Sales Pipeline", options: ["Sales Pipeline", "Enterprise", "Expansion"] },
      { key: "stage", label: "Target stage", type: "select", value: "Closed Won", options: ["Closed Won", "Commit", "Negotiation"] },
    ],
    outputs: ["Deal.id", "Deal.name", "Deal.amount", "Deal.owner"],
    guardrail: "Fires once per stage transition.",
  },
  {
    category: "Data & Context",
    kind: "data",
    app: "hubspot",
    appLabel: "HubSpot",
    title: "Search companies & deals",
    subtitle: "Match existing accounts by domain to prevent duplicates",
    permission: "Read-only",
    config: [
      { key: "domain", label: "Match domain", type: "text", value: "{{ Contact.company_domain }}" },
      { key: "scope", label: "Include records", type: "select", value: "Companies + Open Deals + Owners", options: ["Companies only", "Companies + Open Deals + Owners"] },
    ],
    outputs: ["Account.id", "Account.existing_owner", "Account.has_open_deal"],
    guardrail: "Strictly read-only HubSpot lookup.",
  },
  {
    category: "Data & Context",
    kind: "data",
    app: "root",
    appLabel: "Root",
    title: "Get account context",
    subtitle: "Pull shareable calls, emails, and GTM Brain facts for an account",
    permission: "Read-only",
    config: [
      { key: "account", label: "Account lookup", type: "text", value: "{{ Deal.name }}" },
      { key: "window", label: "Lookback window", type: "select", value: "Last 90 days (shareable)", options: ["Last 7 days", "Last 30 days", "Last 90 days (shareable)"] },
    ],
    outputs: ["Context.calls_count", "Context.stakeholders", "Context.commitments"],
    guardrail: "Applies workspace visibility pruning before returning passages.",
  },
  {
    category: "AI & Structuring",
    kind: "ai",
    app: "ai",
    appLabel: "Root",
    title: "Classify record",
    subtitle: "Assign a structured enum tier or status with confidence score",
    permission: "Read-only",
    config: [
      { key: "model", label: "Model", type: "select", value: "Claude Sonnet (Root)", options: ["Claude Sonnet (Root)", "GPT-5 Mini", "Own model key"] },
      { key: "brain", label: "GTM Brain source", type: "select", value: "brain/icp/core.md", options: ["brain/icp/core.md", "STAGES.md", "METRICS.md"] },
      { key: "prompt", label: "Instructions", type: "textarea", value: "Classify the record against our ICP rules and return tier, confidence, and owner conflict." },
    ],
    outputs: ["AI.icp_tier", "AI.confidence", "AI.owner_conflict"],
    schema: [
      { field: "icp_tier", type: "enum: Tier 1 | Tier 2 | Disqualified" },
      { field: "confidence", type: "number (0–1)" },
      { field: "owner_conflict", type: "boolean" },
    ],
    guardrail: "Enforced JSON schema. Cannot mutate CRM records directly.",
  },
  {
    category: "AI & Structuring",
    kind: "ai",
    app: "ai",
    appLabel: "Root",
    title: "Draft structured brief",
    subtitle: "Generate an evidence-cited report or customer handoff brief",
    permission: "Read-only",
    config: [
      { key: "model", label: "Model", type: "select", value: "Claude Sonnet (Root)", options: ["Claude Sonnet (Root)", "Claude Opus (Root)"] },
      { key: "prompt", label: "Instructions", type: "textarea", value: "Synthesize account calls and CRM fields into an executive brief with exact source:// citations." },
    ],
    outputs: ["AI.headline", "AI.brief_markdown"],
    schema: [
      { field: "headline", type: "string" },
      { field: "brief_markdown", type: "markdown" },
    ],
    guardrail: "Requires transcript citations for every flagged claim.",
  },
  {
    category: "Logic & Approvals",
    kind: "condition",
    app: "logic",
    appLabel: "Logic",
    title: "If / Else branch",
    subtitle: "Deterministic branch on structured upstream fields",
    permission: "Rule",
    config: [
      { key: "expression", label: "Condition", type: "text", value: "{{ AI.owner_conflict }} == true" },
      { key: "true_label", label: "True branch label", type: "text", value: "Conflict" },
      { key: "false_label", label: "False branch label", type: "text", value: "No conflict" },
    ],
    outputs: ["Branch.matched"],
    guardrail: "Deterministic rule — cannot be bypassed by an LLM.",
  },
  {
    category: "Logic & Approvals",
    kind: "approval",
    app: "approval",
    appLabel: "Approval",
    title: "Wait for approval",
    subtitle: "Pause execution until a named reviewer approves in Root or Slack",
    permission: "Needs approval",
    config: [
      { key: "reviewer", label: "Reviewer", type: "select", value: "Alex Rivera", options: ["Alex Rivera", "Dom", "Maya Chen"] },
      { key: "channel", label: "Request channel", type: "select", value: "Slack DM", options: ["Root Inbox", "Slack channel", "Slack DM"] },
      { key: "slack_channel", label: "Slack channel", type: "select", value: "#revops-approvals", options: ["#revops-approvals", "#inbound-leads", "#customer-onboarding", "#revenue-forecast"] },
      { key: "slack_dm_user", label: "Slack DM recipient", type: "select", value: "Alex Rivera", options: ["Alex Rivera", "Dom", "Maya Chen"] },
      { key: "timeout", label: "Timeout policy", type: "select", value: "4 hours", options: ["1 hour", "4 hours", "24 hours", "No timeout"] },
      { key: "timeout_action", label: "On timeout", type: "select", value: "Escalate to #revops-approvals", options: ["Escalate to #revops-approvals", "Send reminder DM", "Auto-reject & notify owner"] },
    ],
    outputs: ["Approval.decision", "Approval.reviewer", "Approval.final_payload"],
    guardrail: "Hard pause. Downstream writes and sends never run without explicit approval.",
  },
  {
    category: "Actions & Outputs",
    kind: "action",
    app: "hubspot",
    appLabel: "HubSpot",
    title: "Update CRM record",
    subtitle: "Write approved fields (owner, ICP tier, lifecycle) and log a note",
    permission: "CRM write",
    config: [
      { key: "object", label: "Object", type: "select", value: "Contact", options: ["Contact", "Company", "Deal"] },
      { key: "owner", label: "Owner field", type: "text", value: "{{ Account.existing_owner }}" },
      { key: "note", label: "Activity note", type: "textarea", value: "Updated by Root workflow with verified context." },
    ],
    outputs: ["HubSpot.record_url", "HubSpot.updated_at"],
    guardrail: "Allow-listed properties only. Never creates or deletes deals.",
  },
  {
    category: "Actions & Outputs",
    kind: "action",
    app: "root",
    appLabel: "Root",
    title: "Create report",
    subtitle: "Publish a workspace or private report to Root Documents",
    permission: "Output",
    config: [
      { key: "visibility", label: "Visibility", type: "select", value: "Workspace (Company)", options: ["Workspace (Company)", "Private (Owner only)"] },
      { key: "title", label: "Report title", type: "text", value: "Weekly Pipeline Report — {{ Schedule.period_start }}" },
    ],
    outputs: ["Report.document_id", "Report.url"],
    guardrail: "Saved before external Slack or Email deliveries fire.",
  },
  {
    category: "Actions & Outputs",
    kind: "action",
    app: "slack",
    appLabel: "Slack",
    title: "Send channel message",
    subtitle: "Post a formatted summary or routing alert to a Slack channel",
    permission: "Output",
    config: [
      { key: "channel", label: "Slack channel", type: "select", value: "#revops", options: ["#inbound-leads", "#customer-onboarding", "#revenue-forecast", "#revops"] },
      { key: "message", label: "Message", type: "textarea", value: "{{ AI.headline }}\n{{ Report.url }}" },
    ],
    outputs: ["Slack.message_ts"],
    guardrail: "Internal workspace channels only.",
  },
  {
    category: "Actions & Outputs",
    kind: "action",
    app: "linear",
    appLabel: "Linear",
    title: "Create Linear issue",
    subtitle: "Create a structured onboarding or ops ticket in a Linear team",
    permission: "Output",
    config: [
      { key: "team", label: "Linear team", type: "select", value: "CS · Onboarding", options: ["CS · Onboarding", "REV · RevOps", "ENG · Product"] },
      { key: "title", label: "Issue title", type: "text", value: "Onboard {{ Deal.name }}" },
    ],
    outputs: ["Linear.issue_key", "Linear.url"],
    guardrail: "Output-only ticket creation.",
  },
  {
    category: "Actions & Outputs",
    kind: "action",
    app: "email",
    appLabel: "Email",
    title: "Send email",
    subtitle: "Deliver an approved brief or customer welcome email",
    permission: "External send",
    config: [
      { key: "to", label: "Recipients (max 10)", type: "text", value: "{{ Deal.primary_contact_email }}" },
      { key: "subject", label: "Subject", type: "text", value: "{{ AI.welcome_email_subject }}" },
      { key: "body", label: "Body", type: "textarea", value: "{{ Approval.final_payload }}" },
    ],
    outputs: ["Email.message_id", "Email.sent_count"],
    guardrail: "HTML-escaped delivery capped at 10 recipients. External sends require upstream approval.",
  },
];

const SEED_WORKFLOWS: RootWorkflow[] = [
  {
    id: "wf-inbound-routing",
    name: "Inbound Lead Qualification & Routing",
    description: "Enrich new HubSpot contacts, match existing accounts, classify ICP tier, and route owners with approval on conflicts.",
    enabled: true,
    unpublished: false,
    governance: "approval",
    governanceLabel: "Approval on conflict",
    trigger: "on_external_event",
    scheduleFreq: "Real-time",
    scheduleTime: "00:00",
    scheduleTz: "CET (UTC+1)",
    rootEvent: "HubSpot · Contact created",
    prompt:
      "Evaluate each new inbound HubSpot contact against brain/icp/core.md. Check HubSpot companies and Root account context for active deals or owner conflicts. If a conflict exists, pause for RevOps approval before updating HubSpot.",
    attachedChips: ["HubSpot Contacts", "Account context", "Send to Slack"],
    linkedDocs: ["brain/icp/core.md", "RULES-OF-ENGAGEMENT.md"],
    connectors: { hubspot: true, slack: true, linear: false, notion: false, web_search: false, salesforce: false },
    lastRunAgo: "12m ago",
    runsCount: 418,
    members: [
      { name: "Root Workspace", subtitle: "Workspace members", role: "Full access" },
      { name: "Alex Rivera", role: "Full access" },
    ],
    steps: [
      {
        id: "r1",
        kind: "trigger",
        app: "hubspot",
        appLabel: "HubSpot",
        title: "Contact created",
        subtitle: "Demo Request & Pricing forms · exclude internal domains",
        permission: "Trigger",
        position: { x: 20, y: 120 },
        config: [
          { key: "object", label: "HubSpot object", type: "select", value: "Contact", options: ["Contact", "Company", "Deal"] },
          { key: "form", label: "Form / source filter", type: "select", value: "Demo Request & Pricing", options: ["All inbound forms", "Demo Request & Pricing", "Partner referral"] },
          { key: "exclude", label: "Exclude domains", type: "text", value: "useroothq.com, personal freemail tagged" },
        ],
        outputs: ["Contact.email", "Contact.full_name", "Contact.company_domain", "Contact.source"],
        guardrail: "Deduplicates retries using HubSpot event ID.",
        executionMode: "auto",
        sampleInput: { event: "contact.creation", form: "Demo Request" },
        sampleOutput: {
          email: "claire.wu@harborline.example",
          full_name: "Claire Wu",
          company_domain: "harborline.example",
          source: "organic_search",
        },
        avgDuration: "0.2s",
      },
      {
        id: "r2",
        kind: "data",
        app: "hubspot",
        appLabel: "HubSpot",
        title: "Match company & deals",
        subtitle: "Lookup domain in HubSpot for active deals & owner",
        permission: "Read-only",
        position: { x: 300, y: 120 },
        config: [
          { key: "match_key", label: "Match key", type: "text", value: "{{ Contact.company_domain }}" },
          { key: "crm_scope", label: "HubSpot lookup", type: "select", value: "Companies + Open Deals + Owners", options: ["Companies only", "Companies + Open Deals + Owners"] },
          { key: "root_tools", label: "Root context tools", type: "select", value: "find_accounts + get_account", options: ["find_accounts + get_account", "find_accounts only"] },
        ],
        outputs: ["Account.id", "Account.existing_owner", "Account.has_open_deal", "Account.employee_count"],
        guardrail: "Strictly read-only. Workspace-shareable records only.",
        executionMode: "auto",
        sampleInput: { domain: "harborline.example" },
        sampleOutput: {
          matched_company: "Harborline Systems",
          existing_owner: "alex@root.example",
          has_open_deal: true,
          open_deal_arr: 48000,
          employee_count: 145,
        },
        avgDuration: "0.8s",
      },
      {
        id: "r3",
        kind: "ai",
        app: "ai",
        appLabel: "Root",
        title: "Classify ICP tier",
        subtitle: "Score against GTM Brain ICP & detect ownership conflict",
        permission: "Read-only",
        position: { x: 580, y: 120 },
        config: [
          { key: "model", label: "Model", type: "select", value: "Claude Sonnet (Root)", options: ["Claude Sonnet (Root)", "GPT-5 Mini", "Own key"] },
          { key: "brain", label: "Definitions source", type: "select", value: "brain/icp/core.md", options: ["brain/icp/core.md", "RULES-OF-ENGAGEMENT.md"] },
          {
            key: "prompt",
            label: "Instructions",
            type: "textarea",
            value: "Score {{ Contact.company_domain }} ({{ Account.employee_count }} employees) against brain/icp/core.md. Return icp_tier, confidence, owner_conflict, and recommended_owner.",
          },
        ],
        outputs: ["AI.icp_tier", "AI.confidence", "AI.owner_conflict", "AI.reason"],
        schema: [
          { field: "icp_tier", type: "enum: Tier 1 | Tier 2 | Disqualified" },
          { field: "confidence", type: "number (0–1)" },
          { field: "owner_conflict", type: "boolean" },
          { field: "recommended_owner", type: "string (email)" },
        ],
        guardrail: "Structured JSON output enforced. Cannot mutate HubSpot directly.",
        executionMode: "auto",
        sampleInput: { company: "Harborline Systems", employees: 145, open_deal_arr: 48000 },
        sampleOutput: {
          icp_tier: "Tier 1",
          confidence: 0.94,
          owner_conflict: true,
          recommended_owner: "alex@root.example",
          reason: "Mid-market B2B SaaS with active RevOps hiring and an open $48k deal.",
        },
        avgDuration: "1.9s",
      },
      {
        id: "r4",
        kind: "condition",
        app: "logic",
        appLabel: "Logic",
        title: "Owner conflict?",
        subtitle: "If conflict or open deal → RevOps approval; else auto-route",
        permission: "Rule",
        position: { x: 860, y: 120 },
        config: [
          { key: "condition", label: "Condition", type: "text", value: "{{ AI.owner_conflict }} == true OR {{ Account.has_open_deal }} == true" },
          { key: "false_path", label: "No conflict path", type: "text", value: "Round-robin → HubSpot update" },
          { key: "true_path", label: "Conflict path", type: "text", value: "Wait for approval (RevOps)" },
        ],
        outputs: ["Branch.path"],
        guardrail: "Deterministic rule — LLM cannot bypass this branch.",
        executionMode: "auto",
        sampleInput: { owner_conflict: true, has_open_deal: true },
        sampleOutput: { path: "conflict_approval" },
        avgDuration: "0.1s",
      },
      {
        id: "r5",
        kind: "approval",
        app: "approval",
        appLabel: "Approval",
        title: "Wait for approval",
        subtitle: "Confirms owner before overwriting active account",
        permission: "Needs approval",
        position: { x: 860, y: 310 },
        config: [
          { key: "reviewer", label: "Reviewer", type: "select", value: "Alex Rivera", options: ["Alex Rivera", "Dom", "Maya Chen"] },
          { key: "channel", label: "Request channel", type: "select", value: "Slack DM", options: ["Root Inbox", "Slack channel", "Slack DM"] },
          { key: "slack_channel", label: "Slack channel", type: "select", value: "#revops-approvals", options: ["#revops-approvals", "#inbound-leads", "#customer-onboarding", "#revenue-forecast"] },
          { key: "slack_dm_user", label: "Slack DM recipient", type: "select", value: "Alex Rivera", options: ["Alex Rivera", "Dom", "Maya Chen"] },
          { key: "timeout", label: "Timeout policy", type: "select", value: "4 hours", options: ["1 hour", "4 hours", "24 hours", "No timeout"] },
          { key: "timeout_action", label: "On timeout", type: "select", value: "Escalate to #revops-approvals", options: ["Escalate to #revops-approvals", "Send reminder DM", "Auto-reject & notify owner"] },
        ],
        outputs: ["Approval.decision", "Approval.approved_owner", "Approval.reviewer"],
        guardrail: "Hard pause. HubSpot owner write never executes without an explicit click.",
        executionMode: "approval",
        sampleInput: {
          contact: "claire.wu@harborline.example",
          existing_owner: "alex@root.example",
          proposed_round_robin: "sara@root.example",
        },
        sampleOutput: { decision: "waiting", reviewer: "RevOps Owner", channel: "#revops-approvals" },
        avgDuration: "Paused",
      },
      {
        id: "r6",
        kind: "action",
        app: "hubspot",
        appLabel: "HubSpot",
        title: "Update contact owner",
        subtitle: "Assign owner, set icp_tier & log routing reason note",
        permission: "CRM write",
        position: { x: 1260, y: 120 },
        config: [
          { key: "target", label: "HubSpot contact", type: "text", value: "{{ Contact.email }}" },
          { key: "owner", label: "hubspot_owner_id", type: "text", value: "{{ Approval.approved_owner || Account.existing_owner }}" },
          { key: "tier", label: "icp_tier", type: "text", value: "{{ AI.icp_tier }}" },
          { key: "note", label: "Timeline note", type: "textarea", value: "Routed by Root ({{ AI.icp_tier }}, conf {{ AI.confidence }}). {{ AI.reason }}" },
        ],
        outputs: ["HubSpot.contact_url", "HubSpot.updated_at"],
        guardrail: "Allow-listed properties only: hubspot_owner_id, icp_tier, note. Never deletes records.",
        executionMode: "auto",
        sampleInput: { email: "claire.wu@harborline.example", owner: "alex@root.example", icp_tier: "Tier 1" },
        sampleOutput: { status: 200, updated_fields: ["hubspot_owner_id", "icp_tier"] },
        avgDuration: "0.5s",
      },
      {
        id: "r7",
        kind: "action",
        app: "slack",
        appLabel: "Slack",
        title: "Send channel message",
        subtitle: "Post routed lead card & HubSpot link to #inbound-leads",
        permission: "Output",
        position: { x: 1580, y: 120 },
        config: [
          { key: "channel", label: "Slack channel", type: "select", value: "#inbound-leads", options: ["#inbound-leads", "#revops-approvals", "#sales-alerts"] },
          { key: "mention", label: "Mention assigned owner", type: "select", value: "Yes", options: ["Yes", "No"] },
          { key: "message", label: "Message template", type: "textarea", value: "*New {{ AI.icp_tier }} lead routed* → {{ Account.existing_owner }}\n{{ Contact.full_name }} ({{ Contact.company_domain }})\nReason: {{ AI.reason }}" },
        ],
        outputs: ["Slack.message_ts"],
        guardrail: "Internal workspace channel only.",
        executionMode: "auto",
        sampleInput: { channel: "#inbound-leads", owner: "@alex" },
        sampleOutput: { ok: true, channel: "#inbound-leads", ts: "1766489122.0041" },
        avgDuration: "0.3s",
      },
    ],
    edges: [
      { id: "e-r1-r2", source: "r1", target: "r2" },
      { id: "e-r2-r3", source: "r2", target: "r3" },
      { id: "e-r3-r4", source: "r3", target: "r4" },
      { id: "e-r4-r6", source: "r4", target: "r6", label: "No conflict" },
      { id: "e-r4-r5", source: "r4", target: "r5", label: "Conflict" },
      { id: "e-r5-r6", source: "r5", target: "r6", label: "Approved" },
      { id: "e-r6-r7", source: "r6", target: "r7" },
    ],
    evaluations: {
      passRate: "96%",
      totalCases: 25,
      avgLatency: "3.4s",
      avgCost: "$0.01",
      cases: [
        { id: "ev1", name: "Existing open deal triggers RevOps approval", input: "claire.wu@harborline.example", expected: "owner_conflict = true", actual: "true (0.94 conf)", pass: true },
        { id: "ev2", name: "Net-new Tier 1 SaaS auto-routes via round-robin", input: "ops@fernpoint.example", expected: "Tier 1, no conflict", actual: "Tier 1, no conflict", pass: true },
        { id: "ev3", name: "Personal freemail skips company merge", input: "sam.t@mail.example", expected: "skip domain merge", actual: "skipped merge", pass: true },
        { id: "ev4", name: "Regional subdomain links parent account", input: "vp@eu.lumen.example", expected: "parent match flagged", actual: "missed parent link", pass: false },
      ],
    },
  },
  {
    id: "wf-closed-won-onboarding",
    name: "Closed-Won to Customer Onboarding Handoff",
    description: "Draft a verified handoff brief from sales calls, wait for AE sign-off, then update HubSpot, create a Linear ticket, notify CS in Slack, and send the welcome email.",
    enabled: true,
    unpublished: false,
    governance: "approval",
    governanceLabel: "AE approval required",
    trigger: "on_root_event",
    scheduleFreq: "Real-time",
    scheduleTime: "00:00",
    scheduleTz: "CET (UTC+1)",
    rootEvent: "HubSpot · Deal Closed Won",
    prompt:
      "When a deal moves to Closed Won, pull shareable sales calls and emails for the account. Draft a structured CS handoff brief and welcome email. Pause for Deal Owner approval before updating HubSpot, creating the Linear onboarding issue, posting to Slack, and sending the welcome email.",
    attachedChips: ["Sales calls", "Emails", "Create doc", "Send to Slack"],
    linkedDocs: ["STAGES.md", "ONBOARDING-PLAYBOOK.md"],
    connectors: { hubspot: true, linear: true, slack: true, notion: false, web_search: false, salesforce: false },
    lastRunAgo: "Yesterday",
    runsCount: 34,
    members: [
      { name: "Root Workspace", subtitle: "Workspace members", role: "Full access" },
      { name: "Alex Rivera", role: "Full access" },
    ],
    steps: [
      {
        id: "c1",
        kind: "trigger",
        app: "hubspot",
        appLabel: "HubSpot",
        title: "Deal Closed Won",
        subtitle: "Sales Pipeline · stage changed to Closed Won",
        permission: "Trigger",
        position: { x: 20, y: 170 },
        config: [
          { key: "pipeline", label: "Pipeline", type: "select", value: "Sales Pipeline", options: ["Sales Pipeline", "Enterprise", "Expansion"] },
          { key: "stage", label: "Target stage", type: "select", value: "Closed Won", options: ["Closed Won", "Contract Signed"] },
        ],
        outputs: ["Deal.id", "Deal.name", "Deal.amount", "Deal.owner", "Deal.primary_contact_email"],
        guardrail: "Fires once per stage transition.",
        executionMode: "auto",
        sampleInput: { deal_id: "hs_deal_88412", new_stage: "closedwon" },
        sampleOutput: {
          deal_name: "Fernpoint Logistics — Annual",
          amount: 64000,
          owner: "Alex Rivera",
          primary_contact_email: "elena@fernpoint.example",
        },
        avgDuration: "0.2s",
      },
      {
        id: "c2",
        kind: "data",
        app: "root",
        appLabel: "Root",
        title: "Get account context",
        subtitle: "Pull shareable sales calls, stakeholders & committed scope",
        permission: "Read-only",
        position: { x: 300, y: 170 },
        config: [
          { key: "account", label: "Account lookup", type: "text", value: "{{ Deal.name }}" },
          { key: "window", label: "Conversation window", type: "select", value: "Last 90 days (shareable)", options: ["Last 30 days", "Last 90 days (shareable)", "All time"] },
        ],
        outputs: ["Context.calls_count", "Context.stakeholders", "Context.success_criteria", "Context.risks"],
        guardrail: "Shareable business calls only (internal/private calls pruned automatically).",
        executionMode: "auto",
        sampleInput: { deal_name: "Fernpoint Logistics — Annual" },
        sampleOutput: {
          calls_count: 6,
          stakeholders: ["Elena Vance (VP Ops)", "Marcus Hill (CRM Lead)"],
          success_criteria: "HubSpot sync live within 14 days",
        },
        avgDuration: "1.1s",
      },
      {
        id: "c3",
        kind: "ai",
        app: "ai",
        appLabel: "Root",
        title: "Draft onboarding brief",
        subtitle: "Produce CS handoff brief + customer welcome email draft",
        permission: "Read-only",
        position: { x: 580, y: 170 },
        config: [
          { key: "model", label: "Model", type: "select", value: "Claude Sonnet (Root)", options: ["Claude Sonnet (Root)", "Claude Opus (Root)"] },
          { key: "template", label: "Brief template", type: "select", value: "CS Handoff Brief (v2)", options: ["CS Handoff Brief (v2)", "Enterprise Kickoff"] },
          {
            key: "prompt",
            label: "Instructions",
            type: "textarea",
            value: "Using {{ Context.calls_count }} sales calls for {{ Deal.name }} (${{ Deal.amount }}), draft a handoff brief with stakeholders, deliverables, risks, and a welcome email.",
          },
        ],
        outputs: ["AI.handoff_summary_md", "AI.welcome_email_subject", "AI.welcome_email_body", "AI.kickoff_priority"],
        schema: [
          { field: "handoff_summary_md", type: "markdown" },
          { field: "welcome_email_subject", type: "string" },
          { field: "welcome_email_body", type: "string" },
          { field: "kickoff_priority", type: "enum: High | Normal" },
        ],
        guardrail: "Every commitment must cite a transcript ref (`source://...`).",
        executionMode: "auto",
        sampleInput: { deal_name: "Fernpoint Logistics — Annual", calls: 6 },
        sampleOutput: {
          welcome_email_subject: "Welcome to Root — Fernpoint kickoff plan",
          kickoff_priority: "High",
          cited_refs: 4,
        },
        avgDuration: "4.2s",
      },
      {
        id: "c4",
        kind: "approval",
        app: "approval",
        appLabel: "Approval",
        title: "Wait for approval",
        subtitle: "Verifies handoff brief & welcome email before sending",
        permission: "Needs approval",
        position: { x: 860, y: 170 },
        config: [
          { key: "reviewer", label: "Reviewer", type: "select", value: "Dom", options: ["Alex Rivera", "Dom", "Maya Chen"] },
          { key: "channel", label: "Request channel", type: "select", value: "Slack DM", options: ["Root Inbox", "Slack channel", "Slack DM"] },
          { key: "slack_channel", label: "Slack channel", type: "select", value: "#customer-onboarding", options: ["#customer-onboarding", "#revops-approvals", "#wins"] },
          { key: "slack_dm_user", label: "Slack DM recipient", type: "select", value: "Dom", options: ["Alex Rivera", "Dom", "Maya Chen"] },
          { key: "timeout", label: "Timeout policy", type: "select", value: "24 hours", options: ["1 hour", "4 hours", "24 hours", "No timeout"] },
          { key: "timeout_action", label: "On timeout", type: "select", value: "Send reminder DM", options: ["Send reminder DM", "Escalate to #revops-approvals", "Auto-reject & notify owner"] },
        ],
        outputs: ["Approval.decision", "Approval.final_email_body"],
        guardrail: "Blocks HubSpot lifecycle write, Linear ticket, Slack post, and customer email until approved.",
        executionMode: "approval",
        sampleInput: { reviewer: "Alex Rivera", deal_amount: 64000 },
        sampleOutput: { decision: "approved", approved_at: "Yesterday, 15:14" },
        avgDuration: "18m wait",
      },
      {
        id: "c5",
        kind: "action",
        app: "hubspot",
        appLabel: "HubSpot",
        title: "Update lifecycle stage",
        subtitle: "Set Company lifecycle = Customer & assign CSM owner",
        permission: "CRM write",
        position: { x: 1170, y: 10 },
        config: [
          { key: "lifecycle", label: "Lifecycle stage", type: "select", value: "Customer", options: ["Customer", "Onboarding"] },
          { key: "csm", label: "Assign CSM", type: "select", value: "Round-robin (CS Team)", options: ["Round-robin (CS Team)", "Keep Deal Owner"] },
        ],
        outputs: ["HubSpot.company_url"],
        guardrail: "Updates lifecycle_stage and onboarding_owner only.",
        executionMode: "auto",
        sampleInput: { company: "Fernpoint Logistics", stage: "Customer" },
        sampleOutput: { ok: true, csm: "sara@root.example" },
        avgDuration: "0.4s",
      },
      {
        id: "c6",
        kind: "action",
        app: "linear",
        appLabel: "Linear",
        title: "Create onboarding issue",
        subtitle: "Post kickoff checklist issue to Linear CS team",
        permission: "Output",
        position: { x: 1170, y: 135 },
        config: [
          { key: "team", label: "Linear team", type: "select", value: "CS · Onboarding", options: ["CS · Onboarding", "REV · RevOps"] },
          { key: "title", label: "Issue title", type: "text", value: "Onboard {{ Deal.name }} (${{ Deal.amount }})" },
          { key: "priority", label: "Priority", type: "text", value: "{{ AI.kickoff_priority }}" },
        ],
        outputs: ["Linear.issue_key", "Linear.url"],
        guardrail: "Output-only ticket creation.",
        executionMode: "auto",
        sampleInput: { team: "CS", title: "Onboard Fernpoint Logistics — Annual ($64000)" },
        sampleOutput: { issue_key: "CS-142", url: "https://linear.app/root/issue/CS-142" },
        avgDuration: "0.6s",
      },
      {
        id: "c7",
        kind: "action",
        app: "slack",
        appLabel: "Slack",
        title: "Send channel message",
        subtitle: "Post handoff packet & Linear link to #customer-onboarding",
        permission: "Output",
        position: { x: 1170, y: 260 },
        config: [
          { key: "channel", label: "Slack channel", type: "select", value: "#customer-onboarding", options: ["#customer-onboarding", "#wins", "#revenue-forecast"] },
          { key: "message", label: "Message", type: "textarea", value: "Closed Won: *{{ Deal.name }}* (${{ Deal.amount }})\nTicket: {{ Linear.issue_key }} · AE: {{ Deal.owner }}" },
        ],
        outputs: ["Slack.message_ts"],
        guardrail: "Internal channel only.",
        executionMode: "auto",
        sampleInput: { channel: "#customer-onboarding" },
        sampleOutput: { ok: true, ts: "1766412011.0082" },
        avgDuration: "0.3s",
      },
      {
        id: "c8",
        kind: "action",
        app: "email",
        appLabel: "Email",
        title: "Send welcome email",
        subtitle: "Deliver approved kickoff email to primary contact",
        permission: "External send",
        position: { x: 1170, y: 385 },
        config: [
          { key: "to", label: "To", type: "text", value: "{{ Deal.primary_contact_email }}" },
          { key: "subject", label: "Subject", type: "text", value: "{{ AI.welcome_email_subject }}" },
          { key: "body", label: "Body", type: "textarea", value: "{{ Approval.final_email_body }}" },
        ],
        outputs: ["Email.message_id", "Email.sent_count"],
        guardrail: "Resend delivery (max 10 recipients). Blocked unless upstream approval succeeds.",
        executionMode: "auto",
        sampleInput: { to: "elena@fernpoint.example", subject: "Welcome to Root — Fernpoint kickoff plan" },
        sampleOutput: { ok: true, sent: 1, message_id: "re_992104ab" },
        avgDuration: "0.7s",
      },
    ],
    edges: [
      { id: "e-c1-c2", source: "c1", target: "c2" },
      { id: "e-c2-c3", source: "c2", target: "c3" },
      { id: "e-c3-c4", source: "c3", target: "c4" },
      { id: "e-c4-c5", source: "c4", target: "c5" },
      { id: "e-c4-c6", source: "c4", target: "c6" },
      { id: "e-c4-c7", source: "c4", target: "c7" },
      { id: "e-c4-c8", source: "c4", target: "c8" },
    ],
    evaluations: {
      passRate: "100%",
      totalCases: 12,
      avgLatency: "6.2s",
      avgCost: "$0.04",
      cases: [
        { id: "cev1", name: "Cites signed scope and kickoff deadline", input: "Fernpoint Logistics (6 calls)", expected: "≥ 2 source:// refs", actual: "4 source:// refs", pass: true },
        { id: "cev2", name: "Welcome email never fires before AE approval", input: "Closed Won simulation", expected: "paused at c4", actual: "paused at c4", pass: true },
        { id: "cev3", name: "Prunes internal-only pricing banter", input: "Lumen Corp (internal call)", expected: "excluded from brief", actual: "excluded", pass: true },
      ],
    },
  },
  {
    id: "wf-weekly-pipeline",
    name: "Weekly Pipeline & Forecast Report",
    description: "Compare open HubSpot deals against last week's calls and emails, create an executive Root report, and distribute to Slack and Email.",
    enabled: true,
    unpublished: false,
    governance: "readonly",
    governanceLabel: "Read-only report",
    trigger: "on_schedule",
    scheduleFreq: "Weekly, Mondays",
    scheduleTime: "09:00",
    scheduleTz: "CET (UTC+1)",
    rootEvent: "Weekly schedule",
    prompt:
      "Compare open Commit and Best Case HubSpot deals against the past 7 days of calls and emails. Flag CRM-vs-call forecast drift and stalled deals weighted by ARR with clickable quote citations. Create a Root report and share to Slack and Email.",
    attachedChips: ["Sales calls", "Emails", "Create doc", "Send to Slack"],
    linkedDocs: ["METRICS.md", "STAGES.md"],
    connectors: { hubspot: true, slack: true, linear: false, notion: false, web_search: false, salesforce: false },
    lastRunAgo: "2h ago",
    runsCount: 18,
    members: [
      { name: "Root Workspace", subtitle: "Workspace members", role: "Full access" },
      { name: "Alex Rivera", role: "Full access" },
    ],
    steps: [
      {
        id: "p1",
        kind: "trigger",
        app: "schedule",
        appLabel: "Schedule",
        title: "Weekly, Mondays",
        subtitle: "09:00 CET · Workspace visibility",
        permission: "Trigger",
        position: { x: 20, y: 140 },
        config: [
          { key: "freq", label: "Frequency", type: "select", value: "Weekly, Mondays", options: ["Daily", "Weekly, Mondays", "Monthly (1st)", "Quarterly"] },
          { key: "time", label: "Time", type: "text", value: "09:00" },
          { key: "tz", label: "Timezone", type: "select", value: "CET (UTC+1)", options: ["CET (UTC+1)", "UTC", "EST (UTC-5)", "PST (UTC-8)"] },
        ],
        outputs: ["Schedule.run_at", "Schedule.period_start"],
        guardrail: "Workspace-scoped scheduled trigger.",
        executionMode: "auto",
        sampleInput: { cron: "0 9 * * 1", tz: "Europe/Berlin" },
        sampleOutput: { run_at: "2026-12-21T08:00:00Z", period_start: "2026-12-14" },
        avgDuration: "0.0s",
      },
      {
        id: "p2",
        kind: "data",
        app: "hubspot",
        appLabel: "HubSpot",
        title: "Pull open deals & calls",
        subtitle: "Commit & Best Case deals + last 7 days of shareable calls",
        permission: "Read-only",
        position: { x: 300, y: 140 },
        config: [
          { key: "categories", label: "Forecast categories", type: "select", value: "Commit & Best Case", options: ["All open deals", "Commit & Best Case", "Commit only"] },
          { key: "window", label: "Conversation window", type: "select", value: "Last 7 days", options: ["Last 7 days", "Last 14 days", "This quarter"] },
        ],
        outputs: ["Deals.items[]", "Deals.commit_arr", "Calls.passages[]"],
        guardrail: "Strictly read-only. Zero HubSpot properties written.",
        executionMode: "auto",
        sampleInput: { has_open_deal: true, since: "2026-12-14" },
        sampleOutput: { open_deals: 18, commit_arr: 412000, conversations_scanned: 43 },
        avgDuration: "2.4s",
      },
      {
        id: "p3",
        kind: "ai",
        app: "ai",
        appLabel: "Root",
        title: "Detect forecast drift",
        subtitle: "Flag CRM-vs-call slip risks & stalled deals weighted by ARR",
        permission: "Read-only",
        position: { x: 580, y: 140 },
        config: [
          { key: "model", label: "Model", type: "select", value: "Claude Sonnet (Root)", options: ["Claude Sonnet (Root)", "Claude Opus (Root)"] },
          {
            key: "prompt",
            label: "Instructions",
            type: "textarea",
            value: "Compare {{ Deals.items[] }} against {{ Calls.passages[] }}. Flag Commit deals where close dates or buyer statements disagree with HubSpot. Weight by ARR and cite quote refs.",
          },
        ],
        outputs: ["AI.headline", "AI.at_risk_arr", "AI.report_markdown"],
        schema: [
          { field: "headline", type: "string" },
          { field: "at_risk_arr", type: "number" },
          { field: "flagged_deals[]", type: "array" },
        ],
        guardrail: "Requires exact source:// transcript citation for every flagged deal.",
        executionMode: "auto",
        sampleInput: { open_deals: 18, conversations: 43 },
        sampleOutput: { headline: "$96k in Commit shows close-date slip risk", at_risk_arr: 96000, flagged_deals: 3 },
        avgDuration: "5.8s",
      },
      {
        id: "p4",
        kind: "action",
        app: "root",
        appLabel: "Root",
        title: "Create report",
        subtitle: "Save formatted executive report in Root Documents",
        permission: "Output",
        position: { x: 860, y: 140 },
        config: [
          { key: "visibility", label: "Visibility", type: "select", value: "Workspace (Company)", options: ["Workspace (Company)", "Private (Owner only)"] },
          { key: "title", label: "Report title", type: "text", value: "Weekly Pipeline & Forecast — {{ Schedule.period_start }}" },
        ],
        outputs: ["Report.document_id", "Report.url"],
        guardrail: "Persisted to Root Documents before external Slack/Email delivery runs.",
        executionMode: "auto",
        sampleInput: { title: "Weekly Pipeline & Forecast — 2026-12-14" },
        sampleOutput: { document_id: "doc_wk51_rev", url: "https://app.useroothq.com/documents/doc_wk51_rev" },
        avgDuration: "0.5s",
      },
      {
        id: "p5",
        kind: "action",
        app: "slack",
        appLabel: "Slack",
        title: "Send channel message",
        subtitle: "Post headline, top risks & report link to #revenue-forecast",
        permission: "Output",
        position: { x: 1150, y: 75 },
        config: [
          { key: "channel", label: "Slack channel", type: "select", value: "#revenue-forecast", options: ["#revenue-forecast", "#revops", "#leadership"] },
          { key: "message", label: "Message", type: "textarea", value: "*{{ AI.headline }}*\nAt-risk Commit: ${{ AI.at_risk_arr }}\n<{{ Report.url }}|Open full report>" },
        ],
        outputs: ["Slack.message_ts"],
        guardrail: "Best-effort delivery; never deletes the saved report if Slack fails.",
        executionMode: "auto",
        sampleInput: { channel: "#revenue-forecast" },
        sampleOutput: { ok: true, ts: "1766304009.0014" },
        avgDuration: "0.3s",
      },
      {
        id: "p6",
        kind: "action",
        app: "email",
        appLabel: "Email",
        title: "Send email report",
        subtitle: "Deliver HTML brief to leadership distribution list",
        permission: "Output",
        position: { x: 1150, y: 215 },
        config: [
          { key: "to", label: "Recipients (max 10)", type: "text", value: "revops@lumen.example, leadership@lumen.example" },
          { key: "subject", label: "Subject", type: "text", value: "Weekly Pipeline Brief: {{ AI.headline }}" },
        ],
        outputs: ["Email.sent_count"],
        guardrail: "HTML-escaped Resend delivery capped at 10 recipients.",
        executionMode: "auto",
        sampleInput: { to: ["revops@lumen.example", "leadership@lumen.example"] },
        sampleOutput: { ok: true, sent: 2, total: 2 },
        avgDuration: "0.6s",
      },
    ],
    edges: [
      { id: "e-p1-p2", source: "p1", target: "p2" },
      { id: "e-p2-p3", source: "p2", target: "p3" },
      { id: "e-p3-p4", source: "p3", target: "p4" },
      { id: "e-p4-p5", source: "p4", target: "p5" },
      { id: "e-p4-p6", source: "p4", target: "p6" },
    ],
    evaluations: {
      passRate: "92%",
      totalCases: 18,
      avgLatency: "9.2s",
      avgCost: "$0.06",
      cases: [
        { id: "pev1", name: "Flags buyer saying 'Q1 earliest' on Q4 Commit", input: "Harborline Systems deal", expected: "drift flagged", actual: "drift flagged ($48k)", pass: true },
        { id: "pev2", name: "Orders deal risks by ARR descending", input: "18 open deals", expected: "descending ARR", actual: "descending ARR", pass: true },
        { id: "pev3", name: "Excludes personal calls from shared brief", input: "1 personal call in window", expected: "pruned before prompt", actual: "pruned", pass: true },
        { id: "pev4", name: "Handles empty call week cleanly", input: "0 calls in 7 days", expected: "note no calls", actual: "flagged stale anyway", pass: false },
      ],
    },
  },
];

const SEED_HISTORY: WorkflowRunEntry[] = [
  {
    id: "run-418",
    workflowId: "wf-inbound-routing",
    workflowName: "Inbound Lead Qualification & Routing",
    label: "Harborline Systems · Waiting",
    trigger: "HubSpot · Contact created",
    status: "waiting",
    ranAt: "12m ago",
    duration: "Paused at approval",
    costUsd: "$0.01",
    summary: "Claire Wu (harborline.example) matched an active $48k deal — awaiting RevOps approval before updating owner.",
    stepStates: {
      r1: { status: "success", durationMs: 210, summary: "Contact claire.wu@harborline.example received" },
      r2: { status: "success", durationMs: 820, summary: "Matched Harborline Systems ($48k open deal)" },
      r3: { status: "success", durationMs: 1920, summary: "Classified Tier 1 (0.94 conf), owner_conflict = true" },
      r4: { status: "success", durationMs: 90, summary: "Routed to Conflict branch" },
      r5: { status: "waiting", summary: "Waiting for RevOps Owner approval in #revops-approvals" },
      r6: { status: "skipped" },
      r7: { status: "skipped" },
    },
  },
  {
    id: "run-416",
    workflowId: "wf-inbound-routing",
    workflowName: "Inbound Lead Qualification & Routing",
    label: "Cobalt Labs · Error",
    trigger: "HubSpot · Contact created",
    status: "failed",
    ranAt: "4h ago",
    duration: "3.1s",
    costUsd: "$0.01",
    summary: "HubSpot rejected owner update: missing write scope `crm.objects.contacts.write` on connected token.",
    errorNodeId: "r6",
    errorCode: "HUBSPOT_MISSING_SCOPE",
    errorMessage: "PATCH /crm/v3/objects/contacts returned 403 Forbidden: token is read-only and missing `crm.objects.contacts.write`.",
    stepStates: {
      r1: { status: "success", durationMs: 200, summary: "Contact ops@cobalt.example received" },
      r2: { status: "success", durationMs: 790, summary: "No active deal conflict found" },
      r3: { status: "success", durationMs: 1620, summary: "Classified Tier 1 (0.89 conf)" },
      r4: { status: "success", durationMs: 70, summary: "Routed to No conflict branch" },
      r5: { status: "skipped" },
      r6: { status: "failed", durationMs: 410, summary: "403 Forbidden: missing crm.objects.contacts.write" },
      r7: { status: "skipped" },
    },
  },
  {
    id: "run-417",
    workflowId: "wf-inbound-routing",
    workflowName: "Inbound Lead Qualification & Routing",
    label: "Fernpoint · Done",
    trigger: "HubSpot · Contact created",
    status: "completed",
    ranAt: "2h ago",
    duration: "3.6s",
    costUsd: "$0.01",
    summary: "Classified Tier 1, no owner conflict — assigned via round-robin and notified #inbound-leads.",
    stepStates: {
      r1: { status: "success", durationMs: 190, summary: "Contact received" },
      r2: { status: "success", durationMs: 740, summary: "No existing open deal conflict" },
      r3: { status: "success", durationMs: 1850, summary: "Classified Tier 1 (0.91 conf)" },
      r4: { status: "success", durationMs: 80, summary: "Routed to No conflict branch" },
      r5: { status: "skipped" },
      r6: { status: "success", durationMs: 490, summary: "Assigned owner & icp_tier in HubSpot" },
      r7: { status: "success", durationMs: 280, summary: "Posted lead card to #inbound-leads" },
    },
  },
  {
    id: "run-34",
    workflowId: "wf-closed-won-onboarding",
    workflowName: "Closed-Won to Customer Onboarding Handoff",
    label: "Fernpoint Logistics · Done",
    trigger: "HubSpot · Deal Closed Won",
    status: "completed",
    ranAt: "Yesterday",
    duration: "18m 07s",
    costUsd: "$0.04",
    summary: "AE approved handoff brief — updated HubSpot lifecycle, created CS-142 in Linear, posted to #customer-onboarding, and sent welcome email.",
    stepStates: {
      c1: { status: "success", durationMs: 210, summary: "Fernpoint Logistics ($64k) Closed Won" },
      c2: { status: "success", durationMs: 1120, summary: "Loaded 6 shareable sales calls" },
      c3: { status: "success", durationMs: 4180, summary: "Drafted brief + welcome email (4 citations)" },
      c4: { status: "success", durationMs: 1080000, summary: "Approved by Deal Owner" },
      c5: { status: "success", durationMs: 410, summary: "Set HubSpot lifecycle = Customer" },
      c6: { status: "success", durationMs: 620, summary: "Created Linear issue CS-142" },
      c7: { status: "success", durationMs: 310, summary: "Posted packet to #customer-onboarding" },
      c8: { status: "success", durationMs: 720, summary: "Sent welcome email to elena@fernpoint.example" },
    },
  },
  {
    id: "run-w51",
    workflowId: "wf-weekly-pipeline",
    workflowName: "Weekly Pipeline & Forecast Report",
    label: "Mon 09:00 · Done",
    trigger: "Schedule · Weekly, Mondays",
    status: "completed",
    ranAt: "2h ago",
    duration: "9.6s",
    costUsd: "$0.06",
    summary: "Flagged $96k Commit slip risk across 3 deals, created Root report, posted to #revenue-forecast, and emailed leadership.",
    stepStates: {
      p1: { status: "success", durationMs: 40, summary: "Monday 09:00 CET trigger" },
      p2: { status: "success", durationMs: 2410, summary: "Scanned 18 open deals & 43 calls" },
      p3: { status: "success", durationMs: 5820, summary: "Detected 3 forecast drift signals ($96k)" },
      p4: { status: "success", durationMs: 510, summary: "Created Root report doc_wk51_rev" },
      p5: { status: "success", durationMs: 310, summary: "Posted summary to #revenue-forecast" },
      p6: { status: "success", durationMs: 580, summary: "Delivered email brief to 2 recipients" },
    },
  },
];

const WF_KEY = "root.workflows.v5";
const HIST_KEY = "root.workflow_history.v5";
const EVT = "root-workflows-changed";

function readWorkflows(): RootWorkflow[] {
  try {
    const raw = localStorage.getItem(WF_KEY);
    if (!raw) return SEED_WORKFLOWS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0 && Array.isArray(parsed[0]?.steps)) {
      return parsed;
    }
    return SEED_WORKFLOWS;
  } catch {
    return SEED_WORKFLOWS;
  }
}

function readHistory(): WorkflowRunEntry[] {
  try {
    const raw = localStorage.getItem(HIST_KEY);
    if (!raw) return SEED_HISTORY;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : SEED_HISTORY;
  } catch {
    return SEED_HISTORY;
  }
}

function writeWorkflows(list: RootWorkflow[]) {
  try {
    localStorage.setItem(WF_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent(EVT));
}

function writeHistory(list: WorkflowRunEntry[]) {
  try {
    localStorage.setItem(HIST_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent(EVT));
}

export function triggerSubtitle(w: RootWorkflow): string {
  if (w.trigger === "on_schedule") return `${w.scheduleFreq} · ${w.scheduleTime}`;
  if (w.trigger === "on_root_event") return w.rootEvent;
  if (w.trigger === "on_external_event") return w.rootEvent || "HubSpot event";
  return "On-demand";
}

export function useRootWorkflows() {
  const [workflows, setWorkflows] = useState<RootWorkflow[]>(readWorkflows);
  const [history, setHistory] = useState<WorkflowRunEntry[]>(readHistory);

  useEffect(() => {
    const sync = () => {
      setWorkflows(readWorkflows());
      setHistory(readHistory());
    };
    window.addEventListener(EVT, sync);
    return () => window.removeEventListener(EVT, sync);
  }, []);

  const saveWorkflow = (wf: RootWorkflow) => {
    const current = readWorkflows();
    const exists = current.some((w) => w.id === wf.id);
    const next = exists ? current.map((w) => (w.id === wf.id ? wf : w)) : [wf, ...current];
    writeWorkflows(next);
  };

  const toggleWorkflow = (id: string, enabled: boolean) => {
    const next = readWorkflows().map((w) => (w.id === id ? { ...w, enabled } : w));
    writeWorkflows(next);
  };

  const recordRun = (entry: WorkflowRunEntry) => {
    const current = readHistory();
    const exists = current.some((r) => r.id === entry.id);
    const next = exists ? current.map((r) => (r.id === entry.id ? entry : r)) : [entry, ...current];
    writeHistory(next);
    writeWorkflows(
      readWorkflows().map((w) =>
        w.id === entry.workflowId
          ? { ...w, lastRunAgo: "just now", runsCount: exists ? w.runsCount : w.runsCount + 1 }
          : w,
      ),
    );
  };

  const runWorkflowNow = (wf: RootWorkflow) => {
    const entry: WorkflowRunEntry = {
      id: `run-${Date.now()}`,
      workflowId: wf.id,
      workflowName: wf.name,
      label: "Manual run · Done",
      trigger: "Manual run",
      status: "completed",
      ranAt: "Just now",
      duration: "5.4s",
      costUsd: "$0.02",
      summary: `Executed ${wf.steps.length} steps with ${wf.linkedDocs.join(", ") || "workspace rules"}.`,
      stepStates: Object.fromEntries(
        wf.steps.map((s) => [s.id, { status: "success" as StepExecutionStatus, durationMs: 420, summary: `${s.title} completed` }]),
      ),
    };
    recordRun(entry);
  };

  const createDraftWorkflow = (): RootWorkflow => ({
    id: `wf-${Date.now()}`,
    name: "Untitled CRM Workflow",
    description: "Draft left-to-right automation across HubSpot, Root context, and team channels.",
    enabled: false,
    unpublished: true,
    governance: "approval",
    governanceLabel: "Approval required",
    trigger: "on_external_event",
    scheduleFreq: "Weekly, Mondays",
    scheduleTime: "09:00",
    scheduleTz: "CET (UTC+1)",
    rootEvent: "HubSpot · Contact created",
    prompt: "",
    attachedChips: ["HubSpot Contacts"],
    linkedDocs: ["brain/icp/core.md"],
    connectors: { web_search: false, linear: false, notion: false, hubspot: true, slack: true, salesforce: false },
    lastRunAgo: "Never",
    runsCount: 0,
    members: [{ name: "Root Workspace", subtitle: "Workspace members", role: "Full access" }],
    steps: [
      {
        id: "s1",
        kind: "trigger",
        app: "hubspot",
        appLabel: "HubSpot",
        title: "Contact created",
        subtitle: "Fires on new HubSpot contact",
        permission: "Trigger",
        position: { x: 40, y: 140 },
        config: [
          { key: "object", label: "HubSpot object", type: "select", value: "Contact", options: ["Contact", "Company", "Deal"] },
        ],
        outputs: ["Contact.email", "Contact.company_domain"],
        guardrail: "Deduplicates webhook retries.",
        executionMode: "auto",
        sampleInput: { event: "contact.creation" },
        sampleOutput: { email: "ops@fernpoint.example", company_domain: "fernpoint.example" },
      },
      {
        id: "s2",
        kind: "approval",
        app: "approval",
        appLabel: "Approval",
        title: "Wait for approval",
        subtitle: "RevOps confirms before CRM write",
        permission: "Needs approval",
        position: { x: 340, y: 140 },
        config: [
          { key: "reviewer", label: "Reviewer", type: "select", value: "Alex Rivera", options: ["Alex Rivera", "Dom", "Maya Chen"] },
          { key: "channel", label: "Request channel", type: "select", value: "Slack DM", options: ["Root Inbox", "Slack channel", "Slack DM"] },
          { key: "slack_channel", label: "Slack channel", type: "select", value: "#revops-approvals", options: ["#revops-approvals", "#inbound-leads", "#customer-onboarding", "#revenue-forecast"] },
          { key: "slack_dm_user", label: "Slack DM recipient", type: "select", value: "Alex Rivera", options: ["Alex Rivera", "Dom", "Maya Chen"] },
          { key: "timeout", label: "Timeout policy", type: "select", value: "4 hours", options: ["1 hour", "4 hours", "24 hours", "No timeout"] },
          { key: "timeout_action", label: "On timeout", type: "select", value: "Escalate to #revops-approvals", options: ["Escalate to #revops-approvals", "Send reminder DM", "Auto-reject & notify owner"] },
        ],
        outputs: ["Approval.decision"],
        guardrail: "Hard pause before CRM writes.",
        executionMode: "approval",
        sampleInput: { contact: "ops@fernpoint.example" },
        sampleOutput: { decision: "waiting" },
      },
      {
        id: "s3",
        kind: "action",
        app: "hubspot",
        appLabel: "HubSpot",
        title: "Update contact owner",
        subtitle: "Write approved properties to HubSpot",
        permission: "CRM write",
        position: { x: 640, y: 140 },
        config: [
          { key: "target", label: "Target contact", type: "text", value: "{{ Contact.email }}" },
        ],
        outputs: ["HubSpot.contact_url"],
        guardrail: "Allow-listed fields only.",
        executionMode: "auto",
        sampleInput: { email: "ops@fernpoint.example" },
        sampleOutput: { status: 200 },
      },
    ],
    edges: [
      { id: "e-s1-s2", source: "s1", target: "s2" },
      { id: "e-s2-s3", source: "s2", target: "s3" },
    ],
    evaluations: {
      passRate: "—",
      totalCases: 0,
      avgLatency: "—",
      avgCost: "—",
      cases: [],
    },
  });

  return { workflows, history, saveWorkflow, toggleWorkflow, recordRun, runWorkflowNow, createDraftWorkflow };
}
