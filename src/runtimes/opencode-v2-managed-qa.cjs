'use strict';
// This private, task-bound local tool runs a fixed fixture predicate. It is
// not a shell, never launches a command for the model, and issues no exit code.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const projects=require('../project-identity.cjs');
const {validManagedModel}=require('./opencode-model.cjs');
const {inspectV2Export}=require('./opencode-v2-session.cjs');
const KEY='mvmanagedqa',TOOL='check',NATIVE_TOOL=KEY+'_'+TOOL;
const CONTRACT='managed-opencode-fixed-check-v1';
const HEX=/^[a-f0-9]{64}$/,TASK=/^[a-f0-9]{10}$/,ASSIGNMENT=/^[a-f0-9]{24}$/,SESSION=/^ses_[A-Za-z0-9_-]{6,128}$/;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/.test(x);
const now=Date.now,TTL=180000;
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const repr=JSON.stringify;
const exact=(a,b)=>repr(a)===repr(b);
const own=(o,k)=>!!o&&Object.hasOwn(o,k);
const active=new Set(['starting','running','awaiting_report']);
const completed=new Set(['reported','completed']);
const record=(o)=>!!o&&typeof o==='object'&&!Array.isArray(o);
const reject=()=>{throw Error('The exact synthetic native QA assignment is not verified.');};
const fixed=operation=>operation==='PASS'||operation==='FAIL';
const time=x=>Number.isSafeInteger(x)&&x>0;
const configFile='authorization.json',receiptFile='receipt.json';
const files='check-fixture.cjs,probe.txt';
function fixedReport(assignmentId,status){
 if(!ASSIGNMENT.test(assignmentId||'')||!fixed(status))reject();
 // Deliberately distinct from HERDR_QA_RESULT and its actual-command schema.
 return 'CHECK: '+status+'\nMULTIVISION_FIXED_QA_RESULT '+assignmentId;
}
function instruction(assignmentId){
 if(!ASSIGNMENT.test(assignmentId||''))reject();
 return 'Call '+NATIVE_TOOL+' once with no arguments. Do not use any other tool, run commands, or edit files. '+
  'After it returns, write exactly two lines: CHECK: followed by the actual PASS or FAIL result; then '+
  'MULTIVISION_FIXED_QA_RESULT '+assignmentId+'. Do not guess a result or reuse an earlier check.';
}
function getDeps(options={}){
 const privacy=target=>{
  if(process.platform==='win32')require('../client-auth.cjs').assertPrivateWindowsAcl(target);
  else if(fs.lstatSync(target).mode&0o077)reject();
 };
 return {...{now,privacy,mkdir:p=>process.platform==='win32'?require('../client-auth.cjs').createPrivateWindowsDirectory(p):fs.mkdirSync(p,{mode:0o700}),
  workspace:query=>require('../setup/capability-test-workspace.cjs').status(query)},...options};
}
function dir(target,d){
 if(typeof target!=='string'||!path.isAbsolute(target)||!projects.samePath(fs.realpathSync.native(target),target))reject();
 const st=fs.lstatSync(target);
 if(!st.isDirectory()||st.isSymbolicLink())reject();
 d?.privacy(target);
 return target;
}
function storePaths(store,d,check=true){
 if(typeof store!=='string'||!path.isAbsolute(store)||path.basename(store)!=='managed-qa')reject();
 const profile=path.dirname(store),profiles=path.dirname(profile),appData=path.dirname(profiles),run=path.dirname(appData),data=path.dirname(run);
 const runId=/^capability-qa-([a-f0-9]{10})$/.exec(path.basename(run))?.[1];
 if(!runId||path.basename(appData)!=='state'||path.basename(profiles)!=='opencode-v2-pilot'||
    !/^reader-[A-Za-z0-9]{6}$/.test(path.basename(profile)))reject();
 dir(run,d);dir(profile);
 if(check)dir(store,d);
 return {store,runId,data,appData,plan:path.join(store,configFile),receipt:path.join(store,receiptFile)};
}
function read(file,max=16384){
 const initial=fs.lstatSync(file,{bigint:true});
 if(!initial.isFile()||initial.isSymbolicLink()||initial.ino===0n||initial.nlink!==1n||initial.size>BigInt(max)||
    !projects.samePath(fs.realpathSync.native(file),file))reject();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{
  const stamp=x=>[x.dev,x.ino,x.nlink,x.size,x.ctimeNs,x.mtimeNs].map(String).join(':');
  const before=fs.fstatSync(fd,{bigint:true}),buffer=Buffer.alloc(Number(initial.size));
  if(stamp(before)!==stamp(initial)||fs.readSync(fd,buffer,0,buffer.length,0)!==buffer.length||
      stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(before))reject();
  return JSON.parse(buffer.toString('utf8'));
 }finally{fs.closeSync(fd);}
}
const write=(file,obj)=>fs.writeFileSync(file,repr(obj),{flag:'wx',mode:0o600});
function approved(data,grant,d){
 if(!record(grant)||Object.keys(grant).sort().join(',')!=='contract,model,ownerId,revision,taskId,workspace'||
    grant.contract!==CONTRACT||!TASK.test(grant.taskId||'')||!HEX.test(grant.revision||'')||
    typeof grant.ownerId!=='string'||!HEX.test(grant.ownerId)||!validManagedModel(grant.model))reject();
 const s=d.workspace({data,ownerId:grant.ownerId});
 const expected=path.join(data,'capability-test-workspace','workspace');
 if(s?.approved!==true||s.mode!=='fixture'||!['ready','edited'].includes(s.state)||s.revision!==grant.revision||
    s.fixtures?.map(x=>x.path).sort().join(',')!==files||!projects.samePath(s.workspacePath,expected)||
    !projects.equal(projects.directory(expected),grant.workspace))reject();
 return s.state==='edited'?'PASS':'FAIL';
}
function createStore({profileRoot,grant}={},options={}){
 const d=getDeps(options);
 if(typeof profileRoot!=='string'||!path.isAbsolute(profileRoot))reject();
 const p=storePaths(path.join(profileRoot,'managed-qa'),d,false);
 if(grant?.taskId!==p.runId)reject();
 approved(p.data,grant,d);
 d.mkdir(p.store);dir(p.store,d);
 return {store:p.store,permissions:[{action:'*',resource:'*',effect:'deny'},{action:NATIVE_TOOL,resource:'*',effect:'allow'}],
  mcp:{servers:{[KEY]:{type:'local',protocol:'legacy',codemode:false,cwd:grant.workspace.path,
   command:[process.execPath,__filename,'--serve',p.store]}}}};
}
function readAssignment(state,sessionId,runId,grant){
 if(!id(sessionId)||!TASK.test(runId||'')||grant?.taskId!==runId||!own(state?.sessions,sessionId))reject();
 const s=state.sessions[sessionId], tasks=s?.tasks?.filter(t=>t?.id===runId),t=tasks?.[0],w=s?.workers?.qa,a=t?.assignmentWorkers?.qa;
 if(s?.id!==sessionId||s.ownerId!==grant.ownerId||s.endRequestedAt||s.parentEndedAt||
    tasks?.length!==1||t.ownerId!==grant.ownerId||!exact(t.capabilityQa,grant)||t.cancelRequestedAt||t.scopeViolation||
    t.checkoutMode!=='direct'||t.artifactStorage!=='private_read_only'||t.gitCheckpoint||t.mode!=='read_only'||t.allowFileEdits!==false||
    !projects.equal(s.projectIdentity,grant.workspace)||!projects.equal(t.checkoutIdentity,grant.workspace)||
    !projects.equal(t.projectIdentity,grant.workspace)||!projects.equal(w?.checkoutIdentity,grant.workspace)||
    w.harness!=='opencode'||w.role!=='qa'||w.model!==grant.model||w.opencodeV2?.qa!==true||
    w.opencodeV2?.taskId!==t.id||!Number.isSafeInteger(w.opencodeV2.shellPid)||w.opencodeV2.shellPid<=0||
    !SESSION.test(w.opencodeSessionId||'')||!a||a.harness!=='opencode'||!projects.equal(a.checkoutIdentity,grant.workspace)||
    !ASSIGNMENT.test(a.assignmentId||'')||a.assignmentId!==t.assignmentIds?.qa||a.opencodeSessionId!==w.opencodeSessionId||
    !['name','paneId','workspaceId','initializationToken'].every(key=>id(w[key])&&w[key]===a[key])||
    !time(a.dispatchedNotBefore)||a.promptHash!==hash(instruction(a.assignmentId)))reject();
 return {s,t,w,a,binding:{sessionId,taskId:t.id,assignmentId:a.assignmentId,session:w.opencodeSessionId,
  name:w.name,paneId:w.paneId,workspaceId:w.workspaceId,shellPid:w.opencodeV2.shellPid,init:w.initializationToken,
  promptHash:a.promptHash,notBefore:a.dispatchedNotBefore}};
}
function readState(p){return read(path.join(p.appData,'state.json'),2*1024*1024);}
function exportData(raw,b,grant){
 if(!inspectV2Export(raw,b.session,grant.workspace.path))reject();
 const data=JSON.parse(raw),matches=x=>x?.providerID+'/'+x?.id===grant.model;
 if(data.info.agent!=='build'||!matches(data.info.model))reject();
 return data;
}
function arm({store,sessionId,grant,baselineRaw}={},options={}){
 const d=getDeps(options),p=storePaths(store,d),current=d.now();
 const {binding:b,t,w}=readAssignment(readState(p),sessionId,p.runId,grant);
 const expiry=Math.min(current+TTL,Date.parse(t.deadlineAt));
 if(!active.has(t.state)||w.phase!=='ready'||t.delegations?.qa!=='running'||!time(current)||
    !time(expiry)||current>=expiry||b.notBefore>current||current-b.notBefore>15000)reject();
 const base=exportData(baselineRaw,b,grant),result=approved(p.data,grant,d);
 if(base.messages.length>10||base.messages.some(row=>row.type==='user'&&row.text?.includes(NATIVE_TOOL)||
    row.type==='assistant'&&row.content?.some(part=>part?.type==='tool')))reject();
 const plan={version:CONTRACT,grant,b,result,count:base.messages.length,baselineHash:hash(repr(base.messages)),
  nonce:crypto.randomBytes(16).toString('hex'),created:current,expiry};
 write(p.plan,plan);
 return instruction(b.assignmentId);
}
function verifiedPlan(p,d){
 const doc=read(p.plan);
 if(doc?.version!==CONTRACT||!record(doc.b)||doc.b.taskId!==p.runId||
    !HEX.test(doc.baselineHash||'')||!/^[a-f0-9]{32}$/.test(doc.nonce||'')||!fixed(doc.result)||
    !Number.isInteger(doc.count)||doc.count<0||doc.count>10||
    !time(doc.created)||!time(doc.expiry)||doc.expiry<=doc.created||doc.expiry-doc.created>TTL||
    approved(p.data,doc.grant,d)!==doc.result)reject();
 const current=readAssignment(readState(p),doc.b.sessionId,p.runId,doc.grant);
 if(!exact(doc.b,current.binding))reject();
 return {doc,...current};
}
function toolText(doc){return 'MV_MANAGED_QA '+doc.nonce+' '+doc.result;}
function perform(p,d){
 const {doc,t,w}=verifiedPlan(p,d),at=d.now();
 if(!time(at)||at<doc.created||at>=doc.expiry||!active.has(t.state)||w.phase!=='ready'||
    t.delegations?.qa!=='running'||w.exitRequestedAt)reject();
 write(p.receipt,{version:CONTRACT,planHash:hash(repr(doc)),tool:NATIVE_TOOL,result:doc.result,at});
 return toolText(doc);
}
function createTool(store,options={}){
 const d=getDeps(options),p=storePaths(store,d);
 return req=>{
  if(req?.jsonrpc!=='2.0'||!own(req,'id'))return null;
  const reply=x=>({jsonrpc:'2.0',id:req.id,...x});
  if(req.method==='initialize')return reply({result:{protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(req.params?.protocolVersion)?req.params.protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:KEY,version:'1.0.0'}}});
  if(req.method==='ping')return reply({result:{}});
  if(req.method==='tools/list')return reply({result:{tools:[{name:TOOL,description:'Check the approved synthetic fixture. Takes no arguments.',
   inputSchema:{type:'object',properties:{},additionalProperties:false}}]}});
  if(req.method!=='tools/call')return reply({error:{code:-32601,message:'Method not available.'}});
  if(req.params?.name!==TOOL||Object.keys(req.params).some(k=>!['name','arguments','_meta'].includes(k))||
     own(req.params,'arguments')&&(!record(req.params.arguments)||Object.keys(req.params.arguments).length))
   return reply({error:{code:-32602,message:'The fixed fixture check does not accept arguments.'}});
  try{return reply({result:{content:[{type:'text',text:perform(p,d)}]}});}
  catch{return reply({error:{code:-32000,message:'The exact fixture check is not armed, changed, or was already used.'}});}
 };
}
function prove(p,raw,d){
 const verified=verifiedPlan(p,d),{doc}=verified,b=doc.b;
 const side=read(p.receipt);
 if(!exact(side,{version:CONTRACT,planHash:hash(repr(doc)),tool:NATIVE_TOOL,result:doc.result,at:side?.at})||
    !time(side.at)||side.at<doc.created||side.at>=doc.expiry)reject();
 const data=exportData(raw,b,doc.grant),rows=data.messages;
 if(data.info.outcome!=='succeeded'||rows.length!==doc.count+4||hash(repr(rows.slice(0,doc.count)))!==doc.baselineHash)reject();
 const [user,tool,final,idle]=rows.slice(doc.count);
 const prompt=typeof user.text==='string'?user.text.replace(/\r\n/g,'\n'):'',expected=instruction(b.assignmentId);
 if(user.type!=='user'||prompt!==expected&&prompt!==expected+' '||!Array.isArray(user.files)||user.files.length||
    tool.type!=='assistant'||final.type!=='assistant'||[tool,final].some(x=>x.agent!=='build'||x.model?.providerID+'/'+x.model?.id!==doc.grant.model)||
    tool.finish!=='tool-calls'||final.finish!=='stop'||idle.type!=='idle'||idle.outcome!=='succeeded'||
    !Array.isArray(tool.content)||tool.content.length>64||tool.content.some(x=>!['tool','reasoning','text'].includes(x?.type))||
    !Array.isArray(final.content)||final.content.length>64||final.content.some(x=>!['reasoning','text'].includes(x?.type)||x.type==='text'&&typeof x.text!=='string'))reject();
 const calls=tool.content.filter(x=>x.type==='tool'),call=calls[0],s=call?.state;
 if(calls.length!==1||call.name!==NATIVE_TOOL||!id(call.id)||call.executed!==undefined&&call.executed!==false||s?.status!=='completed'||
    !record(s.input)||Object.keys(s.input).length||
    !exact(s.content,[{type:'text',text:toolText(doc)}]))reject();
 const times=[user.time?.created,tool.time?.created,call.time?.created,call.time?.ran,side.at,call.time?.completed,
  tool.time?.completed,final.time?.created,final.time?.completed,idle.time?.created];
 if(times.some((x,i)=>!time(x)||x<doc.created||x>=doc.expiry||i>0&&x<times[i-1])||data.info.time?.idle!==times.at(-1))reject();
 if(final.content.filter(x=>x.type==='text').map(x=>x.text).join('\n').replace(/\r\n/g,'\n').trim()!==fixedReport(b.assignmentId,doc.result))reject();
 const proof={contract:CONTRACT,taskId:b.taskId,assignmentId:b.assignmentId,nativeSessionId:b.session,
  model:doc.grant.model,outcome:doc.result==='PASS'?'passed':'failed',
  receiptHash:hash(repr([side,b,doc.result,user.id,tool.id,call.id,final.id,...times]))};
 return {...verified,proof,completedAt:times.at(-1)};
}
function verifyNative({store,raw}={},options={}){
 try{const d=getDeps(options);return prove(storePaths(store,d),raw,d).proof;}catch{return null;}
}
function verifyReleased({store,raw}={},options={}){
 try{
  const d=getDeps(options),{doc,t,w,proof,completedAt}=prove(storePaths(store,d),raw,d);
  const b=doc.b,s=t.assignmentResults?.qa,attempts=t.assignmentAttempts||[],releases=t.resourceReleases||[];
  const [attempt]=attempts,[release]=releases;
  const rs=require('../lifecycle/resource-lifecycle.cjs'),same=options.sameWorker||rs.sameWorker,readArchive=options.readArchive||rs.readArchive;
  if(!completed.has(t.state)||w.phase!=='exited'||!w.exitRequestedAt||!(Date.parse(w.exitedAt)>=completedAt)||w.exitShellPid!==b.shellPid||
     !t.reportsRead?.qa||!['idle','done'].includes(t.delegations?.qa)||
     s?.assignmentId!==b.assignmentId||s.outcome!=='completed'||!exact(s.nativeQaEvidence,proof)||
     attempts.length!==1||attempt.role!=='qa'||attempt.id!==b.assignmentId||attempt.status!=='completed'||
     releases.length!==1||release.role!=='qa'||release.status!=='verified'||release.assignmentId!==b.assignmentId||
     release.opencodeSessionId!==b.session||release.exitVerifiedAt!==w.exitedAt||!same(w,release))return null;
  const report=readArchive(t,release);
  if(hash(report)!==attempt.reportSha256||report.trim()!==fixedReport(b.assignmentId,doc.result))return null;
  return proof;
 }catch{return null;}
}
if(require.main===module){
 if(process.argv.length!==4||process.argv[2]!=='--serve')process.exitCode=2;
 else try{
  const handle=createTool(process.argv[3]);
  const lines=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
  lines.on('line',line=>{
   if(line.length>16384){lines.close();process.stdin.destroy();return;}
   try{const reply=handle(JSON.parse(line));if(reply)process.stdout.write(repr(reply)+'\n');}catch{}
  });
 }catch{process.exitCode=2;}
}
module.exports={CONTRACT,NATIVE_TOOL,createStore,instruction,fixedReport,arm,createTool,verifyNative,verifyReleased};
