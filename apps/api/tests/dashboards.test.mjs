import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {dashboardInput, listDashboards, getDashboard, updateDashboard} from '../../../packages/core/src/db/dashboards.mjs';
import {dashboardsRouter} from '../src/routes/api/dashboards.mjs';
const WS='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
function fakeDb(existing=null) {
  const calls=[];
  const db={calls,from:table=>{
    const filters={};let update=false;let inserted=null;
    const query={
      insert:values=>{inserted=values;return query;},
      single:async()=>{calls.push({table,filters,inserted});return {data:{...inserted,id:ID,version:1},error:null};},
      select:()=>query,eq:(key,value)=>{filters[key]=value;return query;},
      order:()=>query,limit:()=>query,update:()=>{update=true;return query;},
      maybeSingle:async()=>{calls.push({table,filters,update});return {data:update?null:existing,error:null};},
      then:resolve=>{calls.push({table,filters,update});return Promise.resolve({data:existing?[existing]:[],error:null}).then(resolve);},
    };return query;
  }};return db;
}
test('rejects invalid source keys, empty HTML and oversized artifacts',()=>{
  const valid={title:'Overview',html:'<h1>Overview</h1>',data_sources:['company']};
  assert.deepEqual(dashboardInput({...valid,data_sources:['company','company']}).data_sources,['company']);
  assert.throws(()=>dashboardInput({...valid,html:' '}),/invalid_html/);
  assert.throws(()=>dashboardInput({...valid,html:'x'.repeat(500001)}),/invalid_html/);
  assert.throws(()=>dashboardInput({...valid,data_sources:['company?workspaceId=other']}),/invalid_data_sources/);
  assert.throws(()=>dashboardInput({workspace_id:'foreign'},{partial:true}),/empty_update/);
});
test('every lookup and update is scoped to the authenticated workspace',async()=>{
  const db=fakeDb();await listDashboards(db,WS);await getDashboard(db,WS,ID);
  await assert.rejects(()=>updateDashboard(db,WS,ID,{title:'New',version:1}),e=>e.status===404);
  // An update looks the dashboard up first (GET-1253), then writes against the version read.
  const found=fakeDb({id:ID,version:1});
  await assert.rejects(()=>updateDashboard(found,WS,ID,{title:'New',version:1}),e=>e.status===409);
  assert.ok(db.calls.length>=3);assert.ok([...db.calls,...found.calls].every(c=>c.filters.workspace_id===WS));
  assert.equal(found.calls.find(c=>c.update).filters.version,1);
});
test('stale updates return conflict and require an explicit version',async()=>{
  const db=fakeDb({id:ID,version:2});
  await assert.rejects(()=>updateDashboard(db,WS,ID,{title:'New',version:1}),e=>e.status===409);
  await assert.rejects(()=>updateDashboard(db,WS,ID,{title:'New'}),e=>e.status===400);
});
async function runRoute({keyMode=true,identity={},writer=async()=>true,db=fakeDb()},fn) {
  const app=express();app.use(express.json());app.use((req,res,next)=>{Object.assign(req,{workspaceId:WS,memberUserId:'member',keyCapability:'read_write'},identity);next();});
  app.use('/dashboards',dashboardsRouter({keyMode,db:()=>db,writer}));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));
  try{await fn('http://127.0.0.1:'+server.address().port);}finally{await new Promise(r=>server.close(r));}
}
test('read-only keys, removed members and unowned keys cannot author dashboards',async()=>{
  for(const config of [{identity:{keyCapability:'read_only'}},{identity:{noContent:true}},{writer:async()=>false},{keyMode:false}]){
    await runRoute(config,async base=>{
      const response=await fetch(base+'/dashboards',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Forbidden',html:'<p>x</p>'})});
      assert.equal(response.status,403);
    });
  }
});
test('session reads stay within the authenticated workspace and do not include HTML in the index',async()=>{
  const db=fakeDb();await runRoute({keyMode:false,db},async base=>{
    const r=await fetch(base+'/dashboards?workspaceId=foreign');assert.equal(r.status,200);assert.deepEqual(await r.json(),{dashboards:[]});
    assert.ok(db.calls.every(c=>c.filters.workspace_id===WS));
  });
});

test('an agent-created artifact belongs to the authenticated key owner, ignoring spoofed ownership',async()=>{
  const db=fakeDb();
  await runRoute({db,identity:{memberUserId:'authenticated-member'}},async base=>{
    const response=await fetch(base+'/dashboards',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'Owned artifact',html:'<p>Content</p>',created_by:'someone-else',owner:{id:'someone-else',name:'Other'}})});
    assert.equal(response.status,201);
    const {dashboard}=await response.json();
    assert.equal(dashboard.created_by,'authenticated-member');
    assert.equal(db.calls.find(c=>c.inserted).inserted.workspace_id,WS);
    assert.equal(db.calls.find(c=>c.inserted).inserted.owner,undefined);
  });
});
test('artifact edits cannot change ownership',()=>{
  const values=dashboardInput({title:'Edited',created_by:'someone-else',owner:{id:'someone-else'}},{partial:true});
  assert.deepEqual(values,{title:'Edited'});
});

// Private or workspace (GET-1253).
test('visibility is private or workspace, and nothing else',()=>{
  assert.equal(dashboardInput({title:'x',html:'<p>x</p>',visibility:'private'}).visibility,'private');
  assert.equal(dashboardInput({title:'x',html:'<p>x</p>'}).visibility,undefined,'left out, the table keeps workspace');
  assert.deepEqual(dashboardInput({visibility:'workspace'},{partial:true}),{visibility:'workspace'});
  assert.throws(()=>dashboardInput({title:'x',html:'<p>x</p>',visibility:'everyone'}),/invalid_visibility/);
});
test('a private dashboard is listed and opened only by the person who made it',async()=>{
  const mine={id:ID,version:1,visibility:'private',created_by:'maker'};
  assert.equal((await listDashboards(fakeDb(mine),WS,{userId:'maker'})).length,1);
  assert.equal((await listDashboards(fakeDb(mine),WS,{userId:'colleague'})).length,0);
  assert.equal((await listDashboards(fakeDb(mine),WS)).length,0,'a key with no person sees shared ones only');
  assert.equal(await getDashboard(fakeDb(mine),WS,ID,{userId:'colleague'}),null);
  assert.equal((await getDashboard(fakeDb(mine),WS,ID,{userId:'maker'})).id,ID);
  assert.equal((await listDashboards(fakeDb({...mine,visibility:'workspace'}),WS,{userId:'colleague'})).length,1);
});
test('only its maker edits a private dashboard or changes who sees one',async()=>{
  await assert.rejects(()=>updateDashboard(fakeDb({id:ID,version:1,visibility:'private',created_by:'maker'}),WS,ID,{title:'Mine now',version:1},{userId:'colleague'}),e=>e.status===404);
  await assert.rejects(()=>updateDashboard(fakeDb({id:ID,version:1,visibility:'workspace',created_by:'maker'}),WS,ID,{visibility:'private',version:1},{userId:'colleague'}),e=>e.status===403);
  await assert.rejects(()=>updateDashboard(fakeDb({id:ID,version:1,visibility:'workspace',created_by:'maker'}),WS,ID,{title:'Shared edit',version:1},{userId:'colleague'}),e=>e.status===409,'a colleague still edits a shared one (the fake has no row to update)');
});
test('in the app, only the maker switches a dashboard between private and workspace',async()=>{
  const db=fakeDb({id:ID,version:3,visibility:'workspace',created_by:'maker'});
  await runRoute({keyMode:false,db,identity:{memberUserId:'colleague'}},async base=>{
    const r=await fetch(base+'/dashboards/'+ID+'/visibility',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({visibility:'private'})});
    assert.equal(r.status,403);
  });
  await runRoute({keyMode:false,db,identity:{memberUserId:'maker'}},async base=>{
    const r=await fetch(base+'/dashboards/'+ID+'/visibility',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({visibility:'everyone'})});
    assert.equal(r.status,400);
    const ok=await fetch(base+'/dashboards/'+ID+'/visibility',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({visibility:'private'})});
    assert.equal(ok.status,409,'reaches the versioned write (the fake has no row to update): '+JSON.stringify(await ok.clone().json()));
    assert.equal(db.calls.find(c=>c.update).filters.version,3,'written against the version just read');
  });
  await runRoute({keyMode:false,db,identity:{keyCapability:'read_only'}},async base=>{
    const r=await fetch(base+'/dashboards/'+ID+'/visibility',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({visibility:'private'})});
    assert.equal(r.status,403);
  });
});

test('an artifact is a dashboard or a report (GET-1324)', () => {
  assert.equal(dashboardInput({title:'x',html:'<p>x</p>',kind:'report'}).kind,'report');
  assert.equal(dashboardInput({title:'x',html:'<p>x</p>'}).kind,undefined,'left out, the table keeps dashboard');
  assert.deepEqual(dashboardInput({kind:'dashboard'},{partial:true}),{kind:'dashboard'});
  assert.throws(()=>dashboardInput({title:'x',html:'<p>x</p>',kind:'slide'}),/invalid_kind/);
});

// Free keeps one report, dashboards are Team (GET-1355).
const REPORT='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
function rowsDb(rows) {
  const db={inserted:[],from:()=>{
    const filters={};let insert=null;
    const match=()=>rows.filter(r=>Object.entries(filters).every(([k,v])=>k==='workspace_id'||r[k]===v));
    const query={
      select:()=>query,eq:(k,v)=>{filters[k]=v;return query;},order:()=>query,limit:()=>query,
      insert:v=>{insert=v;return query;},update:()=>query,
      single:async()=>{db.inserted.push(insert);return {data:{...insert,id:ID,version:1},error:null};},
      maybeSingle:async()=>({data:match()[0]??null,error:null}),
      then:resolve=>Promise.resolve({data:match(),error:null}).then(resolve),
    };return query;
  }};return db;
}
const bothRows=()=>[{id:ID,kind:'dashboard',visibility:'workspace',version:1,created_by:'member'},{id:REPORT,kind:'report',visibility:'private',version:1,created_by:'member'}];
async function runApp({rows=bothRows(),keyMode=true},fn){
  const db=rowsDb(rows);
  const app=express();app.use(express.json());app.use((req,res,next)=>{Object.assign(req,{workspaceId:WS,memberUserId:'member',keyCapability:'read_write'});next();});
  app.use('/dashboards',dashboardsRouter({keyMode,db:()=>db,writer:async()=>true}));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.on('listening',r));
  try{await fn('http://127.0.0.1:'+server.address().port,db);}finally{await new Promise(r=>server.close(r));}
}
const post=(base,body)=>fetch(base+'/dashboards',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
// One plan at levels (GET-1445): every plan has dashboards and as many reports as it needs.
test('every plan sees, makes and changes dashboards and reports: no Free limit, no Team gate',async()=>{
  await runApp({},async (base,db)=>{
    assert.equal((await (await fetch(base+'/dashboards')).json()).dashboards.length,2);
    assert.equal((await fetch(base+'/dashboards/'+ID)).status,200);
    assert.equal((await post(base,{title:'Board',html:'<p>x</p>'})).status,201);
    assert.equal((await post(base,{title:'Q4',html:'<p>x</p>',kind:'report'})).status,201);
    assert.equal(db.inserted.length,2);
    const vis=await fetch(base+'/dashboards/'+ID+'/visibility',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({visibility:'private'})});
    assert.notEqual(vis.status,402);
  });
});
