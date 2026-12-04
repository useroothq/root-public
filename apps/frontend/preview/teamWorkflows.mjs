// In-app workflows on the Team plan (GET-1438) for the preview: /api/plan and /api/team-workflows, in
// memory. Test runs the REAL runtime (apps/api/src/cloud/lib/teamWorkflowRun.mjs: the cap, the prompt,
// the usage row, the page) over the fixture world. The model is OpenRouter when OPENROUTER_API_KEY is
// set for the preview process, else a scripted stand-in that calls the same read tools.
//
//   PREVIEW_TIER=free node preview/server.mjs   the Free plan: the read-only page, no editor
import { randomUUID } from "node:crypto";
import { claimTeamRun, executeTeamRun } from "../../api/src/cloud/lib/teamWorkflowRun.mjs";
import { modelsForApp, teamWorkflowModel, DEFAULT_TEAM_WORKFLOW_MODEL } from "../../api/src/cloud/config/teamWorkflowModels.mjs";
import { READ_TOOLS } from "../../api/src/cloud/lib/teamWorkflowTools.mjs";
import { COMPANIES, DEALS, USERS } from "./world.mjs";

const TIER = process.env.PREVIEW_TIER === "free" ? "free" : "team";
const ME = "u1";
const ago = (d, h = 0) => new Date(Date.now() - d * 864e5 - h * 36e5).toISOString();
const ownerName = (id) => USERS.find((u) => u.id === id)?.name ?? null;

const W = (o) => ({
  workspace_id: "ws-preview", runtime: "team", enabled: true, visibility: "shared", model: DEFAULT_TEAM_WORKFLOW_MODEL, description: null,
  trigger_kind: "manual", frequency: null, at_time: null, day_of_week: null, day_of_month: null, timezone: "UTC", next_run_at: null,
  channels: {}, memory_enabled: false, memory_md: null, created_at: ago(20), ...o,
});
const rows = [
  W({ id: "7b0e3a52-0c55-4f2b-9d0a-3e1f5c6a7b01", user_id: "u1", name: "Weekly pipeline note", description: "What moved in the pipeline and why",
    prompt: "Every Monday, list the deals that moved stage last week, what the buyer said on the latest call, and the next step. Group by owner.",
    trigger_kind: "clock", frequency: "weekly", at_time: "08:00", day_of_week: 1, timezone: "Europe/Berlin", channels: { slack: { on: true, identity_name: "Pipeline note", avatar: null } }, memory_enabled: true,
    memory_md: "Meridian security review still open. Watch Cobalt pilot kickoff." }),
  W({ id: "7b0e3a52-0c55-4f2b-9d0a-3e1f5c6a7b02", user_id: "u2", name: "Quiet accounts", description: "Open deals with no reply in 14 days", model: "deepseek-v4-pro",
    prompt: "Find open deals where the buyer has not replied in 14 days. For each, say what was last discussed and suggest one next step.", trigger_kind: "clock", frequency: "daily", at_time: "07:30" }),
  W({ id: "7b0e3a52-0c55-4f2b-9d0a-3e1f5c6a7b03", user_id: "u1", name: "My call prep notes", visibility: "personal", enabled: false, model: "qwen3.7-plus", prompt: "Before each of my calls this week, list what the buyer said last time and the open questions." }),
  W({ id: "7b0e3a52-0c55-4f2b-9d0a-3e1f5c6a7b04", user_id: "u3", name: "Objection playbook refresh", runtime: null, model: null, prompt: null, steps: [{ type: "agent" }], trigger_kind: "clock", frequency: "monthly", at_time: "09:00", day_of_month: 1 }),
];
const runs = [
  { id: randomUUID(), routine_id: rows[0].id, status: "ok", error: null, state: { trigger: "schedule" }, started_at: ago(3, 2), finished_at: new Date(Date.parse(ago(3, 2)) + 48_000).toISOString(), document_id: "doc-weekly-1" },
  { id: randomUUID(), routine_id: rows[0].id, status: "ok", error: null, state: { trigger: "test" }, started_at: ago(10), finished_at: new Date(Date.parse(ago(10)) + 61_000).toISOString(), document_id: "doc-weekly-0" },
  { id: randomUUID(), routine_id: rows[1].id, status: "error", error: "model call failed: 502", state: { trigger: "schedule" }, started_at: ago(1, 5), finished_at: new Date(Date.parse(ago(1, 5)) + 9_000).toISOString(), document_id: null },
  { id: randomUUID(), routine_id: rows[1].id, status: "ok", error: null, state: { trigger: "schedule" }, started_at: ago(2, 5), finished_at: new Date(Date.parse(ago(2, 5)) + 33_000).toISOString(), document_id: "doc-quiet-1" },
];
runs.push({ id: randomUUID(), routine_id: rows[2].id, status: "ok", error: null, document_id: null, started_at: ago(1, 1), finished_at: new Date(Date.parse(ago(1, 1)) + 27_000).toISOString(),
  state: { trigger: "test", private_to: "u1", output: { title: "My call prep notes", headline: "Three calls this week", markdown: "## Meridian Analytics\nSecurity review is the gate. Ask who signs off.\n\n## Cobalt Systems\nPilot kickoff is booked. Confirm the agenda." } } });
const usage = [
  { run_id: runs[0].id, routine_id: rows[0].id, model: "kimi-k2.6", input_tokens: 41200, output_tokens: 1900, cost_usd: 0.0333, billable_usd: 0.0333, created_at: runs[0].started_at },
  { run_id: runs[1].id, routine_id: rows[0].id, model: "kimi-k2.6", input_tokens: 38800, output_tokens: 2100, cost_usd: 0.0324, billable_usd: 0.0324, created_at: runs[1].started_at },
  { run_id: runs[2].id, routine_id: rows[1].id, model: "deepseek-v4-pro", input_tokens: 1200, output_tokens: 0, cost_usd: 0.0011, billable_usd: 0.0011, created_at: runs[2].started_at },
  { run_id: runs[3].id, routine_id: rows[1].id, model: "deepseek-v4-pro", input_tokens: 22100, output_tokens: 1400, cost_usd: 0.0220, billable_usd: 0.0220, created_at: runs[3].started_at },
];

const visible = (r) => r.visibility !== "personal" || r.user_id === ME;
const editable = (r) => r.runtime === "team" && (r.visibility !== "personal" || r.user_id === ME);
function rowOut(r) {
  const rs = runs.filter((x) => x.routine_id === r.id).sort((a, b) => b.started_at.localeCompare(a.started_at));
  const m = r.runtime === "team" ? teamWorkflowModel(r.model) : null;
  return {
    id: r.id, name: r.name, description: r.description ?? null, runtime: r.runtime === "team" ? "team" : "agent", status: r.enabled ? "live" : "draft", enabled: r.enabled,
    visibility: r.visibility === "personal" ? "personal" : "company", owner: { id: r.user_id, name: ownerName(r.user_id) },
    model: m ? { id: m.id, label: m.label, vendor: m.vendor, logo: m.logo } : null,
    trigger: { kind: r.trigger_kind, frequency: r.frequency, at: r.at_time, day_of_week: r.day_of_week, day_of_month: r.day_of_month, timezone: r.timezone },
    next_run_at: null, runs_30d: rs.filter((x) => x.status !== "skipped").length, last_run_at: rs[0]?.started_at ?? null, last_status: rs[0]?.status ?? null, can_edit: editable(r),
  };
}
const detail = (r) => ({
  ...rowOut(r), instructions: r.prompt ?? "",
  channels: { slack: { on: r.channels?.slack?.on === true, identity_name: r.channels?.slack?.identity_name ?? null, avatar: r.channels?.slack?.avatar ?? null, connected: true } },
  memory: { on: r.memory_enabled, note: r.memory_md ?? "" },
  runs: runs.filter((x) => x.routine_id === r.id).sort((a, b) => b.started_at.localeCompare(a.started_at)).map((x) => ({
    id: x.id, status: x.status, error: x.error, trigger: x.state?.trigger ?? null, started_at: x.started_at, finished_at: x.finished_at,
    duration_ms: x.finished_at ? Date.parse(x.finished_at) - Date.parse(x.started_at) : null, document_id: x.document_id,
    usage: usage.find((u) => u.run_id === x.id) ?? null,
    output: x.document_id ? "page" : x.state?.output ? (x.state.private_to === ME ? "private" : "hidden") : null,
  })),
});

// ── The run, over the fixture world ──
const tools = {
  find_accounts: ({ search = "" }) => ({ accounts: COMPANIES.filter((c) => !search || c.name.toLowerCase().includes(String(search).toLowerCase())).slice(0, 10)
    .map((c) => ({ entity_id: c.id, name: c.name, domain: c.domain, open_deals: DEALS.filter((d) => d.company_id === c.id && d.status === "open").length })) }),
  get_account: ({ id }) => {
    const c = COMPANIES.find((x) => x.id === id || x.name === id);
    return c ? { entity_id: c.id, name: c.name, summary: c.memory_summary, deals: DEALS.filter((d) => d.company_id === c.id).map((d) => ({ name: d.name, stage: d.stage, status: d.status, value: d.value, owner: d.owner_name, health_reason: d.health_reason })) } : { error: "not_found" };
  },
  list_conversations: () => ({ conversations: DEALS.filter((d) => d.status === "open").slice(0, 8).map((d) => ({ ref: `source://preview/${d.id}`, title: `${d.company_name} call`, summary: d.health_reason, next_step: null, occurred_at: d.last_activity_at })) }),
  search_conversations: ({ q }) => ({ passages: DEALS.filter((d) => d.health_reason?.toLowerCase().includes(String(q ?? "").toLowerCase().split(" ")[0])).slice(0, 5).map((d) => ({ ref: `source://preview/${d.id}`, text: d.health_reason })) }),
  read_conversation: () => ({ error: "not_shareable" }),
  gtm_brain: () => ({ brain_md: "# GTM Brain\n\nWe sell to sales-led SaaS teams of 20 to 200 reps. Lead with call intelligence they already own." }),
};

/** A stand-in model with the harness's event protocol: reads with the tools, then writes. */
async function* scriptedTurns({ runTool, onUsage, tools: offered }) {
  const open = DEALS.filter((d) => d.status === "open");
  await runTool("find_accounts", {});
  const reads = [];
  for (const c of ["c1", "c3", "c2"]) reads.push(await runTool("get_account", { id: c }));
  if (offered.some((t) => t.name === "update_memory")) await runTool("update_memory", { markdown: "Meridian security review still gates the pilot. Cobalt kickoff booked. Check Northwind ops rollout next week." });
  onUsage({ input_tokens: 18_400, output_tokens: 820 });
  onUsage({ input_tokens: 21_300, output_tokens: 1_150 });
  const lines = reads.filter((r) => !r.error).map((r) => `### ${r.name}\n${r.deals.filter((d) => d.status === "open").map((d) => `- ${d.name}: ${d.stage}. ${d.health_reason ?? ""}`).join("\n")}`);
  yield { type: "tool_end", name: "get_account", status: "ok", duration_ms: 20 };
  yield { type: "done", content: `# ${open.length} open deals, three need a push\n\n## What moved\n${lines.join("\n\n")}\n\n## Next steps\n- Meridian: book the security review call.\n- Cobalt: confirm the pilot kickoff agenda.` };
}

const docs = new Map();
const store = {
  modelConfigured: () => true,
  onTeamPlan: async () => TIER === "team",
  ownerIsMember: async () => true,
  monthSpend: async () => usage.reduce((s, u) => s + u.cost_usd, 0),
  insertRun: async ({ routine, status, error = null, trigger, now }) => {
    const run = { id: randomUUID(), routine_id: routine.id, status, error, state: { trigger }, started_at: now.toISOString(), finished_at: status === "skipped" ? now.toISOString() : null, document_id: null };
    runs.push(run); return run;
  },
  finishRun: async (run, patch) => { Object.assign(runs.find((r) => r.id === run.id), patch, { finished_at: new Date().toISOString() }); },
  recordUsage: async (row) => { usage.push(row); return row; },
  saveMemory: async (routine, md) => { rows.find((r) => r.id === routine.id).memory_md = md; },
  saveDocument: async (_r, d) => { const id = `doc-${randomUUID().slice(0, 8)}`; docs.set(id, d); return { id }; },
  toolsFor: async () => ({ defs: READ_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema })), run: async (n, i) => tools[n]?.(i ?? {}) ?? { error: "unknown_tool" } }),
  runTurns: scriptedTurns,
};
if (process.env.OPENROUTER_API_KEY) {
  const { runOpenAICompatTurns } = await import("../../api/src/cloud/lib/harness.mjs");
  store.runTurns = runOpenAICompatTurns;
  console.log("[preview] team workflows: Test runs on OpenRouter");
}

const readBody = (req) => new Promise((resolve) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } }); });
const find = (id) => rows.find((r) => r.id === id && visible(r));
const refuse = (status, error, message) => ({ __status: status, error, message });
const FREE = refuse(402, "no_plan", "This workspace has no plan, so workflows do not run.");

export const routes = [
  // GET /api/plan (GET-1445): a level, or no plan when PREVIEW_TIER=free.
  ["GET", /^\/api\/plan$/, () => (TIER === "free"
    ? { planId: "none", kind: "none", name: "No plan", includedUsageUsd: 0, includedCredits: 0, trial: null }
    : { planId: "level_5", kind: "level", name: "Level 5", includedUsageUsd: 320, includedCredits: 32000, trial: null })],
  ["GET", /^\/api\/team-workflows\/models$/, () => (TIER === "free" ? FREE : { models: modelsForApp(), default: DEFAULT_TEAM_WORKFLOW_MODEL })],
  ["GET", /^\/api\/team-workflows$/, () => {
    if (TIER === "free") return FREE;
    const out = rows.filter(visible).map(rowOut);
    return { workflows: out, counts: { all: out.length, company: out.filter((w) => w.visibility === "company").length, personal: out.filter((w) => w.visibility === "personal").length },
      usage: { cap_reached: false }, can_build: true };
  }],
  ["POST", /^\/api\/team-workflows$/, async (_m, _q, req) => {
    const b = await readBody(req);
    const r = W({ id: randomUUID(), user_id: ME, name: String(b.name ?? "Untitled").slice(0, 120), description: b.description || null, visibility: b.visibility === "personal" ? "personal" : "shared", enabled: false, prompt: "" });
    rows.unshift(r); return rowOut(r);
  }],
  ["GET", /^\/api\/team-workflows\/([^/]+)$/, (m) => { const r = find(m[1]); return r ? detail(r) : refuse(404, "not_found"); }],
  ["PATCH", /^\/api\/team-workflows\/([^/]+)$/, async (m, _q, req) => {
    const r = find(m[1]); if (!r) return refuse(404, "not_found");
    if (!editable(r)) return refuse(403, "read_only", "Only its owner can change a personal workflow.");
    const b = await readBody(req);
    if (b.name !== undefined) r.name = b.name;
    if (b.description !== undefined) r.description = b.description || null;
    if (b.instructions !== undefined) r.prompt = b.instructions;
    if (b.model !== undefined) r.model = b.model;
    if (b.visibility !== undefined) {
      if (b.visibility === "personal" && r.user_id !== ME) return refuse(403, "owner_only", "Only its owner can make it personal.");
      r.visibility = b.visibility === "personal" ? "personal" : "shared";
    }
    if (b.live !== undefined) { if (b.live && !String(r.prompt ?? "").trim()) return refuse(400, "no_instructions", "Add agent instructions before you make it live."); r.enabled = b.live; }
    if (b.trigger) Object.assign(r, b.trigger.kind === "clock"
      ? { trigger_kind: "clock", frequency: b.trigger.frequency ?? "daily", at_time: b.trigger.at ?? "08:00", day_of_week: b.trigger.day_of_week ?? null, day_of_month: b.trigger.day_of_month ?? null, timezone: b.trigger.timezone ?? "UTC" }
      : { trigger_kind: "manual", frequency: null, at_time: null, day_of_week: null, day_of_month: null });
    if (b.channels?.slack) r.channels = { slack: { ...(r.channels?.slack ?? {}), ...b.channels.slack } };
    if (b.memory?.on !== undefined) r.memory_enabled = b.memory.on;
    return rowOut(r);
  }],
  ["POST", /^\/api\/team-workflows\/([^/]+)\/duplicate$/, (m) => {
    const r = find(m[1]); if (!r) return refuse(404, "not_found");
    const c = W({ ...r, id: randomUUID(), user_id: ME, name: `${r.name} (copy)`, enabled: false, trigger_kind: "manual", frequency: null, at_time: null });
    rows.unshift(c); return rowOut(c);
  }],
  ["GET", /^\/api\/team-workflows\/([^/]+)\/runs\/([^/]+)\/output$/, (m) => {
    const run = runs.find((x) => x.id === m[2] && x.routine_id === m[1]);
    if (!run || (run.state?.private_to && run.state.private_to !== ME)) return refuse(404, "not_found", "This output is private to the workflow's owner.");
    return run.document_id ? { document_id: run.document_id } : run.state?.output ?? refuse(404, "no_output");
  }],
  ["DELETE", /^\/api\/team-workflows\/([^/]+)$/, (m) => { const i = rows.findIndex((r) => r.id === m[1]); if (i >= 0) rows.splice(i, 1); return { deleted: true }; }],
  ["POST", /^\/api\/team-workflows\/([^/]+)\/test$/, async (m) => {
    const r = find(m[1]); if (!r) return refuse(404, "not_found");
    if (!editable(r)) return refuse(403, "read_only");
    const claimed = await claimTeamRun(r, { trigger: "test", deps: store });
    if (claimed.refused) return refuse(409, claimed.refused.code, claimed.refused.message);
    executeTeamRun(r, claimed.run, { trigger: "test", deps: store }).then((out) => console.log("[preview] test run", JSON.stringify(out)));
    return { run_id: claimed.run.id, status: "running" };
  }],
];
export const previewDocs = docs;
