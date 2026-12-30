'use strict';
// Mock Herdr/Windows boundary only: execute the actual worker bridge and
// specialist lifecycle against an in-memory registry. Never start real agents.
const {test}=require('node:test'),assert=require('node:assert/strict');
const S=require('../src/tasks/task-scope.cjs'),M=require('../src/tasks/task-milestones.cjs');
const known=['engineer','qa','cto','notetaker','security','devops'];
const stamp='2026-11-26T02:00:00.000Z',sid='owner-session',workspace='owned-ws';
const env={HERDR_ENV:'1',HERDR_PANE_ID:'ceo-pane',HERDR_WORKSPACE_ID:workspace};
const clone=o=>structuredClone(o);
const snap=(fp,manifest={'app.cjs':'original'})=>({head,branch:checkout===isolated?'task':'main',indexFingerprint:'index',fingerprint:fp,manifest,recordedAt:stamp});
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'hso-broker-binding-'));
require('node:test').after(()=>fs.rmSync(root,{recursive:true,force:true}));
const project=path.join(root,'project'),isolated=path.join(root,'task'),data=path.join(root,'data');
fs.mkdirSync(project);
fs.mkdirSync(data);
// Direct artifact helpers may no longer go through the mocked common facade.
process.env.HSO_DATA_DIR=data;
const git=(...args)=>require('node:child_process').execFileSync('git',['-C',project,...args],{encoding:'utf8'}).trim();
git('init','-b','main');fs.writeFileSync(path.join(project,'.gitignore'),'/.multivision-artifacts/\n');
git('add','.gitignore');git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m','fixture');
const head=git('rev-parse','HEAD');git('worktree','add','-b','task',isolated,head);
const identity=require('../src/project-identity.cjs').directory(project);
let checkout=project,binding;
let initial,state,current,reports,calls;
const task=()=>state.sessions[sid].tasks[0];
const session=()=>state.sessions[sid];
async function reset(input,edit=false){
 checkout=edit?isolated:project;
 initial=snap('initial');current=clone(initial);reports={};calls=[];
 const taskScope=S.normalize(input,edit,known);
 binding=await require('../src/tasks/task-workspace.cjs').bind({path:project,identity},'abc1234567',edit,edit?{path:isolated,baseline:head}:undefined,taskScope.implementation||taskScope.testing,taskScope);
 state={sessions:{[sid]:{id:sid,tag:'owner-tag',status:'active',ceo:{name:'ceo-agent',cwd:checkout,projectIdentity:identity,checkoutIdentity:binding.checkoutIdentity,paneId:'ceo-pane',workspaceId:workspace,phase:'ready'},workers:{},tasks:[{id:'abc1234567',...binding,createdAt:stamp,projectKey:'test',projectIdentity:identity,mode:edit?'implementation':'read_only',allowFileEdits:edit,approvedAt:edit?stamp:null,state:'running',taskScope,specialists:[],delegations:{},reportsRead:{}}]}}};
}
function roster(){return [session().ceo,...Object.values(session().workers)].filter(r=>r.phase!=='exited').map(r=>({name:r.name,agent:r.harness,terminal_id:r.allocationTerminalId,pane_id:r.paneId,workspace_id:r.workspaceId,cwd:r.liveCwd||r.cwd,agent_status:r.liveStatus||'idle',interactive_ready:true}));}
function mock(name,exports){const filename=require.resolve('../src/'+name+'.cjs');require.cache[filename]={id:filename,filename,loaded:true,exports};}
const c={DATA_DIR:data,config:()=>({agents:['ceo',...known].map(role=>({role,description:role}))}),readState:()=>clone(state),withState:async fn=>{const next=clone(state);const result=await fn(next);state=next;return result;},ISO:()=>stamp,assertRole:r=>{if(!known.includes(r))throw new Error('Unknown role');},projectForKey:()=>({path:project,key:'test'}),interactiveBlocker:()=>false,appendLog:()=>{},readHerdrAgent:async(name,kind)=>kind==='visible'?'':reports[name]||'',herdr:async args=>{calls.push(args);if(args[0]!=='agent')throw new Error('Unexpected mock operation');if(args[1]==='list')return {result:{agents:roster()}};if(args[1]==='get')return {result:{agent:roster().find(a=>a.name===args[2])}};if(args[1]==='prompt')return {result:{agent:{...roster().find(a=>a.name===args[2]),agent_status:'done'}}};throw new Error('Unexpected mock operation '+args[1]);}};
mock('common',c);
mock('manager',{specialistLimit:()=>2,assertCapacity:(st,id,roles)=>{if(new Set([...Object.keys(st.sessions[id].workers),...roles]).size>2)throw new Error('Global capacity reached');},occupiedKeys:st=>new Set(Object.keys(st.sessions[sid].workers).map(r=>sid+':'+r))});
mock('runner',{ensureAgent:async(id,role,cwd)=>{calls.push(['mock-start',role,cwd]);const rec={name:role+'-agent',paneId:role+'-pane',workspaceId:workspace,tabId:'tab',phase:'ready',initialized:true,cwd,checkoutIdentity:binding.checkoutIdentity,projectIdentity:identity};await c.withState(st=>{st.sessions[id].workers[role]=rec;});return rec;}});
mock('tasks/git-checkpoint',{inspect:async()=>clone(current),qaCompatible:()=>false,qaPaths:()=>[]});
mock('tasks/report-store',{workerCapture:()=> 'fixture-report.txt'});
mock('evidence/qa-transcript',{assignmentFinal:()=>null,qaFinal:()=>null});
const {command}=require('../src/worker-bridge.cjs');
const run=(args,caller=env)=>command(args,caller);
const starts=()=>calls.filter(a=>a[0]==='mock-start');
const prompts=()=>calls.filter(a=>a[1]==='prompt');
async function request(role){return JSON.parse(await run(['request',role,'Perform bounded owner-required work']));}
async function delegate(role){await run(['delegate',role,'Perform the authorized assignment only']);return task().assignmentIds[role];}
async function report(role,result,id=task().assignmentIds[role]){reports[role+'-agent']='Work report\nHERDR_ASSIGNMENT_RESULT '+id+': '+JSON.stringify(result);return run(['read',role]);}
const done={outcome:'completed',requests:[]};
const qa={...done,qa:{passed:true,commands:['node --test'],exitCodes:[0]}};
const requestFor=(role,blocking=true)=>({kind:'assistance',requested_role:role,reason:'Specialist review is needed',blocking});
test('implementation-only broker never starts excluded QA and finishes with Engineer evidence',async()=>{
 await reset({implementation:true,testing:false},true);
 await assert.rejects(run(['request','qa','Run the excluded testing stage']),/excluded/);assert.equal(calls.length,0);
 const catalog=JSON.parse(await run(['catalog']));assert(!catalog.some(r=>r.role==='qa'));
 await request('engineer');await delegate('engineer');assert.match(prompts()[0][3],/do not run tests/);
 current=snap('changed',{'app.cjs':'edited'});await report('engineer',done);
 assert.deepEqual(starts().map(a=>a[1]),['engineer']);assert.equal(starts()[0][2],binding.worktreePath);assert.deepEqual(M.completionGaps(task()),[]);assert.equal(M.view(task()).rows.find(r=>r.id==='qa_contract').status,'excluded');
});
test('QA-only broker starts QA without Engineer and binds reported QA to initial checkout',async()=>{
 await reset({implementation:false,testing:true});await request('qa');await delegate('qa');assert.match(prompts()[0][3],/No file edits authorized/);await report('qa',qa);
 assert.deepEqual(starts().map(a=>a[1]),['qa']);assert.equal(task().engineerHandoff,undefined);assert.deepEqual(M.completionGaps(task()),[]);
});
test('implementation plus QA retains the Engineer checkpoint gate',async()=>{
 await reset({implementation:true,testing:true},true);await assert.rejects(request('qa'),/Engineer must complete/);assert.equal(starts().length,0);
 await request('engineer');await delegate('engineer');current=snap('changed',{'app.cjs':'edited'});await report('engineer',done);await request('qa');await delegate('qa');await report('qa',qa);
 assert.deepEqual(starts().map(a=>a[1]),['engineer','qa']);assert.deepEqual(M.completionGaps(task()),[]);
});
test('stale assignment envelope cannot advance broker or start a duplicate assignment',async()=>{
 await reset({implementation:false,testing:true});await request('qa');const id=await delegate('qa');await report('qa',qa,'0'.repeat(24));assert(M.completionGaps(task()).length);
 await assert.rejects(delegate('qa'),/no current structured report/);assert.equal(prompts().length,1);await report('qa',qa,id);assert.deepEqual(M.completionGaps(task()),[]);
});
test('specialist cannot decide handover; CEO acceptance is not startup',async()=>{
 await reset({implementation:true,testing:false},true);await request('engineer');await delegate('engineer');await report('engineer',{outcome:'blocked',requests:[requestFor('cto')]});
 const list=JSON.parse(await run(['list']));const id=list.handover_requests[0].id;const before=starts().length;
 await assert.rejects(run(['handover',id,'accept'],{...env,HERDR_PANE_ID:'engineer-pane'}),/CEO pane/);
 await run(['handover',id,'accept']);assert.equal(starts().length,before);assert(M.completionGaps(task()).includes('cto required assignment report'));
 await request('cto');await delegate('cto');await report('cto',done);await delegate('engineer');await report('engineer',done);assert.deepEqual(M.completionGaps(task()),[]);
});
test('CEO cannot accept an excluded specialist even if the worker requests it',async()=>{
 await reset({implementation:true,testing:false},true);await request('engineer');await delegate('engineer');await report('engineer',{outcome:'blocked',requests:[requestFor('qa')]});const id=task().handoverRequests[0].id;
 await assert.rejects(run(['handover',id,'accept']),/excluded/);assert.deepEqual(starts().map(a=>a[1]),['engineer']);assert.equal(starts()[0][2],binding.worktreePath);assert.equal(task().handoverRequests[0].status,'pending');
});
test('QA-only followed by Note-taker produces both required reports without Engineer',async()=>{
 await reset({implementation:false,testing:true,required_roles:['notetaker']});await request('qa');await delegate('qa');await report('qa',qa);assert(M.completionGaps(task()).includes('notetaker required assignment report'));
 await request('notetaker');await delegate('notetaker');assert.match(prompts().at(-1)[3],/No file edits authorized/);await report('notetaker',done);assert.deepEqual(M.completionGaps(task()),[]);assert.deepEqual(starts().map(a=>a[1]),['qa','notetaker']);
});
test('cancelled background scope cannot request agents',async()=>{
 await reset({implementation:false,testing:true});task().background=true;task().cancelRequestedAt=stamp;task().deadlineAt='2099-01-01T00:00:00Z';await assert.rejects(request('qa'),/cancelled/);assert.equal(starts().length,0);
});

test('a matching worker name with a different live directory cannot be reused or delegated',async()=>{
 await reset({implementation:true,testing:false},true);
 await request('engineer');
 session().workers.engineer.liveCwd=project;
 await assert.rejects(request('engineer'),/directory identity/i);
 await assert.rejects(delegate('engineer'),/directory identity/i);
 assert.equal(starts().length,1);
 assert.equal(prompts().length,0);
});

const rpc=require('../src/ceo-broker-mcp.cjs');
const grant='mvceo_'+require('node:crypto').randomBytes(32).toString('hex');
const rpcInit={id:1,method:'initialize'};
const call=(name,args={})=>({id:2,method:'tools/call',params:{name,arguments:args}});
const workerRequest=()=>call('request_worker',{role:'qa',detail:'Check only the synthetic fixture'});
async function seed(sandbox){
 await reset({implementation:false,testing:true});
 Object.assign(session().ceo,{role:'ceo',harness:'codex',windowsSandbox:sandbox,allocationTerminalId:'ceo-test-terminal',brokerMcp:{taskId:task().id,digest:rpc.digest(grant),claimed:false}});
}
test('stdio probe: bound CEO starts one simulated worker without a shell tool',async()=>{
 await seed(undefined);
 const h=rpc.createSession(env,grant);
 const init=await h(rpcInit);
 assert.equal(init.error,undefined,JSON.stringify(init.error));
 const list=await h(call('list_workers'));
 assert.equal(list.result?.isError,undefined,JSON.stringify(list));
 const invalid=await h(call('decide_handover',{request_id:'invalid',decision:'accept'}));
 assert.equal(invalid.result.isError,true);
 assert.match(invalid.result.content[0].text,/Invalid scoped tool arguments/);
 const noWorker=await h(call('release_worker',{role:'qa',detail:'Release the synthetic worker'}));
 assert.equal(noWorker.result.isError,true);
 assert.match(noWorker.result.content[0].text,/not assigned/);
 const reply=await h(workerRequest());
 assert.equal(reply.result?.isError,undefined,JSON.stringify(reply));
 assert.deepEqual(starts().map(x=>x[1]),['qa']);
});
test('stdio probe: another pane cannot start a worker',async()=>{
 await seed(undefined);
 const h=rpc.createSession({...env,HERDR_PANE_ID:'other-pane'},grant);
 assert.match((await h(rpcInit)).error.message,/does not match/);
 assert.match((await h(workerRequest())).error.message,/not authenticated/);
 assert.equal(starts().length,0);
});
