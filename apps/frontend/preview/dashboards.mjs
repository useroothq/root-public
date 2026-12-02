// Local-only invented fixtures. No production records or credentials.
import { randomUUID } from 'node:crypto';
import { USERS, PREVIEW_VIEWER } from './world.mjs';
const ownerFor = user => ({id:user.id,name:user.name,profile_picture_url:null});
const previewOwner = ownerFor(USERS.find(u=>u.name===PREVIEW_VIEWER) ?? USERS[0]);
import { DASHBOARD_RUNTIME, dashboardInput } from '../../../packages/core/dist/db/dashboards.mjs';
import { dashboardFor } from '../../../packages/core/dist/services/workflowDashboards.mjs';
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
const escape = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function sampleHtml(title,mode) {
  return String.raw`<!doctype html><html><head><style>
  :root{--ink:#393838;--muted:#999794;--line:#eae9e6;--green:#68af92;--orange:#f1a15e}*{box-sizing:border-box}body{margin:0;background:#fdfdfc;font:12px system-ui,sans-serif;color:var(--ink)}main{padding:0 12px 12px;width:100%}.controls{height:47px;display:flex;align-items:center;justify-content:space-between;gap:16px}.tabs{height:100%;display:flex;gap:23px}button{font:inherit;color:#92908d;cursor:pointer;background:none;border:0}button.tab{padding:0 2px;border-bottom:2px solid transparent}button.tab.active{color:#3d3b38;border-color:#77726c}select{font:inherit;color:#77736e;border:1px solid var(--line);background:white;border-radius:5px;padding:5px 9px;max-width:180px}.grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:10px}.block{min-width:0;border:1px solid var(--line);border-radius:7px;background:white;overflow:hidden}.metric{grid-column:span 3;padding:15px 17px;min-height:91px}.label{font-size:11px;color:#87837e}.number{font-size:27px;line-height:1.2;letter-spacing:-.8px;margin-top:10px;font-weight:500;font-variant-numeric:tabular-nums}.panel{grid-column:span 6;height:290px;padding:15px 17px;display:flex;flex-direction:column}h2{font-weight:500;font-size:12px;margin:0}.chart{flex:1;min-height:0;margin-top:18px}.vertical{display:flex;height:100%;gap:13px;align-items:stretch}.axis{display:flex;flex-direction:column;justify-content:space-between;padding-bottom:29px;width:25px;flex-shrink:0;font-size:9px;color:#aaa;text-align:right}.columns{position:relative;display:flex;flex:1;justify-content:space-around;align-items:stretch;gap:10px;border-bottom:1px solid var(--line);margin-bottom:28px;background:repeating-linear-gradient(to top,transparent 0,transparent calc(25% - 1px),#f3f2f0 calc(25% - 1px),#f3f2f0 25%)}.column{flex:1;max-width:75px;position:relative;display:flex;align-items:center;flex-direction:column;justify-content:flex-end}.bar{width:57%;max-width:42px;border-radius:5px 5px 0 0;background:#9bceb5;position:relative;min-height:2px}.column:nth-child(2n) .bar{background:#63af8e}.barvalue{position:absolute;top:-18px;width:100%;text-align:center;font-size:9px;color:#9b9792}.barname{position:absolute;bottom:-23px;width:125%;font-size:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center;color:#a29d97}.donutarea{height:100%;display:flex;align-items:center;justify-content:center;gap:35px}.donut{width:174px;height:174px;flex-shrink:0;border-radius:50%;position:relative;display:grid;place-items:center}.donut:before{content:'';position:absolute;inset:26px;border-radius:50%;background:white}.donutlabel{position:relative;text-align:center;font-size:27px;font-weight:500;line-height:1.25}.donutlabel small{display:block;color:#aaa;font-size:10px;font-weight:400;margin-top:4px}.legend{display:flex;flex-direction:column;gap:14px;font-size:10px;min-width:125px}.legendrow{display:flex;gap:7px;align-items:center}.dot{height:7px;width:7px;border-radius:2px;flex-shrink:0}.legendrow span:last-child{margin-left:auto;padding-left:15px;color:#aaa;font-variant-numeric:tabular-nums}.horizontal{display:flex;flex-direction:column;justify-content:space-around;height:100%;gap:10px;padding:2px 0 8px}.barrow{display:grid;grid-template-columns:100px minmax(0,1fr) 45px;align-items:center;gap:12px;font-size:10px}.track{height:14px;border-radius:2px;background:#f5f6f7;overflow:hidden;display:flex}.fill{height:100%;border-radius:2px;background:#8faec7}.barrow:nth-child(2n) .fill{background:#bacfdf}.right{text-align:right;color:#918d87;font-variant-numeric:tabular-nums}.stacked .track{height:15px;background:#eef3ef}.stacked .fill{background:#6fb092}.chartkey{display:flex;gap:16px;font-size:9px;color:#aaa;margin-top:13px}.chartkey span{display:flex;align-items:center;gap:5px}.detail{grid-column:span 12}.tabletitle{padding:15px 17px}table{border-collapse:collapse;width:100%;font-size:11px}th{font-weight:400;font-size:10px;color:#a5a09a;background:#fdfdfc}td,th{padding:12px 17px;border-top:1px solid var(--line);text-align:right;font-variant-numeric:tabular-nums}td:first-child,th:first-child{text-align:left}td{color:#77726c}.empty{padding:40px;text-align:center;color:#999}.detailwrap{overflow:auto}@media(min-width:1550px){.panel{height:325px}}@media(max-width:800px){.metric{grid-column:span 6}.panel{grid-column:span 12}.controls{gap:8px}.tabs{gap:14px}select{max-width:115px;font-size:10px}.donutarea{gap:10px;flex-direction:column}.donut{width:135px;height:135px}.donut:before{inset:20px}.legend{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px;font-size:9px;width:100%}.legendrow span:last-child{padding-left:3px}.barname{font-size:8px}.barrow{grid-template-columns:88px minmax(0,1fr) 40px}table{min-width:600px}}
  @media(max-width:400px){.controls{height:auto;min-height:70px;padding:8px 0;flex-direction:column;align-items:stretch}.tabs{height:28px;gap:0;justify-content:space-between}.tab{font-size:10px}select{width:100%;max-width:none}.metric{grid-column:span 12;padding:12px}.panel{padding:12px}.chart{overflow:hidden}.donut{width:min(135px,100%);height:auto;aspect-ratio:1;flex-shrink:1}.legend{min-width:0;grid-template-columns:minmax(0,1fr);font-size:8px}.legendrow{gap:4px}.legendrow span{min-width:0;overflow:hidden;text-overflow:ellipsis}.barrow{grid-template-columns:minmax(0,1fr) 30px;gap:5px}.barrow>span:first-child{grid-column:1/-1}.number{font-size:24px}}
  .controls.ownable-toolbar{height:auto;min-height:49px;margin:0 -12px 10px;padding:10px 16px;gap:8px}.controls .ownable-tabs{height:auto}.controls select{height:28px;font-size:12.5px}.tabletitle{height:42px;padding:13px 20px;border-bottom:1px solid var(--line)}
  .bar,.fill,.sector{transition:filter .15s,opacity .15s}.column:hover .bar,.barrow:hover .fill{filter:brightness(.9)}[data-tooltip]{cursor:default}[data-tooltip]:focus-visible{outline:2px solid #9a958e;outline-offset:3px}.legendrow{border-radius:3px;padding:3px;margin:-3px;transition:background .15s}.legendrow:hover{background:#f6f5f2}.sector:hover{opacity:.75}.donut:before{display:none}.donut svg{position:absolute;inset:0;width:100%;height:100%}.donutlabel{pointer-events:none}.artifact-tooltip{position:fixed;z-index:10;pointer-events:none;max-width:230px;padding:7px 10px;border:1px solid #393632;border-radius:6px;background:#262421;color:white;font-size:11px;line-height:1.5;box-shadow:0 3px 12px #0002;white-space:pre-line}.artifact-tooltip[hidden]{display:none}select{transition:background .15s,border-color .15s}select:hover{border-color:#c8c5be;background:#faf9f7}select:focus-visible{outline:2px solid #9a958e;outline-offset:2px}
  </style></head><body><main>
  <nav class="controls ownable-toolbar"><div class="ownable-tabs" role="tablist" aria-label="Artifact views"><button class="ownable-tab" role="tab" aria-selected="true" data-tab="overview">Overview</button><button class="ownable-tab" role="tab" aria-selected="false" data-tab="sources">Sources</button><button class="ownable-tab" role="tab" aria-selected="false" data-tab="quality">Quality</button></div><select id="scope" aria-label="Source filter"><option value="all">All sources</option><option value="paid">Paid sources</option><option value="organic">Organic & referrals</option></select></nav>
  <div id="content" class="empty">Loading…</div>
  </main><script>
  let all=[],tab='overview'; const mode=${JSON.stringify(mode)};
  const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n);
  const colors=['#ffeccf','#ffda9d','#ffc78a','#f5b172','#ee9a55','#df8845'];
  function render(){
    const scope=document.getElementById('scope').value;
    const rows=all.filter((r,i)=>scope==='all'||(scope==='paid'?i<4:i>=4));
    const sum=key=>rows.reduce((n,r)=>n+Number(r.values[key]||0),0);
    const leads=sum('leads'),qualified=sum('qualified'),complaints=sum('complaints');
    const spend=rows.reduce((n,r)=>n+r.values.leads*r.values.cost_per_lead,0);
    const key=mode==='quality'?'qualified':mode==='complaints'?'complaints':'leads';
    const max=Math.max(1,...rows.map(r=>r.values[key]));
    const costMax=Math.max(1,...rows.map(r=>r.values.cost_per_lead));
    const metric=(label,value)=>'<section class="block metric"><div class="label">'+label+'</div><div class="number">'+value+'</div></section>';
    const panel=(title,chart,extra='')=>'<section class="block panel"><h2>'+title+'</h2><div class="chart">'+chart+'</div>'+extra+'</section>';
    let stop=0;
    const gradient=rows.map((r,i)=>{const start=stop;stop+=leads?r.values.leads/leads*100:0;return colors[i%colors.length]+' '+start+'% '+stop+'%'}).join(',');
    const hint=(label,value)=>' tabindex="0" data-tooltip="'+esc(label+' · '+value)+'" aria-label="'+esc(label+' · '+value)+'"';
    const vertical='<div class="vertical"><div class="axis"><span>'+max+'</span><span>'+Math.round(max*.75)+'</span><span>'+Math.round(max*.5)+'</span><span>'+Math.round(max*.25)+'</span><span>0</span></div><div class="columns">'+rows.map(r=>'<div class="column"'+hint(r.name,r.values[key]+' '+(key==='qualified'?'qualified leads':key==='complaints'?'complaints':'leads'))+'><div class="bar" style="height:'+r.values[key]/max*90+'%"><span class="barvalue">'+r.values[key]+'</span></div><span class="barname" title="'+esc(r.name)+'">'+esc(r.name)+'</span></div>').join('')+'</div></div>';
    let offset=0;
    const sectors=rows.map((r,i)=>{const share=leads?r.values.leads/leads*100:0;const sector='<circle class="sector" cx="87" cy="87" r="74" fill="none" stroke="'+colors[i%colors.length]+'" stroke-width="26" pathLength="100" stroke-dasharray="'+share+' '+(100-share)+'" stroke-dashoffset="'+(-offset)+'" transform="rotate(-90 87 87)"'+hint(r.name,r.values.leads+' leads · '+Math.round(share)+'%')+'/>';offset+=share;return sector;}).join('');
    const donut='<div class="donutarea"><div class="donut"><svg viewBox="0 0 174 174" aria-label="Lead share">'+sectors+'</svg><div class="donutlabel">'+leads+'<small>Total leads</small></div></div><div class="legend">'+rows.map((r,i)=>'<div class="legendrow"'+hint(r.name,r.values.leads+' leads · '+Math.round(leads?r.values.leads/leads*100:0)+'%')+'><i class="dot" style="background:'+colors[i%colors.length]+'"></i><span>'+esc(r.name)+'</span><span>'+Math.round(leads?r.values.leads/leads*100:0)+'%</span></div>').join('')+'</div></div>';
    const cost='<div class="horizontal">'+rows.map(r=>'<div class="barrow"'+hint(r.name,money(r.values.cost_per_lead)+' per lead')+'><span>'+esc(r.name)+'</span><div class="track"><div class="fill" style="width:'+r.values.cost_per_lead/costMax*100+'%"></div></div><span class="right">'+money(r.values.cost_per_lead)+'</span></div>').join('')+'</div>';
    const quality='<div class="horizontal stacked">'+rows.map(r=>'<div class="barrow"'+hint(r.name,r.values.qualified+' of '+r.values.leads+' qualified · '+Math.round(r.values.leads?r.values.qualified/r.values.leads*100:0)+'%')+'><span>'+esc(r.name)+'</span><div class="track"><div class="fill" style="width:'+(r.values.leads?r.values.qualified/r.values.leads*100:0)+'%"></div></div><span class="right">'+Math.round(r.values.leads?r.values.qualified/r.values.leads*100:0)+'%</span></div>').join('')+'</div>';
    const heading=(label,kind)=>'<span class="ownable-col-label"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">'+(kind==='text'?'<path d="M4 5h16M12 5v14M8 19h8"/>':kind==='money'?'<path d="M12 2v20M17 6H9a4 4 0 0 0 0 8h6a4 4 0 0 1 0 8H6"/>':'<path d="M4 9h16M3 15h16M10 3 8 21M16 3l-2 18"/>')+'</svg>'+label+'</span>';
    const table='<section class="block detail"><h2 class="tabletitle">Source breakdown</h2><div class="detailwrap ownable-table-wrap"><table class="ownable-table"><thead><tr><th>'+heading('Source','text')+'</th><th>'+heading('Leads','number')+'</th><th>'+heading('Cost per lead','money')+'</th><th>'+heading('Qualified leads','number')+'</th><th>'+heading('Complaints','number')+'</th><th>'+heading('Spend','money')+'</th></tr></thead><tbody>'+rows.map(r=>'<tr><td>'+esc(r.name)+'</td><td>'+r.values.leads+'</td><td>'+money(r.values.cost_per_lead)+'</td><td>'+r.values.qualified+'</td><td>'+r.values.complaints+'</td><td>'+money(r.values.leads*r.values.cost_per_lead)+'</td></tr>').join('')+'</tbody></table></div></section>';
    document.getElementById('content').className='grid';
    document.getElementById('content').innerHTML=
      (tab!=='sources'?metric('Total leads',leads.toLocaleString())+metric('Cost per lead',money(leads?spend/leads:0))+metric('Qualified leads',qualified.toLocaleString())+metric('Complaint rate',(leads?(complaints/leads*100).toFixed(1):'0')+'%'):'')+
      (tab==='overview'?panel(mode==='quality'?'Qualified leads by source':mode==='complaints'?'Complaints by source':'Leads by source',vertical)+panel('Lead share',donut)+panel('Cost per lead',cost)+panel('Qualification rate',quality):'')+
      (tab==='quality'?panel('Qualification rate',quality)+panel('Lead share',donut):'')+table;
  }
  const tooltip=document.createElement('div');tooltip.className='artifact-tooltip';tooltip.setAttribute('role','tooltip');tooltip.hidden=true;document.body.append(tooltip);
  let hovered=null;
  function showTooltip(target,x,y){hovered=target;tooltip.textContent=target.dataset.tooltip;tooltip.hidden=false;const rect=tooltip.getBoundingClientRect();tooltip.style.left=Math.max(6,Math.min(x+12,innerWidth-rect.width-6))+'px';tooltip.style.top=Math.max(6,Math.min(y+12,innerHeight-rect.height-6))+'px';}
  document.addEventListener('pointermove',event=>{const target=event.target.closest?.('[data-tooltip]');if(target)showTooltip(target,event.clientX,event.clientY);else{tooltip.hidden=true;hovered=null;}});
  document.addEventListener('pointerleave',()=>{tooltip.hidden=true;hovered=null;});
  document.addEventListener('focusin',event=>{const target=event.target.closest?.('[data-tooltip]');if(target){const rect=target.getBoundingClientRect();showTooltip(target,rect.left,rect.bottom);}});
  document.addEventListener('focusout',()=>{tooltip.hidden=true;hovered=null;});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'){tooltip.hidden=true;hovered=null;}});
  document.addEventListener('scroll',()=>{tooltip.hidden=true;},true);
  document.getElementById('scope').addEventListener('change',()=>{tooltip.hidden=true;render();});
  document.querySelectorAll('[data-tab]').forEach(button=>button.addEventListener('click',()=>{tab=button.dataset.tab;document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-selected',String(b===button)));render();}));
  ownable.query('lead_source').then(data=>{all=data.records;render();}).catch(e=>{document.getElementById('content').textContent=e.message;});
  </script></body></html>`;
}

const stamp = '2026-11-09T17:00:00Z';
const saved = new Map([
 ['11111111-1111-4111-8111-111111111111','Lead source performance','Lead volume, acquisition costs and channel quality.','volume'],
 ['22222222-2222-4222-8222-222222222222','Lead quality overview','See which channels bring in qualified leads.','quality'],
 ['33333333-3333-4333-8333-333333333333','Complaints by source','Track complaint rates across acquisition channels.','complaints'],
].map(([id,title,description,mode],i)=>[id,{id,title,description,source:i===1?'Claude Code':'Claude',html:sampleHtml(title,mode),created_by:i===2?USERS[1].id:previewOwner.id,visibility:i===1?'private':'workspace',owner:i===2?ownerFor(USERS[1]):previewOwner,data_sources:['lead_source'],version:1,created_at:'2026-11-06T11:00:00Z',updated_at:stamp}]));
// The Objections dashboard (GET-1383): the built-in layout, reading /api/objections (memory) live.
const OBJ = dashboardFor({ template: 'objections' });
saved.set('44444444-4444-4444-8444-444444444444', { id: '44444444-4444-4444-8444-444444444444', title: OBJ.title, description: 'Made by the workflow Objections. It reads live.',
  source: 'Workflow', kind: 'dashboard', html: OBJ.html, created_by: previewOwner.id, visibility: 'workspace', owner: previewOwner, data_sources: OBJ.data_sources,
  version: 1, created_at: '2026-11-16T09:00:00Z', updated_at: '2026-11-16T09:00:00Z' });
// The Backfill report (GET-1340), so the report and its dark mode can be checked in the preview (GET-1384).
// Drawn by the real renderer from @useroothq/core's build; left out when core is not built.
const BACKFILL_ID = '55555555-5555-4555-8555-555555555555';
const backfillHtml = await import('../../../packages/core/dist/reports/backfillReport.mjs').then(m => m.renderBackfillHtml({
  headline: 'Pricing and data residency lead your last 3 months; 2 accounts need a reply this week.',
  totals: { conversations: 214, accounts: 38, topics: 12, commitments: 9, overdue: 2 },
  activity: ['2026-08-24', '2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09']
    .map((week, i) => ({ week, email: [9, 12, 8, 14, 17, 11, 15, 19, 13, 16, 21, 18][i], meeting: [3, 4, 2, 5, 6, 3, 5, 7, 4, 6, 8, 5][i] })),
  topics: [
    { topic: 'Pricing', stands: 'Usage based preferred over per seat', mentions: 31, accounts: ['Harborline', 'Fernpoint', 'Lumen Labs'], last: '2026-11-12' },
    { topic: 'Data residency', stands: 'EU hosting is a must for 4 accounts', mentions: 22, accounts: ['Harborline', 'Calderon Health'], last: '2026-11-10' },
    { topic: 'CRM migration', stands: 'Worry about another migration', mentions: 12, accounts: ['Tessel Labs'], last: '2026-11-02' },
  ],
  shifts: [{ topic: 'Pricing', account: 'Fernpoint', before: 'Per seat pricing preferred', now: 'Usage based pricing preferred', since: '2026-10-12' }],
  pulse: [{ label: 'Objection', count: 14, example: 'Our customer data cannot leave the EU.', account: 'Harborline' }, { label: 'Buying signal', count: 9, example: 'Pilot can start in December.', account: 'Lumen Labs' }],
  priority: [{ account: 'Harborline', signal: 'Security review booked', date: '2026-11-14', next: 'Send the hosting note' }],
  at_risk: [{ name: 'Quillon', measure: 'No reply in 21 days', next: 'Call the champion' }],
  commitments: [{ owner: 'Mara Lind', what: 'Send the SOC 2 report', account: 'Harborline', due: '2026-11-11', overdue: true }],
  next_steps: [{ text: 'Answer Harborline on EU hosting before Friday.' }, { text: 'Offer Fernpoint a usage based start.' }, { text: 'Book a call with Quillon.' }],
  notes: { topics: 'Pricing comes up most; residency is rising.' },
  sources: ['Gmail', 'Granola'], period: { from: '2026-08-18', to: '2026-11-16' },
})).catch(() => null);
if (backfillHtml) saved.set(BACKFILL_ID, { id: BACKFILL_ID, title: 'Backfill report · 3 months', description: 'What your history read found.', source: 'Root', kind: 'report',
  html: backfillHtml, created_by: previewOwner.id, visibility: 'private', owner: previewOwner, data_sources: [], version: 1, created_at: '2026-11-16T10:00:00Z', updated_at: '2026-11-16T10:00:00Z' });
const q = (text, who, account, source, said_at, ref) => ({ text, who, account, source, said_at, ref });
/** What /api/objections answers in the preview: invented accounts, the board's real shape. */
export const OBJECTIONS_BOARD = {
  period: { from: '2026-08-16', to: '2026-11-16' },
  totals: { objections: 5, said: 41, new: 1, rising: 1, deals_stuck: 3 },
  objections: [
    { objection: 'Data and privacy', said: 14, accounts: 9, before: 5, trend: 'rising', sample: 'Customer data has to stay in the EU.',
      quotes: [q('Our customer data cannot leave the EU, full stop.', 'Dana Whitlock', 'Harborline', 'Security review call', '2026-11-04', 'source://granola/hl-1104'),
               q('Legal will ask who hosts this before anything else.', 'Leo Marsh', 'Fernpoint', 'Email: next steps', '2026-10-22', 'source://gmail/fp-1022')],
      deals_stuck: [{ id: 'd1', name: 'Fernpoint expansion', account: 'Fernpoint', stage: 'Security review', amount: 48000 }, { id: 'd2', name: 'Harborline platform', account: 'Harborline', stage: 'Proposal', amount: 72000 }] },
    { objection: 'Pricing', said: 11, accounts: 7, before: 12, trend: 'steady', sample: 'Too expensive for one team to start.',
      quotes: [q('For one team this is more than we pay for the CRM.', 'Priya Nand', 'Lumen Labs', 'Pricing call', '2026-10-30', 'source://granola/ll-1030'),
               q('Can we start smaller and grow into it?', 'Owen Pike', 'Northwind Freight', 'Discovery call', '2026-09-18', 'source://granola/nf-0918')],
      deals_stuck: [{ id: 'd3', name: 'Lumen Labs pilot', account: 'Lumen Labs', stage: 'Negotiation', amount: 18000 }] },
    { objection: 'Switching from the old CRM', said: 8, accounts: 5, before: 0, trend: 'new', sample: 'Moving off the current CRM looks like a project.',
      quotes: [q('We just finished moving to this CRM. Another migration is a hard sell.', 'Mara Lind', 'Calderon Health', 'Demo', '2026-11-10', 'source://granola/ch-1110'),
               q('Who does the data migration, you or us?', 'Ivo Brandt', 'Tessel Labs', 'Email: questions', '2026-11-02', 'source://gmail/tl-1102')],
      deals_stuck: [] },
    { objection: 'Timing', said: 5, accounts: 4, before: 6, trend: 'steady', sample: 'Not before the new budget year.', quotes: [q('Nothing new before January.', 'Ruth Ames', 'Quillon', 'Check-in call', '2026-10-12', 'source://granola/qu-1012')], deals_stuck: [] },
    { objection: 'Integrations', said: 3, accounts: 3, before: 7, trend: 'falling', sample: 'Needs to work with our data warehouse.', quotes: [q('Does it write back to the warehouse?', 'Sam Okafor', 'Brightline', 'Demo', '2026-09-08', 'source://granola/bl-0908')], deals_stuck: [] },
  ],
};
const metadata = ({html,...rest})=>rest;
const bodyOf = async req => {
 let text='';for await (const chunk of req) {text+=chunk;if(text.length>600000)throw Object.assign(new Error('payload_too_large'),{status:413});}
 try{return JSON.parse(text||'{}');}catch{throw Object.assign(new Error('invalid_json'),{status:400});}
};
// More tables for the fields list, from server.mjs (GET-1538: a Play's ICP buyers table).
let moreObjects=()=>[];
export function addPreviewObjects(fn) { moreObjects=fn; }
let moreLinks=()=>[];
/** The relationships the fields list carries (the built-in ones, GET-1617). */
export function addPreviewLinks(fn) { moreLinks=fn; }
export async function handleDashboardsPreview(req,res,url,json) {
 const path=url.pathname;
 // These fixtures also let an external local agent inspect the data model and sample records.
 if (req.method==='GET' && ['/api/fields','/v2/fields'].includes(path)) {
  const more=moreObjects();
  return json(res,{objects:{lead_source:[],win_loss_themes:[],win_loss:[],...Object.fromEntries(more.map(o=>[o.key,o.fields]))},object_list:[WIN_LOSS_OBJECT,THEMES_OBJECT,...more,{key:'lead_source',label:'Lead source',plural:'Lead sources',icon:'flag',standard:false,fields:[{key:'leads',label:'Leads',type:'number'},{key:'cost_per_lead',label:'Cost per lead',type:'currency'},{key:'qualified',label:'Qualified leads',type:'number'},{key:'complaints',label:'Complaints',type:'number'}]}],links:moreLinks(),is_admin:true}),true;
 }
 if (req.method==='GET' && /^\/(api|v2)\/fields\/records\/lead_source$/.test(path)) return json(res,{records}),true;
 if (req.method==='GET' && /^\/(api|v2)\/fields\/records\/win_loss$/.test(path)) return json(res,{records:winLoss,total:winLoss.length}),true;
 if (req.method==='GET' && /^\/(api|v2)\/fields\/records\/win_loss_themes$/.test(path)) return json(res,{records:themes,total:themes.length}),true;
 if (req.method==='GET' && path==='/api/objections') return json(res,OBJECTIONS_BOARD),true;
 if (!/^\/(api|v2)\/dashboards(?:\/|$)/.test(path)) return false;
 const tail=path.replace(/^\/(api|v2)\/dashboards/,'');
 try {
  if(req.method==='GET'&&tail==='/runtime') {json(res,DASHBOARD_RUNTIME);return true;}
  if(req.method==='GET'&&(!tail||tail==='/')) {json(res,{dashboards:[...saved.values()].sort((a,b)=>b.updated_at.localeCompare(a.updated_at)).map(metadata)});return true;}
  const id=tail.slice(1),current=saved.get(id);
  if(req.method==='GET') {json(res,current?{dashboard:current}:{error:'not_found'},current?200:404);return true;}
  if(req.method==='POST'&&/^\/[^/]+\/visibility$/.test(tail)) {
   const vid=tail.split('/')[1],d=saved.get(vid),body=await bodyOf(req);
   if(!d){json(res,{error:'not_found'},404);return true;}
   if(d.created_by!==previewOwner.id){json(res,{error:'only_its_maker_changes_who_sees_it'},403);return true;}
   const next={...d,visibility:body.visibility==='private'?'private':'workspace',version:d.version+1,updated_at:new Date().toISOString()};saved.set(vid,next);json(res,{dashboard:metadata(next)});return true;
  }
  if(path.startsWith('/api/')) {json(res,{error:'external_authoring_only'},403);return true;}
  if(req.method==='POST'&&!tail) {
   const input=dashboardInput(await bodyOf(req)),now=new Date().toISOString(),id=randomUUID();
   const owner=String(req.headers.authorization ?? '').endsWith('.member')?ownerFor(USERS[1]):previewOwner;
   const dashboard={...input,id,created_by:owner.id,owner,version:1,created_at:now,updated_at:now};saved.set(id,dashboard);json(res,{dashboard},201);return true;
  }
  if(req.method==='PATCH'&&current) {
   const body=await bodyOf(req);
   if(body.version!==current.version){json(res,{error:'version_conflict'},409);return true;}
   const dashboard={...current,...dashboardInput(body,{partial:true}),version:current.version+1,updated_at:new Date().toISOString()};
   saved.set(id,dashboard);json(res,{dashboard});return true;
  }
  json(res,{error:'not_found'},404);return true;
 } catch(e) {json(res,{error:e.message},e.status??500);return true;}
}
