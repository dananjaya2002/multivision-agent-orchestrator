'use strict';
// One owner-bound, fixed, zero-argument synthetic QA predicate. No commands.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
const ids=require('../project-identity.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const READY=Buffer.from('Feature status: ready\n'),DRAFT=Buffer.from('Feature status: draft\n');
const ASSIGNMENT=/^[a-f0-9]{24}$/,TOKEN=/^[a-f0-9]{32}$/,HASH=/^[a-f0-9]{64}$/;
const ID=/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const root=/^mv-managed-ceo-[a-f0-9]{24}$/;
const serverName='mvcheck',toolName='check_ready_fixture';
const paths=base=>({cwd:p.join(base,'batch-fixed-qa'),state:p.join(base,'batch-qa-arm.json'),receipt:p.join(base,'batch-qa-receipt.json')});
const safe=(x,pat)=>typeof x==='string'&&pat.test(x);
function regular(file,limit){
 const a=fs.lstatSync(file,{bigint:true});
 if(!a.isFile()||a.isSymbolicLink()||a.nlink!==1n||a.size>BigInt(limit)||!ids.samePath(fs.realpathSync.native(file),file))return null;
 const k=s=>[s.dev,s.ino,s.nlink,s.size,s.ctimeNs,s.mtimeNs].join(':'),before=k(a);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{
  if(k(fs.fstatSync(fd,{bigint:true}))!==before)return null;
  const bytes=Buffer.alloc(Number(a.size));
  if(fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length||k(fs.fstatSync(fd,{bigint:true}))!==before||
     k(fs.lstatSync(file,{bigint:true}))!==before)return null;
  return {bytes,identity:[String(a.dev),String(a.ino)]};
 }finally{fs.closeSync(fd);}
}
function inventory(cwd,expected,original){
 try{
  const identity=ids.directory(cwd),names=fs.readdirSync(cwd);
  if(!ids.samePath(identity.path,cwd)||names.length!==1||names[0]!=='probe.txt')return null;
  const sample=regular(p.join(cwd,'probe.txt'),80);
  if(!sample||!sample.bytes.equals(expected)||original&&!ids.equal(original.directory,identity))return null;
  // Apply-patch implementations may atomically replace the approved file; the
  // dedicated directory identity/no links/exact inventory and exact native
  // patch event stay authoritative, without claiming file-level sandboxing.
  return {directory:identity,fileIdentity:sample.identity,sha256:sha(sample.bytes)};
 }catch{return null;}
}
function readJson(file){const d=regular(file,4096);return d?JSON.parse(d.bytes.toString('utf8')):null;}
function ownPaths(base){
 if(typeof base!=='string'||!p.isAbsolute(base)||!root.test(p.basename(base))||
    !ids.samePath(fs.realpathSync.native(base),base))throw Error('The test scratch is not verified.');
 return paths(base);
}
function validArm(x,{token,assignmentId,cwd,now}){
 return x?.schema===1&&x.tokenHash===sha(token)&&x.assignmentId===assignmentId&&safe(x.sessionId,UUID)&&
   safe(x.roleName,ID)&&safe(x.pane,ID)&&safe(x.workspace,ID)&&safe(x.model,ID)&&
   ids.samePath(x.directory?.path,cwd)&&safe(x.fixtureSha256,HASH)&&Array.isArray(x.fileIdentity)&&
   x.fileIdentity.length===2&&x.fileIdentity.every(z=>/^\d+$/.test(z))&&Number.isSafeInteger(x.issued)&&Number.isSafeInteger(x.expires)&&
   x.issued<=now&&now<x.expires&&x.expires-x.issued<=90000;
}
function prepare({base,token,assignmentId,cwd,routineScope}={}){
 if(!safe(token,TOKEN)||!safe(assignmentId,ASSIGNMENT))throw Error('Invalid fixed QA grant.');
 const dest=ownPaths(base);
 if(!ids.samePath(dest.cwd,cwd))throw Error('Invalid fixed QA folder.');
 return Object.freeze({baseline:inventory(cwd,READY),
  launchArgs:['-c','mcp_servers.mvcheck.command='+JSON.stringify(process.execPath),
    '-c','mcp_servers.mvcheck.args='+JSON.stringify([__filename,base,token,assignmentId,cwd]),
    '-c','mcp_servers.mvcheck.cwd='+JSON.stringify(cwd),'-c','mcp_servers.mvcheck.enabled=true',
    '-c','mcp_servers.mvcheck.required=true','-c','mcp_servers.mvcheck.enabled_tools=["check_ready_fixture"]',
    '-c','mcp_servers.mvcheck.tool_timeout_sec=25',
    ...(routineScope===require('./compatibility-codex-binding.cjs').ROUTINE_SCOPE?
      ['-c','mcp_servers.mvcheck.tools.check_ready_fixture.approval_mode="approve"']:[])]});
}
function arm(input,record,baseline,now=Date.now()){
 const dest=ownPaths(input.base),checked=inventory(dest.cwd,READY,baseline);
 if(!checked||!baseline||JSON.stringify(checked.fileIdentity)!==JSON.stringify(baseline.fileIdentity)||
   !safe(input.token,TOKEN)||!safe(input.assignmentId,ASSIGNMENT)||!ids.samePath(input.cwd,dest.cwd))throw Error('Fixed QA fixture changed.');
 const claim={schema:1,tokenHash:sha(input.token),assignmentId:input.assignmentId,
   sessionId:record.codexSessionId,roleName:record.name,pane:record.paneId,workspace:record.workspaceId,model:record.model,
   directory:checked.directory,fileIdentity:checked.fileIdentity,fixtureSha256:checked.sha256,issued:now,expires:now+85000};
 if(!validArm(claim,{token:input.token,assignmentId:input.assignmentId,cwd:dest.cwd,now}))throw Error('Fixed QA assignment is unverified.');
 fs.writeFileSync(dest.state,JSON.stringify(claim),{flag:'wx',mode:0o600});
 return Object.freeze(claim);
}
const expected=marker=>'PASS: synthetic feature is ready\n'+marker;
function makeHandler(input,{now=Date.now,random=crypto.randomBytes}={}){
 const dest=ownPaths(input.base);
 if(!ids.samePath(input.cwd,dest.cwd)||!safe(input.token,TOKEN)||!safe(input.assignmentId,ASSIGNMENT))throw Error('Invalid fixed QA launch.');
 let ran=false;
 return request=>{
  if(request?.jsonrpc!=='2.0'||!Object.hasOwn(request,'id'))return null;
  const reply=(supplement)=>({jsonrpc:'2.0',id:request.id,...supplement});
  const refused=()=>reply({error:{code:-32602,message:'The exact fixed QA test is not armed or no longer verified.'}});
  if(request.method==='initialize')return reply({result:{protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(request.params?.protocolVersion)?
   request.params.protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:serverName,version:'1.0.0'}}});
  if(request.method==='ping')return reply({result:{}});
  if(request.method==='tools/list')return reply({result:{tools:[{name:toolName,description:'Check the fixed, reviewed synthetic ready feature once. No parameters, file edits, shell or network.',inputSchema:{type:'object',properties:{},additionalProperties:false}}]}});
  const a=request.params?.arguments===undefined?{}:request.params.arguments;
  if(request.method!=='tools/call'||request.params?.name!==toolName||!a||typeof a!=='object'||Array.isArray(a)||Object.getPrototypeOf(a)!==Object.prototype||Object.keys(a).length||ran)return refused();
  try{
   const grant=readJson(dest.state),at=now(),current=inventory(dest.cwd,READY,{directory:grant?.directory});
   if(!validArm(grant,{...input,now:at})||!current||current.sha256!==grant.fixtureSha256||
      JSON.stringify(current.fileIdentity)!==JSON.stringify(grant.fileIdentity))return refused();
   const text=expected('MV-QA-'+random(12).toString('hex').toUpperCase());
   const marker=text.split('\n').at(-1);
   if(!/^MV-QA-[A-F0-9]{24}$/.test(marker))return refused();
   ran=true;
   fs.writeFileSync(dest.receipt,JSON.stringify({schema:1,grantHash:sha(JSON.stringify(grant)),resultHash:sha(text),marker,at}),
    {flag:'wx',mode:0o600});
   return reply({result:{content:[{type:'text',text}]}});
  }catch{return refused();}
 };
}
function readReceipt(input,claim){
 try{
  const d=ownPaths(input.base),saved=readJson(d.receipt),f=inventory(d.cwd,READY,claim&&{directory:claim.directory});
  if(!saved||!claim||!f||JSON.stringify(f.fileIdentity)!==JSON.stringify(claim.fileIdentity)||
     saved.schema!==1||saved.grantHash!==sha(JSON.stringify(claim))||
     !Number.isSafeInteger(saved.at)||saved.at<claim.issued||saved.at>=claim.expires||
     !/^MV-QA-[A-F0-9]{24}$/.test(saved.marker||'')||saved.resultHash!==sha(expected(saved.marker)))return null;
  return {hash:saved.resultHash,at:saved.at,text:expected(saved.marker),marker:saved.marker};
 }catch{return null;}
}
if(require.main===module){
 let handle;
 try{const [base,token,assignmentId,cwd]=process.argv.slice(2);handle=makeHandler({base,token,assignmentId,cwd});}
 catch{process.exitCode=2;}
 if(handle){
  const lines=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
  const timer=setTimeout(()=>{lines.close();process.stdin.destroy();},120000);timer.unref();
  lines.on('close',()=>clearTimeout(timer));
  lines.on('line',x=>{
   if(x.length>16000){lines.close();process.stdin.destroy();return;}
   try{const reply=handle(JSON.parse(x));if(reply)process.stdout.write(JSON.stringify(reply)+'\n');}catch{}
  });
 }
}
module.exports={READY,DRAFT,serverName,toolName,sha,regular,inventory,prepare,arm,makeHandler,readReceipt};