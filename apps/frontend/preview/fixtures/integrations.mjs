// The Integrations page (GET-1934) in preview: the real catalogue, as GET /api/workflow-providers
// answers it, and three connections in the shape GET /api/workflow-providers/connections returns.
// Invented accounts only.
import { CATALOGUE, logoOf } from "../../../api/src/providers/catalogue.mjs";
import { sourceScope } from "../../../api/src/providers/sourceScope.mjs";

const providers = Object.entries(CATALOGUE)
  .filter(([, p]) => !p.hidden)
  .map(([name, p]) => ({
    id: name, name, display_name: p.display, category: p.category, auth_type: p.auth,
    auth_fields: p.authFields ?? null, key_url: p.keyUrl ?? null, key_hint: p.keyHint ?? null,
    webhook_mode: p.webhook, managed_by: p.managed ?? "native", logo_url: logoOf(name),
    scope: sourceScope(name, p.category),
  }));
const prov = (name) => providers.find((p) => p.name === name);
const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
const conn = (id, name, extra) => {
  const p = prov(name);
  return { id, name: p.display_name, is_verified: true, scope: p.scope, is_mine: true, can_manage: true, created_at: ago(60 * 24 * 3),
    provider: { name, display_name: p.display_name, logo_url: p.logo_url, category: p.category, auth_type: p.auth_type }, ...extra };
};
const connections = [
  conn("c-hubspot", "hubspot", { last_synced_at: ago(4), read_progress: { percent: 100, read: 412, total: 412 } }),
  conn("c-gmail", "gmail_oauth", { name: "jordan@root.example", last_synced_at: ago(2), sync_progress: { percent: 42, done: 420, total: 1000, label: "Importing history" } }),
  conn("c-granola", "granola", { last_synced_at: ago(65) }),
];

// GET /api/webhooks/urls: every source, the ones in play marked active.
const hook = (source, extra = {}) => ({ source, url: `https://api.root.example/webhooks/${source}/wh_preview`, status: "pending", active: false, ...extra });
const WEBHOOKS = [
  hook("calendly", { active: true, auto_registered: true, status: "live", last_event_at: ago(40) }),
  hook("fireflies", { active: true, status: "pending" }),
  hook("rb2b", { active: true, manual: true, status: "live", last_event_at: ago(60 * 5) }),
  hook("cal_com"), hook("fathom"), hook("heyreach"), hook("emailbison"), hook("smartlead"),
  hook("posthog", { addable: false }),
];

export const integrationRoutes = [
  ["GET", /^\/api\/workflow-providers$/, () => ({ providers })],
  ["GET", /^\/api\/workflow-providers\/connections$/, () => ({ connections })],
  ["GET", /^\/api\/webhooks\/urls$/, () => ({ urls: WEBHOOKS })],
  ["GET", /^\/api\/linkedin\/status$/, () => ({ connected: false, connections: [], limit: 0, used: 0, can_connect_more: false })],
  ["GET", /^\/api\/workspace\/composio$/, () => ({ configured: true })],
  ["GET", /^\/api\/oauth\/google\/mode$/, () => ({ native: false })],
];
