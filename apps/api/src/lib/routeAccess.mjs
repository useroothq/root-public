// Reads built across every account, with no way to cut them to a book: on a closed workspace they
// take an admin (GET-1060). Auth checks this list, so a route under one of these can't forget.
// tests/readRouteClassification.test.mjs fails on a GET route that isn't accounted for. Automations
// aren't here: any member may run a personal one on a closed workspace (lib/routineVisibility.mjs).
export const WHOLE_WORKSPACE_PATHS = [
  '/api/agent-actions', '/api/claims',
  '/api/customer-success', '/api/follow-ups', '/api/insights',
  '/api/reports', '/api/signals', '/api/webhooks', '/api/workspace/system-log', '/api/crm',
  '/api/backfill', '/v2/approvals', '/v2/audit', '/v2/campaigns', '/v2/intelligence', '/v2/lead-lists',
  '/v2/leads', '/v2/report', '/v2/webhooks', '/api/mind',
  // The raw rows a CRM sync copied in (GET-1757): engagements, owners and line items name no one
  // account, so they can't be cut to a book.
  '/api/data-model',
];

// The Mind pages a member keeps: the company's ICP and scorecard, and the two pages that hold to the
// book themselves. /v2/webhooks reads as a team feed; writes there take an admin anyway.
const STILL_FOR_MEMBERS = new Set(['/api/mind/icp', '/api/mind/icp-model', '/api/mind/icp-page', '/api/mind/scorecard']);

export function wholeWorkspacePath(req) {
  const path = (req.originalUrl || req.url || '').split('?')[0];
  if (STILL_FOR_MEMBERS.has(path) || path.startsWith('/api/mind/account/')) return false;
  return WHOLE_WORKSPACE_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}
