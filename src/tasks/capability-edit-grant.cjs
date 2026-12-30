'use strict';
// Internal owner-dashboard grant for one synthetic OpenCode Edit. Never
// accepts arbitrary projects, file lists, goals, CLI flags, or agent settings.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const identities=require('../project-identity.cjs');
const workspace=require('../setup/capability-test-workspace.cjs');
const planner=require('../../dashboard/connections/test-workspace-managed-edit.cjs');
const bindings=require('../runtimes/runtime-binding.cjs');
const drafts=new WeakMap(),KEY='capability-edit-run.lock',FILE='probe.txt',TTL=295000;
const hex=(x,n)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
const fail=()=>{throw Object.assign(Error('The exact synthetic Edit approval expired or changed. Review again.'),{status:409});};
const lockRoot=data=>path.join(data,'capability-edit-lock');
const lockFile=data=>path.join(lockRoot(data),KEY);
function ensurePrivate(data,create=false){
 const dir=lockRoot(data);
 if(create&&!fs.existsSync(dir)){
  if(process.platform==='win32')require('../private-windows-storage.cjs').createPrivateWindowsDirectory(dir);
  else fs.mkdirSync(dir,{mode:0o700});
 }
 const stat=fs.lstatSync(dir);
 if(!stat.isDirectory()||stat.isSymbolicLink()||!same(fs.realpathSync.native(dir),dir))fail();
 if(process.platform==='win32')require('../private-windows-storage.cjs').assertPrivateWindowsAcl(dir);
 else if(stat.mode&0o077)fail();
}
const pathFor=data=>path.join(data,'capability-test-workspace','workspace');
const same=identities.samePath;
function readLock(data){
 try{
  const f=lockFile(data),st=fs.lstatSync(f);
  ensurePrivate(data);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>2048||!same(fs.realpathSync.native(f),f))return {invalid:true};
  return JSON.parse(fs.readFileSync(f,'utf8'));
 }catch(e){return e.code==='ENOENT'?null:{invalid:true};}
}
function reserve({data,ownerId,runId,candidate,workspaceRevision,now=Date.now()}){
 if(!hex(runId,10)||!bindings.validFingerprint(candidate?.fingerprint)||candidate.runtime!=='opencode')fail();
 const ws=workspace.status({data,ownerId});
 if(!hex(workspaceRevision,64)||ws.revision!==workspaceRevision)fail();
 const plan=planner.prepare(ownerId,ws,candidate,now);
 if(!plan||!same(plan.workspace.path,pathFor(data)))fail();
 const saved={schema:1,runId,ownerId,nonce:crypto.randomBytes(24).toString('hex'),plan,expires:now+TTL};
 ensurePrivate(data,true);
 fs.writeFileSync(lockFile(data),JSON.stringify(saved),{flag:'wx',mode:0o600});
 return saved;
}
function held(data,saved,now=Date.now()){
 const current=readLock(data);
 return !!current&&!current.invalid&&hex(saved?.nonce,48)&&JSON.stringify(current)===JSON.stringify(saved)&&now<saved.expires;
}
function activeReservation(data,ownerId,now=Date.now()){
 const saved=readLock(data);
 if(!saved||saved.invalid||saved.schema!==1||!hex(saved.runId,10)||!hex(saved.nonce,48)||saved.ownerId!==ownerId||
    saved.plan?.ownerId!==ownerId||!same(saved.plan?.workspace?.path,pathFor(data))||
    !Number.isSafeInteger(saved.expires)||now>=saved.expires)return null;
 return saved;
}
function release(data,saved){
 if(!held(data,saved,0))return false;
 fs.unlinkSync(lockFile(data));return true;
}
function blocked(data,dir){
 return same(dir,pathFor(data))&&!!readLock(data);
}
function overlay({model,ceoModel,projectKey,workspacePath}){
 return {ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,agentStartupTimeoutMs:60000,autoStartHerdrServer:false,
  projects:[{key:projectKey,path:workspacePath}],
  agents:[{role:'ceo',harness:'codex',model:ceoModel,effort:'low',instructions:'ceo.md',permissionProfile:'ceo',
    appsEnabled:false,ceoBrokerMcp:true,ceoBrokerRoutineApprovals:false,mcpSelectionOnly:true,mcpServers:{}},
   {role:'engineer',harness:'opencode',model,effort:'low',instructions:'engineer.md',
    opencodeReviewed:true,appsEnabled:false,mcpServers:{}}]};
}
function candidate({cfg,model,fingerprint}){
 const ceo=cfg?.agents?.find(a=>a.role==='ceo');
 if(!ceo||ceo.harness!=='codex'||!require('../runtimes/codex-direct-text.cjs').validModel(ceo.model)||
    !require('../runtimes/opencode-model.cjs').validManagedModel(model)||!bindings.validFingerprint(fingerprint))return null;
 return {runtime:'opencode',model,fingerprint,ceoModel:ceo.model,
  settings:crypto.createHash('sha256').update(JSON.stringify(overlay({model,ceoModel:ceo.model}))).digest('hex')};
}
function ready({data,saved,appData,configPath,sessionId,pinnedEndpoint,now=Date.now()}){
 if(!held(data,saved,now)||!same(path.dirname(configPath),path.dirname(appData))||
    !same(path.dirname(path.dirname(appData)),data)||path.basename(path.dirname(appData))!=='capability-edit-'+saved.runId||
    path.basename(appData)!=='state'||path.basename(configPath)!=='organization.json'||
    !require('../session-identity.cjs').reservedClientId(sessionId)||
    typeof pinnedEndpoint!=='string'||!path.isAbsolute(pinnedEndpoint)||
    !pinnedEndpoint.toLowerCase().replaceAll('/','\\').endsWith('\\sessions\\mv-edit-'+saved.runId+'\\herdr.sock'))
   fail();
 const {plan}=saved,ws=workspace.status({data,ownerId:saved.ownerId});
 if(!ws.approved||ws.state!=='ready'||!identities.equal(identities.directory(ws.workspacePath),plan.workspace))fail();
 const checkpoint=require('./folder-checkpoint.cjs').inspect(ws.workspacePath,{existing:true});
 if(checkpoint.manifest[FILE]!==plan.before||Object.keys(checkpoint.manifest).sort().join(',')!=='check-fixture.cjs,probe.txt')fail();
 const taskId=saved.runId,projectKey='folder-'+taskId,edit={role:'engineer',version:'2.5.0',model:plan.selected.model,paths:[FILE]};
 const workspaceApproval={path:ws.workspacePath,plain_folder:true,folder_fingerprint:checkpoint.fingerprint,existing_files:[FILE]};
 const payload={session_id:sessionId,project_key:projectKey,goal:plan.goal,allow_file_edits:true,
  task_scope:{implementation:true,testing:false,required_roles:['engineer'],opencode_edit:edit},task_workspace:workspaceApproval};
 const folder={id:sessionId,key:projectKey,taskId,folderProjectId:taskId,identity:plan.workspace,label:'Synthetic managed Edit',
  existing:true,editScope:edit,expires:saved.expires,filenames:[FILE],fingerprint:checkpoint.fingerprint};
 const entry=Object.freeze({});
 drafts.set(entry,{data,saved,appData,configPath,sessionId,payload,folder,pinnedEndpoint});
 return {entry,payload};
}
const exact=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function prepare(entry,context){
 const d=drafts.get(entry);
 if(!d||!context.clientBinding||context.clientBinding.id!==d.sessionId||context.previousTask||context.oneTimeFolder||context.teamReview||
    context.opencodeCeoApprovalProfile!==undefined||context.opencodeCeoProbeMarker!==undefined||
    !same(context.appData,d.appData)||!same(context.configPath,d.configPath)||!exact(context.arg,d.payload))fail();
 return d.folder;
}
function consume(entry,{session,state,cfg,probe,now=Date.now()}){
 const d=drafts.get(entry);drafts.delete(entry);
 if(!d||!held(d.data,d.saved,now)||!probe||!identities.equal(probe.identity,d.folder.identity)||
    session.id!==d.sessionId||session.ownerId!==d.saved.ownerId||session.projectKey!==d.folder.key||
    session.status!=='dormant'||session.ceo||session.tasks?.length||Object.keys(session.workers||{}).length||
    Object.keys(state.sessions).length!==1||process.env.HERDR_SOCKET_PATH!==d.pinnedEndpoint||
    !exact(cfg,overlay({model:d.saved.plan.selected.model,ceoModel:d.saved.plan.selected.ceoModel,
      projectKey:d.folder.key,workspacePath:d.folder.identity.path})))fail();
 const ws=workspace.status({data:d.data,ownerId:d.saved.ownerId});
 if(!ws.approved||ws.state!=='ready'||!identities.equal(identities.directory(ws.workspacePath),d.folder.identity))fail();
 return {workspace:d.folder.identity.path};
}
module.exports={candidate,reserve,held,activeReservation,release,blocked,overlay,ready,prepare,consume};
