'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {createHash}=require('node:crypto');
const root=path.join(__dirname,'..');
test('the connected submitting owner can read only its accepted task after team retirement',async t=>{
 const tmp=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-owner-history-'));
 t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const repo=path.join(tmp,'site'),data=path.join(tmp,'data'),config=path.join(tmp,'config.json'),mock=path.join(tmp,'mock.json'),catalog=path.join(tmp,'mock-catalog.cjs');
 fs.mkdirSync(repo);fs.writeFileSync(path.join(repo,'index.html'),'<!doctype html><h1>Example</h1>');
 fs.writeFileSync(config,JSON.stringify({ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,
  agents:['ceo','engineer','qa'].map(role=>({role,model:'gpt-6-luna',effort:'low'})),projects:[]}));
 fs.writeFileSync(mock,JSON.stringify({agents:[],workspaces:[],panes:[],calls:[],fixtureEndpointReady:true}));
 fs.writeFileSync(catalog,'require('+JSON.stringify(require.resolve('../dashboard/connections/model-catalog.cjs'))+').listCodexModels=async()=>({account:"connected",models:[{id:"gpt-6-luna"}]});');
 const env={...process.env,HERDR_ENV:'',HSO_CONFIG:config,HSO_DATA_DIR:data,HSO_TEST_MODE:'1',HSO_MOCK_HERDR:path.join(__dirname,'mock-herdr.cjs'),HSO_MOCK_HERDR_STATE:mock};
 for(const key of Object.keys(env))if(key.toUpperCase()==='HSO_CLIENT_CREDENTIAL_FILE')delete env[key];
 const sid='thr_owner_history_accepted_12345',second='thr_owner_history_fresh_67890';
 const stateFile=path.join(data,'state.json'),marker=path.join(data,'end-'+createHash('sha256').update(sid).digest('hex').slice(0,10)+'.pending');
 const readState=()=>JSON.parse(fs.readFileSync(stateFile,'utf8'));
 const changeState=fn=>{const state=readState();fn(state);fs.writeFileSync(stateFile,JSON.stringify(state));};
 function hook(action,id){
  const out=cp.execFileSync(process.execPath,[path.join(root,'src','hook.cjs'),action],{env,encoding:'utf8',input:JSON.stringify({session_id:id,cwd:repo,source:'startup',hook_event_name:action==='start'?'SessionStart':'SessionEnd'})});
  if(action==='start')return JSON.parse(out).hookSpecificOutput.additionalContext.match(/PRIVATE session_token is ([a-f0-9]{64})/)[1];
 }
 function connect(){
  const child=cp.spawn(process.execPath,['--require',catalog,path.join(root,'src','mcp-server.cjs')],{env,stdio:['pipe','pipe','pipe']});
  const pending=new Map();let carry='',seq=0;
  const send=message=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  child.stderr.resume();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
   carry+=chunk;
   for(let end;(end=carry.indexOf('\n'))>=0;){
    const line=carry.slice(0,end);carry=carry.slice(end+1);if(!line.trim())continue;
    const q=JSON.parse(line);
    if(q.method==='elicitation/create'){send({id:q.id,result:{action:'accept',content:{}}});continue;}
    const p=pending.get(q.id);if(p){pending.delete(q.id);clearTimeout(p.timer);p.resolve(q.result||q.error);}
   }
  });
  const close=()=>{child.stdin.end();};
  t.after(()=>{if(!child.killed)child.kill();});
  const invoke=(method,params)=>new Promise((resolve,reject)=>{
   const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('MCP test timed out'));},10000);
   pending.set(id,{resolve,timer});send({id,method,params});
  });
  return {invoke,close,call:(name,args)=>invoke('tools/call',{name,arguments:args})};
 }
 const token=hook('start',sid),auth={session_id:sid,session_token:token},owner=connect();
 await owner.invoke('initialize',{protocolVersion:'2025-06-18',capabilities:{elicitation:{}}});
 const accepted=await owner.call('multivision_work_here',{...auth,goal:'Redesign the existing demo page with a responsive CSS stylesheet.'});
 assert.equal(accepted.isError,undefined,accepted.content?.[0]?.text);
 const submission=JSON.parse(accepted.content[0].text),taskId=submission.task_id;
 assert.equal(submission.state,'queued');
 const task=readState().sessions[sid].tasks.find(row=>row.id===taskId);
 assert.ok(task);
 const date=new Date(task.createdAt),day=date.toISOString().slice(0,10).split('-'),time=date.toISOString().slice(11,19).replaceAll(':','');
 const reportDir=path.join(data,'reports',task.projectKey,...day,time+'Z-'+taskId),reportPath=path.join(reportDir,'REPORT.md');
 fs.mkdirSync(reportDir,{recursive:true});fs.writeFileSync(reportPath,'# Verified fixture report\n');
 // Model the observed owner dashboard cleanup transition without live processes.
 changeState(st=>{const s=st.sessions[sid];const current=s.tasks.find(row=>row.id===taskId);
  current.state='completed';current.settledAt=new Date().toISOString();current.reportPath=reportPath;
  s.status='ending';s.endRequestedAt=new Date().toISOString();s.runnerPid=null;
 });
 fs.writeFileSync(marker,'owner\n');
 const args={...auth,task_id:taskId};
 const val=result=>{assert.equal(result.isError,undefined,result.content?.[0]?.text);return JSON.parse(result.content[0].text);};
 assert.equal(val(await owner.call('herdr_task_status',args)).state,'completed');
 changeState(st=>{const s=st.sessions[sid];s.status='closed';s.closedAt=new Date().toISOString();});
 const before=fs.readFileSync(stateFile,'utf8'),rosterBefore=fs.readFileSync(mock,'utf8');
 assert.equal(val(await owner.call('herdr_task_status',{...args,include_live:true,include_process_metrics:true})).session_status,'closed');
 assert.match(val(await owner.call('herdr_task_report',args)).report_excerpt,/Verified fixture report/);
 assert.equal(fs.readFileSync(stateFile,'utf8'),before);
 assert.equal(fs.readFileSync(mock,'utf8'),rosterBefore,'Retired-team status must not query native roster');
 const denied=async (connection,name,arguments_)=>assert.equal((await connection.call(name,arguments_)).isError,true);
 await denied(owner,'herdr_task_status',{...args,session_token:'0'.repeat(64)});
 await denied(owner,'herdr_task_status',{...args,task_id:'aaaaaaaaaa'});
 await denied(owner,'herdr_tasks_list',auth);
 await denied(owner,'herdr_task_cancel',args);
 await denied(owner,'herdr_task_resume',args);
 const unbound=connect();await unbound.invoke('initialize',{protocolVersion:'2025-06-18'});
 await denied(unbound,'herdr_task_status',args);
 await denied(unbound,'herdr_task_report',args);
 // Real owner recovery may already have consumed the pending owner marker.
 fs.unlinkSync(marker);
 assert.equal(val(await owner.call('herdr_task_status',args)).state,'completed');
 const priorEpoch=readState().sessions[sid].lastHookAt;
 changeState(st=>{st.sessions[sid].lastHookAt=new Date(Date.parse(priorEpoch)+5000).toISOString();});
 await denied(owner,'herdr_task_status',args);
 changeState(st=>{st.sessions[sid].lastHookAt=priorEpoch;});
 const priorOwner=readState().sessions[sid].ownerId;
 changeState(st=>{st.sessions[sid].ownerId='0'.repeat(64);});
 await denied(owner,'herdr_task_status',args);
 changeState(st=>{st.sessions[sid].ownerId=priorOwner;});
 fs.writeFileSync(marker,'hook-background\n'); // SessionEnd intent before lock is enough to revoke.
 await denied(owner,'herdr_task_status',args);await denied(owner,'herdr_task_report',args);
 fs.writeFileSync(marker,'owner\n');
 hook('end',sid);
 await denied(owner,'herdr_task_status',args);
 const freshToken=hook('start',second),fresh={session_id:second,session_token:freshToken,task_id:taskId};
 assert.equal(val(await unbound.call('herdr_task_status',fresh)).state,'completed');
 assert.match(val(await unbound.call('herdr_task_report',fresh)).report_excerpt,/Verified fixture report/);
 owner.close();unbound.close();
});