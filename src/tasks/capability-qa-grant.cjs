'use strict';
// Internal owner-reviewed one-shot fixed check. No owner chat/API can supply
// this grant. Share the existing fixture lock with Edit/reset to prevent overlap.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const identity=require('../project-directory.cjs'),workspace=require('../setup/capability-test-workspace.cjs');
const fixed=require('../evidence/fixed-qa-contract.cjs'),editLock=require('./capability-reservation-lock.cjs');
const fingerprint=require('../runtimes/runtime-binding.cjs');
const heldReviews=new WeakMap(),TTL=240000;
const TASK=/^[a-f0-9]{10}$/,HASH=/^[a-f0-9]{64}$/;
const exact=(a,b)=>JSON.stringify(a)===JSON.stringify(b),same=identity.samePath;
const fail=()=>{throw Object.assign(Error('The exact fixed QA review expired or changed. Review the dedicated workspace again.'),{status:409});};
function fixture(data,ownerId,revision){
 const s=workspace.status({data,ownerId});
 if(!s?.approved||s.mode!=='fixture'||!['ready','edited'].includes(s.state)||!HASH.test(revision||'')||
    s.revision!==revision||s.fixtures?.map(x=>x.path).sort().join(',')!=='check-fixture.cjs,probe.txt'||
    !same(s.workspacePath,path.join(data,'capability-test-workspace','workspace')))fail();
 return identity.directory(s.workspacePath);
}
function overlay({model,ceoModel,projectKey,workspacePath}){
 return {ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,agentStartupTimeoutMs:60000,autoStartHerdrServer:false,
  projects:[{key:projectKey,path:workspacePath}],
  agents:[{role:'ceo',harness:'codex',model:ceoModel,effort:'low',instructions:'ceo.md',permissionProfile:'ceo',
    appsEnabled:false,ceoBrokerMcp:true,ceoBrokerRoutineApprovals:false,mcpSelectionOnly:true,mcpServers:{}},
   {role:'qa',harness:'opencode',model,effort:'low',instructions:'qa.md',opencodeReviewed:true,appsEnabled:false,mcpServers:{}}]};
}
function candidate({cfg,model,runtimeFingerprint}={}){
 const ceos=cfg?.agents?.filter(a=>a.role==='ceo'),ceo=ceos?.[0];
 if(ceos?.length!==1||ceo.harness!=='codex'||!require('../runtimes/codex-direct-text.cjs').validModel(ceo.model)||
    !require('../runtimes/opencode-model.cjs').validManagedModel(model)||!fingerprint.validFingerprint(runtimeFingerprint))return null;
 return {runtime:'opencode',model,fingerprint:runtimeFingerprint,ceoModel:ceo.model,
  settings:crypto.createHash('sha256').update(JSON.stringify(overlay({model,ceoModel:ceo.model}))).digest('hex')};
}
function reserve({data,ownerId,taskId,selected,workspaceRevision,now=Date.now()}={}){
 if(!HASH.test(ownerId||'')||!TASK.test(taskId||'')||!exact(selected,candidate({cfg:{agents:[{role:'ceo',harness:'codex',model:selected?.ceoModel}]},
 model:selected?.model,runtimeFingerprint:selected?.fingerprint})))fail();
 const ws=fixture(data,ownerId,workspaceRevision);
 const grant={contract:fixed.CONTRACT,taskId,ownerId,model:selected.model,revision:workspaceRevision,workspace:ws};
 const saved={schema:1,runId:taskId,ownerId,issued:now,nonce:crypto.randomBytes(24).toString('hex'),grant,selected,expires:now+TTL};
 const root=path.join(data,'capability-edit-lock'),lock=path.join(root,'capability-edit-run.lock');
 if(!fs.existsSync(root)){
  try{
   if(process.platform==='win32')require('../private-windows-storage.cjs').createPrivateWindowsDirectory(root);
   else fs.mkdirSync(root,{mode:0o700});
  }catch(e){if(!fs.existsSync(root))throw e;}
 }
 const st=fs.lstatSync(root);
 if(!st.isDirectory()||st.isSymbolicLink()||!same(fs.realpathSync.native(root),root))fail();
 if(process.platform==='win32')require('../private-windows-storage.cjs').assertPrivateWindowsAcl(root);
 else if(st.mode&0o077)fail();
 fs.writeFileSync(lock,JSON.stringify(saved),{flag:'wx',mode:0o600});
 return saved;
}
const held=(data,saved,now)=>saved?.grant?.contract===fixed.CONTRACT&&editLock.held(data,saved,now);
const release=(data,saved)=>saved?.grant?.contract===fixed.CONTRACT&&editLock.release(data,saved);
const projectKey=id=>'qa-fixture-'+id;
function ready({data,saved,appData,configPath,sessionId,pinnedEndpoint,now=Date.now()}={}){
 if(!held(data,saved,now)||!same(path.dirname(configPath),path.dirname(appData))||
    !same(path.dirname(path.dirname(appData)),data)||path.basename(path.dirname(appData))!=='capability-qa-'+saved.runId||
    path.basename(appData)!=='state'||path.basename(configPath)!=='organization.json'||
    !require('../session-identity.cjs').reservedClientId(sessionId)||
    typeof pinnedEndpoint!=='string'||!path.isAbsolute(pinnedEndpoint)||
    !pinnedEndpoint.toLowerCase().replaceAll('/','\\').endsWith('\\sessions\\mv-qa-'+saved.runId+'\\herdr.sock'))fail();
 const {grant}=saved;
 if(!identity.equal(fixture(data,grant.ownerId,grant.revision),grant.workspace))fail();
 const payload={session_id:sessionId,project_key:projectKey(saved.runId),
  goal:'Coordinate the one owner-approved synthetic fixed QA check and report its actual result. No shell, file edits, tests, or other specialists.',
  allow_file_edits:false,task_scope:{implementation:false,testing:false,required_roles:[]}};
 const entry=Object.freeze({});
 heldReviews.set(entry,{data,saved,appData,configPath,sessionId,payload,pinnedEndpoint});
 return {entry,payload};
}
function prepare(entry,context){
 const d=heldReviews.get(entry);
 if(!d||!context.clientBinding||context.clientBinding.id!==d.sessionId||context.previousTask||context.oneTimeFolder||
    context.teamReview!==undefined||context.capabilityEditReview!==undefined||
    context.opencodeCeoApprovalProfile!==undefined||context.opencodeCeoProbeMarker!==undefined||
    !same(context.appData,d.appData)||!same(context.configPath,d.configPath)||!exact(context.arg,d.payload))fail();
 return d.saved.runId;
}
function consume(entry,{session,state,cfg,project,now=Date.now()}={}){
 const d=heldReviews.get(entry);heldReviews.delete(entry);
 if(!d||!held(d.data,d.saved,now))fail();
 const {grant,selected,runId}=d.saved,key=projectKey(runId);
 if(!identity.equal(project?.identity,grant.workspace)||project.key!==key||session?.id!==d.sessionId||session.ownerId!==grant.ownerId||
    session.projectKey!==key||session.status!=='dormant'||session.ceo||session.tasks?.length||Object.keys(session.workers||{}).length||
    Object.keys(state.sessions).length!==1||process.env.HERDR_SOCKET_PATH!==d.pinnedEndpoint||
    !exact(cfg,overlay({model:grant.model,ceoModel:selected.ceoModel,projectKey:key,workspacePath:grant.workspace.path}))||
    !identity.equal(fixture(d.data,grant.ownerId,grant.revision),grant.workspace))fail();
 return grant;
}
function activeReservation(data,ownerId,now=Date.now()){
 // Edit's plan validator deliberately rejects a QA reservation; only accept the exact shared lock bytes here.
 try{
  const file=path.join(data,'capability-edit-lock','capability-edit-run.lock'),st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>2048||!same(fs.realpathSync.native(file),file))return null;
  const saved=JSON.parse(fs.readFileSync(file,'utf8'));
  return saved.ownerId===ownerId&&held(data,saved,now)?saved:null;
 }catch{return null;}
}
function allowsOverlay(cfg,file,env=process.env){
 try{
  if(!path.isAbsolute(file)||!path.isAbsolute(env.HSO_CONFIG||'')||!path.isAbsolute(env.HSO_DATA_DIR||'')||
     !same(file,env.HSO_CONFIG)||!same(fs.realpathSync.native(file),file)||!fs.lstatSync(file).isFile())return false;
  const appData=env.HSO_DATA_DIR,root=path.dirname(appData),data=path.dirname(root);
  const runId=/^capability-qa-([a-f0-9]{10})$/.exec(path.basename(root))?.[1];
  if(!runId||path.basename(appData)!=='state'||!same(file,path.join(root,'organization.json'))||
     !same(fs.realpathSync.native(root),root)||!same(fs.realpathSync.native(appData),appData)||
     !path.isAbsolute(env.HERDR_SOCKET_PATH||'')||env.HERDR_SESSION!=='mv-qa-'+runId||
     !env.HERDR_SOCKET_PATH.toLowerCase().replaceAll('/','\\').endsWith('\\sessions\\mv-qa-'+runId+'\\herdr.sock'))return false;
  const saved=activeReservation(data,require('../local-owner-id.cjs').localOwnerId());
  return saved?.runId===runId&&exact(cfg,overlay({model:saved.grant.model,ceoModel:saved.selected.ceoModel,
   projectKey:projectKey(runId),workspacePath:saved.grant.workspace.path}));
 }catch{return false;}
}
module.exports={candidate,overlay,reserve,held,release,activeReservation,allowsOverlay,projectKey,ready,prepare,consume};
