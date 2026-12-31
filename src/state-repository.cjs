'use strict';
// Low-level durable state mechanics. Domain policy is supplied by the
// composition root; callers cannot write the raw file outside a transaction.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {AsyncLocalStorage}=require('node:async_hooks');
const {DATA_DIR,STATE_PATH,LOCK_DIR}=require('./data-paths.cjs');
const {ISO,sleep}=require('./time.cjs');

function readSnapshot(){
 try{const committed=fs.readFileSync(STATE_PATH,'utf8');return {state:JSON.parse(committed),committed};}
 catch(e){if(e.code==='ENOENT')return {state:{version:4,sessions:{}},committed:null};throw e;}
}
function readState(){return readSnapshot().state;}
// Windows sharing violations (for example a concurrent reader or antivirus)
// can transiently deny atomic rename. Retry only that same prepared file while
// the caller holds the state lock. Keep this synchronous so nested state writes
// cannot interleave while waiting; never delete or truncate the existing state.
const STATE_RENAME_DELAYS_MS=[25,50,100,200,400,400,400];
function replaceStateFile(tmp){
 const sleeper=new Int32Array(new SharedArrayBuffer(4));
 for(let attempt=0;;attempt++){
  try{fs.renameSync(tmp,STATE_PATH);return;}
  catch(e){
   if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(e.code)||attempt>=STATE_RENAME_DELAYS_MS.length)throw e;
   Atomics.wait(sleeper,0,0,STATE_RENAME_DELAYS_MS[attempt]);
  }
 }
}
async function withStateLock(fn, timeoutMs=10000) {
  fs.mkdirSync(DATA_DIR,{recursive:true}); const start=Date.now();
  while (true) {
    const candidate=fs.mkdtempSync(path.join(DATA_DIR,'.state-candidate-'));
    try {
      fs.writeFileSync(path.join(candidate,'owner.txt'), `${process.pid}\n${ISO()}\n`);
      // Publish owner metadata and the lock together; a crash cannot leave a
      // newly acquired lock without its PID. Existing locks are nonempty.
      fs.renameSync(candidate,LOCK_DIR);break;
    }
    catch(e) {
      fs.rmSync(candidate,{recursive:true,force:true});
      if(!fs.existsSync(LOCK_DIR))throw e;
      // Age alone cannot prove abandonment. Serialize recovery so a competing
      // reclaimer cannot remove the next owner's lock. Missing owners fail closed.
      const recovery=LOCK_DIR+'.recovery';
      let recovering=false;
      try {
        fs.mkdirSync(recovery);recovering=true;
        const pid=Number(fs.readFileSync(path.join(LOCK_DIR,'owner.txt'),'utf8').split('\n')[0]);
        let dead=false;
        if(Number.isInteger(pid)&&pid>0){try{process.kill(pid,0);}catch(err){dead=err.code==='ESRCH';}}
        if(dead){fs.rmSync(LOCK_DIR,{recursive:true,force:true});continue;}
      }catch(err){if(!['ENOENT','EEXIST'].includes(err.code))throw err;}
      finally{if(recovering)fs.rmdirSync(recovery);}
      if(Date.now()-start>timeoutMs) throw new Error('State busy: another orchestration operation is running');
      await sleep(35 + Math.floor(Math.random()*45));
    }
  }
  try {return await fn();} finally {try {fs.rmSync(LOCK_DIR,{recursive:true,force:true});}catch {}}
}

function createStateRepository({applyPendingEnds,beforeWrite}={}){
 if(typeof applyPendingEnds!=='function'||typeof beforeWrite!=='function')
  throw new Error('State repository requires pending-end and pre-write policies');
 const stateContext=new AsyncLocalStorage();
 function writeState(context) {
  if(!context.active)throw Error('State transaction finished before nested commit');
  const st=context.state;
  beforeWrite(st);
  // Never suppress policy-driven changes; skip only identical serialized bytes
  // while the same transaction owns the lock. A missing file still gets created.
  const encoded=JSON.stringify(st,null,2);
  if(encoded===context.committed)return;
  fs.mkdirSync(DATA_DIR,{recursive:true});
  const tmp=path.join(DATA_DIR,`state-${process.pid}-${crypto.randomBytes(5).toString('hex')}.tmp`);
  fs.writeFileSync(tmp,encoded,{encoding:'utf8',flag:'wx',mode:0o600});
  try{replaceStateFile(tmp);}catch(e){try{fs.rmSync(tmp,{force:true});}catch{}throw e;}
  context.committed=encoded;
 }
 async function withState(fn, timeoutMs=10000) {
   const held=stateContext.getStore();
   if(held?.active){const result=await fn(held.state);writeState(held);return result;}
   return withStateLock(async ()=>{
     const context={...readSnapshot(),active:true},state=context.state;
     try{
       applyPendingEnds(state);
       const result=await stateContext.run(context,()=>fn(state));
       applyPendingEnds(state);writeState(context);return result;
     }finally{
       // Async resources may inherit this context after its lock is released.
       // They must acquire fresh state, not commit a stale unlocked object.
       context.active=false;context.state=null;context.committed=null;
     }
   },timeoutMs);
 }
 return {readState,withState,withStateLock};
}
module.exports={readState,withStateLock,createStateRepository};
