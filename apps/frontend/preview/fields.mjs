// Local-only invented fixtures for the fields list and its records (the Data model, a Play's tables).
// No production records or credentials.
const records = [
  ['Harborline', 142, 13.38, 7, 31], ['Fernpoint', 118, 11.01, 3, 29],
  ['Lumen', 96, 16.45, 8, 19], ['Root', 84, 13, 4, 21],
  ['Organic search', 163, 4.20, 2, 48], ['Referrals', 67, 2.80, 1, 25],
].map(([name,leads,cost,complaints,qualified],i)=>({id:`source-${i}`,name,values:{leads,cost_per_lead:cost,complaints,qualified},links:{},created_at:'2026-11-01T09:00:00Z',archived:false}));
// GET-1371/1372: a table a workflow saves rows to, so the sidebar's Database group and a workflow's
// Output panel have something to show.
const themes = [
  ['Faster onboarding', 'Won', 14, 'We were live in two weeks.'], ['Price', 'Lost', 9, 'The budget was set before we came in.'],
  ['CRM sync', 'Won', 8, 'It just kept HubSpot right.'], ['Missing SSO', 'Lost', 5, 'Security would not sign off.'],
  ['Support', 'Won', 4, 'Answers in minutes, not days.'],
].map(([name,outcome,deals,quote],i)=>({id:`theme-${i}`,name,values:{outcome,deals,quote},links:{},created_at:'2026-10-01T08:00:00Z',archived:false}));
// GET-1375: the Win/loss table a win/loss workflow fills, a row per closed deal. Invented accounts.
const WIN_LOSS_OBJECT = {key:'win_loss',label:'Win/loss',plural:'Win/loss',icon:'flag',standard:false,fields:[{key:'won_lost',label:'Won/lost',type:'select'},{key:'amount',label:'Amount',type:'number'},{key:'main_reason',label:'Main reason',type:'text'},{key:'confidence',label:'Confidence',type:'select'},{key:'agrees_with_crm',label:'Agrees with CRM',type:'select'},{key:'quotes',label:'Quotes',type:'text'}]};
const winLoss = [
  ['Harborline renewal','Lost',24000,'Lost to a competitor: Lumen Desk','Proven','Differs'],['Fernpoint pilot','Won',9000,'Urgent pain','Proven','No CRM reason'],
  ['Corbel Freight expansion','Won',41000,'Strong internal backer','Proven','Agrees'],['Quarry Ridge Labs','Lost',12000,'No decision','Hunch','Differs'],
  ['Saltmarsh Holdings','Lost',18000,'Price or budget','Proven','Agrees'],['Kettlebrook Clinics','Won',27000,'Product fit','Hunch','Agrees'],
  ['Ashby Logistics','Lost',8000,'Missing feature: SSO','Proven','Differs'],['Pinecrest Foods','Won',15000,'Speed','Proven','No CRM reason'],
].map(([name,won_lost,amount,main_reason,confidence,agrees_with_crm],i)=>({id:`wl-${i}`,name,values:{won_lost,amount,main_reason,confidence,agrees_with_crm,quotes:'"We picked them for the ERP sync." (Call with Dana, 3 Oct)'},links:{},created_at:'2026-10-01T08:00:00Z',archived:false}));
const THEMES_OBJECT = {key:'win_loss_themes',label:'Win/loss theme',plural:'Win/loss themes',icon:'flag',standard:false,fields:[{key:'outcome',label:'Outcome',type:'text'},{key:'deals',label:'Deals',type:'number'},{key:'quote',label:'Quote',type:'text'}]};
// More tables for the fields list, from server.mjs (GET-1538: a Play's ICP buyers table).
let moreObjects=()=>[];
export function addPreviewObjects(fn) { moreObjects=fn; }
let moreLinks=()=>[];
/** The relationships the fields list carries (the built-in ones, GET-1617). */
export function addPreviewLinks(fn) { moreLinks=fn; }
export async function handleFieldsPreview(req,res,url,json) {
 const path=url.pathname;
 // These fixtures also let an external local agent inspect the data model and sample records.
 if (req.method==='GET' && ['/api/fields','/v2/fields'].includes(path)) {
  const more=moreObjects();
  return json(res,{objects:{lead_source:[],win_loss_themes:[],win_loss:[],...Object.fromEntries(more.map(o=>[o.key,o.fields]))},object_list:[WIN_LOSS_OBJECT,THEMES_OBJECT,...more,{key:'lead_source',label:'Lead source',plural:'Lead sources',icon:'flag',standard:false,fields:[{key:'leads',label:'Leads',type:'number'},{key:'cost_per_lead',label:'Cost per lead',type:'currency'},{key:'qualified',label:'Qualified leads',type:'number'},{key:'complaints',label:'Complaints',type:'number'}]}],links:moreLinks(),is_admin:true}),true;
 }
 if (req.method==='GET' && /^\/(api|v2)\/fields\/records\/lead_source$/.test(path)) return json(res,{records}),true;
 if (req.method==='GET' && /^\/(api|v2)\/fields\/records\/win_loss$/.test(path)) return json(res,{records:winLoss,total:winLoss.length}),true;
 if (req.method==='GET' && /^\/(api|v2)\/fields\/records\/win_loss_themes$/.test(path)) return json(res,{records:themes,total:themes.length}),true;
 return false;
}
