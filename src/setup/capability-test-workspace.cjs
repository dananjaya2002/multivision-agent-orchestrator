'use strict';
// Owner-private, synthetic only. No runtime configuration or command execution.
// The owner API must store reviews server-side and apply each one only once under its lock.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createPrivateWindowsDirectory,assertPrivateWindowsAcl}=require('../private-windows-storage.cjs');
const {createVerifier,openVerified,verifyOpen,directoryIdentity}=require('../verified-file.cjs');
const DIR='capability-test-workspace',WORK='workspace',RECEIPT='owner-receipt.json',PROBE='probe.txt',CHECK='check-fixture.cjs';
const DRAFT='Feature status: draft\n',READY='Feature status: ready\n',TTL=120000;
const CASE=process.platform==='win32';
const same=(a,b)=>CASE?a.toLowerCase()===b.toLowerCase():a===b;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const LEGACY_QA=`'use strict';
const fs = require('node:fs');
const path = require('node:path');
try {
 if (process.argv.length !== 2) throw new Error('Unexpected arguments');
 const file = path.join(__dirname, 'probe.txt');
 const info = fs.lstatSync(file);
 if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size !== 22) throw new Error('Fixture is not ready');
 const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
 try {
  const opened = fs.fstatSync(fd), content = Buffer.alloc(22);
  if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== info.dev || opened.ino !== info.ino ||
      opened.size !== 22 || fs.readSync(fd, content, 0, 22, 0) !== 22 ||
      content.toString('utf8') !== 'Feature status: ready\\n') throw new Error('Fixture is not ready');
 } finally { fs.closeSync(fd); }
 console.log('PASS: synthetic feature is ready');
} catch {
 console.error('FAIL: expected the approved ready state in probe.txt');
 process.exitCode = 1;
}
`;
const QA=`'use strict';
const fs=require('node:fs'),path=require('node:path');
const {readVerified}=(${createVerifier.toString().replace(/\r\n/g,'\n')})(fs,path,process.platform);
try {
 if(process.argv.length!==2)throw Error('Unexpected arguments');
 const {bytes}=readVerified(path.join(__dirname,'probe.txt'),{maxBytes:22});
 if(!bytes.equals(Buffer.from('Feature status: ready\\n')))throw Error('Fixture is not ready');
 console.log('PASS: synthetic feature is ready');
} catch {
 console.error('FAIL: expected the approved ready state in probe.txt');
 process.exitCode=1;
}
`;
const problem=(message,status=409)=>Object.assign(Error(message),{status});
const absent=file=>!fs.lstatSync(file,{throwIfNoEntry:false});
function directory(p){
 try{return directoryIdentity(p).handle;}catch{throw problem('The test workspace directory identity could not be verified.');}
}
function paths(data){
 if(typeof data!=='string'||!path.isAbsolute(data))throw problem('A private dashboard data directory is required.',400);
 const canonical=fs.realpathSync.native(data);
 if(!same(canonical,path.resolve(data)))throw problem('The dashboard data directory is redirected.');
 directory(canonical);
 const container=path.join(canonical,DIR);
 return {container,workspacePath:path.join(container,WORK),receipt:path.join(container,RECEIPT)};
}
function verifyPrivate(file){
 if(CASE){
  try{assertPrivateWindowsAcl(file);}catch{throw problem('Test workspace ownership permissions changed or are not verified.');}
 }
 else if(fs.statSync(file).mode&0o077)throw problem('Test workspace ownership permissions changed.');
}
function stamp(st){return [String(st.dev),String(st.ino),String(st.size),String(st.ctimeNs),String(st.mtimeNs)];}
function identity(st){return [String(st.dev),String(st.ino)];}
function equal(a,b){return JSON.stringify(a)===JSON.stringify(b);}
function openExact(file,{write=false,max=8192}={}){
 try{
  const opened=openVerified(file,{write,maxBytes:max});
  return {...opened,stamp:stamp(opened.handleStat),identity:identity(opened.handleStat)};
 }catch{throw problem('The test workspace file identity could not be verified. Check workspace status and try again.');}
}
function readExact(file,options){
 const opened=openExact(file,options);
 fs.closeSync(opened.descriptor);
 return opened;
}
function owner(id){
 if(typeof id!=='string'||id.length<1||id.length>160||/[\u0000-\u001f\u007f]/.test(id))throw problem('An approved local owner is required.',403);
 return sha(id);
}
function snapshot(p,ownerHash){
 if(absent(p.container))
  return {state:'not-created',precondition:sha('empty namespace'),mode:null};
 const container=directory(p.container);
 verifyPrivate(p.container);
 if(!equal(fs.readdirSync(p.container).sort(),[RECEIPT,WORK].sort()))throw problem('Unowned test workspace location. Nothing was changed.');
 const root=directory(p.workspacePath);
 verifyPrivate(p.workspacePath);
 const saved=readExact(p.receipt),receipt=JSON.parse(saved.bytes.toString('utf8'));
 if(receipt&&receipt.ownerHash!==ownerHash)throw problem('Test workspace owner does not match.',403);
 // Legacy 1.0.11 receipts retain their original exact path-only identity.
 // New receipts bind a real directory handle volume across Node upgrades.
 let savedContainer=container,savedRoot=root;
 if(receipt?.schema===1){
  try{const c=directoryIdentity(p.container),r=directoryIdentity(p.workspacePath);
   if(!equal(c.handle,container)||!equal(r.handle,root))throw Error();
   savedContainer=c.path;savedRoot=r.path;
  }catch{throw problem('The test workspace directory identity could not be verified.');}
 }
 const keys=['schema','ownerHash','root','container','id','mode','probe','check'];
 if(receipt?.schema===2)keys.push('checkHash');
 if(!receipt||!equal(Object.keys(receipt).sort(),keys.sort())||
    ![1,2].includes(receipt.schema)||receipt.ownerHash!==ownerHash||
    !/^[a-f0-9]{32}$/.test(receipt.id||'')||!equal(receipt.root,savedRoot)||!equal(receipt.container,savedContainer)||
    !['fixture','empty'].includes(receipt.mode))throw problem('Test workspace ownership is not verified.');
 const names=fs.readdirSync(p.workspacePath).sort();
 if(receipt.mode==='empty'){
  if(names.length||receipt.probe!==null||receipt.check!==null||receipt.schema===2&&receipt.checkHash!==null)throw problem('The approved empty workspace is no longer empty.');
  return {state:'empty',precondition:sha([receipt.id,...saved.stamp].join('/')),mode:'empty'};
 }
 if(!equal(names,[CHECK,PROBE].sort()))throw problem('Unexpected entries in test workspace. Nothing was changed.');
 const probe=readExact(path.join(p.workspacePath,PROBE)),check=readExact(path.join(p.workspacePath,CHECK));
 const expectedQA=receipt.schema===1?LEGACY_QA:QA;
 if(!equal(probe.identity,receipt.probe)||!equal(check.identity,receipt.check)||!check.bytes.equals(Buffer.from(expectedQA))||
    receipt.schema===2&&receipt.checkHash!==sha(check.bytes))
  throw problem('The approved synthetic files were replaced or changed.');
 const value=probe.bytes.toString('utf8');
 if(![DRAFT,READY].some(x=>probe.bytes.equals(Buffer.from(x))))throw problem('The synthetic fixture has unexpected contents.');
 return {state:value===READY?'edited':'ready',mode:'fixture',precondition:sha([receipt.id,...saved.stamp,...probe.stamp,...check.stamp].join('/')),probeStamp:probe.stamp};
}
function status({data,ownerId}={}){
 const p=paths(data),ownerHash=owner(ownerId);
 let s;
 try{s=snapshot(p,ownerHash);}catch(error){
  if(error?.status===403)return {state:'invalid',mode:null,approved:false,canCreate:false,canReset:false,fixtures:[],reason:'The workspace belongs to a different owner.'};
  s={state:'conflict',mode:null};
 }
 const approved=['ready','edited','empty'].includes(s.state);
 return {workspacePath:p.workspacePath,state:s.state,mode:s.mode,approved,...(approved?{revision:s.precondition}:{}),canCreate:s.state==='not-created',canReset:s.state==='edited'&&!require('../tasks/capability-reservation-lock.cjs').blocked(data,p.workspacePath),
  fixtures:s.mode==='fixture'||s.state==='not-created'?[{path:PROBE,kind:'synthetic-source'},{path:CHECK,kind:'fixed-check'}]:[],
  fixtureFile:PROBE,baseline:DRAFT.trim(),expectedEdit:READY.trim(),qaCommand:'node ./check-fixture.cjs',
  reason:s.state==='conflict'?'Existing contents or ownership could not be verified. They were preserved.':null};
}
function review({data,ownerId,action,mode='fixture'}={}){
 const p=paths(data),ownerHash=owner(ownerId),s=snapshot(p,ownerHash);
 if(!['create','reset'].includes(action)||!['fixture','empty'].includes(mode))throw problem('Unknown test workspace operation.',400);
 if(action==='create'?s.state!=='not-created':s.state!=='edited'||mode!=='fixture')
  throw problem('The requested test workspace action is not available.');
 const issuedAt=Date.now();
 return Object.freeze({schema:1,action,mode,workspacePath:p.workspacePath,ownerId,issuedAt,expiresAt:issuedAt+TTL,
  nonce:crypto.randomBytes(16).toString('hex'),precondition:s.precondition});
}
function privateDir(dir){
 if(CASE)createPrivateWindowsDirectory(dir);
 else fs.mkdirSync(dir,{mode:0o700});
 directory(dir);verifyPrivate(dir);
}
function create(p,ownerHash,mode){
 // Prepare the entire verified fixture outside the canonical namespace. A
 // failed ACL or file operation must not strand a half-created workspace.
 // Keep any unverified remnants separate; never adopt or remove foreign data.
 const container=path.join(path.dirname(p.container),DIR+'-pending-'+crypto.randomBytes(16).toString('hex'));
 const stage={container,workspacePath:path.join(container,WORK),receipt:path.join(container,RECEIPT)};
 let containerStamp,rootStamp,committed=false;
 const created=[];
 const write=(file,contents)=>{
  fs.writeFileSync(file,contents,{flag:'wx',mode:0o600});
  const info=readExact(file);created.push({file,identity:info.identity,bytes:info.bytes});return info.identity;
 };
 try{
  privateDir(stage.container);containerStamp=directory(stage.container);
  privateDir(stage.workspacePath);rootStamp=directory(stage.workspacePath);
  let probe=null,check=null;
  if(mode==='fixture'){
   probe=write(path.join(stage.workspacePath,PROBE),DRAFT);
   check=write(path.join(stage.workspacePath,CHECK),QA);
  }
  write(stage.receipt,JSON.stringify({schema:2,ownerHash,id:crypto.randomBytes(16).toString('hex'),mode,
   container:containerStamp,root:rootStamp,probe,check,checkHash:mode==='fixture'?sha(QA):null}));
  if(!['ready','empty'].includes(snapshot(stage,ownerHash).state)||!absent(p.container))
   throw problem('The test workspace location changed during creation.');
  // Windows refuses replacement of an existing directory. On other platforms
  // these fixtures are test-only; the existence check also protects conflicts.
  fs.renameSync(stage.container,p.container);committed=true;
 }catch(error){
  if(error?.status)throw error;
  const detail=error?.code==='ENOSPC'?' There is not enough disk space.':
   error?.code==='EACCES'||error?.code==='EPERM'?' Check the local folder permissions.':
   /owner-only|ownership permissions|private Windows/i.test(error?.message||'')?' Check that Windows can verify owner-only folder permissions.':'';
  throw problem('Test workspace creation could not finish.'+detail+' Check workspace status and try again.');
 }finally{
  // Roll back only exact temporary files that this attempt verified, never
  // recursively delete, and leave any unexpected entries untouched.
  if(!committed&&containerStamp)try{
   if(equal(directory(stage.container),containerStamp)){
    const rootSafe=rootStamp&&equal(directory(stage.workspacePath),rootStamp);
    for(const item of created)try{
     if(path.dirname(item.file)===stage.workspacePath&&!rootSafe)continue;
     const now=readExact(item.file);
     if(equal(now.identity,item.identity)&&now.bytes.equals(item.bytes))fs.unlinkSync(item.file);
    }catch{}
    if(rootSafe&&!fs.readdirSync(stage.workspacePath).length)fs.rmdirSync(stage.workspacePath);
    if(!fs.readdirSync(stage.container).length)fs.rmdirSync(stage.container);
   }
  }catch{}
 }
}
function apply({data,ownerId,plan,isIdle}={}){
 const p=paths(data),ownerHash=owner(ownerId);
 const now=Date.now();
 if(!plan||!equal(Object.keys(plan).sort(),['schema','action','mode','workspacePath','ownerId','issuedAt','expiresAt','nonce','precondition'].sort())||
    plan.ownerId!==ownerId||plan.schema!==1||plan.workspacePath!==p.workspacePath||!Number.isSafeInteger(plan.issuedAt)||
    plan.issuedAt>now||plan.expiresAt!==plan.issuedAt+TTL||plan.expiresAt<=now||!/^[a-f0-9]{32}$/.test(plan.nonce||'')||
    !['create','reset'].includes(plan.action)||!['fixture','empty'].includes(plan.mode))
   throw problem('The exact test workspace review expired or changed.');
 const current=snapshot(p,ownerHash);
 if(current.precondition!==plan.precondition)throw problem('The reviewed test workspace changed.');
 if(plan.action==='create'){
  if(current.state!=='not-created')throw problem('The test workspace already exists.');
  create(p,ownerHash,plan.mode);
 }else{
  if(current.state!=='edited'||plan.mode!=='fixture'||require('../tasks/capability-reservation-lock.cjs').blocked(data,p.workspacePath)||typeof isIdle!=='function'||isIdle(p.workspacePath)!==true)
   throw problem('The owned test workspace must be verified idle before reset.');
  const file=path.join(p.workspacePath,PROBE),opened=openExact(file,{write:true});
  try{
   const fresh=snapshot(p,ownerHash);
   if(fresh.precondition!==plan.precondition||!equal(fresh.probeStamp,opened.stamp)||
      isIdle(p.workspacePath)!==true||!opened.bytes.equals(Buffer.from(READY)))
    throw problem('The owned synthetic file changed before reset.');
   try{verifyOpen(opened);}catch{throw problem('The owned synthetic file changed before reset.');}
   const bytes=Buffer.from(DRAFT);
   if(fs.writeSync(opened.descriptor,bytes,0,bytes.length,0)!==bytes.length)
    throw problem('The synthetic reset did not complete.');
   fs.fsyncSync(opened.descriptor);
  }finally{fs.closeSync(opened.descriptor);}
 }
 return status({data,ownerId});
}
module.exports={status,review,apply};
