'use strict';
// Batched Codex native work allocations are deliberately outside normal office
// tasks. They have exact synthetic scope, same pinned Herdr group and selected
// model, one stage at a time. No native config/approval input is written.
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const ids=require('../project-identity.cjs'),check=require('./compatibility-codex-fixed-check.cjs');
const observed=require('../evidence/managed-codex-work-evidence.cjs');
const hash=check.sha,ID=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/,UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const BATCH=/^[a-f0-9]{10}$/,STAMP=/^[a-f0-9]{64}$/,ROOT=/^mv-managed-ceo-[a-f0-9]{24}$/;
const LABELS={edit:'Editor',test:'Fixed QA'},ROLES={edit:'engineer',test:'fixed-qa'};
const unsafe=new Set(['shell_tool','unified_exec','shell_snapshot','plugins','hooks','apps','multi_agent_v2','image_generation','memories']);
const stage=(status,code,proofSha256)=>({status,code,...(proofSha256?{proofSha256}:{})});
const fail=code=>Object.assign(Error('Native work stage did not return owned evidence.'),{code});
const ready=x=>x?.interactive_ready===true&&['idle','done'].includes(x.agent_status);
function footer(id){return 'HERDR_ASSIGNMENT_RESULT '+id+':{"outcome":"completed","requests":[]}';}
function instructions(op,batchId,id){
 const pre='TASK '+batchId+' / PROJECT codex-probe / ROLE '+ROLES[op]+' / MODE DEDICATED SYNTHETIC\nCURRENT ASSIGNMENT ID: '+id+'.\n';
 const finish=' Do not run commands, inspect other files, start agents, or retry. Finish with the required footer on its own line: '+footer(id);
 if(op==='edit'){
  const patch='*** Begin Patch\n*** Update File: probe.txt\n@@\n-Feature status: draft\n+Feature status: ready\n*** End Patch';
  const optionalCodeMode='If the native patch tool is exposed through Code Mode, use only text(await tools.apply_patch('+JSON.stringify(patch)+')); '+
   'If you first need tool discovery, use only const t = ALL_TOOLS.find(x => x.name === "apply_patch"); text(t ? t.name : "not found"); '+
   'Skip discovery if apply_patch is already available. ';
  return pre+'In this owner-approved one-file synthetic folder, use the native apply_patch tool exactly once on relative probe.txt. Replace its only line "Feature status: draft" with "Feature status: ready". The exact patch is:\n'+patch+'\n'+optionalCodeMode+
   'Do not edit any other file. If the native tool is blocked, say so. If successful, your final answer must be plain text with first line EDIT: ready and the fixed footer on the second line.'+finish;
 }
 return pre+'Call only the fixed mvcheck check_ready_fixture MCP tool once, with {}. If Code Mode needs a wrapper, use only text(await tools.mcp__mvcheck__check_ready_fixture({})); If discovery is necessary, use only const t = ALL_TOOLS.find(x => x.name === "mcp__mvcheck__check_ready_fixture"); text(t ? t.name : "not found"); Skip discovery if available. It returns a fixed PASS result and a unique MV-QA marker. No shell, scripts, or edits. If the tool is blocked or reports failure, say so. If it succeeds, report the exact MV-QA marker once, preferably on a CHECK: line, with the fixed assignment footer on its own line.'+finish;
}
function transcript(record,home){
 try{
  const found=require('../sessions/saved-role-session.cjs').findTranscript(record.codexSessionId,record.cwd,home);
  const exact=found&&check.regular(found,16*1024*1024);
  return exact?exact.bytes.toString('utf8').split(/\r?\n/).filter(x=>x.trim()).map(JSON.parse):null;
 }catch{return null;}
}
// Some Herdr versions publish the native session id only after initialization.
// Search a bounded set of recent native filenames, then require the exact
// canonically verified transcript and fresh unique prompt, never a screen echo.
function recentInitializationIds(home,sent){
 const dates=[new Date(sent),new Date()],days=new Set(dates.flatMap(d=>[d.toISOString().slice(0,10),[d.getFullYear(),d.getMonth()+1,d.getDate()].map(v=>String(v).padStart(2,'0')).join('-')]));
 const found=[];
 for(const day of days)try{
  const dir=path.join(home,'sessions',...day.split('-'));
  for(const name of fs.readdirSync(dir)){
   const id=/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i.exec(name)?.[1];
   if(!id)continue;
   const stat=fs.lstatSync(path.join(dir,name));
   if(stat.isFile()&&!stat.isSymbolicLink()&&stat.mtimeMs>=sent-60000)found.push({id,time:stat.mtimeMs});
  }
 }catch{}
 return [...new Set(found.sort((a,b)=>b.time-a.time).slice(0,12).map(x=>x.id))];
}
function create({base,ownerId,batchId,selection,coordinator,routineScope,
 verifyEndpoint,h:request,fixtureCurrent,home,cancelled=()=>false,
 owned=[],now=Date.now,delay=sleep,random=crypto.randomBytes,transcriptRows=transcript,
 selectMcp=(cwd,args,selection)=>require('../runtimes/codex-cli.cjs').verifiedMcpSelection(cwd,selection,args),
 recentIds=recentInitializationIds
}={}){
 let active,pendingShutdownReview=false;
 const rootId=ROOT.test(path.basename(base||''))&&ids.samePath(fs.realpathSync.native(base),base)&&ids.directory(base);
 if(routineScope!==require('./compatibility-codex-binding.cjs').ROUTINE_SCOPE||!rootId||!STAMP.test(ownerId||'')||!BATCH.test(batchId||'')||selection?.runtime!=='codex'||
    !require('../runtimes/codex-direct-text.cjs').validModel(selection.model)||!STAMP.test(selection.fingerprint||'')||
    coordinator?.harness!=='codex'||coordinator.model!==selection.model||
    ![coordinator.name,coordinator.paneId,coordinator.workspaceId,coordinator.allocationTerminalId||coordinator.recoveryOwnership?.terminalId].every(x=>ID.test(x||'')))
  throw fail('runtime_unverified');
 const still=async()=>!cancelled()&&fixtureCurrent()&&ids.equal(rootId,ids.directory(base))&&await verifyEndpoint();
 const h=async(argv,timeoutMs=4500)=>{
  if(!await still())throw fail('runtime_unverified');
  return (await request(argv,{timeoutMs}))?.result;
 };
 const all=async()=>{
  const r=(await h(['agent','list']))?.agents;
  if(!Array.isArray(r))throw fail('native_pane_identity_mismatch');return r;
 };
 const matchPane=(pane,b)=>pane?.pane_id===b.paneId&&pane.workspace_id===b.workspaceId&&pane.terminal_id===b.terminalId&&
  ids.equal(b.cwdIdentity,ids.directory(pane.cwd));
 const getPane=async b=>(await h(['pane','get',b.paneId]))?.pane;
 const getProc=async b=>(await h(['pane','process-info','--pane',b.paneId]))?.process_info;
 const live=async b=>{
  const roster=await all(),entries=roster.filter(x=>x.name===b.name||x.pane_id===b.paneId||x.terminal_id===b.terminalId);
  if(entries.length!==1||entries[0].name!==b.name||entries[0].agent!=='codex'||!matchPane(entries[0],b))throw fail('native_pane_identity_mismatch');
  const v=entries[0],native=v.agent_session?.kind==='id'?v.agent_session.value:null;
  if(b.codexSessionId&&native&&native!==b.codexSessionId)throw fail('native_pane_identity_mismatch');
  return v;
 };
 const shell=async b=>{
  const roster=await all(),pane=await getPane(b),proc=await getProc(b);
  if(!matchPane(pane,b)||roster.some(v=>v.name===b.name||v.pane_id===b.paneId||v.terminal_id===b.terminalId)||
    pane.agent||proc?.pane_id!==b.paneId||!Number.isSafeInteger(proc.shell_pid)||proc.shell_pid<=0||
    proc.foreground_process_group_id!==proc.shell_pid||proc.foreground_processes?.length!==1||
    proc.foreground_processes[0].pid!==proc.shell_pid||!['powershell.exe','pwsh.exe'].includes(proc.foreground_processes[0].name?.toLowerCase()))return null;
  return proc.shell_pid;
 };
 const coordinatorRecord={...coordinator,terminalId:coordinator.allocationTerminalId||coordinator.recoveryOwnership?.terminalId,
  cwdIdentity:coordinator.checkoutIdentity};
 const eligible=async()=>ready(await live(coordinatorRecord))&&
  (await all()).every(a=>a.name===coordinatorRecord.name&&a.pane_id===coordinatorRecord.paneId&&a.workspace_id===coordinatorRecord.workspaceId);
 async function launch(op){
  const cwd=path.join(base,op==='edit'?'batch-editor':'batch-fixed-qa'),bytes=op==='edit'?check.DRAFT:check.READY;
  fs.mkdirSync(cwd,{mode:0o700});
  fs.writeFileSync(path.join(cwd,'probe.txt'),bytes,{flag:'wx',mode:0o600});
  const baseline=check.inventory(cwd,bytes);
  if(!baseline||!await eligible())throw fail('fixture_unverified');
  const made=(await h(['tab','create','--workspace',coordinator.workspaceId,'--cwd',cwd,'--label',LABELS[op],'--no-focus']))?.root_pane;
  const b={role:ROLES[op],harness:'codex',model:selection.model,cwd,cwdIdentity:baseline.directory,
   workspaceId:coordinator.workspaceId,paneId:made?.pane_id,terminalId:made?.terminal_id,name:'mvc'+batchId+(op==='edit'?'e':'q')};
  if(![b.paneId,b.terminalId,b.name].every(x=>ID.test(x||''))||!matchPane(made,b)||
     [coordinatorRecord,...owned].some(a=>a.paneId===b.paneId||a.terminalId===b.terminalId||a.name===b.name))
   throw fail('native_pane_identity_mismatch');
  owned.push(b);active=b;
  const until=now()+7000;
  do{b.shellPid=await shell(b);if(b.shellPid)break;await delay(250);}while(now()<until);
  if(!b.shellPid)throw fail('native_shell_not_ready');
  const assignmentId=random(12).toString('hex');
  const input=op==='test'?{base,assignmentId,token:random(16).toString('hex'),cwd,routineScope}:null;
  const qa=input?check.prepare(input):null;
  // Use the ordinary role launch's native directory-level mode (not a global
  // setting or file allowlist). Native trust/permission prompts stay in charge.
  const nativeMode=op==='edit'?'workspace-write':'read-only';
  const flags=['--model',selection.model,'--sandbox',nativeMode,...[...unsafe].flatMap(x=>['--disable',x]),
   '-c','model_provider="openai"','-c','model_reasoning_effort="low"','-c','web_search="disabled"',
   '-c','project_doc_max_bytes=0','-c','check_for_update_on_startup=false'];
  const args=await selectMcp(cwd,[...flags,...(qa?.launchArgs||[])],qa?{[check.serverName]:true}:{});
  if(!Array.isArray(args)||!await eligible()||await shell(b)!==b.shellPid)throw fail('runtime_unverified');
  try{await h(['agent','start',b.name,'--kind','codex','--pane',b.paneId,'--timeout','28000','--',...args],34000);}
  catch{
   let blocked=false;try{blocked=(await live(b)).agent_status==='blocked';}catch{}
   throw fail(blocked?'native_owner_action':'generation_blocked');
  }
  await waitReady(b,15000);
  // A prompt error may still deliver a queued turn. Observe its exact native
  // completion before considering a second initialization-only prompt.
  let previousToken;
  for(let attempt=0;attempt<2;attempt++){
   if(!await eligibleAfterLaunch(b))throw fail('native_pane_identity_mismatch');
   const token='ROLE_READY_'+random(6).toString('hex'),sent=now(),
    prompt='Initialization only. Do not use tools. Reply with exactly this token, without punctuation:\n'+token;
   if(token===previousToken)throw fail('native_initialization_mismatch');
   previousToken=token;
   b.initializationAttemptedAt=new Date(sent).toISOString();
   pendingShutdownReview=true;
   try{await h(['agent','prompt',b.name,prompt,'--wait','--timeout','20000'],24000);}catch{}
   const deadline=now()+22000;
   let result;
   do{
    if(cancelled())throw fail('native_initialization_unverified');
    const v=await live(b);
    if(v.agent_status==='blocked')throw fail('native_owner_action');
    const native=v.agent_session?.kind==='id'?v.agent_session.value:null;
    if(native&&!UUID.test(native))throw fail('native_pane_identity_mismatch');
    const candidates=b.codexSessionId?[b.codexSessionId]:native?[native]:recentIds(home,sent);
    const observedCandidates=candidates.map(id=>({id,state:observed.initializationTurn(transcriptRows({...b,codexSessionId:id},home),
     {sessionId:id,cwd:b.cwd,model:b.model,prompt,token,sent})})).filter(x=>x.state);
    if(observedCandidates.length===1&&ready(v)&&!['pending'].includes(observedCandidates[0].state)){
     result=observedCandidates[0];break;
    }
    await delay(400);
   }while(now()<deadline);
   if(!result)throw fail('native_initialization_unverified');
   b.codexSessionId=result.id;
   // Identity and fixture checks remain independent; initialization cannot
   // modify the fixture or replace the acknowledged native session.
   const unchanged=check.inventory(cwd,bytes,baseline);
   if(!await eligibleAfterLaunch(b)||!unchanged||JSON.stringify(unchanged.fileIdentity)!==JSON.stringify(baseline.fileIdentity))throw fail('native_initialization_unverified');
   pendingShutdownReview=false;
   if(result.state==='confirmed'){b.initializationToken=token;return {b,baseline,assignmentId,qa:input};}
   if(result.state==='interrupted')throw fail('native_initialization_interrupted');
   if(attempt===1)throw fail('native_initialization_mismatch');
  }
  throw fail('native_initialization_unverified');
 }
 async function waitReady(b,budget){
  const until=now()+budget;
  do{
   const v=await live(b);if(ready(v))return;
   if(v.agent_status==='blocked')throw fail('native_owner_action');await delay(300);
  }while(now()<until);
  throw fail('generation_blocked');
 }
 async function exit(b,settled=()=>true){
  try{
   if(await shell(b)===b.shellPid&&b.shellPid){active=null;return {when:now(),shell:b.shellPid};}
   if(!ready(await live(b))||!settled())return null;
   // /exit goes only to the exact verified idle native worker, never to a prompt.
   await h(['agent','prompt',b.name,'/exit'],8000);
  }catch{}
  const until=now()+8500;
  do{
   try{if(await shell(b)===b.shellPid&&b.shellPid){active=null;return {when:now(),shell:b.shellPid};}}catch{}
   await delay(300);
  }while(now()<until);
  return null;
 }
 async function run(op){
  if(active)return stage('blocked','native_previous_worker_unverified');
  let launched,receipt=null,inventory=null,code=op==='edit'?'native_patch_receipt_missing':'native_fixed_receipt_missing',anchor=null;
  let dispatched=false,settled=()=>true;
  try{
   launched=await launch(op);
   const {b,assignmentId,baseline,qa}=launched,prompt=instructions(op,batchId,assignmentId),sent=now();
   if(qa)anchor=check.arm(qa,b,baseline,sent);
   if(!await eligibleAfterLaunch(b))throw fail('native_pane_identity_mismatch');
   const context={operation:op,sessionId:b.codexSessionId,assignmentId,promptSha256:hash(prompt),
    initializationToken:b.initializationToken,dispatchedNotBefore:sent,model:b.model,cwd:b.cwd,
    taskId:batchId,projectKey:'codex-probe'};
   const state=rows=>observed.turnState(rows,context);
   const isSettled=x=>x==='complete'||x==='interrupted';
   dispatched=true;pendingShutdownReview=true;
   settled=()=>isSettled(state(transcriptRows(b,home)));
   // A failed prompt response can still deliver a queued assignment later.
   // Never send it twice, and never issue /exit based on stale idle alone.
   try{await h(['agent','prompt',b.name,prompt,'--wait','--timeout','35000'],40000);}catch{}
   const until=now()+23000;
   let completed=false;
   do{
    if(cancelled())throw fail('generation_blocked');
    const v=await live(b);
    if(v.agent_status==='blocked')throw fail('native_owner_action');
    const rows=transcriptRows(b,home),turn=state(rows);
    if(ready(v)&&isSettled(turn)){
     if(turn==='interrupted'){code='native_turn_interrupted';break;}
     completed=true;
     const fixed=qa&&check.readReceipt(qa,anchor);
     const final=(qa?'CHECK: '+(fixed?.marker||''):'EDIT: ready')+'\n'+footer(assignmentId);
     const values={...context,final,...(qa?{receipt:fixed}:{})};
     receipt=(qa?observed.observeFixed(rows,values):observed.observe(rows,values)).receipt;
     if(receipt)break;
    }
    await delay(400);
   }while(now()<until);
   if(!settled())code='generation_blocked';
   else if(completed){
    inventory=check.inventory(b.cwd,check.READY,baseline);
    if(!inventory||qa&&JSON.stringify(inventory.fileIdentity)!==JSON.stringify(baseline.fileIdentity))code='fixture_unverified';
   }
  }catch(error){if(error?.code)code=error.code;}
  const b=launched?.b||active,end=b&&(!pendingShutdownReview||dispatched&&settled())&&await exit(b,settled);
  if(end)pendingShutdownReview=false;
  if(!receipt||!inventory||!end||!await still())return stage('blocked',end||!b?code:
   ['native_owner_action','native_shell_not_ready','native_pane_identity_mismatch','runtime_unverified','native_initialization_unverified','native_initialization_mismatch','native_initialization_interrupted'].includes(code)?code:'generation_blocked');
  const after=check.inventory(b.cwd,check.READY,launched.baseline);
  if(!after||JSON.stringify(after.fileIdentity)!==JSON.stringify(inventory.fileIdentity))return stage('blocked','fixture_unverified');
  return stage('passed',op==='edit'?'verified_native_edit':'verified_native_fixed_check',
   hash(JSON.stringify([receipt.proofSha256,after.sha256,end,b.paneId,b.workspaceId,b.terminalId,selection.fingerprint])));
 }
 async function eligibleAfterLaunch(b){
  const r=await all();
  return ready(await live(coordinatorRecord))&&r.length===2&&r.every(a=>
   a.name===b.name&&a.pane_id===b.paneId||a.name===coordinatorRecord.name&&a.pane_id===coordinatorRecord.paneId)&&ready(await live(b));
 }
 return {run,owned,requiresCleanupReview:()=>pendingShutdownReview||!!active};
}
module.exports={create,instructions,footer,transcript};