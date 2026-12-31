'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const teams=require('../src/tasks/task-team.cjs');
const scope=require('../src/tasks/task-scope.cjs');
const now=Date.parse('2026-12-23T15:00:00Z');
const id=c=>c.repeat(16);
const revision='0'.repeat(64);
const native={harness:'codex',appsEnabled:false,mcpSelectionOnly:true,mcpServers:{}};
const ceo={...native,role:'ceo',model:'gpt-reviewed',ceoBrokerMcp:true};
const reader={...native,role:'reviewer',model:'gpt-reader'};
const second={...native,role:'note-taker',model:'gpt-reader'};
const cfg={useModelOverrides:true,agents:[ceo,reader,second]};
const planned=(key,live,cap)=>({id:id(key),legacyRole:live.role,runtime:live.harness,model:live.model,requiredCapabilities:[cap]});
const agents=[planned('a',ceo,'delegate'),planned('b',reader,'read'),planned('c',second,'read')];
const team={id:id('f'),mode:'delegating',agents:agents.map(a=>a.id),coordinator:id('a')};
const receipt=()=>({taskId:'synthetic',result:'passed',finishedAt:new Date(now-60000).toISOString()});
const lookup=(owner,target)=>owner==='owner'?{target,latest:receipt(),lastPass:receipt()}:null;
const request={owner:'owner',cfg,team,agents,revision,reviewedRevision:revision,lookup,
 contract:()=>({version:'fixture-managed-v1',runtimeFingerprint:'e'.repeat(64),profileIdentity:'a'.repeat(64)}),now};
const approve=overrides=>teams.build({...request,...overrides});
const scopeOf=(approvedTeam)=>({id:'1234567890',approvedTeam,mode:'read_only',allowFileEdits:false,
 taskScope:{implementation:false,testing:false,required_roles:['reviewer','note-taker']}});
test('review binds only the owner-approved existing role set and matching exact managed receipts',()=>{
 const approved=approve();
 assert.equal(Object.isFrozen(approved),true);
 assert.equal(Object.isFrozen(approved.members),true);
 for(const a of approved.members)assert.equal(Object.isFrozen(a),true);
 assert.deepEqual(approved.members.map(a=>[a.role,a.capability]),[['ceo','delegate'],['note-taker','read'],['reviewer','read']]);
 assert.equal(approved.members[0].executionPath,'managed-coordinator');
 assert.equal(approved.members[1].executionPath,'managed-worker');
 assert.equal(approved.members[1].diagnosticProfileIdentity,'a'.repeat(64));
 assert.notEqual(approved.members[1].profileIdentity,approved.members[1].diagnosticProfileIdentity);
 for(const overrides of [
  {owner:'other'}, {reviewedRevision:'1'.repeat(64)}, {contract:()=>null},
  {lookup:(owner,target)=>({...lookup(owner,target),target:{...target,executionPath:'direct'}})},
  {lookup:(owner,target)=>({...lookup(owner,target),target:{...target,model:'different'}})},
  {lookup:(owner,target)=>({...lookup(owner,target),target:{...target,profileIdentity:'1'.repeat(64)}})},
  {lookup:(owner,target)=>({...lookup(owner,target),target:{...target,version:'old-contract'}})},
  {lookup:(owner,target)=>({...lookup(owner,target),latest:{...receipt(),result:'failed'}})},
  {lookup:(owner,target)=>({...lookup(owner,target),latest:{taskId:'pending'}})},
  {lookup:(owner,target)=>({...lookup(owner,target),latest:{...receipt(),taskId:'not-the-last-pass'}})},
  {now:now+90000000},
  {team:{...team,coordinator:id('b')}},
  {team:{...team,mode:'solo'}},
  {agents:[agents[0],agents[1],{...agents[2],legacyRole:'reviewer'}]},
  {agents:[agents[0],agents[1],{...agents[2],requiredCapabilities:['read','edit']}]},
  {cfg:{...cfg,agents:[{...ceo,ceoBrokerMcp:false},reader,second]}},
  {cfg:{...cfg,agents:[ceo,{...reader,appsEnabled:true},second]}},
  {cfg:{...cfg,agents:[ceo,{...reader,mcpServers:{external:true}},second]}},
  {cfg:{...cfg,agents:[{...ceo,ceoBrokerRoutineApprovals:true},reader,second]}},
  {lookup:(owner,target)=>({...lookup(owner,target),target:{...target,runtimeFingerprint:'1'.repeat(64)}})},
 ])assert.throws(()=>approve(overrides),/Team review/);
});
test('read-only scope denies outsider and mixed scope while leaving the legacy path unchanged',()=>{
 const task=scopeOf(approve());
 assert.equal(scope.allowed(task,'reviewer'),true);
 assert.equal(scope.allowed(task,'security'),false);
 assert.equal(scope.allowed(task,'ceo'),false);
 assert.equal(scope.allowed({},'security'),true);
 assert.deepEqual(scope.requiredRoles(task),['note-taker','reviewer']);
 assert.throws(()=>scope.allowed({...task,taskScope:undefined},'reviewer'));
 assert.throws(()=>scope.allowed({...task,taskScope:{...task.taskScope,required_roles:['reviewer']}},'reviewer'),/read-only/);
 assert.throws(()=>scope.allowed({...task,approvedTeam:{...task.approvedTeam,schema:2}},'reviewer'),/invalid/);
 assert.throws(()=>scope.allowed({...task,mode:'implementation'},'reviewer'),/read-only/);
 const {taskScope,...noScope}=task;
 assert.throws(()=>scope.allowed(noScope,'reviewer'),/read-only/);
});
test('fresh launch and record reuse reject changed member, model, permission, or sandbox',()=>{
 const task=scopeOf(approve());
 teams.assertRole(task,'ceo',cfg);
 teams.assertRole(task,'reviewer',cfg);
 assert.throws(()=>teams.assertRole(task,'security',cfg),/outside/);
 assert.throws(()=>teams.assertRole(task,'reviewer',{...cfg,agents:[ceo,{...reader,model:'different'},second]}),/changed/);
 assert.throws(()=>teams.assertRole(task,'ceo',{...cfg,agents:[{...ceo,ceoBrokerRoutineApprovals:true},reader,second]}),/not supported/);
 const pin=task.approvedTeam.members.find(a=>a.role==='reviewer');
 const record={phase:'ready',harness:'codex',teamDispatchTaskId:task.id,model:pin.model,permissionProfileIdentity:pin.profileIdentity,sandboxMode:'read-only'};
 teams.assertRole(task,'reviewer',cfg,record);
 for(const changed of [{harness:'opencode'},{model:'different'},{permissionProfileIdentity:'wrong'},{teamDispatchTaskId:'other'},{sandboxMode:'workspace-write'}])
  assert.throws(()=>teams.assertRole(task,'reviewer',cfg,{...record,...changed}),/existing pane/);
});

test('internal review is one-use and its final proof is checked in the manager transaction',()=>{
 const project={key:'demo',identity:require('../src/project-identity.cjs').directory(process.cwd())};
 const pinned=approve(),session={id:'enrolled',ownerId:'owner',ceo:null,workers:{}},goal='Analyze this approved text.';
 const state={fresh:true},ctx={session,project,goal,state,cfg,now};
 const make=(overrides={})=>teams.issueReview({owner:'owner',enrollmentId:'enrolled',projectKey:'demo',
  projectIdentity:project.identity,goal,pinned,expires:now+1000,runnerEnv:{},
  latest(actual,fresh){assert.equal(actual,state);assert.equal(fresh,cfg);return pinned;},...overrides});
 const grant=make();
 assert.deepEqual(teams.useReview(grant,ctx),{approvedTeam:pinned,runnerEnv:{}});
 assert.throws(()=>teams.useReview(grant,ctx),/consumed/);
 assert.throws(()=>teams.useReview({},ctx),/dashboard/);
 for(const other of [{now:now+2000},{goal:'Changed brief'},{session:{...session,ownerId:'other'}},
  {session:{...session,workers:{reviewer:{phase:'ready'}}}},{project:{...project,key:'other'}}])
  assert.throws(()=>teams.useReview(make(),{...ctx,...other}),/Team review/);
 assert.throws(()=>teams.useReview(make({latest:()=>({...pinned,revision:'e'.repeat(64)})}),ctx),/changed/);
});
test('launch refuses a different native executable even with an otherwise matching model',()=>{
 const task=scopeOf(approve());
 teams.assertExecutable(task,'reviewer',()=> 'e'.repeat(64));
 assert.throws(()=>teams.assertExecutable(task,'reviewer',()=> 'f'.repeat(64)),/executable changed/);
});

test('only reviewed team launches disable both Codex shell paths and shell snapshots',()=>{
 const {teamLaunchArgs}=require('../src/runtimes/codex.cjs');
 assert.deepEqual(teamLaunchArgs({mode:'read_only'}),[]);
 assert.deepEqual(teamLaunchArgs(null),[]);
 const args=teamLaunchArgs(scopeOf(approve()));
 for(const flag of ['shell_tool','unified_exec','shell_snapshot','hooks','plugins','multi_agent_v2'])
  assert.ok(args.some((argument,index)=>argument==='--disable'&&args[index+1]===flag));
 const runtime=require('../src/runtimes/runtime-binding.cjs');
 assert.equal(require('../dashboard/connections/runtime-binding.cjs'),runtime);
 assert.equal(typeof runtime.fingerprintCurrent,'function');
});

test('broker exposes only the selected team capability roster while preserving legacy task context',()=>{
 const approved=approve({team:{...team,name:'Docs Team'}});
 const task=scopeOf(approved);
 const selected=teams.brokerRoster(task,cfg,role=>scope.allowed(task,role));
 assert.equal(selected.name,'Docs Team');
 assert.equal(selected.coordinator,'ceo');
 assert.deepEqual(selected.members.map(({role,capabilities,can_request})=>({role,capabilities,can_request})),[
 {role:'ceo',capabilities:['delegate'],can_request:false},{role:'note-taker',capabilities:['read'],can_request:true},{role:'reviewer',capabilities:['read'],can_request:true}]);
 const old=teams.brokerRoster({},cfg,role=>role==='reviewer');
 assert.equal(old.name,'Default Team');assert.deepEqual(old.members.map(x=>x.role),['ceo','reviewer']);
});

test('selected OpenCode coordinator uses its verified native lane with exactly one Codex reader',()=>{
 const nativeLead={role:'ceo',harness:'opencode',model:'localtrial/qwen3-instruct-4b',ceoBrokerMcp:true,opencodeReviewed:true,appsEnabled:false,mcpServers:{}};
 const localCfg={useModelOverrides:true,agents:[nativeLead,reader,second]};
 const members=[planned('a',nativeLead,'delegate'),planned('b',reader,'read')];
 const selected={id:id('f'),mode:'delegating',name:'Local Review',agents:members.map(a=>a.id),coordinator:id('a')};
 const approved=approve({cfg:localCfg,team:selected,agents:members});
 assert.equal(approved.members[0].runtime,'opencode');
 const task={...scopeOf(approved),taskScope:{implementation:false,testing:false,required_roles:['reviewer']}};
 assert.equal(scope.allowed(task,'reviewer'),true);assert.equal(scope.allowed(task,'note-taker'),false);
 const coordinator=approved.members[0];
 teams.assertRole(task,'ceo',localCfg,{phase:'ready',harness:'opencode',model:nativeLead.model,teamDispatchTaskId:task.id,permissionProfileIdentity:coordinator.profileIdentity,sandboxMode:null});
 teams.assertExecutable(task,'ceo',(runtime,model)=>{assert.equal(runtime,'opencode');assert.equal(model.id,nativeLead.model);return 'e'.repeat(64)});
 assert.throws(()=>approve({cfg:localCfg,team:{...selected,agents:[...selected.agents,id('c')]},agents:[...members,planned('c',second,'read')]}),/exactly one Codex reader/);
 assert.throws(()=>teams.assertRole(task,'ceo',{...localCfg,agents:[{...nativeLead,model:'local/changed'},reader,second]}),/changed/);
});

test('selected-team agent identifiers resolve only within the pinned membership',()=>{
 const named=agents.map((a,i)=>({...a,name:['Team Lead','Site Reviewer','Notes'][i]}));
 const approved=approve({team:{...team,name:'Website Team'},agents:named});
 const task=scopeOf(approved);
 const context=teams.brokerRoster(task,cfg,role=>scope.allowed(task,role));
 assert.equal(context.members.find(m=>m.role==='reviewer').name,'Site Reviewer');
 assert.equal(teams.resolveBrokerAgent(task,id('b')),'reviewer');
 assert.equal(teams.resolveBrokerAgent(task,'reviewer'),'reviewer');
 assert.throws(()=>teams.resolveBrokerAgent(task,id('a')),/approved team/);
 assert.throws(()=>teams.resolveBrokerAgent(task,id('d')),/approved team/);
 const other=approve({team:{...team,name:'Video Team',id:id('e'),agents:[id('a'),id('c')]},agents:named});
 assert.throws(()=>teams.resolveBrokerAgent(scopeOf(other),id('b')),/approved team/);
 assert.equal(teams.resolveBrokerAgent(task,id('b')),'reviewer');
});

test('reviewed roster persists exact member fields and rejects malformed stored authority',()=>{
 const approved=approve({team:{...team,name:'Docs Team'},agents:agents.map((a,i)=>({...a,name:['Coordinator','Reviewer','Notes'][i]}))});
 assert.deepEqual(Object.keys(approved),['schema','teamId','revision','teamName','members']);
 assert.deepEqual(approved.members.map(m=>[m.role,m.agentId,m.agentName,m.runtime,m.model,m.capability,m.executionPath,m.verifiedAt]),[
  ['ceo',id('a'),'Coordinator','codex','gpt-reviewed','delegate','managed-coordinator',now-60000],
  ['note-taker',id('c'),'Notes','codex','gpt-reader','read','managed-worker',now-60000],
  ['reviewer',id('b'),'Reviewer','codex','gpt-reader','read','managed-worker',now-60000]
 ]);
 const stored=JSON.parse(JSON.stringify(approved));
 assert.equal(teams.get({approvedTeam:stored}),stored);
 assert.equal(teams.get({}),null);
 const lead=stored.members[0],member=stored.members[1];
 for(const altered of [
  {...stored,extra:true},{...stored,teamName:' Bad'},{...stored,members:[lead,member,member]},
  {...stored,members:[lead,{...member,agentId:undefined}]},
  {...stored,members:[lead,{...member,role:'engineer'}]},
  {...stored,members:[lead,{...member,capability:'edit'}]},
  {...stored,members:[lead,{...member,executionPath:'managed-coordinator'}]},
  {...stored,members:[lead,{...member,runtime:'opencode'}]},
  {...stored,members:[lead,{...member,profileIdentity:'wrong'}]},
  {...stored,members:[lead,{...member,verifiedAt:0}]}
 ])assert.throws(()=>teams.get({approvedTeam:altered}),{message:'Team review: persisted member roster is invalid',status:409});
 assert.throws(()=>teams.get({approvedTeam:null}),{message:'Team review: persisted member roster is invalid',status:409});
});
test('failed review is consumed even when the owner or brief changes',()=>{
 const project={key:'demo',identity:require('../src/project-identity.cjs').directory(process.cwd())};
 const pinned=approve(),session={id:'enrolled',ownerId:'owner',ceo:null,workers:{}},goal='Read only.';
 const grant=teams.issueReview({owner:'owner',enrollmentId:'enrolled',projectKey:'demo',projectIdentity:project.identity,goal,pinned,expires:now+1000,latest:()=>pinned});
 const ctx={state:{},session,project,goal,cfg,now};
 assert.throws(()=>teams.useReview(grant,{...ctx,goal:'Changed'}),/brief changed/);
 assert.throws(()=>teams.useReview(grant,ctx),/consumed/);
});

test('reviewed-team policy can load without native runtime, project identity or review grants',()=>{
 const {execFileSync}=require('node:child_process');
 const script="const assert=require('node:assert/strict');const P=require('./src/tasks/team-review-policy.cjs');assert.equal(P.get({}),null);assert.equal(P.resolveBrokerAgent({},'reader'),'reader');for(const name of ['./src/common.cjs','./src/tasks/task-team.cjs','./src/tasks/task-scope.cjs','./src/project-identity.cjs','./src/runtimes/runtime-binding.cjs','./src/runtimes/agent-adapters.cjs','./src/runtimes/opencode.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Policy loaded '+name);for(const k of ['issueReview','useReview','assertExecutable','brokerRoster'])assert.equal(P[k],undefined,k);const legacy=require('./src/tasks/task-team.cjs');for(const k of ['build','get','assertScope','assertRole','resolveBrokerAgent'])assert.equal(legacy[k],P[k],k);";
 execFileSync(process.execPath,['-e',script],{cwd:process.cwd(),stdio:'pipe'});
});
