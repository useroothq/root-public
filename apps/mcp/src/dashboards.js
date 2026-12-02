// External authoring surface. HTML never receives the agent key or browser session.
export function registerDashboards({tool,z,get,post,patch}) {
  tool('dashboards',
    'Create and edit dashboards and reports in Root (Artifacts > Dashboards and Artifacts > Reports in the app). kind dashboard: a live grid of tiles someone comes back to. kind report: a saved answer to one question, a headline plus the numbers and charts behind it; when someone asks you a question and the answer is worth keeping, save it as a report. First call runtime for the HTML/JavaScript contract and records (no arguments) to discover objects and fields. A dashboard is private (only you) or workspace (everyone): pass visibility on create, workspace if left out; if the person did not say whether it is just for them or for the team, ask. Only its maker changes who sees it. Never embed private records or credentials: data loads with each viewer\'s permissions. Use the live ownable bridge: ownable.aggregate(object, {group_by, metrics, filters}) for every total and chart (counted on the server), ownable.query only for lists of records. No external libraries or network. Get a dashboard before updating and pass its version to prevent overwriting concurrent changes. The app only displays these artifacts; all authoring happens here.',
    {
      action:z.enum(['runtime','list','get','create','update']),
      id:z.string().uuid().optional(),
      title:z.string().max(160).optional(),
      description:z.string().max(2000).optional(),
      html:z.string().max(500000).optional().describe('Self-contained HTML with inline CSS and JS. Use ownable.aggregate for totals and charts, ownable.query for record lists.'),
      data_sources:z.array(z.string()).max(30).optional().describe('Object keys this dashboard may query or aggregate, e.g. company, deal, lead_source.'),
      source:z.string().max(160).optional().describe('Authoring tool label, e.g. Claude.'),
      kind:z.enum(['dashboard','report']).optional().describe('dashboard: a live grid of tiles (the default on create). report: a saved answer, a headline plus the numbers behind it.'),
      visibility:z.enum(['private','workspace']).optional().describe('private: only you. workspace: everyone in it (the default on create).'),
      version:z.number().int().positive().optional(),
    },
    async ({action,id,...body}) => {
      if (['get','update'].includes(action) && !id) throw new Error('id_required');
      const out = action === 'runtime' ? await get('/v2/dashboards/runtime')
        : action === 'list' ? await get('/v2/dashboards')
        : action === 'get' ? await get('/v2/dashboards/'+id)
        : action === 'create' ? await post('/v2/dashboards',body)
        : await patch('/v2/dashboards/'+id,body);
      return {content:[{type:'text',text:JSON.stringify(out,null,2)}]};
    });
}
