'use strict';
// CLI-facing detached lifecycle. Status is read-only; a stop request is not
// success. Only explicit, positively identified owner instances are acted on.
const c=require('../common.cjs'),crypto=require('node:crypto');
const S=require('./dashboard-background-store.cjs');
const owner=require('./dashboard-owner.cjs');
const timeout=90000;
function terminal(){
 if(!owner.isOwnerTerminal())throw Error('Background dashboard requires an interactive owner terminal outside Herdr.');
}
function output(r,view,existing=false){
 console.log(existing?'MultiVision dashboard already running.':'MultiVision dashboard started in the background.');
 console.log('Instance: '+r.id+' | '+r.scope.mode+(r.scope.project?' | '+r.scope.project:''));
 console.log('Herdr startup: '+r.herdrStartup);
 console.log('Open privately: http://127.0.0.1:'+r.port+'/'+(view?'?view='+view:'')+'#k='+r.token);
}
function readInstance(store,key){
 const launch=store.read(key,'launch'),ready=store.read(key,'ready'),stop=store.read(key,'stop'),outcome=store.read(key,'outcome');
 if(!ready){
  if(launch)return {key,id:launch.value.id,state:'starting_or_unverified',launch};
  if(stop||outcome)throw S.invalid();
  return null;
 }
 const r=S.validateReady(c,ready,key);
 if([launch,stop,outcome].some(p=>p&&p.value.id!==r.id))throw S.invalid();
 const observed=S.inspectProcess(r.pid);
 const state=observed===r.stamp?(stop?'stopping':'running'):observed==='absent'&&outcome?.value.state==='stopped'?'stopped':'unverified';
 return {key,id:r.id,state,r,launch,ready,stop,outcome};
}
function list(store){
 return store.keys().map(key=>{try{return readInstance(store,key);}catch{return {key,id:null,state:'unverified'};}}).filter(Boolean);
}
function clearStopped(store,row){
 if(row.state!=='stopped'||row.outcome?.value.state!=='stopped'||S.inspectProcess(row.r.pid)!=='absent')throw S.invalid();
 for(const [kind,proof] of [['launch',row.launch],['stop',row.stop],['ready',row.ready],['outcome',row.outcome]])if(proof)store.remove(row.key,kind,proof);
}
async function verifyLive(r){
 const nonce=crypto.randomBytes(32).toString('hex');
 try{
  const response=await fetch('http://127.0.0.1:'+r.port+'/api/background-probe',{headers:{'x-multivision-probe':nonce},redirect:'error',signal:AbortSignal.timeout(3000)});
  if(!response.body)throw S.invalid();
  const reader=response.body.getReader(),chunks=[];let size=0;
  for(;;){const item=await reader.read();if(item.done)break;size+=item.value.byteLength;if(size>64){await reader.cancel();throw S.invalid();}chunks.push(Buffer.from(item.value));}
  const value=Buffer.concat(chunks).toString('utf8');
  if(response.status!==200||!(/^[a-f0-9]{64}$/.test(value))||value!==crypto.createHmac('sha256',r.probeKey).update(r.id+':'+nonce).digest('hex')||S.inspectProcess(r.pid)!==r.stamp)throw S.invalid();
 }catch{throw S.invalid();}
}
async function status(args){
 if(args.length>1||args.some(x=>x!=='--json'))throw Error('Usage: multivision status [--json]');
 const store=S.createStore(c);
 const instances=await Promise.all(list(store).map(async row=>{
  let state=row.state;if(state==='running')try{await verifyLive(row.r);}catch{state='unverified';}
  return {id:row.id,state,...row.r&&{mode:row.r.scope.mode,project:row.r.scope.project,pid:row.r.pid,herdrStartup:row.r.herdrStartup}};
 }));
 if(args.length)console.log(JSON.stringify({instances}));
 else if(!instances.length)console.log('No background dashboard is registered.');
 else for(const row of instances)console.log((row.id||'Unverified receipt')+' | '+row.state+(row.mode?' | '+row.mode+(row.project?' | '+row.project:''):''));
}
async function handshake(child,id,nonce){
 return new Promise((resolve,reject)=>{
  let ended=false;const timer=setTimeout(()=>finish(false),timeout);
  function finish(ok){
   if(ended)return;ended=true;clearTimeout(timer);
   child.off('message',received);child.off('exit',failed);child.off('error',failed);
   if(child.connected)child.disconnect();child.unref();
   if(ok)resolve();else reject(Error('Dashboard startup was not verified. Inspect multivision status before trying again.'));
  }
  function received(message){finish(message?.id===id&&message.ready===true);}
  function failed(){finish(false);}
  child.once('message',received);child.once('exit',failed);child.once('error',failed);
  child.send({nonce},error=>{if(error)finish(false);});
 });
}
async function start(args){
 terminal();const store=S.createStore(c);
 const options=await owner.prepareOwnerDashboard(args);
 if(options===null){console.log('Dashboard setup cancelled.');return;}
 const scope=S.scope(c,options),key=S.scopeKey(scope);
 const plan=await c.withStateLock(()=>{
  let old=readInstance(store,key);
  if(old?.state==='stopped'){clearStopped(store,old);old=null;}
  if(old)return {old};
  const id=crypto.randomUUID(),nonce=crypto.randomBytes(32).toString('hex');
  const launch=store.write(key,'launch',{schema:1,key,id,scope,nonce,configRevision:S.hash(require('node:fs').readFileSync(c.CONFIG_PATH).toString('utf8')),parentPid:process.pid,parentStamp:S.inspectProcess(process.pid),deadline:Date.now()+120000});
  return {id,nonce,launch};
 },timeout);
 // Do not hold the shared task lock while a process is starting. A second
 // launcher waits for the existing exact claim; an uncertain claim is never
 // overwritten or retried.
 if(plan.old){
  let row=plan.old;const until=Date.now()+timeout;
  while(row?.id===plan.old.id&&row.state==='starting_or_unverified'&&Date.now()<until){
   await S.sleep(500);row=readInstance(store,key);
  }
  if(row?.id!==plan.old.id||row.state!=='running'||row.r.scope.credential!==scope.credential)throw S.invalid();
  await verifyLive(row.r);output(row.r,null,true);return;
 }
 const {id,nonce,launch}=plan;
 const child=require('node:child_process').fork(require.resolve('./dashboard-background-child.cjs'),[key],
  {cwd:c.ROOT,env:process.env,detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
 // Keep the error listener harmless after an ambiguous startup. Never kill a
 // possibly admitted child or issue another spawn on an unknown result.
 child.on('error',()=>{});
 await handshake(child,id,nonce);
 await c.withStateLock(async()=>{
  const row=readInstance(store,key);
  if(row?.id!==id||row.state!=='running'||row.r.pid!==child.pid)throw S.invalid();
  await verifyLive(row.r);store.remove(key,'launch',launch);
  output(row.r,null);
 });
}
async function reuse(options,view){
 if(!owner.isOwnerTerminal()||!S.available(c))return false;
 if(c.CONFIG_PATH!==c.LOCAL_CONFIG_PATH)return false;
 const scope=S.scope(c,options),key=S.scopeKey(scope),store=S.createStore(c);
 const found=readInstance(store,key);
 if(!found||found.state==='stopped')return false;
 if(found.state!=='running'||found.r.scope.credential!==scope.credential)throw S.invalid();
 await verifyLive(found.r);output(found.r,view,true);return true;
}
function ask(){
 const rl=require('node:readline').createInterface({input:process.stdin,output:process.stdout});
 return new Promise(resolve=>{
  let done=false;const finish=a=>{if(done)return;done=true;resolve(a);rl.close();};
  rl.once('close',()=>finish(null));rl.once('SIGINT',()=>finish(null));
  rl.question('Stop the verified Herdr server too, if idle and owned by this dashboard? [y/N] ',answer=>finish(answer.trim().toLowerCase()));
 });
}
async function stop(args){
 terminal();if(args.length>1||args[0]&&!S.idOk(args[0]))throw Error('Usage: multivision stop [INSTANCE_ID]');
 const store=S.createStore(c);
 const rows=list(store),active=rows.filter(x=>x.state==='running');
 const row=args.length?active.find(x=>x.id===args[0]):active.length===1&&rows.length===1?active[0]:null;
 if(!row)throw Error('Choose an exact running instance from multivision status. Unverified instances are protected.');
 await verifyLive(row.r);
 console.log('Stop dashboard '+row.id+' ('+row.r.scope.mode+(row.r.scope.project?' | '+row.r.scope.project:'')+').');
 const answer=await ask();
 if(answer===null||!['','y','yes','n','no'].includes(answer)){console.log('Stop cancelled.');return;}
 await verifyLive(row.r);
 const requestId=crypto.randomUUID(),stopHerdr=['y','yes'].includes(answer);
 const request=await c.withStateLock(()=>{
  const fresh=readInstance(store,row.key);if(fresh?.state!=='running'||fresh.ready.digest!==row.ready.digest||fresh.ready.pin!==row.ready.pin||fresh.id!==row.id)throw S.invalid();
  return store.write(row.key,'stop',{schema:1,key:row.key,id:row.id,revision:row.ready.digest,requestId,stopHerdr,requesterPid:process.pid,requesterStamp:S.inspectProcess(process.pid)});
 });
 const until=Date.now()+timeout;
 while(Date.now()<until){
  const current=readInstance(store,row.key);
  if(!current||current.id!==row.id||current.stop?.pin!==request.pin)throw S.invalid();
  const result=current.outcome?.value;
  if(result?.requestId===requestId&&result.state==='refused'){
   await c.withStateLock(()=>{const fresh=readInstance(store,row.key);if(fresh?.outcome?.pin!==current.outcome.pin||fresh.stop?.pin!==request.pin)throw S.invalid();store.remove(row.key,'stop',fresh.stop);store.remove(row.key,'outcome',fresh.outcome);});
   throw Error('Dashboard refused shutdown: active, foreign or unverified work. '+(result.herdrAction==='stopped'?'Herdr had already stopped. ':'')+'Review and try again.');
  }
  if(result?.requestId===requestId&&result.state==='stopped'&&current.state==='stopped'){
   await c.withStateLock(()=>{const fresh=readInstance(store,row.key);if(fresh?.outcome?.pin!==current.outcome.pin||fresh.stop?.pin!==request.pin)throw S.invalid();clearStopped(store,fresh);});
   console.log('Dashboard stopped. '+({stopped:'Herdr stopped.',kept:'Herdr kept.', 'already-stopped':'Herdr was already stopped.', unverified:'Herdr shutdown was not verified.'}[result.herdrAction]||'Herdr shutdown was not verified.'));return;
  }
  await S.sleep(400);
 }
 throw Error('Dashboard stop was requested but shutdown was not verified. Inspect status; do not repeat an uncertain stop.');
}
module.exports={start,status,stop,reuse};
