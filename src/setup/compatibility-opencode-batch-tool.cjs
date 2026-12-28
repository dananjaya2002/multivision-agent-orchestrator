'use strict';
// A private diagnostic broker records intent or returns the already-verified
// synthetic worker report. It cannot start agents, and deliberately never runs
// a model inside a coordinator tool call (important for one-slot providers).
const fs=require('node:fs'),path=require('node:path');
const ev=require('./compatibility-opencode-evidence.cjs'),ids=require('../project-identity.cjs');
const NATIVE=/^ses_[a-z0-9_-]{6,128}$/i,HASH=/^[a-f0-9]{64}$/;
const {validManagedModel}=require('../runtimes/opencode-model.cjs');
const phases=Object.freeze(['request','collect','request-edit','request-check']),stages=new Set([...phases,'check']);
const bindings=Object.freeze(['assignmentId','batchId','expires','model','nativeId','stage','ticket']);
const pinOf=p=>Object.fromEntries(bindings.map(k=>[k,p[k]]));
const samePin=(a,b)=>bindings.every(k=>a?.[k]===b?.[k]);
const nativeBinding=x=>NATIVE.test(x?.nativeId||'')&&validManagedModel(x?.model);
const coreValid=p=>ev.BATCH.test(p?.batchId||'')&&ev.TOKEN.test(p?.assignmentId||'')&&ev.TOKEN.test(p?.ticket||'')&&
 stages.has(p?.stage)&&nativeBinding(p)&&Number.isSafeInteger(p?.expires)&&p.expires>0;
const activeFile=dir=>path.join(dir,'current-phase.json');
const missing=file=>{try{fs.lstatSync(file);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}};
const prepare=(root,{batchId,assignmentId})=>{
 if(!ev.BATCH.test(batchId)||!ev.TOKEN.test(assignmentId)||!rootOf(root,batchId))throw Error('Not an owned compatibility batch broker.');
 const dir=path.join(root,'broker');fs.mkdirSync(dir,{mode:0o700});write(path.join(dir,'scope.json'),{batchId,assignmentId});return dir;
};
function rootOf(dir,batchId){
 const expected=path.basename(dir)==='broker'?path.dirname(dir):dir;
 return path.isAbsolute(expected)&&path.basename(expected)==='opencode-compatibility-batch-'+batchId&&
  fs.lstatSync(expected).isDirectory()&&!fs.lstatSync(expected).isSymbolicLink()&&ids.samePath(fs.realpathSync.native(expected),expected);
}
function assertDirectory(dir,batchId){
 if(path.basename(dir)!=='broker'||!rootOf(dir,batchId)||!ids.samePath(fs.realpathSync.native(dir),dir)||fs.lstatSync(dir).isSymbolicLink())throw Error('Invalid private broker directory.');
 if(process.platform==='win32')require('../client-auth.cjs').assertPrivateWindowsAcl(path.dirname(dir));
 else if(fs.lstatSync(path.dirname(dir)).mode&0o077)throw Error('Private broker permissions changed.');
}
function read(file){
 const st=fs.lstatSync(file,{bigint:true});
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>8192n||!ids.samePath(fs.realpathSync.native(file),file))throw Error('Invalid broker record.');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)),buf=Buffer.alloc(Number(st.size));
 const stamp=x=>[x.dev,x.ino,x.size,x.ctimeNs,x.mtimeNs,x.nlink].join(':');
 try{
  if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(st)||fs.readSync(fd,buf,0,buf.length,0)!==buf.length||
     stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(st)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(st))throw Error('Broker record changed.');
  return JSON.parse(buf);
 }finally{fs.closeSync(fd);}
}
const write=(file,o)=>fs.writeFileSync(file,JSON.stringify(o),{flag:'wx',mode:0o600});
function planValid(p){
 const extras=p?.stage==='collect'?['workerProof','reportHash','report']:p?.stage==='check'?['probeHash','checkHash']:[];
 return coreValid(p)&&Object.keys(p).sort().join(',')===[...bindings,...extras].sort().join(',')&&
  (p.stage!=='collect'||HASH.test(p.workerProof||'')&&HASH.test(p.reportHash||'')&&/^READ: Feature status: (?:ready|draft)$/.test(p.report||'')&&p.reportHash===ev.sha(p.report))&&
  (p.stage!=='check'||HASH.test(p.probeHash||'')&&HASH.test(p.checkHash||''));
}
function readScope(dir,batchId){
 const x=read(path.join(dir,'scope.json'));
 if(x?.batchId!==batchId||!ev.TOKEN.test(x?.assignmentId||''))throw Error('Invalid batch scope.');
 return x;
}
function unarmed(dir,batchId){
 try{assertDirectory(dir,batchId);return !!readScope(dir,batchId)&&fs.readdirSync(dir).join(',')==='scope.json';}
 catch{return false;}
}
function readArm(dir,stage){
 const p=read(path.join(dir,stage+'.arm.json'));
 if(!planValid(p)||p.stage!==stage)throw Error('Invalid exact arm.');
 return p;
}
function current(dir){
 const h=read(activeFile(dir));
 if(!coreValid(h)||!phases.includes(h.stage)||Object.keys(h).sort().join(',')!==bindings.join(','))throw Error('Invalid current phase.');
 const a=readArm(dir,h.stage);
 if(!samePin(h,a))throw Error('The diagnostic arm changed.');
 return a;
}
function receiptMatches(dir,arm){
 const r=read(path.join(dir,arm.stage+'.receipt.json'));
 return ['batchId','assignmentId','model','nativeId','stage','ticket'].every(k=>r?.[k]===arm[k]);
}
function requireAssignment(scope,p){
 if((p.stage==='request'||p.stage==='collect')!==(p.assignmentId===scope.assignmentId))throw Error('Wrong stage assignment.');
}
function arm(dir,plan){
 const {batchId,stage}=plan;
 assertDirectory(dir,batchId);
 if(!planValid(plan))throw Error('Invalid broker plan.');
 requireAssignment(readScope(dir,batchId),plan);
 let previous;
 try{previous=current(dir);}catch(e){if(e.code!=='ENOENT'||!missing(activeFile(dir)))throw e;}
 if(previous&&(previous.batchId!==batchId||previous.model!==plan.model||previous.ticket===plan.ticket))throw Error('Different phase scope.');
 if(stage==='check'){
  if(previous?.stage!=='request-check'||previous.assignmentId!==plan.assignmentId||previous.nativeId===plan.nativeId||!receiptMatches(dir,previous))
   throw Error('The exact coordinator check request must be recorded first.');
 }else if(previous&&(previous.nativeId!==plan.nativeId||phases.indexOf(previous.stage)>=phases.indexOf(stage))||
    stage==='collect'&&(previous?.stage!=='request'||!receiptMatches(dir,previous)))throw Error('Out-of-order phase.');
 write(path.join(dir,stage+'.arm.json'),plan);
 if(stage!=='check'){
  // Publish one current phase atomically after the full immutable arm exists.
  // An unconsumed old arm can never service a call for the current phase.
  const next=path.join(dir,'current-phase-'+plan.ticket+'.tmp');
  write(next,pinOf(plan));fs.renameSync(next,activeFile(dir));
 }
}
function receipt(dir,batchId,stage){
 assertDirectory(dir,batchId);
 if(!stages.has(stage))return null;
 const file=path.join(dir,stage+'.receipt.json');
 return missing(file)?null:read(file);
}
function handle(dir,batchId,{now=Date.now,qa=false,nativeId,model}={}){
 assertDirectory(dir,batchId);
 if(typeof qa!=='boolean'||!nativeBinding({nativeId,model}))throw Error('Invalid broker runtime binding.');
 const scope=readScope(dir,batchId),name=qa?'check':ev.ADVANCE_NAME,ownerDir=ids.directory(dir);
 return req=>{
  if(req?.jsonrpc!=='2.0'||!Object.hasOwn(req,'id'))return null;
  const reply=x=>({jsonrpc:'2.0',id:req.id,...x});
  if(req.method==='initialize')return reply({result:{protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(req.params?.protocolVersion)?req.params.protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:qa?ev.QAKEY:ev.KEY,version:'1.0.0'}}});
  if(req.method==='ping')return reply({result:{}});
  if(req.method==='tools/list')return reply({result:{tools:[{name,
   description:qa?'Run the exact fixed synthetic fixture predicate without shell or arguments.':
    'Advance only the currently armed test phase once. No arguments.',
   inputSchema:{type:'object',properties:{},additionalProperties:false}}]}});
  if(req.method!=='tools/call')return reply({error:{code:-32601,message:'Method not available.'}});
  const args=req.params?.arguments;
  if(req.params?.name!==name||Object.keys(req.params).some(k=>!['arguments','name','_meta'].includes(k))||
     Object.hasOwn(req.params,'arguments')&&(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length))
   return reply({error:{code:-32602,message:'The diagnostic tools take no arguments.'}});
  try{
   if(!ids.equal(ids.directory(dir),ownerDir)||readScope(dir,batchId).assignmentId!==scope.assignmentId)throw Error();
   const p=qa?readArm(dir,'check'):current(dir),{stage}=p,at=now();
   requireAssignment(scope,p);
   if(p.batchId!==batchId||p.nativeId!==nativeId||p.model!==model||!Number.isSafeInteger(at)||at>=p.expires)throw Error();
   let fixed;
   if(qa){
    const coordinator=current(dir);
    if(coordinator.stage!=='request-check'||coordinator.assignmentId!==p.assignmentId||coordinator.model!==p.model||
       !receiptMatches(dir,coordinator))throw Error();
    const target=path.join(path.dirname(dir),'workspace-qa');
    const probe=fixtureFile(target,'probe.txt'),check=fixtureFile(target,'check-fixture.cjs');
    if(probe.hash!==p.probeHash||check.hash!==p.checkHash||fs.readdirSync(target).sort().join(',')!=='check-fixture.cjs,probe.txt')throw Error();
    fixed={probeHash:probe.hash,checkHash:check.hash,outcome:probe.text==='Feature status: ready\n'?'PASS':'FAIL'};
   }
   const output=qa?'MV_BATCH_CHECK '+p.ticket+' '+fixed.outcome:stage==='collect'?p.report:'QUEUED '+p.ticket;
   if(!qa&&!samePin(current(dir),p))throw Error();
   write(path.join(dir,stage+'.receipt.json'),{stage,batchId,assignmentId:p.assignmentId,nativeId:p.nativeId,model:p.model,ticket:p.ticket,at,
    ...(stage==='collect'?{workerProof:p.workerProof,reportHash:p.reportHash}:{}),...fixed});
   return reply({result:{content:[{type:'text',text:output}]}});
  }catch{return reply({error:{code:-32000,message:'The exact diagnostic phase is not armed or has been used.'}});}
 };
}
function fixtureFile(root,name){
 if(!['probe.txt','check-fixture.cjs'].includes(name)||!ids.samePath(fs.realpathSync.native(root),root)||fs.lstatSync(root).isSymbolicLink())throw Error('Invalid approved fixture.');
 const file=path.join(root,name),st=fs.lstatSync(file,{bigint:true});
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>8192n||!ids.samePath(fs.realpathSync.native(file),file))throw Error('Invalid approved fixture.');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)),b=Buffer.alloc(Number(st.size));
 const stamp=x=>[x.dev,x.ino,x.size,x.mtimeNs,x.ctimeNs,x.nlink].join(':');
 try{
  if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(st)||fs.readSync(fd,b,0,b.length,0)!==b.length||
     stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(st)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(st))throw Error('Fixture changed.');
  return {hash:ev.sha(b),text:b.toString('utf8')};
 }finally{fs.closeSync(fd);}
}
function permissions(qa=false){
 return [{action:'*',resource:'*',effect:'deny'},{action:qa?ev.CHECK:ev.ADVANCE,resource:'*',effect:'allow'}];
}
function profile(dir,batchId,cwd,{qa=false,nativeId,model}={}){
 assertDirectory(dir,batchId);
 if(typeof qa!=='boolean'||!nativeBinding({nativeId,model}))throw Error('Invalid broker runtime binding.');
 const server=qa?ev.QAKEY:ev.KEY;
 return {permissions:permissions(qa),
  mcp:{servers:{[server]:{type:'local',protocol:'legacy',codemode:false,cwd,
   command:[process.execPath,__filename,qa?'--serve-check':'--serve',dir,batchId,nativeId,model]}}}};
}
if(require.main===module){
 if(process.argv.length!==7||!['--serve','--serve-check'].includes(process.argv[2])||!ev.BATCH.test(process.argv[4]||''))process.exitCode=2;
 else try{
  const use=handle(process.argv[3],process.argv[4],{qa:process.argv[2]==='--serve-check',nativeId:process.argv[5],model:process.argv[6]});
  const lines=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
  lines.on('line',line=>{
   if(line.length>16384){lines.close();process.stdin.destroy();return;}
   try{const result=use(JSON.parse(line));if(result)process.stdout.write(JSON.stringify(result)+'\n');}catch{}
  });
 }catch{process.exitCode=2;}
}
module.exports={prepare,profile,permissions,unarmed,arm,receipt,handle};
