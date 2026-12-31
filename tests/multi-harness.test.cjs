'use strict';
// Offline synthetic OpenCode export + actual Herdr mock CLI. No real provider,
// agent, credential, permissions change or project work is performed.
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-mixed-'));after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const project=path.join(tmp,'repo'),cwd=path.join(tmp,'task');fs.mkdirSync(project);
const git=(...args)=>require('node:child_process').execFileSync('git',['-C',project,...args],{encoding:'utf8'}).trim();
git('init','-b','main');fs.writeFileSync(path.join(project,'.gitignore'),'/.multivision-artifacts/\n');
git('add','.gitignore');git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m','fixture');
git('worktree','add','-b','task',cwd);
fs.writeFileSync(path.join(cwd,'local-draft.txt'),'owner-approved uncommitted content');
const codex=role=>({role,model:'fixture',effort:'low',instructions:role+'.md',appsEnabled:false});
const open=role=>({...codex(role),harness:'opencode',model:'fixture-provider/fixture-model',opencodeReviewed:true,mcpServers:{playwright:false}});
const config={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,agents:[codex('ceo'),open('cto'),codex('engineer'),codex('qa')],projects:[{key:'demo',label:'Demo',path:project}]};
Object.assign(process.env,{HSO_CONFIG:path.join(tmp,'config.json'),HSO_DATA_DIR:path.join(tmp,'data'),HSO_TEST_MODE:'1',HSO_MOCK_HERDR:path.join(__dirname,'mock-herdr.cjs'),HSO_MOCK_HERDR_STATE:path.join(tmp,'mock.json'),CODEX_HOME:path.join(tmp,'codex')});
fs.mkdirSync(process.env.CODEX_HOME);
const write=()=>fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));write();
fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({agents:[],panes:[],workspaces:[],calls:[],count:0}));
const c=require('../src/common.cjs'),A=require('../src/agent-adapters.cjs'),O=A.resolve('opencode'),m=require('../src/manager.cjs'),r=require('../src/runner.cjs'),b=require('../src/worker-bridge.cjs'),M=require('../src/tasks/task-milestones.cjs'),discovery=require('../src/executable-discovery.cjs');
const mock=()=>JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));
const change=fn=>{const s=mock();fn(s);fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(s));};
const state=id=>c.readState().sessions[id],task=(id,tid)=>state(id).tasks.find(t=>t.id===tid);
const plan={implementation:false,testing:false,required_roles:['cto']};
const base={project_key:'demo',goal:'Review the fixture architecture with explicit scope and no file changes',allow_file_edits:false,task_workspace:{path:cwd},task_scope:plan};
const liveId='ses_fixture_unit',init='Initial role acknowledgment prompt',token='ROLE_READY_123456abcdef',work='Exact bounded assignment prompt';
const rec={harness:'opencode',role:'cto',cwd,model:open('cto').model,opencodeSessionId:liveId,initialized:true,initializationToken:token,initializationPromptHash:O.digest(init)};
function native(id,turns,dir=cwd){
 const messages=[];
 for(const [prompt,final] of turns){
  const u='msg_'+messages.length,a='msg_'+(messages.length+1);
  messages.push({info:{id:u,role:'user',sessionID:id},parts:[{id:'part_'+u,sessionID:id,messageID:u,type:'text',text:prompt}]},
   {info:{id:a,role:'assistant',sessionID:id,parentID:u,agent:'herdr-managed',providerID:'fixture-provider',modelID:'fixture-model',finish:'stop',time:{completed:123}},parts:[{id:'part_'+a,sessionID:id,messageID:a,type:'text',text:final}]});
 }
 return {info:{id,directory:dir},messages};
}
const good=()=>native(liveId,[[init,token],[work,'Final fixture result']]);
test('OpenCode is opt-in and verified checks require a Codex-capable specialist; explicit multi-harness scope required',()=>{
 assert.equal(A.resolve(),A.resolve('codex'));assert.equal(O.id,'opencode');
 assert.deepEqual(A.list().map(x=>x.harness),['codex','opencode']);
 assert.equal(O.getCapabilities().qa_supported,false);assert.equal(O.getCapabilities().execution_evidence,'unsupported');
 assert.equal(O.getUsage().available,false);assert.equal(O.sandboxForRole('cto'),null);
 assert.deepEqual(c.modelArgs('cto'),['--','--agent','herdr-managed','--model',open('cto').model]);
 assert.equal(O.validVersion('1.18.28'),false);assert.equal(O.validVersion('1.18.29'),true);assert.equal(O.validVersion('1.20.0'),true);assert.equal(O.validVersion('2.0.0'),false);
 assert.equal(O.candidateContext({},'cto',cwd),null);assert.throws(()=>O.resume(),/not enabled/);
 for(const invalid of [{...open('cto'),opencodeReviewed:false},{...open('cto'),appsEnabled:true},{...open('cto'),mcpServers:{tool:true}}])assert.throws(()=>O.validateRole(invalid),/owner-reviewed permissions/);
 assert.throws(()=>O.validateRole({...open('cto'),model:'fixture'}),/provider\/model/);
 assert.throws(()=>O.validateRole(open('qa')),/QA is unsupported/);
 assert.throws(()=>A.plan(config,null),/explicit owner task_scope/);
 assert.throws(()=>A.plan({...config,agents:config.agents.filter(x=>x.role!=='qa')},{testing:true}),/Codex check-capable specialist/);
 assert.throws(()=>A.assertTaskRole({},'cto','opencode'),/explicit multi-harness task/);
 assert.throws(()=>A.assertTaskRole({harnessPlan:{cto:'codex'}},'cto','opencode'),/harness plan/);
 assert.equal(O.observeExecution().status,'unsupported_harness_evidence');
});
test('native final binds session, project, unique prompt, parent turn, model and completed assistant output',()=>{
 assert.equal(O.findTurn(good(),rec,liveId,O.digest(work)),'Final fixture result');
 const projects=require('../src/project-identity.cjs'),identity=projects.directory(cwd);
 // Native realpath may expand Windows 8.3 temp paths. The same directory
 // must be accepted even when the worker and export use different aliases.
 const canonicalRecord={...rec,cwd:identity.path,projectIdentity:identity};
 assert.equal(O.findTurn(good(),canonicalRecord,liveId,O.digest(work)),'Final fixture result');
 assert.equal(O.findTurn(good(),{...canonicalRecord,projectIdentity:projects.directory(tmp)},liveId,O.digest(work)),null);
 assert.equal(O.findTurn(native(liveId,[[init,token],[work,'Final fixture result']],identity.path),rec,liveId,O.digest(work)),'Final fixture result');
 assert.equal(O.findTurn(good(),rec,liveId,O.digest(init),{latest:false}),token);
 assert.equal(O.findTurn(good(),rec,liveId,O.digest(init)),null);
 for(const mutate of [
  d=>d.info.id='ses_wrong_identity',
  d=>d.info.directory=tmp,
  d=>d.info.parentID='ses_parent',
  d=>d.messages[3].info.parentID='msg_wrong',
  d=>d.messages[3].info.modelID='another-model',
  d=>d.messages[3].info.agent='different-agent',
  d=>d.messages[3].info.finish='tool-calls',
  d=>delete d.messages[3].info.time.completed,
  d=>d.messages[3].info.error={name:'fixture error'},
  d=>d.messages[3].parts[0].sessionID='ses_wrong_identity',
  d=>d.messages[3].parts[0].messageID='msg_wrong',
  d=>d.messages[3].parts[0].synthetic=true,
  d=>d.messages[3].parts[0].ignored=true,
  d=>d.messages[3].parts[0].type='tool',
  d=>d.messages[2].parts[0].text='another assignment',
  d=>d.messages.push(...structuredClone(d.messages.slice(2))),
 ]){const d=good();mutate(d);assert.equal(O.findTurn(d,rec,liveId,O.digest(work)),null);}
 assert.equal(O.findTurn(native(liveId,[[init,token],[work,'first'],[work,'second']]),rec,liveId,O.digest(work)),null);
 const live={agent:'opencode',agent_session:{kind:'id',value:liveId}};
 assert.equal(A.assertLive(rec,live),O);
 assert.throws(()=>A.assertLive(rec,{...live,agent_session:{kind:'id',value:'ses_other'}}),/native session identity/);
 assert.throws(()=>A.assertLive({...rec,opencodeSessionId:undefined},live),/native session identity/);
 assert.equal(A.sameHarness(rec,{...rec,opencodeSessionId:'ses_other'}),false);
});
test('mixed team uses native OpenCode reports, rejects terminal-only claims and verifies graceful release',async()=>{
 const sid='fixture_mixed_owner_1234';
 const oldRun=c.runCommand,oldLookup=discovery.findNativeExecutable;
 let exportMissing=false,exportWrongModel=false,exportRead=false;
 const exportCalls=[];
 discovery.findNativeExecutable=()=>path.join(tmp,process.platform==='win32'?'opencode.exe':'opencode');
 c.runCommand=async(command,args,options)=>{
  if(args[0]==='--version'){assert.equal(command,path.join(tmp,process.platform==='win32'?'opencode.exe':'opencode'));return '1.18.29';}
  if(args[0]!=='export')return oldRun(command,args,options);
  exportCalls.push(args.slice());assert.equal(args.length,2);
  assert.equal(options.env.HSO_CLIENT_CREDENTIAL_FILE,undefined);
  if(exportMissing)throw Error('synthetic export unavailable');
  const s=mock(),agent=s.agents.find(a=>a.agent_session?.value===args[1]);assert(agent);
  const turns=s.calls.filter(x=>x[0]==='agent'&&x[1]==='prompt'&&x[2]===agent.name&&x[3]!=='/exit').map(x=>{
   const prompt=x[3],ack=prompt.match(/ROLE_READY_[a-f0-9]{12}/)?.[0],assignment=prompt.match(/CURRENT ASSIGNMENT ID: ([a-f0-9]{24})\./)?.[1];
   return [prompt,ack|| (assignment?'Native fixture report\nHERDR_ASSIGNMENT_RESULT '+assignment+': '+JSON.stringify({outcome:'completed',requests:[]}):'Native CEO final fixture report')];
  });
  const data=native(args[1],turns);
  if(exportRead&&turns.at(-1)[0].includes('CURRENT ASSIGNMENT ID:')){
   const info={...data.messages.at(-1).info,id:'read_message',finish:'tool-calls'};
   data.messages.splice(-1,0,{info,parts:[{id:'read_part',sessionID:args[1],messageID:info.id,
    type:'tool',tool:'read',callID:'read_call',state:{status:'completed',input:{filePath:'local-draft.txt'},
    time:{start:120,end:121},output:'owner-approved uncommitted content'}}]});
  }
  if(exportWrongModel&&turns.length>1)data.messages.at(-1).info.modelID='wrong-model';
  return JSON.stringify(data);
 };
 try{
  await m.registerSession({session_id:sid});
  const accepted=await m.requestTask({...base,session_id:sid,task_scope:{...plan,opencode_read:{role:'cto',path:'local-draft.txt'}}});
  assert.deepEqual(accepted.harness_plan,{ceo:'codex',cto:'opencode',engineer:'codex',qa:'codex'});
  await r.runSession(sid);
  assert.equal(task(sid,accepted.task_id).state,'incomplete');
  await c.withState(st=>{st.sessions[sid].tasks[0].state='running';});
  const owner={HERDR_ENV:'1',HERDR_PANE_ID:state(sid).ceo.paneId,HERDR_WORKSPACE_ID:state(sid).ceo.workspaceId};
  const broker=(args)=>b.command(args,owner);
  await broker(['request','cto','Inspect only the authorized project']);
  const worker=state(sid).workers.cto;assert.equal(worker.harness,'opencode');assert(worker.opencodeSessionId);assert(worker.initialized);
  assert.equal(m.occupiedKeys(c.readState()).size,1);
  const checkout=task(sid,accepted.task_id).checkoutIdentity;
  assert.deepEqual(state(sid).ceo.checkoutIdentity,checkout);
  assert.deepEqual(worker.checkoutIdentity,checkout);
  assert.equal(fs.readFileSync(path.join(worker.cwd,'local-draft.txt'),'utf8'),'owner-approved uncommitted content');
  const inventory=JSON.parse(await broker(['list']));assert.equal(inventory.workers[0].harness,'opencode');assert.equal(inventory.agent_adapters.length,2);
  const starts=mock().calls.filter(x=>x[0]==='agent'&&x[1]==='start');
  assert.equal(starts.length,2);assert(starts[1].includes('opencode'));assert(starts[1].includes('herdr-managed'));
  if(process.platform==='win32')assert.deepEqual(starts[1].slice(-2),['--prompt','Reply only HERDR_BOOTSTRAP_READY. No tools.']);
  else assert(!starts[1].includes('--prompt'));
  const n=mock().calls.filter(x=>x[0]==='agent'&&x[1]==='prompt').length;
  change(s=>{s.agents.find(a=>a.name===worker.name).agent_session.value='ses_wrong_session';});
  await assert.rejects(broker(['delegate','cto','Inspect the authorized project only']),/native session identity/);
  assert.equal(mock().calls.filter(x=>x[0]==='agent'&&x[1]==='prompt').length,n);
  change(s=>{s.agents.find(a=>a.name===worker.name).agent_session.value=worker.opencodeSessionId;});
  await broker(['delegate','cto','Inspect the authorized project only']);
  const t=task(sid,accepted.task_id),id=t.assignmentIds.cto;
  assert.equal(t.assignmentWorkers.cto.opencodeSessionId,worker.opencodeSessionId);
  // An apparently valid terminal line cannot replace a native export.
  change(s=>{s[worker.name+'_output']='HERDR_ASSIGNMENT_RESULT '+id+': '+JSON.stringify({outcome:'completed',requests:[]});});
  exportMissing=true;await assert.rejects(broker(['read','cto']),/native assignment final is unverified/);
  assert(!task(sid,t.id).reportsRead?.cto);
  exportMissing=false;exportWrongModel=true;await assert.rejects(broker(['read','cto']),/native assignment final is unverified/);
  exportWrongModel=false;
  await assert.rejects(broker(['read','cto']),/no verified read of the owner-approved file/);
  assert.equal(task(sid,t.id).assignmentResults.cto.outcome,'unverified');
  assert(require('../src/assignments/assignment-attempts.cjs').needsRetry(task(sid,t.id),'cto'));
  assert.equal(task(sid,t.id).assignmentIds.cto,id);
  assert.equal(state(sid).workers.cto.opencodeSessionId,worker.opencodeSessionId);
  exportRead=true;
  const report=await broker(['read','cto']);assert.match(report,/Native fixture report/);assert.equal(task(sid,t.id).assignmentResults.cto.assignmentId,id);
  const evidence=task(sid,t.id).assignmentResults.cto.nativeReadEvidence;
  assert.equal(evidence.taskId,t.id);assert.equal(evidence.assignmentId,id);
  assert.equal(evidence.path,'local-draft.txt');assert.match(evidence.receiptHash,/^[a-f0-9]{64}$/);
  assert.deepEqual(M.completionGaps(task(sid,t.id)),[]);
  change(s=>{s.agents.find(a=>a.name===worker.name).agent_status='blocked';});
  await assert.rejects(broker(['release','cto','Completed bounded report, no further work expected']),/busy, blocked/);
  assert.equal(m.occupiedKeys(c.readState()).size,1);
  change(s=>{s.agents.find(a=>a.name===worker.name).agent_status='done';});
  const released=JSON.parse(await broker(['release','cto','Completed bounded report, no further work expected']));
  assert(released.released);assert.equal(m.occupiedKeys(c.readState()).size,0);
  assert.equal(await broker(['read','cto']),report);
  assert.equal(task(sid,t.id).resourceReleases[0].opencodeSessionId,worker.opencodeSessionId);
  await c.withState(st=>{st.sessions[sid].tasks[0].state='starting';st.sessions[sid].tasks[0].resumePending=true;});
  await r.runTask(sid,t.id);
  assert.equal(task(sid,t.id).state,'reported');
  // A separate owner profile may run an OpenCode CEO without a Codex agent.
  config.agents=[open('ceo'),codex('cto'),codex('engineer'),codex('qa')];write();
  const second='fixture_open_ceo_owner_5678';await m.registerSession({session_id:second});
  const accepted2=await m.requestTask({...base,session_id:second,task_scope:{implementation:false,testing:false}});
  await r.runSession(second);
  const final=task(second,accepted2.task_id);
  assert.equal(state(second).ceo.harness,'opencode');assert.equal(final.state,'reported');
  assert(final.ceoNativeEvidence);assert.equal(M.view(final).rows.find(x=>x.id==='ceo_native_final').status,'passed');
  assert.match(fs.readFileSync(final.reportPath,'utf8'),/CEO verified native final/);
  const bad=structuredClone(final);delete bad.ceoNativeEvidence;assert(M.completionGaps(bad).includes('verified OpenCode CEO final for the current turn'));
  assert(exportCalls.length>=4);assert.equal(mock().calls.filter(x=>x[0]==='agent'&&x[1]==='prompt'&&x[3]==='/exit'&&x[2]===worker.name).length,1);
 }finally{c.runCommand=oldRun;discovery.findNativeExecutable=oldLookup;}
});

test('OpenCode prompt digest preserves exact text across Windows line endings',()=>{
 const windows='First line\r\nSecond line\r\nThird line.';
 const unix=windows.replace(/\r\n/g,'\n');
 const proof=hash=>O.findTurn(native(liveId,[[unix,token]]),rec,liveId,hash);
 assert.equal(proof(O.promptDigest(windows)),token);
 assert.equal(proof(O.promptDigest(windows.replace('Second line','Changed line'))),null);
 assert.equal(proof(O.promptDigest(windows+' ')),null);
 assert.equal(O.findTurn(native(liveId,[[unix,token],[windows,token]]),rec,liveId,O.promptDigest(windows)),null);
 assert.notEqual(O.digest(windows),O.digest(unix));
});


test('OpenCode capture permits one terminal-added ASCII space, but no other change',()=>{
 const prompt='Exact assignment.\r\nRead the README only.';
 const text=prompt.replace(/\r\n/g,'\n');
 const hash=O.promptDigest(prompt);
 const verify=turns=>O.findTurn(native(liveId,turns),rec,liveId,hash);
 assert.equal(verify([[text+' ',token]]),token);
 for(const suffix of ['  ','\t','\n',' extra'])assert.equal(verify([[text+suffix,token]]),null);
 assert.equal(verify([[' '+text,token]]),null);
 assert.equal(verify([[text.replace('README','another file')+' ',token]]),null);
 assert.equal(verify([[text,token],[text+' ',token]]),null);
});

test('OpenCode read evidence requires a unique completed read in the current assignment',()=>{
 const approved='local-draft.txt',hash=O.digest(work);
 const withRead=()=>{
  const data=good(),final=data.messages.at(-1);
  const info={...final.info,id:'msg_tool',finish:'tool-calls'};
  const part={id:'part_tool',sessionID:liveId,messageID:info.id,type:'tool',tool:'read',callID:'call_read',state:{
   status:'completed',input:{filePath:path.join(cwd,approved)},time:{start:120,end:121},output:'native fixture content'
  }};
  data.messages.splice(-1,0,{info,parts:[part]});
  return {data,part};
 };
 const capture=data=>O.findReadEvidence(data,rec,liveId,hash,approved);
 const {data}=withRead();
 const evidence=capture(data);
 assert.match(evidence.receiptHash,/^[a-f0-9]{64}$/);
 assert.equal(evidence.path,approved);
 assert(!JSON.stringify(evidence).includes('native fixture content'));
 const relative=withRead();
 relative.part.state.input.filePath=approved;
 assert.deepEqual(capture(relative.data),evidence);
 for(const unsafe of ['../task/'+approved,'sub/../'+approved,'other-file.txt','C:'+approved]){
  relative.part.state.input.filePath=unsafe;
  assert.equal(capture(relative.data),null);
 }
 assert.equal(capture(good()),null);
 for(const mutate of [
  p=>{p.state.status='error';},
  p=>{p.state.input.filePath=path.join(project,approved);},
  p=>{p.state.time.end=119;},
  p=>{p.sessionID='ses_another_session';},
  (p,d)=>{d.messages[1].parts.push({...p,id:'early',messageID:d.messages[1].info.id});d.messages.splice(-2,1);},
  (p,d)=>{d.messages.at(-2).parts.push({...p,id:'duplicate',callID:'another_call'});}
 ]){
  const attempt=withRead();mutate(attempt.part,attempt.data);
  assert.equal(capture(attempt.data),null);
 }
 assert.equal(O.findReadEvidence(data,rec,liveId,hash,'../task/local-draft.txt'),null);
});
