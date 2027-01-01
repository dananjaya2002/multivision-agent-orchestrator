'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-dashboard-outcomes-'));
const config=path.join(tmp,'org.json'),data=path.join(tmp,'state');
fs.writeFileSync(config,JSON.stringify({maxActiveSpecialists:2,idleWorkerMinutes:30,agents:[{role:'ceo',model:'fixture',effort:'low'}],projects:[{key:'demo',label:'Demo',path:tmp}]}));
Object.assign(process.env,{HSO_CONFIG:config,HSO_DATA_DIR:data});
require('./helpers/private-data-dir.cjs').securePrivateDataDir(data);
delete process.env.HSO_CLIENT_CREDENTIAL_FILE;
const c=require('../src/common.cjs'), clients=require('../src/client-auth.cjs'), reports=require('../src/tasks/report-store.cjs');

test('authenticated dashboard exposes saved outcomes and only flags an actual approval', {timeout:20000}, async()=>{
 let child;
 try {
  const profile=await clients.enroll('demo','read');
  const now=new Date().toISOString(), cases=[
   {id:'0000000001',state:'completed',ceoStatus:'done'},
   {id:'0000000002',state:'awaiting_report',ceoStatus:'blocked'},
   {id:'0000000003',state:'reported',ceoStatus:'done'},
   {id:'0000000004',state:'needs_review',ceoStatus:'done'},
   {id:'0000000005',state:'awaiting_report',ceoStatus:'blocked',cancelRequestedAt:now}
  ];
  await c.withState(st=>{
   const session=st.sessions[profile.session_id];
   session.tasks=cases.map(item=>{
    const task={...item,projectKey:'demo',projectIdentity:session.projectIdentity,ownerId:session.ownerId,createdAt:now};
    if(task.state==='completed')task.reportPath=reports.writeOwned(task,'REPORT.md','# Owned fixture report');
    return task;
   });
  });
  child=spawn(process.execPath,[path.resolve(__dirname,'../dashboard/server.cjs')],{
   env:{...process.env,HSO_CLIENT_CREDENTIAL_FILE:profile.credential_file},stdio:['ignore','pipe','inherit'],windowsHide:true
  });
  const base=await new Promise((resolve,reject)=>{
   let logs='';
   child.once('error',reject);
   child.once('exit',code=>reject(Error('Dashboard exited: '+code)));
   child.stdout.on('data',b=>{
    logs+=b.toString();
    const m=logs.match(/Herdr dashboard: (http:\/\/127\.0\.0\.1:\d+)\s/);
    if(m)resolve(m[1]);
   });
  });
  const noHeader=await fetch(base+'/api/tasks');assert.equal(noHeader.status,403);
  const localPath=base+'/api/dashboard-local-preferences',clientHeaders={'X-Herdr-Dashboard':'1'};
  assert.equal((await fetch(localPath,{headers:clientHeaders})).status,403);
  assert.equal((await fetch(localPath,{method:'POST',headers:{...clientHeaders,Origin:base,'Content-Type':'application/json'},body:'{}'})).status,403);
  const get=async route=>{const r=await fetch(base+route,{headers:{'X-Herdr-Dashboard':'1'},signal:AbortSignal.timeout(10000)});assert.equal(r.status,200,route);return r.json();};
  const index=await fetch(base+'/');assert.match(await index.text(),/AI Connections/);
  const rows=(await get('/api/tasks')).tasks;
  for(const expected of cases){
   const row=rows.find(t=>t.task_id===expected.id);
   assert.equal(row.status,expected.state);
   assert.equal(row.owner_action_required,expected.id==='0000000002');
  }
  const current=await get('/api/tasks/0000000002');
  assert.equal(current.state,'awaiting_report');
  assert.equal(current.owner_action_required,true);
  const report=await get('/api/tasks/0000000001/report');
  assert.equal(report.state,'completed');
  assert.equal(report.owner_action_required,false);
  assert.match(report.report_excerpt,/Owned fixture report/);
 } finally {
  if(child&&child.exitCode===null&&child.signalCode===null){const stopped=once(child,'exit');child.kill();await stopped;}
  fs.rmSync(tmp,{recursive:true,force:true});
 }
});
