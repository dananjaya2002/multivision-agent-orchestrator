'use strict';
// This module only admits a headless owner after a private one-time launch
// receipt and inherited IPC prove the reviewed interactive parent.
const c=require('../common.cjs');
const storeApi=require('./dashboard-background-store.cjs');
let admitted=null;
function admittedOwner(options){return admitted?.options===options;}
const admission=require('./dashboard-owner-admission.cjs');
async function accept(key,nonce){
 const store=storeApi.createStore(c),grant=store.read(key,'launch');
 const g=grant?.value;
 if(!process.connected||!g||g.nonce!==nonce||g.parentPid!==process.ppid||
   g.parentStamp!==storeApi.inspectProcess(process.ppid)||Date.now()>g.deadline||
   g.deadline-Date.now()>120000||!['unbound','overview','edit','preview'].includes(g.scope?.mode))throw storeApi.invalid();
 storeApi.verifyScope(c,g.scope,key);
 if(storeApi.hash(require('node:fs').readFileSync(c.CONFIG_PATH).toString('utf8'))!==g.configRevision)throw storeApi.invalid();
 const options={ownerMode:g.scope.mode,...g.scope.project&&{ownerProject:g.scope.project,credentialFile:g.scope.credential}};
 // Consuming the grant uses an exclusive private ready receipt, never a flag in
 // the child's environment. The parent owns the launch record until ready.
 if(store.read(key,'ready'))throw storeApi.invalid();
 const stamp=storeApi.inspectProcess(process.pid);
 if(!stamp.startsWith(process.pid+':'))throw storeApi.invalid();
 let ready,requestId=null,closing=false,controller;
 const probeKey=require('node:crypto').randomBytes(32).toString('hex');
 const seen=new Set();
 const herdr=g.scope.mode==='preview'?null:require('./herdr-lifecycle.cjs').createHerdrLifecycle({
  ensureIdle:async()=>{
   await require('./setup-lifecycle.cjs').ensureIdle();
   const state=c.readState();require('./removal-preparation.cjs').assertCompatibilityIdle(state);
   const entries=require('./integration-blockers.cjs').recordedSessions(state,c.runnerActive);
   if(!entries||entries.some(row=>row.reasons.length))throw Error('Herdr has retained or unverified work.');
   // Treat any other process using the installation as a possible consumer,
   // excluding only the reviewed CLI that is currently awaiting this stop.
   const rows=await require('./package-process-inventory.cjs').packageProcessInventory(c.ROOT);
   if(!controller||rows.some(row=>row.pid!==controller.pid||row.reason!=='package_path_match')||
      storeApi.inspectProcess(controller.pid)!==controller.stamp)throw Error('Other or unverified MultiVision processes may use Herdr.');
   // Other installations may share the same default Herdr socket while having
   // a different package path. Shared owner-control receipts provide an
   // additional conservative fence, including older foreground dashboards.
   const fs=require('node:fs'),path=require('node:path');
   if(store.keys().some(other=>other!==key))throw Error('Other dashboard receipts may use Herdr.');
   const control=require('./dashboard-control.cjs').createDashboardControl({data:c.DATA_DIR,root:c.ROOT,owner:c.localOwnerId()});
   const enrolled=control.review([{pid:process.pid,reason:'package_path_match'}]).eligible;
   if(enrolled.length!==1||fs.readdirSync(path.join(c.DATA_DIR,'dashboard-control')).some(name=>name!==enrolled[0].id+'.json'))throw Error('Other or unverified dashboard controls may use Herdr.');
  }
 });
 options.herdrLifecycle=herdr;
 admission.admit(g.scope.mode);
 admitted={options,probe(nonce){return ready&&/^[a-f0-9]{64}$/.test(nonce||'')?require('node:crypto').createHmac('sha256',probeKey).update(g.id+':'+nonce).digest('hex'):null;},async onReady({port,token,server,mayClose,close}){
   try{
    const startup=g.scope.mode==='preview'?{action:'not-requested'}:await herdr.start().catch(()=>({action:'unverified'}));
    ready=store.write(key,'ready',{schema:1,key,id:g.id,pid:process.pid,stamp,scope:g.scope,port,token,probeKey,herdrStartup:startup.action});
    const poll=setInterval(async()=>{
     if(closing)return;
     let req;
     try{req=store.read(key,'stop')?.value;}catch{return;}
     if(!req||req.id!==g.id||req.revision!==ready.digest||!storeApi.idOk(req.requestId)||typeof req.stopHerdr!=='boolean'||seen.has(req.requestId))return;
     if(seen.size>=128)return;
     seen.add(req.requestId);
     closing=true;requestId=req.requestId;
     let result;
     try{
      storeApi.verifyScope(c,g.scope,key);
      const current=store.read(key,'ready');
      if(current?.pin!==ready.pin||current.digest!==ready.digest||storeApi.inspectProcess(req.requesterPid)!==req.requesterStamp||!mayClose())throw Error('busy');
      controller={pid:req.requesterPid,stamp:req.requesterStamp};
      // Gate incoming mutations and periodic cleanup before owner state is
      // reread. The native Herdr stop performs its own locked idle recheck.
      result=await close(req.stopHerdr?async()=>herdr?.stopOwnedIdle({verifyNativeOwner:true})??{action:'kept'}:null);
     }catch{result={closed:false,herdr:{action:'kept'}};}
     // A failed receipt write after close must never become a second
     // acknowledgement claiming refusal. The requester sees an unknown result.
     try{writeOutcome(result?.closed?'stopped':'refused',result?.herdr?.action||'kept');}catch{return;}
     if(!result?.closed)closing=false;
    },1000);poll.unref();
    function writeOutcome(state,herdrAction){
     if(store.read(key,'outcome'))return;
     store.write(key,'outcome',{schema:1,key,id:g.id,requestId,state,herdrAction});
    }
    server.once('close',()=>{clearInterval(poll);herdr?.close();if(!requestId)try{writeOutcome('stopped','kept');}catch{}});
    process.send({id:g.id,ready:true},()=>{if(process.connected)process.disconnect();});
   }catch{
    server.close();process.exitCode=1;
    if(process.connected)process.disconnect();
   }
 }};
 return options;
}
module.exports={accept,admittedOwner,probe:nonce=>admitted?.probe(nonce),onReady:options=>admittedOwner(options)?admitted.onReady:null};
