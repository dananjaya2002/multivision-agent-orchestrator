'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),p=require('node:path').win32;
const terminal=require('../src/setup/capability-edit-terminal.cjs');
const id='abcd012345',owner='reviewed-owner',stamp='a'.repeat(64),fingerprint='b'.repeat(64),binary='C:\\Native\\Herdr\\herdr.exe';
const socket='C:\\Native\\Herdr\\sessions\\mv-edit-'+id+'\\herdr.sock';
const nonce='a'.repeat(48),now=200;
const active={schema:1,runId:id,ownerId:owner,nonce,plan:{issued:20,workspace:{path:'C:\\Private\\workspace',id:1},selected:{model:'localtrial/qwen3-instruct-4b',fingerprint}}};
const sidecar={schema:1,runId:id,nonce,socket,binary,stamp,pid:101,publishedAt:50};
const row={ownerId:owner,runtime:'opencode',capability:'edit',executionPath:'managed-worker',version:'capability-check-v2:managed-opencode-owned-edit-v1',model:active.plan.selected.model,runtimeFingerprint:fingerprint,
 latest:{taskId:id,deadline:1000}};
function named(overrides={}){
 const state={dashboardCapabilityChecks:[row]};
 return terminal.read({data:'C:\\Private',ownerId:owner,runId:id,state,now,...overrides.input},{
  reservation:(_data,who)=>who===owner?active:null,root:()=>'C:\\Private\\capability-edit-'+id,
  readRecord:()=>sidecar,stampBinary:()=>stamp,live:pid=>pid===101,workspace:()=>({approved:true,workspacePath:active.plan.workspace.path}),
  identities:{directory:path=>({path,id:1}),equal:(a,b)=>a.path===b.path&&a.id===b.id},...overrides.deps
 });
}
test('terminal status requires exact owner, active recorded run, private reservation and endpoint',()=>{
 assert.equal(named()?.socket,socket);
 assert.equal(named({input:{ownerId:'foreign'}}),null);
 assert.equal(named({input:{runId:'1234567890'}}),null);
 assert.equal(named({input:{state:{dashboardCapabilityChecks:[{...row,latest:{...row.latest,finishedAt:'done'}}]}}}),null);
 assert.equal(named({deps:{readRecord:()=>({...sidecar,socket:'C:\\Native\\Herdr\\herdr.sock'})}}),null);
 assert.equal(named({deps:{readRecord:()=>({...sidecar,nonce:'other'})}}),null);
 assert.equal(named({deps:{live:()=>false}}),null);
 assert.equal(named({deps:{stampBinary:()=>null}}),null);
});
const localApp='C:\\Owner\\AppData\\Local', wt=p.join(localApp,'Microsoft','WindowsApps','wt.exe');
const helper=require.resolve('../dashboard/open-herdr.cjs');
function app({live=()=>sidecar,reported=()=>socket,build,focus,stat}={}){
 const interactions=[];
 const api=terminal.create({data:'C:\\Private',platform:'win32',readState:()=>({}),now:()=>now,env:{LOCALAPPDATA:localApp,HERDR_SESSION:'not-test',HERDR_SOCKET_PATH:'C:\\Default\\herdr.sock'},
  readBinding:({ownerId,runId})=>ownerId===owner&&(!runId||runId===id)?live():null,
  run:async(exe,args,options)=>{
   interactions.push(['probe',exe,args]);
   assert.equal(exe,binary);assert.equal(options.env.HERDR_SESSION,undefined);assert.equal(options.env.HERDR_SOCKET_PATH,socket);
   if(args[0]==='--version')return 'herdr 0.9.5';
   assert.deepEqual(args,['status','server','--json']);
   return JSON.stringify({status:'running',running:true,compatible:true,endpoint_compatible:true,socket:reported()});
  },
  prepare:async options=>{
   assert.equal(options.env.HERDR_SOCKET_PATH,socket);
   return build?.()??{terminal:wt,session:{socket,binary,node:process.execPath,helper},
    args:['--window','new','new-tab',process.execPath,helper,binary,socket]};
  },
  launch:async plan=>interactions.push(['launch',plan.terminal,plan.args]),
  focus:async(plan,options)=>{interactions.push(['focus',options.inspect===true]);return focus?.(options)??(options.inspect?'match':'focused');},
  stat:stat??(()=>({isFile:()=>true}))
 });
 return {api,interactions};
}
test('first gesture attaches only the verified client; subsequent click refocuses its exact verified window',async()=>{
 const {api,interactions}=app();
 assert.deepEqual(api.status(owner),{runId:id});
 assert.equal(api.status('foreign'),null);
 assert.equal((await api.open('foreign',id)).opened,false);
 assert.equal((await api.open(owner,'1234567890')).opened,false);
 assert.equal((await api.open(owner,id)).opened,true);
 assert.equal((await api.open(owner,id)).opened,true);
 assert.equal(interactions.filter(x=>x[0]==='launch').length,1);
 assert.deepEqual(interactions.filter(x=>x[0]==='focus'),[['focus',true],['focus',false]]);
 assert.deepEqual(interactions.find(x=>x[0]==='launch')[2],['--window','new','new-tab',process.execPath,helper,binary,socket]);
});
test('endpoint substitution or unknown refocus can never open another test client',async()=>{
 let online=socket,exact=sidecar;
 const x=app({reported:()=>online,live:()=>exact,focus:()=>'unverified'});
 assert.equal((await x.api.open(owner,id)).opened,true);
 assert.equal((await x.api.open(owner,id)).opened,false);
 assert.equal(x.interactions.filter(y=>y[0]==='launch').length,1);
 online='C:\\Default\\herdr.sock';
 assert.equal((await x.api.open(owner,id)).opened,false);
 exact=null;
 assert.equal(x.api.status(owner),null);
 assert.equal((await x.api.open(owner,id)).opened,false);
});
test('re-probes a live endpoint after building the terminal plan and refuses injected commands',async()=>{
 let hits=0;
 const x=app({reported:()=>++hits<2?socket:'C:\\Other\\herdr.sock'});
 assert.equal((await x.api.open(owner,id)).opened,false);
 assert.equal(x.interactions.some(a=>a[0]==='launch'),false);
 const y=app({build:()=>({terminal:wt,session:{socket,binary,node:process.execPath,helper},args:['powershell','-Command','unrelated']})});
 assert.equal((await y.api.open(owner,id)).opened,false);
 assert.equal(y.interactions.some(a=>a[0]==='launch'),false);
});
