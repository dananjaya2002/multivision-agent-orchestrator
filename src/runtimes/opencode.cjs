'use strict';
// OpenCode V1, opt-in only. Native TUI + Herdr session identity. The core
// retains authorization, milestones, allocation and verified shell exit.
const fs=require('node:fs'),path=require('node:path');
const crypto=require('node:crypto'),projects=require('../project-directory.cjs');
const c=()=>require('../common.cjs');
const ID=/^ses_[A-Za-z0-9_-]{6,128}$/,HASH=/^[a-f0-9]{64}$/,AGENT='herdr-managed';
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const promptDigest=value=>digest(value.replace(/\r\n/g,'\n'));
const {executableNames,findOpenCode,parseOpenCodeVersion}=require('./opencode-executable.cjs');
const v2=require('./opencode-v2-managed.cjs'),v2Evidence=require('./opencode-v2-session.cjs');
// Inspected against the pinned Windows v2.5.0 executable and its native
// GET /openapi.json contract. Shell permission resources represent parsed
// command parts; external_directory is checked separately, not an exact cwd,
// full invocation, timeout/background or one-shot binding. Pending permission
// requests carry session/message/tool IDs, but no atomic exact-input reply
// condition; the standalone runtime's pending broker is in memory. Replying
// 'once' would complete a native ask, including required owner prompts. Do
// not translate an app allow-list into shell permissions or answer prompts.
const NAMED_PROJECT_CHECKS=Object.freeze({supported:false,automatic:false,
 reason:'Native OpenCode 2.5 shell permissions do not bind the complete command and project directory to one execution; the approved named check list cannot be enforced without changing native approval behavior.',
 fixedSyntheticCheck:'available_separately_in_reviewed_diagnostic'});
function validateRole(a){
 const profiles=require('../config/capability-policy.cjs');
 if(profiles.capabilitiesFor(a).includes('test'))throw new Error('OpenCode QA is unsupported for project checks; configure QA with Codex. '+NAMED_PROJECT_CHECKS.reason+'');
 if(!profiles.supportsLegacyLane(a)&&!profiles.supportsOpenCodeDirectoryEdit(a))throw new Error('The declared OpenCode capability has no reviewed task dispatch lane');
 validateReviewedRole(a);
}
function validateFixedQaOverlay(a,cfg,file){
 if(a.role!=='qa'||!require('../config/capability-policy.cjs').capabilitiesFor(a).includes('test')||!require('../tasks/capability-qa-grant.cjs').allowsOverlay(cfg,file))return false;
 validateReviewedRole(a);return true;
}
function validateReviewedRole(a){
 if(a.opencodeReviewed!==true||a.appsEnabled!==false||Object.values(a.mcpServers||{}).some(Boolean))throw new Error('OpenCode requires explicit owner-reviewed permissions, appsEnabled false and no enabled managed MCP connectors');
 if(typeof a.model!=='string'||a.model.length>200||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)*$/.test(a.model))throw new Error('OpenCode requires an explicit provider/model catalog ID');
}
const sandboxForRole=()=>null; // Native permissions, NOT a Codex workspace sandbox.
function modelArgs(role){const a=c().roleForName(role);validateRole(a);return ['--','--agent',AGENT,'--model',a.model];}
function contextKey(role,cwd,projectKey){return digest(JSON.stringify(['opencode-v1',role,projects.directory(cwd),projectKey,c().roleForName(role),c().roleText(role)]));}
function candidateContext(){return null;} // Never reuse another provider's context.
function resume(){throw new Error('OpenCode native context resume is not enabled; use the saved task report for a fresh authorized assignment');}
function archiveContext(){return false;}
function discoverContext(){return {};}
function executable(){const binary=findOpenCode();if(!binary)throw new Error('Reviewed native OpenCode executable not found on PATH or in the npm install');return binary.path;}
function exportEnv(){const env={...process.env};for(const key of Object.keys(env))if(key.startsWith('HERDR_')||key==='HSO_CLIENT_CREDENTIAL_FILE')delete env[key];return env;}
function validVersion(version){const m=/^1\.(\d+)\.(\d+)$/.exec(parseOpenCodeVersion(version)||'');return !!m&&(Number(m[1])>18||Number(m[1])===18&&Number(m[2])>=29);}
async function start(record,timeoutMs,options){
 if(record.opencodeV2)return v2.start(record,timeoutMs,{...options,getStatus});
 if(record.resumeSessionId)throw new Error('OpenCode resume is not enabled');
 if(!Number.isInteger(timeoutMs)||timeoutMs<=3000||timeoutMs>300000)throw new Error('Invalid agent startup timeout');
 const args=modelArgs(record.role);
 if(record.model!==c().roleForName(record.role).model)throw new Error('OpenCode model changed before startup');
 const version=await c().runCommand(executable(),['--version'],{timeoutMs:5000,cwd:record.cwd,env:exportEnv()});
 if(!validVersion(version))throw new Error('Managed OpenCode requires v1.18.29 or a newer v1 release. OpenCode 2.5.0 is opt-in only for the Windows single-file read pilot.');
 const windows=process.platform==='win32';
 // A cold Windows TUI can be interactive before it has a native session.
 // Bootstrap with a fixed no-tool prompt, not a task or a readiness receipt.
 const launch=windows?[...args,'--prompt','Reply only HERDR_BOOTSTRAP_READY. No tools.']:args;
 const started=await c().herdr(['agent','start',record.name,'--kind','opencode','--pane',record.paneId,'--timeout',String(timeoutMs),...launch],{timeoutMs:timeoutMs+20000});
 if(!windows)return started;
 const deadline=Date.now()+Math.min(timeoutMs,30000);
 do{
  const live=await getStatus(record);
  if(settled(live)&&liveId(live))return started;
  if(live.agent_status==='blocked')throw new Error('OpenCode bootstrap blocked; inspect the owned pane');
  const remaining=deadline-Date.now();
  if(remaining<=0)break;
  await c().sleep(Math.min(500,remaining));
 }while(Date.now()<=deadline);
 throw new Error('OpenCode bootstrap did not reach a ready native session; inspect the owned pane');
}
function liveId(live){const a=live?.agent_session;return a?.kind==='id'&&ID.test(a.value||'')&&(!a.agent||a.agent==='opencode')?a.value:null;}
function assertSession(record,live){
 if(record.opencodeV2){
  if(!ID.test(record.opencodeSessionId||'')||v2.identity(live)!==record.opencodeSessionId)
   throw new Error('OpenCode 2.5 native session identity changed or is unavailable');
  return;
 }
 if((record.initialized||record.opencodeSessionId)&&(!ID.test(record.opencodeSessionId||'')||liveId(live)!==record.opencodeSessionId))throw new Error('OpenCode native session identity changed or unavailable; inspect the owned pane');
}
async function getStatus(record,timeoutMs=5000,{awaitV2Identity=false}={}){
 const live=(await c().herdr(['agent','get',record.name],{timeoutMs})).result?.agent;
 if(!live||live.name!==record.name||live.pane_id!==record.paneId||live.workspace_id!==record.workspaceId)throw new Error('OpenCode owned agent identity changed');
 if(awaitV2Identity&&record.opencodeV2&&!live.agent_session&&live.agent==='opencode')return live;
 require('./agent-adapters.cjs').assertLive(record,live);return live;
}
const settled=live=>live?.interactive_ready===true&&['idle','done'].includes(live.agent_status);
function interactiveBlocker(screen){
 return c().interactiveBlocker(screen)||(/(?:permission required|allow once|allow always|reject permission|select provider|connect provider|select a model|permission denied|question required|trust this project)/i.test(String(screen||''))?'opencode_owner_action':null);
}
function getReport(record,source='recent-unwrapped',lines=160,options={}){return c().readHerdrAgent(record.name,source,lines,options);}
async function ready(record){
 const live=await getStatus(record);
 if(!settled(live)||interactiveBlocker(await getReport(record,'visible',50,{timeoutMs:5000})))throw new Error('OpenCode worker is busy, blocked or not interactive; owner inspection required');
 return live;
}
async function delegate(record,prompt,options={}){
 await ready(record);
 if(record.opencodeV2?.create&&record.initialized){
  projects.assertDirectory(record.checkoutIdentity,record.cwd);
  if(require('../tasks/folder-checkpoint.cjs').inspect(record.cwd).dirty)
   throw new Error('The folder is no longer empty; no creation prompt was sent.');
 }
 const args=['agent','prompt',record.name,prompt];if(options.waitMs!==undefined)args.push('--wait','--timeout',String(options.waitMs));
 const result=await c().herdr(args,{timeoutMs:options.timeoutMs??20000});
 const live=result.result?.agent;
 if(!live||live.name!==record.name||live.pane_id!==record.paneId||live.workspace_id!==record.workspaceId)throw new Error('OpenCode prompt target identity not verified');
 require('./agent-adapters.cjs').assertLive(record,live);return result;
}
async function stop(record,{verifiedFailedStartup=false}={}){
 if(verifiedFailedStartup)throw new Error('OpenCode uncertain startup requires owner inspection; no automatic exit');
 await ready(record);
 if(record.opencodeV2)return c().herdr(['agent','send-keys',record.name,'ctrl+d'],{timeoutMs:20000,allowV2Action:true});
 return c().herdr(['agent','prompt',record.name,'/exit'],{timeoutMs:20000});
}
async function readOwnedPane(record,options={}){
 const all=(await c().herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
 const pane=(await c().herdr(['pane','get',record.paneId],{timeoutMs:3000})).result?.pane;
 if(!Array.isArray(all)||pane?.pane_id!==record.paneId||pane?.workspace_id!==record.workspaceId||pane.agent&&pane.agent!=='opencode'||all.some(a=>(a.name===record.name&&a.pane_id!==record.paneId)||(a.pane_id===record.paneId&&a.name!==record.name)))throw new Error('Cannot inspect a missing, moved or reassigned owned pane');
 const hits=all.filter(a=>a.name===record.name||a.pane_id===record.paneId);
 if(hits.length>1)throw new Error('Ambiguous OpenCode owned pane');
 if(hits.length)require('./agent-adapters.cjs').assertLive(record,hits[0]);
 return c().readHerdrPane(record.paneId,options.visible?'visible':'recent-unwrapped',options.visible?120:220,{timeoutMs:options.visible?3000:10000});
}
function directoryIdentity(value){try{return projects.directory(value);}catch{return null;}}
function validExport(data,record,id){
 const dir=directoryIdentity(record.cwd),exported=directoryIdentity(data?.info?.directory);
 if(!ID.test(id||'')||data?.info?.id!==id||data.info.parentID||!projects.equal(dir,exported)||(record.checkoutIdentity||record.projectIdentity)&&!projects.equal(record.checkoutIdentity||record.projectIdentity,dir)||!Array.isArray(data.messages)||data.messages.length>2000)return false;
 let totalParts=0;
 const ids=new Set(),parts=new Set();
 for(const row of data.messages){
  if(!row?.info||typeof row.info.id!=='string'||!row.info.id||ids.has(row.info.id)||row.info.sessionID!==id||!['user','assistant'].includes(row.info.role)||!Array.isArray(row.parts)||row.parts.length>2000)return false;
  ids.add(row.info.id);totalParts+=row.parts.length;if(totalParts>10000)return false;
  for(const p of row.parts){if(!p||typeof p.id!=='string'||!p.id||parts.has(p.id)||p.sessionID!==id||p.messageID!==row.info.id)return false;parts.add(p.id);}
 }
 return true;
}
function messageText(row){return row.parts.filter(p=>p.type==='text'&&typeof p.text==='string'&&p.synthetic!==true&&p.ignored!==true).map(p=>p.text).join('\n');}
function matchedTurn(data,record,id,promptHash,{latest=true}={}){
 if(!HASH.test(promptHash||'')||!validExport(data,record,id))return null;
 const rows=data.messages,hits=rows.map((r,i)=>{
  if(r.info.role!=='user')return -1;
  const text=messageText(r);
  if(promptDigest(text)===promptHash)return i;
  // A native TUI capture can append exactly one ASCII space at submit.
  // Keep all other differences, and reject multiple matching turns.
  return text.endsWith(' ')&&!/\s$/.test(text.slice(0,-1))&&promptDigest(text.slice(0,-1))===promptHash?i:-1;
 }).filter(i=>i>=0);
 if(hits.length!==1)return null;
 const start=hits[0],user=rows[start].info;
 const end=rows.findIndex((r,i)=>i>start&&r.info.role==='user');
 if(latest&&end>=0)return null;
 const turns=rows.slice(start+1,end<0?undefined:end);
 if(!turns.length||turns.some(r=>r.info.role!=='assistant'||r.info.parentID!==user.id||r.info.error||r.info.agent!==AGENT||r.info.providerID+'/'+r.info.modelID!==record.model))return null;
 const last=turns.at(-1);
 if(last.info.finish!=='stop'||!Number.isFinite(last.info.time?.completed)||last.parts.some(p=>p.type==='tool'))return null;
 const text=messageText(last).trim();return text&&text.length<=25000?{text,turns,userId:user.id,completed:last.info.time.completed}:null;
}

function findTurn(data,record,id,promptHash,options){
 return matchedTurn(data,record,id,promptHash,options)?.text??null;
}
function findReadEvidence(data,record,id,promptHash,approvedPath){
 if(!require('../tasks/task-scope-syntax.cjs').validRelativeFile(approvedPath))return null;
 const turn=matchedTurn(data,record,id,promptHash);
 if(!turn)return null;
 const expected=path.resolve(record.cwd,approvedPath);
 try{
  // Reject links at every component, including Windows junctions.
  let cursor=record.cwd;
  for(const segment of approvedPath.split('/')){
   cursor=path.join(cursor,segment);
   if(fs.lstatSync(cursor).isSymbolicLink())return null;
  }
  if(!fs.statSync(expected).isFile())return null;
 }catch{return null;}
 const reads=turn.turns.flatMap(row=>row.parts).filter(part=>part.type==='tool'&&part.tool==='read');
 if(reads.length!==1)return null;
 const [part]=reads,{state}=part;
 const observed=state?.input?.filePath;
 // A relative native path must name the approved file directly from this checkout.
 const matches=typeof observed==='string'&&(path.isAbsolute(observed)
  ?path.normalize(observed)===expected
  :observed.split(path.sep).join('/')===approvedPath);
 if(state?.status!=='completed'||!matches||
    typeof part.callID!=='string'||!part.callID||!Number.isFinite(state.time?.start)||!Number.isFinite(state.time?.end)||
    state.time.end<state.time.start||state.time.end>turn.completed||typeof state.output!=='string'||!state.output.trim())return null;
 return {path:approvedPath,receiptHash:digest(JSON.stringify([id,promptHash,turn.userId,part.messageID,part.id,part.callID,approvedPath,state.time.start,state.time.end,digest(state.output)]))};
}

async function exportSession(record,id){
 if(!ID.test(id||''))return null;
 try{
  // Fixed local read-only CLI command. Never execute a reported command, use
  // --continue, infer a session from recency, or retain an entire raw export.
  const raw=await c().runCommand(executable(),['export',id],{cwd:record.cwd,env:exportEnv(),timeoutMs:5000});
  if(raw.length>250000)return null;
  const data=JSON.parse(raw);return validExport(data,record,id)?data:null;
 }catch{return null;}
}
async function waitForAcknowledgment(record,token,options={}){
 if(!/^ROLE_READY_[a-f0-9]{12}$/.test(token)||!HASH.test(record.initializationPromptHash||''))throw new Error('OpenCode initialization identity missing');
 const deadline=Date.now()+(options.timeoutMs??180000),active=options.active||(()=>true),pause=options.pause||c().sleep;
 const nativeId=record.opencodeV2?v2.identity:liveId;
 do{
  if(!active())throw new Error('Owner requested shutdown during role initialization');
  const live=await getStatus(record);
  if(live.agent_status==='blocked'||interactiveBlocker(await getReport(record,'visible',50,{timeoutMs:5000})))throw new Error('OpenCode initialization blocked; owner inspection required');
  const id=nativeId(live);
  if(settled(live)&&id){
   const result=record.opencodeV2?v2Evidence.verifyV2NoToolTurn(await v2.exportSession(record,id),id,record.cwd,
    {hash:record.initializationPromptHash,model:record.model,agent:v2.AGENT})?.text:
    findTurn(await exportSession(record,id),record,id,record.initializationPromptHash);
   if(result===token){
    const fresh=await getStatus(record);
    if(settled(fresh)&&nativeId(fresh)===id)return {...fresh,acknowledgedOpenCodeSession:id};
   }
  }
  if(Date.now()>=deadline)break;
  await pause(Math.min(1500,Math.max(1,deadline-Date.now())));
 }while(Date.now()<=deadline);
 throw new Error('OpenCode role acknowledgment remains unverified; prompt will not be resent');
}
function rememberContext(record,accepted){
 const id=accepted.acknowledgedOpenCodeSession;
 if(!ID.test(id||'')||(record.opencodeV2?v2.identity(accepted):liveId(accepted))!==id)throw new Error('OpenCode native acknowledgment identity missing');
 record.opencodeSessionId=id;
}
async function nativeFinal(record,promptHash,readPath,notBefore){
 if(record.opencodeV2){
  const id=record.opencodeSessionId;
  const {editPath,editPaths,beforeHashes}=record.opencodeV2;
  if(Array.isArray(readPath)?JSON.stringify(readPath)!==JSON.stringify(editPaths):editPaths||readPath!==(editPath||record.opencodeV2.readPath))return null;
  const live=await ready(record);
  if(v2.identity(live)!==id)return null;
  const raw=await v2.exportSession(record,id),params={model:record.model,agent:v2.AGENT};
  if(v2Evidence.verifyV2NoToolTurn(raw,id,record.cwd,
   {...params,hash:record.initializationPromptHash,latest:false})?.text!==record.initializationToken)return null;
  const result=record.opencodeV2.create===true?v2Evidence.verifyV2FileCreations(raw,id,record.cwd,
   {...params,hash:promptHash,notBefore,newFiles:editPaths}):editPaths?v2Evidence.verifyV2FileEdits(raw,id,record.cwd,
   {...params,hash:promptHash,notBefore,beforeHashes}):editPath?v2Evidence.verifyV2EditTurn(raw,id,record.cwd,
   {...params,hash:promptHash,editPath,notBefore,beforeHash:record.opencodeV2.beforeHash}):
   v2Evidence.verifyV2ReadTurn(raw,id,record.cwd,{...params,hash:promptHash,readPath,notBefore,fileHash:record.opencodeV2.fileHash});
  const after=await getStatus(record);
  return settled(after)&&v2.identity(after)===id?result:null;
 }
 const live=await getStatus(record),id=record.opencodeSessionId;
 if(!settled(live)||!id||interactiveBlocker(await getReport(record,'visible',50,{timeoutMs:5000})))return null;
 const data=await exportSession(record,id);
 if(findTurn(data,record,id,record.initializationPromptHash,{latest:false})!==record.initializationToken)return null;
 const final=findTurn(data,record,id,promptHash);
 const evidence=final&&readPath?findReadEvidence(data,record,id,promptHash,readPath):null;
 const after=await getStatus(record);
 return settled(after)&&liveId(after)===id?(readPath&&final?{text:final,evidence}:final):null;
}
async function nativeCeoFinal(record,task){
 const v=record.opencodeV2,id=record.opencodeSessionId;
 if(v?.ceo!==true||v.taskId!==task.id||task.harnessPlan?.ceo!=='opencode'||task.opencodeCeoModel!==record.model||
    task.permissionProfilePlan?.ceo!==record.permissionProfileIdentity||
    record.brokerMcp?.runtime!=='opencode-v2'||record.brokerMcp?.digest!==task.ceoBrokerClaim||
    !require('./opencode-v2-ceo-lane.cjs').matchesApprovalProfile(record,task)||
    !Number.isSafeInteger(task.ceoV2DispatchedNotBefore))return null;
 const roles=require('../tasks/task-scope.cjs').requiredRoles(task);
 if(roles.length!==1)return null;
 const role=roles[0],assignmentId=task.assignmentIds?.[role],buffer=task.workerReports?.[role];
 if(!buffer||!require('../assignments/assignment-evidence.cjs').completed(task,role))return null;
 let text;
 try{text=require('../tasks/report-files.cjs').readWorker(task,role,buffer).slice(-25000);}
 catch{return null;}
 if(!text)return null;
 const live=await ready(record);
 if(v2.identity(live)!==id)return null;
 const raw=await v2.exportSession(record,id),params={model:record.model,agent:v2.AGENT};
 if(v2Evidence.verifyV2NoToolTurn(raw,id,record.cwd,
    {...params,hash:record.initializationPromptHash,latest:false})?.text!==record.initializationToken)return null;
 const result=require('./opencode-v2-ceo-evidence.cjs').verifyCeoDelegationTurn(raw,
  {id,cwd:record.cwd,...params,hash:task.ceoPromptHash,taskId:task.id,role,assignmentId,
   workerReportHash:digest(text),probeMarker:task.opencodeCeoProbeMarker,notBefore:task.ceoV2DispatchedNotBefore});
 const after=await getStatus(record);
 return result&&settled(after)&&v2.identity(after)===id?result.text:null;
}
async function assignmentFinal(record,task,role){
 const binding=task.assignmentWorkers?.[role];
 if(!binding||binding.harness!=='opencode'||binding.opencodeSessionId!==record.opencodeSessionId||binding.assignmentId!==task.assignmentIds?.[role])return null;
 const scope=require('../tasks/task-scope.cjs'),readPath=scope.nativeReadPath(task,role);
 const fixed=scope.fixedQa(task,role);
 if(fixed){
  try{
   if(record.opencodeV2?.qa!==true||record.opencodeV2.taskId!==task.id||fixed.model!==record.model)return null;
   const live=await ready(record),id=record.opencodeSessionId;
   if(v2.identity(live)!==id)return null;
   const raw=await v2.exportSession(record,id);
   if(v2Evidence.verifyV2NoToolTurn(raw,id,record.cwd,{model:record.model,agent:v2.AGENT,hash:record.initializationPromptHash,latest:false})?.text!==record.initializationToken)return null;
   const qa=require('./opencode-v2-qa-store.cjs'),evidence=qa.verifyNative({store:v2.managedQaStore(record),raw});
   const after=await getStatus(record);
   return evidence&&settled(after)&&v2.identity(after)===id?{text:qa.fixedReport(binding.assignmentId,evidence.outcome==='passed'?'PASS':'FAIL'),evidence}:null;
  }catch{return null;}
 }
 const directoryEdit=scope.nativeDirectoryEdit(task,role);
 if(directoryEdit){
  if(record.opencodeV2?.directoryEdit!==true||record.opencodeV2.taskId!==task.id||directoryEdit.model!==record.model)return null;
  const live=await ready(record),id=record.opencodeSessionId;
  if(v2.identity(live)!==id)return null;
  const raw=await v2.exportSession(record,id),params={model:record.model,agent:v2.AGENT};
  if(v2Evidence.verifyV2NoToolTurn(raw,id,record.cwd,{...params,hash:record.initializationPromptHash,latest:false,directoryWork:true})?.text!==record.initializationToken)return null;
  const verify=scope.coordinatorReports(task)?v2Evidence.verifyV2DirectoryReport:v2Evidence.verifyV2DirectoryEdit;
  const result=verify(raw,id,record.cwd,{...params,hash:binding.promptHash,
   before:task.assignmentCheckpoints?.[role],notBefore:binding.dispatchedNotBefore,reportTool:record.reportTool===true,role,assignmentId:binding.assignmentId});
  const after=await getStatus(record);
  return result&&settled(after)&&v2.identity(after)===id?{...result,evidence:{...result.evidence,taskId:task.id,assignmentId:binding.assignmentId}}:null;
 }
 const opted=scope.nativeV2(task,role),edit=scope.nativeV2Edit(task,role);
 if(!!opted!==!!record.opencodeV2||opted&&(record.opencodeV2.taskId!==task.id||
   (edit?.paths?JSON.stringify(record.opencodeV2.editPaths)!==JSON.stringify(edit.paths):
    (edit?record.opencodeV2.editPath:record.opencodeV2.readPath)!==opted.path)||
   (Boolean(record.opencodeV2.editPath||record.opencodeV2.editPaths)!==!!edit)||
   (record.opencodeV2.create===true)!==(!!edit&&task.checkoutMode==='plain_folder'&&!task.plainFolderEdit)||
   (record.opencodeV2.plainEdit===true)!==(!!edit&&task.plainFolderEdit===true)||edit&&record.model!==task.opencodeEditModel))return null;
 const result=await nativeFinal(record,binding.promptHash,edit?.paths||edit?.path||readPath,binding.dispatchedNotBefore);
 if(result?.evidence)result.evidence={...result.evidence,taskId:task.id,assignmentId:binding.assignmentId};
 return result;
}
async function assignmentFailure(record,task,role){
 try{
  const binding=task.assignmentWorkers?.[role],id=record.opencodeSessionId;
  if(!record.opencodeV2||record.opencodeV2.taskId!==task.id||!binding||binding.harness!=='opencode'||binding.opencodeSessionId!==id||binding.assignmentId!==task.assignmentIds?.[role])return null;
  const live=await getStatus(record);
   const inspectable=x=>x?.interactive_ready===true&&['idle','done','blocked'].includes(x.agent_status)&&v2.identity(x)===id;
   if(!inspectable(live))return null;
  const raw=await v2.exportSession(record,id),params={model:record.model,agent:v2.AGENT};
  if(v2Evidence.verifyV2NoToolTurn(raw,id,record.cwd,{...params,hash:record.initializationPromptHash,latest:false,directoryWork:record.opencodeV2.directoryEdit===true})?.text!==record.initializationToken)return null;
  const opts={...params,hash:binding.promptHash,notBefore:binding.dispatchedNotBefore,directoryWork:record.opencodeV2.directoryEdit===true};
  const failure=v2Evidence.classifyV2Failure(raw,id,record.cwd,opts)||
   (require('../tasks/task-scope.cjs').nativeDirectoryEdit(task,role)&&v2Evidence.classifyV2ReadinessEcho(raw,id,record.cwd,{...opts,initializationToken:record.initializationToken}));
  const after=await getStatus(record);
  // A blocked native failed idle turn is diagnostic only, not send authorization.
   return failure&&inspectable(after)&&after.agent_status===live.agent_status?failure:null;
 }catch{return null;}
}
function legacyQaFinal(){return null;}
function observeExecution(){return {status:'unsupported_harness_evidence',commands:[],source:'opencode_native_evidence_unavailable'};}
function inspectFailedStartup(){return false;}
function getCapabilities(){return {harness:'opencode',runtime:'herdr',enabled:true,opt_in:true,launch:true,delegate:true,graceful_exit:true,context_resume:'fresh_only_reports_preserved',execution_evidence:'unsupported',approval_handling:'owner_reviewed_native_permissions',usage:'unavailable',live_acceptance:'required',supported_version:'V1 >= 1.18.29; V2.5.0 explicit Windows single-file read or approved tracked-file Engineer edits',qa_supported:false,named_project_checks:NAMED_PROJECT_CHECKS};}
const {unavailableUsage:getUsage}=require('./usage.cjs');
module.exports=Object.freeze({id:'opencode',contractVersion:1,herdrKind:'opencode',validateRole,validateFixedQaOverlay,assertSession,start,resume,delegate,getStatus,getReport,getCapabilities,getUsage,stop,sandboxForRole,contextKey,candidateContext,rememberContext,archiveContext,discoverContext,waitForAcknowledgment,readOwnedPane,assignmentFinal,assignmentFailure,legacyQaFinal,observeExecution,interactiveBlocker,inspectFailedStartup,modelArgs,executableNames,nativeFinal,nativeCeoFinal,validVersion,validExport,findTurn,findReadEvidence,digest,promptDigest});
