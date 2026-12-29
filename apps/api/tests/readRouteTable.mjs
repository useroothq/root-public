// Every file that serves GET routes, how each keeps to the closed-workspace rule, and how many routes
// it has. 'book' filters to the caller's book, 'own' has its own who-sees rule (GET-1087, GET-1117),
// 'none' is not account data, and a path is a whole-workspace read listed in lib/routeAccess.mjs. The count makes a new route come through here.
export const READ_ROUTES = {
  // Found missing in GET-1755. A third entry names the file that holds the gate when a route hands
  // the request to a lib that applies the book.
  'routes/api/brain.mjs': ['none', 8],   // the GTM Brain's own pages, approval policy & skills (GET-1966, GET-1969): company strategy, no account's records
  'routes/api/dataModel.mjs': ['/api/data-model', 2],   // raw synced CRM rows: an admin's on a closed workspace (GET-1757)
  'routes/api/fields.mjs': ['book', 8],   // requestOpens / requestUnopenable (GET-1757)
  'routes/api/memoryTopics.mjs': ['book', 6],
  'routes/api/network.mjs': ['book', 6],   // requestUnopenable, requestBook (GET-1757)
  'routes/api/objections.mjs': ['book', 1, 'routes/api/memoryTopics.mjs'],   // viewerScope, and deals through listPublicDeals
  'routes/api/reports.mjs': ['/api/reports', 2],
  'routes/v2/gtmBrain.mjs': ['own', 10], // + GET /brains (multi-brain), GET /policy, GET /skills (GET-1966, GET-1969)
  'routes/v2/inbox.mjs': ['book', 2, 'lib/signalInbox.mjs'],   // one row by id too (GET-1757)
  'routes/v2/metrics.mjs': ['none', 1],   // metric definitions, no records
  'routes/v2/pulse.mjs': ['book', 1, 'routes/api/memoryTopics.mjs'],   // viewerScope, shared with /api/memory-topics
  'routes/api/oauthWispr.mjs': ['none', 2],
  // Settings → Inference: runners and reading, and the model run log (GET-1752). Not account data.
  'routes/api/reading.mjs': ['none', 2],
  'routes/v2/desk.mjs': ['own', 9],   // + /find and the skills (GET-1712): the desk's own rule
  'hosted/index.mjs': ['none', 1],
  'hosted/routes/api/admin/audit.mjs': ['none', 1],
  'hosted/routes/api/admin/changelog.mjs': ['none', 1],
  'hosted/routes/api/admin/roadmap.mjs': ['none', 1],
  'hosted/routes/api/admin/seats.mjs': ['none', 1],
  'hosted/routes/api/admin/updates.mjs': ['none', 1],
  'hosted/routes/api/admin/users.mjs': ['none', 1],
  'hosted/routes/api/adminPlan.mjs': ['none', 1],
  'routes/api/agentActions.mjs': ['/api/agent-actions', 1],
  'hosted/routes/api/billing.mjs': ['none', 3],
  'hosted/routes/api/blog.mjs': ['none', 2],
  'routes/api/brains.mjs': ['book', 4],
  'routes/api/customerSuccess.mjs': ['/api/customer-success', 1],
  'routes/api/followUps.mjs': ['/api/follow-ups', 1],
  'routes/api/home.mjs': ['book', 4],
  'routes/api/linkedin.mjs': ['none', 3],
  'routes/api/meetingBot.mjs': ['none', 2],
  'routes/api/meetings.mjs': ['book', 2],
  'routes/api/mind.mjs': ['book', 12],
  'routes/api/models.mjs': ['none', 2],
  'routes/api/oauthSlack.mjs': ['none', 3],
  'routes/api/oauthWhatsApp.mjs': ['none', 2],
  'hosted/routes/api/public/live.mjs': ['none', 1],
  'routes/api/campaignReports.mjs': ['/api/reports', 2],
  'routes/api/reportsOverview.mjs': ['/api/reports', 1],
  'hosted/routes/api/resources.mjs': ['none', 1],
  'routes/api/routines.mjs': ['none', 1],
  'routes/api/secrets.mjs': ['none', 1],
  'routes/api/skills.mjs': ['book', 3],
  'routes/api/slackChannels.mjs': ['none', 4],
  'routes/api/slackTargets.mjs': ['none', 1],
  'routes/api/stripeConnect.mjs': ['none', 3],
  'routes/api/teamWorkflows.mjs': ['own', 5], // GET-1438: canSeeTeam on list, /runs, and :id param guard; /models is config
  'routes/api/tasks.mjs': ['book', 3], // + /record/:recordId (GET-1168): member check, hidden records 404
  'routes/api/workspaceSignals.mjs': ['/api/signals', 2],
  'hosted/routes/internalCredits.mjs': ['none', 3], // + /data-allowed: the worker's credit gate, secret-guarded like the others
  // GET-1665: the reports read across every account, so on a closed workspace they take an admin.
  'routes/v2/report.mjs': ['/v2/report', 1],
  'services/linkedin.mjs': ['none', 3],
  'index.mjs': ['none', 5],
  'lib/webhookDeliveryRoutes.mjs': ['/api/webhooks', 2],
  'routes/api/actions.mjs': ['book', 2],
  'routes/api/activityStats.mjs': ['book', 7],
  'routes/api/apiKeyUsage.mjs': ['none', 2],
  'routes/api/apiKeys.mjs': ['none', 1],
  'routes/api/backfillPreview.mjs': ['/api/backfill', 1],
  'routes/api/billing.mjs': ['none', 1],
  'routes/api/claims.mjs': ['/api/claims', 1],
  'routes/api/companies.mjs': ['book', 17],
  'routes/api/connect.mjs': ['none', 3],   // + /home-status (GET-1772): the signed-in user's own setup steps, no account data
  'routes/api/connectComposio.mjs': ['none', 1],
  'routes/api/contacts.mjs': ['book', 8],   // + GET /proposed (triage), GET /:id/emails (GET-1358), the person in the book (GET-1757)
  'routes/api/context.mjs': ['book', 4],
  'routes/api/crm.mjs': ['/api/crm', 3],
  'routes/api/crmPipelines.mjs': ['none', 1],
  'routes/api/docs.mjs': ['book', 2],
  'routes/api/evidence.mjs': ['book', 2],
  'routes/api/flags.mjs': ['book', 1],
  'routes/api/graph.mjs': ['book', 4],
  'routes/api/img.mjs': ['none', 1],
  'routes/api/insights.mjs': ['book', 1],   // requestBook + inBook on observations, viewerScope on facts & themes
  'routes/api/instanceSetup.mjs': ['none', 1],
  'routes/api/invitations.mjs': ['none', 1],
  'routes/api/plan.mjs': ['none', 1],   // the workspace's level (GET-1445): no account data
  'routes/api/lifecycle.mjs': ['book', 2],
  'routes/api/extraction.mjs': ['none', 1],
  'routes/api/claimContext.mjs': ['book', 1],
  'routes/api/logs.mjs': ['book', 4],
  'routes/api/inbox.mjs': ['book', 3],
  'routes/api/me.mjs': ['none', 7],
  'routes/api/memory.mjs': ['book', 5],   // + /unfiled and /unfiled/search: only the records in the book (GET-1757)
  'routes/api/notes.mjs': ['none', 1],
  'routes/api/oauthAirtable.mjs': ['none', 2],
  'routes/api/oauthGoogle.mjs': ['none', 3],
  'routes/api/oauthLinear.mjs': ['none', 2],
  'routes/api/observationsLog.mjs': ['book', 1],
  'routes/api/onboarding.mjs': ['none', 4],
  'routes/api/shares.mjs': ['none', 2],
  'routes/api/signals.mjs': ['/api/signals', 1],
  'routes/api/systemLog.mjs': ['/api/workspace/system-log', 5],
  'routes/api/teams.mjs': ['none', 4],
  'routes/api/triggers.mjs': ['none', 3],
  'routes/api/usage.mjs': ['none', 8],
  'routes/api/users.mjs': ['none', 1],
  'routes/api/voice.mjs': ['book', 5],   // requestBook + inBook on themes, activities, system log, mentions, and buzz
  'routes/api/linearSync.mjs': ['book', 2],   // policy (workspace config) + proposals (requestBook + inBook)
  'routes/api/webhooks.mjs': ['/api/webhooks', 3],
  'routes/api/workflowProviders.mjs': ['none', 6],
  'routes/api/workspaceComposio.mjs': ['none', 1],
  'routes/api/workspaceMemories.mjs': ['book', 3],
  'routes/api/workspaces.mjs': ['none', 8],
  'routes/oauth.mjs': ['none', 3],
  'routes/public/install.mjs': ['none', 1],
  'routes/public/skillDownloads.mjs': ['none', 1],
  'routes/v2/accounts.mjs': ['book', 6],
  'routes/v2/actionItems.mjs': ['book', 1],
  'routes/v2/attention.mjs': ['book', 1],
  'routes/v2/crmAgent.mjs': ['book', 1],
  'routes/v2/deals.mjs': ['book', 2],
  'routes/v2/decisions.mjs': ['book', 5],
  'routes/v2/documents.mjs': ['book', 2],
  'routes/v2/conversations.mjs': ['book', 3],
  'routes/v2/events.mjs': ['book', 2],
  'routes/v2/icp.mjs': ['none', 3],
  'routes/v2/members.mjs': ['none', 1],
  'routes/v2/notes.mjs': ['book', 1],
  'routes/v2/ownBackfill.mjs': ['none', 1],
  'routes/v2/people.mjs': ['book', 2],
  'routes/v2/rules.mjs': ['none', 2],
  'routes/v2/unresolved.mjs': ['book', 1],
  'routes/v2/usage.mjs': ['none', 2],
  'routes/v2/voice.mjs': ['book', 5],   // requestBook + book-scoped themes, facts, graph, and mentions
  'routes/v2/webhooks.mjs': ['/v2/webhooks', 5],
  'routes/v2/workspaceStatus.mjs': ['book', 4],
};
