// Linear connector tools for operational workflows (GET-1942).
// Scoped to the workspace's connected Linear OAuth client (providers/linear.mjs).
// Read/search is always allowed when Linear is enabled on the workflow; issue creation requires
// explicit `create_issues: true` on the workflow and is capped per run.

export const MAX_LINEAR_ISSUES_PER_RUN = 5;

const Q_SEARCH_ISSUES = `
  query WorkflowSearchIssues($first: Int!, $filter: IssueFilter) {
    issues(first: $first, filter: $filter, orderBy: updatedAt) {
      nodes {
        id
        identifier
        title
        priority
        url
        updatedAt
        state { name type }
        team { id key name }
        assignee { name }
      }
    }
  }
`;

const M_CREATE_ISSUE = `
  mutation WorkflowCreateIssue($input: IssueCreateInput!) {
    issueCreate(input: $input) {
      success
      issue { id identifier title url state { name } team { key name } }
    }
  }
`;

const SEARCH_DEF = Object.freeze({
  name: 'linear_search_issues',
  description: 'Search or list recent Linear issues in the connected workspace to cross-check existing work before writing a brief or filing new issues.',
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Optional title/text search phrase.' },
      team_key: { type: 'string', description: 'Optional Linear team key (e.g. GET).' },
      state_type: { type: 'string', enum: ['backlog', 'unstarted', 'started', 'completed', 'canceled'], description: 'Optional state type filter.' },
      limit: { type: 'integer', minimum: 1, maximum: 20 },
    },
  },
});

const LIST_TEAMS_DEF = Object.freeze({
  name: 'linear_list_teams',
  description: 'List the Linear teams available on this workspace connection.',
  input_schema: { type: 'object', properties: {} },
});

const CREATE_DEF = Object.freeze({
  name: 'linear_create_issue',
  description: 'Create a new Linear issue (only when enabled on this workflow; capped per run). Search first to avoid duplicates.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      description: { type: 'string' },
      priority: { type: 'integer', minimum: 0, maximum: 4, description: '0 none, 1 urgent, 2 high, 3 medium, 4 low.' },
      team_id: { type: 'string', description: 'Optional team UUID from linear_list_teams; defaults to the workflow or workspace default team.' },
    },
    required: ['title'],
  },
});

/**
 * Build Linear tool definitions + executor for one workflow run. Pure over injected `gql`.
 */
export function buildLinearTools({ gql, teams = [], defaultTeamId = null, allowCreate = false } = {}) {
  const safeTeams = Array.isArray(teams) ? teams.filter((t) => t && typeof t.id === 'string' && t.id) : [];
  const defs = [SEARCH_DEF, LIST_TEAMS_DEF, ...(allowCreate ? [CREATE_DEF] : [])];
  // Reserve capacity synchronously BEFORE awaiting GraphQL so concurrent tool calls cannot bypass the cap (GET-1942).
  let reservedCount = 0;

  return {
    defs,
    async run(name, input = {}) {
      if (name === 'linear_list_teams') {
        return {
          teams: safeTeams.map((t) => ({ id: t.id, key: t.key, name: t.name, default: t.id === defaultTeamId })),
        };
      }
      if (name === 'linear_search_issues') {
        const limit = Math.min(Math.max(Number(input?.limit) || 12, 1), 20);
        const filter = {};
        const q = String(input?.query ?? '').trim();
        if (q) filter.or = [{ title: { containsIgnoreCase: q } }, { description: { containsIgnoreCase: q } }];
        const teamKey = String(input?.team_key ?? '').trim();
        if (teamKey) filter.team = { key: { eqIgnoreCase: teamKey } };
        const st = String(input?.state_type ?? '').trim();
        if (['backlog', 'unstarted', 'started', 'completed', 'canceled'].includes(st)) {
          filter.state = { type: { eq: st } };
        }
        const data = await gql(Q_SEARCH_ISSUES, {
          first: limit,
          ...(Object.keys(filter).length ? { filter } : {}),
        });
        const nodes = data?.issues?.nodes ?? [];
        return {
          issues: nodes.map((i) => ({
            id: i.id,
            identifier: i.identifier,
            title: i.title,
            state: i.state?.name ?? null,
            state_type: i.state?.type ?? null,
            priority: i.priority ?? 0,
            team: i.team?.key ?? null,
            assignee: i.assignee?.name ?? null,
            url: i.url ?? null,
            updated_at: i.updatedAt ?? null,
          })),
        };
      }
      if (name === 'linear_create_issue') {
        if (!allowCreate) return { error: 'create_disabled', message: 'Linear issue creation is disabled on this workflow.' };
        const title = String(input?.title ?? '').trim().slice(0, 200);
        if (!title) return { error: 'title_required' };
        const chosenTeam = String(input?.team_id ?? '').trim() || defaultTeamId || (safeTeams.length === 1 ? safeTeams[0].id : null);
        // Positive team membership required: an empty team list must never accept arbitrary team IDs (GET-1942).
        if (!safeTeams.length || !chosenTeam || !safeTeams.some((t) => t.id === chosenTeam)) {
          return { error: 'invalid_team', message: 'Pick a valid team_id from linear_list_teams or set a default team.' };
        }
        if (reservedCount >= MAX_LINEAR_ISSUES_PER_RUN) {
          return { error: 'limit', message: `At most ${MAX_LINEAR_ISSUES_PER_RUN} Linear issues per workflow run.` };
        }
        reservedCount += 1;
        try {
          const issueInput = {
            teamId: chosenTeam,
            title,
            ...(input?.description ? { description: String(input.description).slice(0, 10000) } : {}),
            ...(Number.isInteger(input?.priority) && input.priority >= 0 && input.priority <= 4 ? { priority: input.priority } : {}),
          };
          const out = await gql(M_CREATE_ISSUE, { input: issueInput });
          if (!out?.issueCreate?.success || !out?.issueCreate?.issue) {
            reservedCount -= 1;
            return { error: 'create_failed' };
          }
          const issue = out.issueCreate.issue;
          return {
            created: true,
            issue: {
              id: issue.id,
              identifier: issue.identifier,
              title: issue.title,
              state: issue.state?.name ?? null,
              team: issue.team?.key ?? null,
              url: issue.url ?? null,
            },
          };
        } catch (err) {
          reservedCount -= 1;
          throw err;
        }
      }
      return { error: 'unknown_tool' };
    },
  };
}
