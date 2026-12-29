// The workspace's GitHub repo in the preview (GET-1441): /api/context/repo, the shapes of
// apps/api/src/routes/api/context.mjs (repoOut). PREVIEW_REPO=1 starts connected; otherwise nothing is,
// and Connect / Sync now / Disconnect change it in memory. The member (X-Preview-User: u2) reads only.
const at = (min) => new Date(Date.now() - min * 60_000).toISOString();
const connected = (repo, branch) => ({
  repo, branch, base_path: "Playbooks", auto_sync: true, webhook: true, sync_status: "idle", last_error: null,
  last_synced_at: at(4), last_synced_via: "webhook", connected_at: at(60 * 24 * 9),
});
let state = process.env.PREVIEW_REPO === "1" ? connected("harborline/gtm-brain", "main") : null;
const admin = (req) => req.headers["x-preview-user"] !== "u2" && !String(req.headers?.authorization ?? "").includes("preview-token.member");
const forbid = (msg) => ({ __status: 403, error: msg });
const readBody = (req) => new Promise((resolve) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
});

export const contextRepoRoutes = [
  ["GET", /^\/api\/context\/repo$/, (_m, _q, req) => ({ repo: state, can_manage: admin(req), conflicts: [], sync_authority: "app_review" })],
  ["POST", /^\/api\/context\/repo$/, async (_m, _q, req) => {
    const body = await readBody(req);
    if (!admin(req)) return forbid("Only a workspace owner or admin can connect the repo.");
    const name = String(body?.repo ?? "").trim().replace(/^https?:\/\/github\.com\//, "").replace(/\/$/, "");
    if (!/^[^/\s]+\/[^/\s]+$/.test(name) || !body?.token) return { __status: 400, error: "Give the repo as owner/name and a token." };
    state = { ...connected(name, String(body.branch ?? "").trim() || "main"), last_synced_at: at(0), last_synced_via: "connect" };
    return { repo: state, first_sync: { pulled: 0, created: 0, pushed_back: 0, pushed: 12 } };
  }],
  ["POST", /^\/api\/context\/repo\/sync$/, () => {
    if (!state) return { __status: 404, error: "No repo connected." };
    state = { ...state, last_synced_at: at(0), last_synced_via: "manual" };
    return { pulled: { pulled: 0, created: 0, pushed_back: 0 }, repo: state, conflicts: [] };
  }],
  ["DELETE", /^\/api\/context\/repo$/, (_m, _q, req) => {
    if (!admin(req)) return forbid("Only a workspace owner or admin can disconnect the repo.");
    state = null;
    return { ok: true };
  }],
];
