// Top complaints, counted by distinct customer (GET-1837): the `complaints` report kind. The counting is
// core's complaintsBoard; this reads it as the caller, so a quote they may not open comes back
// shortened or blank, the same rule as win/loss and crm_coverage.
import { complaintsBoard, filterDerivedForViewer, describeMetric } from '@useroothq/core';

export async function buildComplaints(supabase, workspaceId, { since = 'quarter', viewer = null, now = Date.now() } = {}) {
  const board = await complaintsBoard(supabase, workspaceId, {
    since, now, filterFacts: (rows) => filterDerivedForViewer(supabase, workspaceId, rows, viewer),
  });
  return {
    ...board,
    definition: describeMetric('complaint_accounts'),
    supports: { complaints: board.complaints.length > 0 },
    provenance: {
      observed: 'facts from calls, emails and messages: friction and bug points, and the pains, risks, objections and blockers customers raised (a requirement only when it says something broke); our own side\'s words never count',
      derived: 'themes (facts that say the same thing, grouped by meaning; a fact in no theme yet keeps its Pulse topic), distinct accounts per theme in the window, the window before it',
      caveats: [
        'Each theme counts DISTINCT accounts that raised it in the window: two people at one customer count once. A customer can raise several themes, so the themes never add up to `totals.accounts`.',
        ...(board.complaints.length ? [] : ['No complaints in this window. Facts are tagged and themed as calls are read; say so rather than reading an empty list as no complaints.']),
      ],
    },
  };
}
