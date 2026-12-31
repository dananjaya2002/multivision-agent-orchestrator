'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

const temp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-ceo-ownership-'));
const cwd=path.join(temp,'project');
fs.mkdirSync(cwd);
process.env.HSO_TEST_MODE='1';
process.env.HSO_CONFIG=path.join(temp,'config.json');
process.env.HSO_DATA_DIR=path.join(temp,'data');
fs.mkdirSync(process.env.HSO_DATA_DIR);
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');
process.env.HSO_MOCK_HERDR_STATE=path.join(temp,'herdr.json');
fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({
 maxActiveSpecialists:2,idleWorkerMinutes:30,
 projects:[{key:'test',label:'Test',path:cwd}],
 agents:[{role:'ceo',model:'gpt-6.1-sol',effort:'low'}]
}));
const c=require('../src/common.cjs');
const runner=require('../src/runner.cjs');
const projects=require('../src/project-identity.cjs');
const {reconcile}=require('../src/recovery/reconcile-ceo.cjs');
const sid='ceo_startup_ownership_owner';
const otherId='ceo_startup_other_owner';
const projectIdentity=projects.directory(cwd);
const herdr=c.herdr;
const mockFile=process.env.HSO_MOCK_HERDR_STATE;
const readOwner=()=>c.readState().sessions[sid];
const isLaunch=args=>args[0]==='agent'&&args[1]==='start';
const launchFailure=new Error('mock CEO launch failure');

let binding;
function owner(id){
 return {id,tag:c.sessionTag(id),ownerId:c.localOwnerId(),status:'active',projectKey:'test',projectIdentity,workers:{},ceo:null,
  tasks:[{id:'abcde12345',...binding,state:'running',projectKey:'test',projectIdentity,mode:'read_only',allowFileEdits:false}]};
}
async function reset(){
 binding=await require('../src/tasks/task-workspace.cjs').bind({path:cwd,identity:projectIdentity},'abcde12345',false);
 fs.writeFileSync(mockFile,JSON.stringify({agents:[],panes:[],workspaces:[],calls:[]}));
 await c.withState(st=>{st.sessions={[sid]:owner(sid),[otherId]:owner(otherId)};});
}
function start(){return runner.ensureAgent(sid,'ceo',cwd);}
async function intercept(handler,run){
 c.herdr=args=>handler(args,()=>herdr(args));
 try{return await run();}finally{c.herdr=herdr;}
}
function failLaunch(args,next){
 if(isLaunch(args))throw launchFailure;
 return next();
}

test('persists the allocation, canonical project and original shell before a failed launch',async()=>{
 await reset();
 await intercept((args,next)=>{
  if(!isLaunch(args))return next();
  const state=c.readState();
  const {ceo}=state.sessions[sid];
  assert.equal(ceo.name,runner.agentName(owner(sid),'ceo'));
  assert.equal(ceo.runtimeContractVersion,1);
  assert.equal(args[2],ceo.name);
  assert.equal(args[args.indexOf('--pane')+1],ceo.paneId);
  assert.deepEqual(ceo.recoveryOwnership,{
   schema:1,workspaceId:ceo.workspaceId,paneId:ceo.paneId,tabId:ceo.tabId,
   terminalId:`terminal-${ceo.paneId}`,shellPid:42,projectIdentity,checkoutIdentity:projectIdentity
  });
  assert.equal(state.sessions[otherId].ceo,null);
  throw launchFailure;
 },()=>assert.rejects(start(),launchFailure));
 const {ceo,tag}=readOwner();
 assert.equal(ceo.phase,'workspace_created');
 assert.ok(ceo.recoveryOwnership);
 await c.withState(st=>Object.assign(st.sessions[sid],{status:'ending',endRequestedAt:c.ISO(),tasks:[]}));
 assert.equal((await reconcile(tag,true)).phase,'exited');
});

for(const [label,mutate,allocationChanged] of [
 ['missing shell details',(args,result)=>{if(args[1]==='process-info')delete result.process_info.shell_pid;}],
 ['missing pane directory',(args,result)=>{if(args[0]==='pane'&&args[1]==='get')delete result.pane.cwd;}],
 ['malformed process evidence',(args,result)=>{if(args[1]==='process-info')result.process_info.foreground_processes={};}],
 ['mismatched tab',(args,result)=>{if(args[0]==='pane'&&args[1]==='get')result.pane.tab_id='wrong';},true],
 ['terminal different from allocation',(args,result)=>{if(args[0]==='pane'&&args[1]==='get')result.pane.terminal_id='different';},true],
 ['different project',(args,result)=>{if(args[0]==='pane'&&args[1]==='get')result.pane.cwd=temp;},/differs/],
 ['ambiguous workspace',(args,result)=>{if(args[0]==='workspace'&&args[1]==='list')result.workspaces.push(result.workspaces[0]);},/missing or ambiguous/]
]){
 test(`${label} cannot authorize reconciliation`,async()=>{
  await reset();
  await intercept(async(args,next)=>{
   if(isLaunch(args))throw launchFailure;
   const response=await next();
   mutate(args,response.result);
   return response;
  },()=>assert.rejects(start(),allocationChanged?(allocationChanged===true?/terminal or tab changed/:allocationChanged):launchFailure));
  assert.equal(readOwner().ceo.recoveryOwnership,undefined);
  assert.match(readOwner().ceo.recoveryOwnershipUnavailable,allocationChanged?(allocationChanged===true?/terminal or tab changed/:allocationChanged):/unverified/);
  await c.withState(st=>Object.assign(st.sessions[sid],{status:'ending',endRequestedAt:c.ISO(),tasks:[]}));
  await assert.rejects(reconcile(readOwner().tag,true),/ownership is missing or inconsistent/);
 });
}

test('retry retains matching evidence and rejects a replacement terminal',async()=>{
 await reset();
 await intercept(failLaunch,()=>assert.rejects(start(),launchFailure));
 const evidence=readOwner().ceo.recoveryOwnership;
 await intercept(failLaunch,()=>assert.rejects(start(),launchFailure));
 assert.deepEqual(readOwner().ceo.recoveryOwnership,evidence);
 const mock=JSON.parse(fs.readFileSync(mockFile,'utf8'));
 mock.panes[0].terminal_id='replacement-terminal';
 fs.writeFileSync(mockFile,JSON.stringify(mock));
 await intercept(failLaunch,()=>assert.rejects(start(),/CEO pane or terminal changed/));
 assert.equal(readOwner().ceo.recoveryOwnership,undefined);
});

test('a historical startup record stays without evidence on retry',async()=>{
 await reset();
 await intercept(failLaunch,()=>assert.rejects(start(),launchFailure));
 await c.withState(st=>{delete st.sessions[sid].ceo.recoveryOwnership;});
 await intercept(failLaunch,()=>assert.rejects(start(),launchFailure));
 assert.equal(readOwner().ceo.recoveryOwnership,undefined);
});

test('a replacement captures its own evidence and an unresolved recycled workspace ID is rejected',async()=>{
 await reset();
 await intercept(failLaunch,()=>assert.rejects(start(),launchFailure));
 const original=readOwner().ceo.recoveryOwnership;
 await c.withState(st=>{st.sessions[sid].ceo.phase='exited';});
 await intercept(failLaunch,()=>assert.rejects(start(),launchFailure));
 assert.notEqual(readOwner().ceo.recoveryOwnership.workspaceId,original.workspaceId);
 assert.notEqual(readOwner().ceo.recoveryOwnership.terminalId,original.terminalId);
 await c.withState(st=>{st.sessions[sid].ceo.phase='exited';});
 fs.writeFileSync(mockFile,JSON.stringify({agents:[],panes:[],workspaces:[],calls:[]}));
 await intercept(failLaunch,()=>assert.rejects(start(),/unresolved owner claim/));
 assert.notEqual(readOwner().ceo.workspaceId,original.workspaceId);
 assert.equal(readOwner().ownedLayouts[original.workspaceId].closedAt,undefined);
});

test('successful startup and live reuse keep the original evidence',async()=>{
 await reset();
 const ceo=await start();
 assert.equal(ceo.phase,'ready');
 assert.equal(ceo.initialized,true);
 assert.ok(ceo.recoveryOwnership);
 assert.deepEqual((await start()).recoveryOwnership,ceo.recoveryOwnership);
});

for(const timing of ['allocation','late startup']){
 test(`startup refuses a foreign layout claim at ${timing}`,async()=>{
  await reset();
  const claim=()=>c.withState(st=>{
   st.sessions[otherId].ownedLayouts={old:{workspaceId:'old',panes:[{paneId:'w1:p1'}]}};
  });
  if(timing==='allocation')await claim();
  let addedClaim=false;
  await intercept(async(args,next)=>{
   if(isLaunch(args))throw launchFailure;
   const response=await next();
   if(timing==='late startup'&&!addedClaim&&args[0]==='workspace'&&args[1]==='list'){
    await claim();
    addedClaim=true;
   }
   return response;
  },()=>assert.rejects(start(),/claimed by another session/));
  assert.equal(readOwner().ceo?.recoveryOwnership,undefined);
  if(timing==='allocation'){
   const calls=JSON.parse(fs.readFileSync(mockFile,'utf8')).calls;
   assert.equal(calls.some(args=>args[0]==='tab'&&args[1]==='rename'),false);
  }
 });
}

for(const sameOwner of [true,false]){
 test(`reuses a verified closed workspace with a new terminal (${sameOwner?'same':'different'} owner)`,async()=>{
  await reset();
  const history={ownerId:sameOwner?sid:otherId,workspaceId:'w1',panes:[{paneId:'w1:p1'}],closedAt:c.ISO()};
  await c.withState(st=>{
   const old=st.sessions[history.ownerId];
   old.ownedLayouts={w1:history};
   old.ceo={role:'ceo',workspaceId:'w1',paneId:'w1:p1',phase:'exited',exitedAt:c.ISO(),
    recoveryOwnership:{terminalId:'old-terminal'}};
  });
  await intercept(failLaunch,()=>assert.rejects(start(),launchFailure));
  assert.equal(readOwner().ceo.recoveryOwnership?.terminalId,'terminal-w1:p1');
  const old=c.readState().sessions[history.ownerId];
  assert.deepEqual(sameOwner?old.closedLayoutHistory[0].layout:old.ownedLayouts.w1,history);
 });
}

for(const [field,value] of [['cwd',temp],['workspace_id','wrong'],['pane_id','wrong'],['tab_id','wrong'],['terminal_id','wrong']]){
 for(const resume of [false,true]){
  test(`CEO ${resume?'resume':'launch'} and tab rename are blocked on live ${field} mismatch`,async()=>{
   await reset();
   const writes=[];
   const adapters=require('../src/agent-adapters.cjs');
   const forRole=adapters.forRole;
   adapters.forRole=role=>({...forRole(role),candidateContext:()=>resume?'mock-native-context':null,resume:async()=>{writes.push(['adapter','resume']);throw launchFailure;}});
   try{
    await intercept(async(args,next)=>{
     if((args[0]==='agent'&&['start','resume'].includes(args[1]))||(args[0]==='tab'&&args[1]==='rename'))writes.push(args.slice(0,2));
     if(args[0]==='agent'&&['start','resume'].includes(args[1]))throw launchFailure;
     const response=await next();
     if(args[0]==='pane'&&args[1]==='get')response.result.pane[field]=value;
     return response;
    },()=>assert.rejects(start(),/changed|differs|moved/));
    assert.deepEqual(writes,[]);
   }finally{adapters.forRole=forRole;}
  });
 }
}

test('terminal mismatch at the final pane check blocks rename and stays blocked on retry',async()=>{
 await reset();
 let checks=0;
 const writes=[];
 await intercept(async(args,next)=>{
  if(isLaunch(args)||args[0]==='tab'&&args[1]==='rename')writes.push(args);
  if(isLaunch(args))throw launchFailure;
  const response=await next();
  if(args[0]==='pane'&&args[1]==='get'&&++checks>=3)response.result.pane.terminal_id='replacement';
  return response;
 },async()=>{
  await assert.rejects(start(),/terminal or tab changed/);
  await assert.rejects(start(),/terminal or tab changed/);
 });
 assert.deepEqual(writes,[]);
 assert.equal(readOwner().ceo.recoveryOwnership,undefined);
 assert.equal(readOwner().ceo.allocationTerminalId,'terminal-w1:p1');
});

test.after(()=>fs.rmSync(temp,{recursive:true,force:true}));

test('wrong owner task runtime contract version blocks startup before any Herdr command',async()=>{
 await reset();
 await c.withState(st=>{st.sessions[sid].tasks[0].runtimeContractPlan={ceo:{runtime:'codex',version:2}};});
 let contacted=false;
 await intercept(()=>{contacted=true;throw Error('Synthetic unexpected Herdr call');},()=>assert.rejects(start(),/runtime contract version/i));
 assert.equal(contacted,false);assert.equal(readOwner().ceo,null);
});