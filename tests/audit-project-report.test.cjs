'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'hso-audit-project-report-'));
after(()=>fs.rmSync(root,{recursive:true,force:true}));
const first=path.join(root,'original'),second=path.join(root,'replacement');
fs.mkdirSync(first);
const git=(dir,...args)=>cp.execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();
git(first,'init');git(first,'config','user.name','Fixture');git(first,'config','user.email','fixture@example.invalid');
fs.writeFileSync(path.join(first,'app.cjs'),'module.exports=1;\n');fs.writeFileSync(path.join(first,'.gitignore'),'/.multivision-artifacts/\n');git(first,'add','app.cjs','.gitignore');git(first,'commit','-m','fixture');
cp.execFileSync('git',['clone','--quiet',first,second]);
const isolated=path.join(root,'task');git(first,'worktree','add','-b','task',isolated);
assert.equal(git(first,'rev-parse','HEAD'),git(second,'rev-parse','HEAD'));
Object.assign(process.env,{HSO_CONFIG:path.join(root,'config.json'),HSO_DATA_DIR:path.join(root,'data'),HSO_TEST_MODE:'1',HERDR_ENV:'',HSO_MOCK_HERDR:path.join(__dirname,'mock-herdr.cjs'),HSO_MOCK_HERDR_STATE:path.join(root,'mock.json'),CODEX_HOME:path.join(root,'codex')});
require('./helpers/private-data-dir.cjs').securePrivateDataDir(process.env.HSO_DATA_DIR);
fs.mkdirSync(process.env.CODEX_HOME);
delete process.env.HSO_CLIENT_CREDENTIAL_FILE;
const cfg={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,agents:['ceo','cto','engineer','qa'].map(role=>({role,model:'fixture',effort:'low',instructions:role+'.md'})),projects:[{key:'demo',label:'Demo',path:first}]};
function map(dir){cfg.projects[0].path=dir;fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));}
map(first);
const c=require('../src/common.cjs'),m=require('../src/manager.cjs'),r=require('../src/runner.cjs'),b=require('../src/worker-bridge.cjs'),A=require('../src/client-auth.cjs'),H=require('../src/tasks/task-history.cjs'),adapters=require('../src/agent-adapters.cjs');
const request={project_key:'demo',goal:'Inspect the authorized fixture project without edits',allow_file_edits:false,task_scope:{implementation:false,testing:false}};
const read=id=>c.readState().sessions[id];
const task=(id,tid)=>read(id).tasks.find(t=>t.id===tid);
const mock=()=>{try{return JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));}catch{return {agents:[],panes:[],workspaces:[],calls:[]};}};
const change=fn=>{const s=mock();fn(s);fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(s));};
const starts=()=>mock().calls.filter(x=>x[0]==='agent'&&x[1]==='start').length;
const namedReads=name=>mock().calls.filter(x=>x[0]==='agent'&&x[1]==='read'&&x[2]===name).length;
async function register(sid,args={}){await m.registerSession({session_id:sid});return m.requestTask({...request,...args,session_id:sid});}
test('H-02: enrolled client cannot submit to an equivalent repository after project-key remapping',async()=>{
 map(first);const profile=await A.enroll('demo','submit'),binding=A.readCredential(profile.credential_file);
 try{
  map(second);
  await assert.rejects(m.requestTask({...request,session_id:profile.session_id},binding),/project.*(?:identity|directory|binding|changed)/i);
  assert.equal(read(profile.session_id).tasks.length,0);
 }finally{map(first);}
});
test('H-02: queued read-only task cannot start in a remapped project',async()=>{
 const sid='audit_project_readonly_123';map(first);const accepted=await register(sid);const before=starts();
 try{map(second);await r.runSession(sid);assert.equal(starts(),before);assert.match(task(sid,accepted.task_id).error||'',/project.*(?:identity|directory|binding|changed)/i);assert.notEqual(task(sid,accepted.task_id).state,'needs_review');}
 finally{map(first);}
});
test('H-02: matching Git HEAD and files cannot authorize a different checkout',async()=>{
 const sid='audit_project_write_456';map(first);const accepted=await register(sid,{allow_file_edits:true,task_workspace:{path:isolated,baseline:git(first,'rev-parse','HEAD')},task_scope:{implementation:true,testing:false}});const before=starts();
 try{map(second);await r.runSession(sid);assert.equal(starts(),before);assert.match(task(sid,accepted.task_id).error||'',/project.*(?:identity|directory|binding|changed)/i);}
 finally{map(first);}
});
test('H-02: remap after CEO startup blocks specialist allocation and delegation',async()=>{
 const sid='audit_project_broker_789';map(first);const accepted=await register(sid,{task_scope:{implementation:false,testing:false,required_roles:['cto']}});
 await r.runSession(sid);assert.equal(task(sid,accepted.task_id).state,'incomplete');
 await c.withState(st=>{st.sessions[sid].tasks[0].state='running';});
 const ceo=read(sid).ceo,owner={HERDR_ENV:'1',HERDR_PANE_ID:ceo.paneId,HERDR_WORKSPACE_ID:ceo.workspaceId};
 const before=starts();
 try{
  map(second);
  await assert.rejects(b.command(['request','cto','Inspect the authorized checkout only'],owner),/project.*(?:identity|directory|binding|changed)/i);
  assert.equal(starts(),before);assert(!read(sid).workers.cto);
 }finally{map(first);}
 // A legitimate same-project allocation must still work.
 const allocated=JSON.parse(await b.command(['request','cto','Inspect the authorized checkout only'],owner));assert.equal(allocated.phase,'ready');
 const prompts=mock().calls.filter(x=>x[0]==='agent'&&x[1]==='prompt').length;
 try{map(second);await assert.rejects(b.command(['delegate','cto','Inspect the authorized checkout only'],owner),/project.*(?:identity|directory|binding|changed)/i);assert.equal(mock().calls.filter(x=>x[0]==='agent'&&x[1]==='prompt').length,prompts);}
 finally{map(first);}
 // Free the fixture reservation for the independent tests; no real processes.
 await c.withState(st=>{const s=st.sessions[sid];s.tasks[0].state='cancelled';s.workers.cto.phase='exited';});
 change(s=>{s.agents=s.agents.filter(a=>a.name!==read(sid).workers.cto.name);});
});
test('H-04: a known Codex native session cannot change within the same name and pane',()=>{
 const id=crypto.randomUUID(),other=crypto.randomUUID(),rec={harness:'codex',codexSessionId:id};
 assert.equal(adapters.assertLive(rec,{agent:'codex',agent_session:{kind:'id',value:id}}).id,'codex');
 assert.throws(()=>adapters.assertLive(rec,{agent:'codex',agent_session:{kind:'id',value:other}}),/native.*identity/i);
});
test('H-04: name reused in another pane is refused before final report read',async()=>{
 const sid='audit_report_pre_read_123';map(first);const accepted=await register(sid);const orig=c.herdr;
 let marker='PRIVATE_OTHER_AGENT_PRE_READ',target,before;
 c.herdr=async(args,opt)=>{const result=await orig(args,opt);if(args[0]==='agent'&&args[1]==='prompt'&&args[3]?.includes('OWNER GOAL:')){
  target=args[2];before=namedReads(target);
  change(s=>{s.agents.find(a=>a.name===target).pane_id='unrelated-pane';s[target+'_output']=marker;});
 }return result;};
 try{
  await r.runSession(sid);const t=task(sid,accepted.task_id);assert(target);
  assert.equal(namedReads(target),before,'Do not read the unowned agent by name');
  assert.notEqual(t.state,'needs_review');
  if(t.reportPath)assert(!fs.readFileSync(t.reportPath,'utf8').includes(marker));
 }finally{c.herdr=orig;}
});
test('H-04: report bytes are discarded when identity changes during capture',async()=>{
 const sid='audit_report_during_read_456';map(first);const accepted=await register(sid);const orig=c.readHerdrAgent;
 let changed=false;const marker='PRIVATE_OTHER_AGENT_DURING_READ';
 c.readHerdrAgent=async(name,source,lines,opt)=>{
  if(!changed&&name===read(sid).ceo?.name&&source==='recent-unwrapped'&&lines===220){
   changed=true;change(s=>{s.agents.find(a=>a.name===name).workspace_id='unrelated-workspace';});return marker;
  }
  return orig(name,source,lines,opt);
 };
 try{await r.runSession(sid);const t=task(sid,accepted.task_id);assert(changed);assert.notEqual(t.state,'needs_review');
  if(t.reportPath)assert(!fs.readFileSync(t.reportPath,'utf8').includes(marker));
 }finally{c.readHerdrAgent=orig;}
});
test('H-04: final report path cannot point to another task; owned saved report remains accessible',async()=>{
 const sid='audit_report_path_789';map(first);const accepted=await register(sid);await r.runSession(sid);const t=task(sid,accepted.task_id);
 assert.equal(t.state,'reported');assert.equal(H.status(sid,t.id).owner_action_required,false);assert.match(fs.readFileSync(t.reportPath,'utf8'),/^# Herdr orchestration report/);assert.match(H.report(sid,t.id).report_excerpt,/Completed read-only review in mock; no files changed/);
 const outside=path.join(root,'unrelated-report.md');fs.writeFileSync(outside,'PRIVATE_OTHER_REPORT');
 await c.withState(st=>{st.sessions[sid].tasks[0].reportPath=outside;});
 assert.throws(()=>H.report(sid,t.id),/owned.*report|report.*owned/i);
 assert.throws(()=>m.getReport(sid,t.id),/owned.*report|report.*owned/i);
});

test('owner cancellation during final report capture wins in history and saved metadata',async()=>{
 const sid='audit_report_cancel_capture_123';map(first);const accepted=await register(sid);const orig=c.readHerdrAgent;
 let cancelled=false;
 c.readHerdrAgent=async(name,source,lines,opt)=>{
  if(!cancelled&&name===read(sid).ceo?.name&&source==='recent-unwrapped'&&lines===220){
   cancelled=true;
   assert.equal((await H.cancel(sid,accepted.task_id)).state,'cancel_requested');
  }
  return orig(name,source,lines,opt);
 };
 try {
  await r.runSession(sid);
  assert(cancelled,'fixture must cancel during the final transcript read');
  const t=task(sid,accepted.task_id);
  assert(t.cancelRequestedAt);
  assert.equal(H.status(sid,t.id).state,'cancelled');
  assert.equal(H.report(sid,t.id).state,'cancelled');
  assert.equal(JSON.parse(fs.readFileSync(path.join(path.dirname(t.reportPath),'metadata.json'),'utf8')).status,'cancelled');
 } finally {c.readHerdrAgent=orig;}
});
