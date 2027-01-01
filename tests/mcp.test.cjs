'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const tmp=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'hso-mcp-'));const repo=path.join(tmp,'repo');fs.mkdirSync(repo);
const cfg={maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,agents:['ceo','cto','engineer','qa','security','devops'].map(role=>({role,model:'gpt-6.1-sol',effort:'low'})),projects:[{key:'demo',path:repo,label:'Demo'}]};
const file=path.join(tmp,'config.json');fs.writeFileSync(file,JSON.stringify(cfg));
fs.writeFileSync(path.join(tmp,'mock.json'),JSON.stringify({agents:[],workspaces:[],panes:[],calls:[]}));
function fixtureEnv(){
 const env={...process.env,HERDR_ENV:'',HSO_CONFIG:file,HSO_TEST_MODE:'1',HSO_DATA_DIR:path.join(tmp,'data'),HSO_MOCK_HERDR:path.join(__dirname,'mock-herdr.cjs'),HSO_MOCK_HERDR_STATE:path.join(tmp,'mock.json')};
 // The fixture authenticates through its synthetic SessionStart capability.
 for(const key of Object.keys(env)){
  if(key.toUpperCase()==='HSO_CLIENT_CREDENTIAL_FILE')delete env[key];
 }
 return env;
}
async function hook(action,id,cwd=repo){return new Promise((resolve,reject)=>{
 const ch=cp.spawn(process.execPath,[path.join(__dirname,'..','src','hook.cjs'),action],{env:fixtureEnv(),stdio:['pipe','pipe','pipe']});let out='',err='';ch.stdout.on('data',x=>out+=x);ch.stderr.on('data',x=>err+=x);ch.on('exit',code=>code===0?resolve(out):reject(new Error(err)));ch.stdin.end(JSON.stringify({session_id:id,cwd,source:'startup',hook_event_name:action==='start'?'SessionStart':'SessionEnd'}));
});}
async function mcp(requests){return new Promise((resolve,reject)=>{
 const ch=cp.spawn(process.execPath,[path.join(__dirname,'..','src','mcp-server.cjs')],{env:fixtureEnv(),stdio:['pipe','pipe','pipe']});let outs=[],carry='',err='';
 ch.stdout.on('data',chunk=>{carry+=String(chunk);let idx;while((idx=carry.indexOf('\n'))>=0){let line=carry.slice(0,idx);carry=carry.slice(idx+1);if(line.trim())outs.push(JSON.parse(line));}});
 ch.stderr.on('data',x=>err+=x);ch.on('exit',code=>code===0?resolve(outs):reject(new Error(err)));
 for(const req of requests)ch.stdin.write(JSON.stringify(req)+'\n');ch.stdin.end();
});}
const sid='thr_MCP_parent_61244';let tok;
test('mock MCP ignores a conflicting inherited client credential path',async()=>{
 const key='HSO_CLIENT_CREDENTIAL_FILE';
 const previous=process.env[key];
 const synthetic=path.join(tmp,'nonexistent-client-credential');
 process.env[key]=synthetic;
 try{
  const [response]=await mcp([{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',clientInfo:{name:'codex'}}}]);
  assert.equal(response.result.serverInfo.name,'multivision');
  assert.ok(process.env[key]===synthetic,'Mock launch changed the parent environment');
 }finally{
  if(previous===undefined)delete process.env[key];
  else process.env[key]=previous;
 }
});
test('malformed reserved client IDs cannot register or end through ordinary Codex hooks',async()=>{
 const id='hso_client_malformed',data=path.join(tmp,'data');
 await assert.rejects(hook('start',id),/reserved for explicit owner enrollment/);
 assert.equal(fs.existsSync(path.join(data,'capability.key')),false);
 assert.equal(fs.existsSync(path.join(data,'state.json')),false);
 await assert.rejects(hook('end',id),/cannot end an enrolled local MCP client/);
 assert.equal(fs.existsSync(path.join(data,'state.json')),false);
 assert.equal(fs.readdirSync(data).some(name=>name.endsWith('.pending')),false);
});
test('SessionStart injects a per-conversation capability token but launches no agents',async()=>{
 const s=await hook('start',sid);const info=JSON.parse(s);const ctx=info.hookSpecificOutput.additionalContext;
 assert.match(ctx,/MultiVision is available/);
 assert.match(ctx,/LAZY/);assert.match(ctx,new RegExp(sid));
 const match=ctx.match(/PRIVATE session_token is ([a-f0-9]{64})/);assert.ok(match);tok=match[1];
 assert.equal(fs.existsSync(path.join(tmp,'data','state.json')),true);
 assert.equal(JSON.parse(fs.readFileSync(path.join(tmp,'data','state.json'),'utf8')).sessions[sid].status,'dormant');
});
test('MCP initialize / list and reject wrong token; allow exact owner token',async()=>{
 const results=await mcp([
  {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',clientInfo:{name:'codex'}}},
  {jsonrpc:'2.0',id:2,method:'tools/list'},
  {jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'multivision',arguments:{session_id:sid,session_token:'a'.repeat(64),project_key:'demo',goal:'Read-only architecture review of test repo'}}},
  {jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'herdr_orchestrate',arguments:{session_id:sid,session_token:tok,project_key:'demo',goal:'Read-only architecture review of test repo'}}}
 ]);
 assert.equal(results.length,4);assert.equal(results[0].result.serverInfo.name,'multivision');
 assert.equal(results[0].result.serverInfo.title,'MultiVision');
 assert.equal(results[1].result.tools.find(t=>t.name==='multivision')?.title,'MultiVision');
 assert.equal(results[1].result.tools.some(t=>t.name==='herdr_orchestrate'),false);
 assert.equal(results[1].result.tools.length,19);assert.ok(results[1].result.tools.some(t=>t.name==='multivision_workflow_here'));assert.ok(results[1].result.tools.some(t=>t.name==='multivision_list_teams'));assert.ok(results[1].result.tools.some(t=>t.name==='multivision_work_here'));assert.equal(results[2].result.isError,true);
 assert.ok(results[1].result.tools.some(t=>t.name==='herdr_orchestration_resume'));
 assert.ok(results[1].result.tools.some(t=>t.name==='herdr_orchestration_wait'));
 assert.match(results[2].result.content[0].text,/does not match/);
 assert.equal(results[3].result.isError,undefined);
 assert.equal(JSON.parse(results[3].result.content[0].text).state,'queued');
 const milestones=JSON.parse(results[3].result.content[0].text).milestones;
 assert.equal(milestones.tracked,true);
 assert.equal(milestones.rows.find(r=>r.id==='qa_contract').status,'not_required');
});
test('MCP returns the JSON-RPC method-not-found code for unsupported methods',async()=>{
 const [response]=await mcp([{jsonrpc:'2.0',id:77,method:'tools/execute'}]);
 assert.equal(response.error.code,-32601);
 assert.equal(response.error.message,'Method not found: tools/execute');
});
test('MCP negotiates its supported version and preserves string request identifiers',async()=>{
 const [response]=await mcp([{jsonrpc:'2.0',id:'version-check',method:'initialize',params:{protocolVersion:'2099-01-01',capabilities:{},clientInfo:{name:'fixture',version:'1'}}}]);
 assert.equal(response.id,'version-check');
 assert.equal(response.result.protocolVersion,'2025-06-18');
});
test('stdio keeps parse errors, notifications and unknown tools on the JSON-RPC channel',async()=>{
 const replies=await new Promise((resolve,reject)=>{
  const child=cp.spawn(process.execPath,[path.join(__dirname,'..','src','mcp-server.cjs')],{env:fixtureEnv(),stdio:['pipe','pipe','pipe']});
  let output='',error='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>error+=v);
  child.on('exit',code=>code===0?resolve(output.trim().split('\n').map(line=>JSON.parse(line))):reject(new Error(error)));
  child.stdin.end('{invalid json\nnull\n'+JSON.stringify({jsonrpc:'1.0',id:9,method:'ping'})+'\n'+JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n'+
   JSON.stringify({jsonrpc:'2.0',id:0,method:'tools/call',params:{name:'missing-tool',arguments:{}}})+'\n');
 });
 assert.equal(replies.length,4);
 assert.equal(replies[0].error.code,-32700);
 assert.equal(replies[0].id,null);
 assert.equal(replies[1].error.code,-32600);
 assert.equal(replies[1].id,null);
 assert.equal(replies[2].error.code,-32600);
 assert.equal(replies[2].id,9);
 assert.equal(replies[3].id,0);
 assert.equal(replies[3].result.isError,true);
 assert.equal(replies[3].result.content[0].text,'Unknown tool');
});
test('broker stdio rejects malformed envelopes without accepting unauthenticated requests',async()=>{
 const replies=await new Promise((resolve,reject)=>{
  const env=fixtureEnv();delete env.HSO_CEO_MCP_GRANT;
  const child=cp.spawn(process.execPath,[path.join(__dirname,'..','src','ceo-broker-mcp.cjs')],{env,stdio:['pipe','pipe','pipe']});
  let output='',error='';child.stdout.on('data',v=>output+=v);child.stderr.on('data',v=>error+=v);
  child.on('exit',code=>code===0?resolve(output.trim().split('\n').map(line=>JSON.parse(line))):reject(new Error(error)));
  child.stdin.end('null\n'+JSON.stringify({jsonrpc:'1.0',id:3,method:'initialize'})+'\n'+JSON.stringify({jsonrpc:'2.0',id:4,method:'tools/list'})+'\n');
 });
 assert.deepEqual(replies.map(r=>r.error.code),[-32600,-32600,-32000]);
 assert.deepEqual(replies.map(r=>r.id),[null,3,4]);
});
test('MCP continuation rejects a wrong capability',async()=>{
 const results=await mcp([{jsonrpc:'2.0',id:30,method:'tools/call',params:{name:'herdr_orchestration_resume',arguments:{session_id:sid,session_token:'0'.repeat(64),task_id:'1234567890'}}}]);
 assert.equal(results[0].result.isError,true);assert.match(results[0].result.content[0].text,/does not match/);
});

test('MCP wait authenticates, resolves owner task and returns bounded progress',async()=>{
 const statePath=path.join(tmp,'data','state.json');
 const state=JSON.parse(fs.readFileSync(statePath,'utf8'));
 const task=state.sessions[sid].tasks[0];assert.ok(task);
 const results=await mcp([
  {jsonrpc:'2.0',id:20,method:'tools/call',params:{name:'herdr_orchestration_wait',arguments:{session_id:sid,session_token:'0'.repeat(64),task_id:task.id,timeout_ms:0}}},
  {jsonrpc:'2.0',id:21,method:'tools/call',params:{name:'herdr_orchestration_wait',arguments:{session_id:sid,session_token:tok,task_id:task.id,timeout_ms:0}}}
 ]);
 const denied=results.find(x=>x.id===20),allowed=results.find(x=>x.id===21);
 assert.equal(denied.result.isError,true);
 const value=JSON.parse(allowed.result.content[0].text);
 assert.equal(value.task_id,task.id);assert.equal(value.wait_again,true);
 assert.equal(value.milestones.tracked,true);
 assert.equal(value.milestones.rows.find(r=>r.id==='owner_scope').status,'passed');
});
test('MCP status authenticates injected capability and rejects a different conversation',async()=>{
 const results=await mcp([
  {jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'herdr_orchestration_status',arguments:{session_id:sid,session_token:tok}}},
  {jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'herdr_orchestration_status',arguments:{session_id:'thr_another_parent_61244',session_token:tok}}}
 ]);
 const valid=results.find(x=>x.id===1),invalid=results.find(x=>x.id===2);
 assert.equal(valid.result.isError,undefined);assert.equal(JSON.parse(valid.result.content[0].text).session_id,sid);
 assert.equal(JSON.parse(valid.result.content[0].text).tasks[0].milestone_summary.tracked,true);
 assert.equal(invalid.result.isError,true);assert.match(invalid.result.content[0].text,/does not match/);
});

test('SessionEnd preserves accepted background task and blocks new submissions',async()=>{
 await hook('end',sid);
 const s=JSON.parse(fs.readFileSync(path.join(tmp,'data','state.json'),'utf8')).sessions[sid];
 assert.equal(s.status,'active');assert.equal(s.tasks[0].state,'queued');assert.ok(s.parentEndedAt);
});

test('authenticated orchestrate reopens a closed team; wrong capability cannot reopen it',async()=>{
 const statePath=path.join(tmp,'data','state.json');
 const state=JSON.parse(fs.readFileSync(statePath,'utf8'));
 state.sessions[sid].status='closed';state.sessions[sid].closedAt=new Date().toISOString();
 fs.writeFileSync(statePath,JSON.stringify(state));
 const args={session_id:sid,project_key:'demo',specialists:[],goal:'Restart the closed owner team for read-only acceptance'};
 const denied=await mcp([{jsonrpc:'2.0',id:40,method:'tools/call',params:{name:'herdr_orchestrate',arguments:{...args,session_token:'0'.repeat(64)}}}]);
 assert.equal(denied[0].result.isError,true);
 assert.equal(JSON.parse(fs.readFileSync(statePath,'utf8')).sessions[sid].status,'closed');
 // A genuine SessionEnd permanently blocks token-only restart.
 const stale=await mcp([{jsonrpc:'2.0',id:41,method:'tools/call',params:{name:'herdr_orchestrate',arguments:{...args,session_token:tok}}}]);
 assert.equal(stale[0].result.isError,true);
 assert.match(stale[0].result.content[0].text,/conversation ended/);
 // Resuming the parent via its real SessionStart hook reauthorizes the owner.
 await hook('start',sid);
 const afterResume=JSON.parse(fs.readFileSync(statePath,'utf8'));afterResume.sessions[sid].tasks[0].state='needs_review';fs.writeFileSync(statePath,JSON.stringify(afterResume));
 const accepted=await mcp([{jsonrpc:'2.0',id:42,method:'tools/call',params:{name:'herdr_orchestrate',arguments:{...args,session_token:tok}}}]);
 assert.equal(accepted[0].result.isError,undefined);
 assert.equal(JSON.parse(accepted[0].result.content[0].text).state,'queued');
 assert.equal(JSON.parse(fs.readFileSync(statePath,'utf8')).sessions[sid].endRequestedAt,null);
});

test('new authenticated Codex conversation retrieves historical report through MCP without agents',async()=>{
 const statePath=path.join(tmp,'data','state.json');
 const st=JSON.parse(fs.readFileSync(statePath,'utf8'));
 const old=st.sessions[sid].tasks[0];
 old.state='needs_review';
 const date=new Date(old.createdAt),day=date.toISOString().slice(0,10).split('-'),time=date.toISOString().slice(11,19).replaceAll(':','');
 const dir=path.join(tmp,'data','reports',old.projectKey,...day,time+'Z-'+old.id);fs.mkdirSync(dir,{recursive:true});
 const report=path.join(dir,'REPORT.md');
 fs.writeFileSync(report,'# Historical Herdr result\n\nVerified tests passed.\n');
 old.reportPath=report;
 fs.writeFileSync(statePath,JSON.stringify(st));
 const newcomer='thr_MCP_new_conversation_71234';
 const output=JSON.parse(await hook('start',newcomer));
 const token=output.hookSpecificOutput.additionalContext.match(/PRIVATE session_token is ([a-f0-9]{64})/)[1];
 const calls=await mcp([
  {jsonrpc:'2.0',id:200,method:'tools/call',params:{name:'herdr_tasks_list',arguments:{session_id:newcomer,session_token:token,project_key:'demo'}}},
  {jsonrpc:'2.0',id:201,method:'tools/call',params:{name:'herdr_task_report',arguments:{session_id:newcomer,session_token:token,task_id:old.id}}},
  {jsonrpc:'2.0',id:202,method:'tools/call',params:{name:'herdr_task_report',arguments:{session_id:newcomer,session_token:'0'.repeat(64),task_id:old.id}}}
 ]);
 const listing=JSON.parse(calls[0].result.content[0].text);
 assert.ok(listing.tasks.some(t=>t.task_id===old.id));
 const body=JSON.parse(calls[1].result.content[0].text);
 assert.equal(body.report_available,true);
 assert.equal(body.milestones.tracked,true);
 assert.ok(listing.tasks.find(t=>t.task_id===old.id).milestone_summary);
 assert.equal(body.milestones.rows.find(r=>r.id==='report_recorded').status,'passed');
 assert.match(body.report_excerpt,/Verified tests passed/);
 assert.equal(calls[2].result.isError,true);
 const mock=JSON.parse(fs.readFileSync(path.join(tmp,'mock.json'),'utf8'));
 assert.equal(mock.agents.length,0);
});

test('authenticated scoped QA-only submission persists baseline and rejects contradictory scopes',async()=>{
 const owner='thr_MCP_scoped_qa_owner_76321';
 const output=JSON.parse(await hook('start',owner));
 const token=output.hookSpecificOutput.additionalContext.match(/PRIVATE session_token is ([a-f0-9]{64})/)[1];
 const git=(...args)=>cp.execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
 git('init');git('config','user.name','Herdr Test');git('config','user.email','herdr-test@example.invalid');
 fs.writeFileSync(path.join(repo,'scope-fixture.cjs'),'module.exports = 1;\n');
 fs.writeFileSync(path.join(repo,'.gitignore'),'/.multivision-artifacts/\n');git('add','.gitignore');git('add','scope-fixture.cjs');git('commit','-m','scoped task fixture');
 const call=async(id,name,arguments_)=>{
  const [response]=await mcp([{jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:{session_id:owner,session_token:token,...arguments_}}}]);
  return response.result;
 };
 const baseArgs={project_key:'demo',goal:'Test the current checkout and return the authorized results',allow_file_edits:false};
 const contradiction=await call(301,'herdr_orchestrate',{...baseArgs,task_scope:{implementation:true,testing:false}});
 assert.equal(contradiction.isError,true);
 assert.match(contradiction.content[0].text,/allow_file_edits/);
 const excluded=await call(302,'herdr_orchestrate',{...baseArgs,task_scope:{implementation:false,testing:true,excluded_roles:['qa']}});
 assert.equal(excluded.isError,true);
 assert.match(excluded.content[0].text,/excluded|unavailable/);
 let state=JSON.parse(fs.readFileSync(path.join(tmp,'data','state.json'),'utf8'));
 assert.equal(state.sessions[owner].tasks.length,0);
 const accepted=await call(303,'herdr_orchestrate',{...baseArgs,task_scope:{implementation:false,testing:true}});
 assert.equal(accepted.isError,undefined);
 const result=JSON.parse(accepted.content[0].text);
 assert.equal(result.state,'queued');
 assert.equal(result.milestones.profile,'owner_scoped');
 assert.equal(result.milestones.scope.implementation,false);
 assert.equal(result.milestones.scope.testing,true);
 assert.deepEqual(result.milestones.scope.required_roles,['qa']);
 assert.equal(result.milestones.rows.find(r=>r.id==='git_handoff').status,'excluded');
 assert.equal(result.milestones.rows.find(r=>r.id==='qa_baseline').status,'passed');
 state=JSON.parse(fs.readFileSync(path.join(tmp,'data','state.json'),'utf8'));
 const task=state.sessions[owner].tasks.find(t=>t.id===result.task_id);
 assert.equal(task.allowFileEdits,false);
 assert.deepEqual(task.specialists,[]);
 assert.equal(task.gitCheckpoint.head,git('rev-parse','HEAD'));
 assert.match(task.gitCheckpoint.indexFingerprint,/^[a-f0-9]{64}$/);
 const status=await call(304,'herdr_task_status',{task_id:result.task_id});
 assert.equal(status.isError,undefined);
 assert.deepEqual(JSON.parse(status.content[0].text).milestones.scope,result.milestones.scope);
 const denied=await call(305,'herdr_task_status',{task_id:result.task_id,session_token:'0'.repeat(64)});
 assert.equal(denied.isError,true);
 assert.equal(JSON.parse(fs.readFileSync(path.join(tmp,'mock.json'),'utf8')).agents.length,0);
});

test('owner checkout preview finds the linked branch without a path or SHA and does not queue an edit',async()=>{
 const root=path.join(tmp,'review-existing');
 const other=path.join(tmp,'not-a-git-folder');
 fs.mkdirSync(other);
 const git=(...args)=>cp.execFileSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true}).trim();
 git('init','-q');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','Baseline');
 git('worktree','add','-q','-b','test/current-checkout',root);
 const baseline=git('rev-parse','HEAD');
 const call=async (label,cwd,extra={},bad=false)=>{
  const id='thr_MCP_preview_'+label;
  const out=JSON.parse(await hook('start',id,cwd)).hookSpecificOutput.additionalContext;
  const token=out.match(/PRIVATE session_token is ([a-f0-9]{64})/)[1];
  const [reply]=await mcp([{jsonrpc:'2.0',id:52,method:'tools/call',params:{name:'multivision_review_current_checkout',
   arguments:{session_id:id,session_token:bad?'0'.repeat(64):token,...extra}}}]);
  return reply.result;
 };
 const ok=await call('ready',root);
 const plan=JSON.parse(ok.content[0].text);
 assert.equal(plan.plan_only,true);
 assert.equal(plan.project_key,'demo');
 assert.equal(plan.branch,'test/current-checkout');
 assert.equal(plan.task_workspace.baseline,baseline);
 assert.equal(plan.task_workspace.path,fs.realpathSync.native(root));
 assert.match((await call('wrong_capability',root,{},true)).content[0].text,/does not match/);
 assert.match((await call('fake_input',root,{path:other})).content[0].text,/not a supplied path/);
 assert.match((await call('not_git',other)).content[0].text,/not open in a Git checkout/);
 const unborn=path.join(tmp,'review-unborn');fs.mkdirSync(unborn);
 cp.execFileSync('git',['-C',unborn,'init','-q']);
 assert.match((await call('unborn',unborn)).content[0].text,/no commits.*multivision_edit_here/i);
 fs.writeFileSync(path.join(root,'draft.txt'),'stay untouched');
 assert.match((await call('dirty',root)).content[0].text,/uncommitted changes/);
 assert.equal(fs.readFileSync(path.join(root,'draft.txt'),'utf8'),'stay untouched');
 const state=JSON.parse(fs.readFileSync(path.join(tmp,'data','state.json'),'utf8'));
 assert.ok(Object.values(state.sessions).filter(s=>s.id.startsWith('thr_MCP_preview_')).every(s=>s.tasks.length===0));
});

test('default in-place edit binds only the current clean registered Git root and creates no worktree',async()=>{
 const root=path.join(tmp,'direct-edit-repo');
 fs.mkdirSync(root);
 const opts={encoding:'utf8',windowsHide:true};
 const git=(...args)=>cp.execFileSync('git',['-C',root,...args],opts).trim();
 git('init','-q');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','Baseline');
 const prior=fs.readFileSync(file,'utf8'),newCfg=JSON.parse(prior);
 newCfg.projects.push({key:'directedit',path:root,label:'Direct edit'});
 fs.writeFileSync(file,JSON.stringify(newCfg));
 const authorize=async (id,folder)=>{
  const out=JSON.parse(await hook('start',id,folder)).hookSpecificOutput.additionalContext;
  return {session_id:id,session_token:out.match(/PRIVATE session_token is ([a-f0-9]{64})/)[1]};
 };
 const call=async (name,args)=>{
  const [reply]=await mcp([{jsonrpc:'2.0',id:82,method:'tools/call',params:{name,arguments:args}}]);
  return reply.result;
 };
 try{
  const credentials=await authorize('thr_MCP_direct_checkout',root),elsewhere=await authorize('thr_MCP_direct_elsewhere',repo);
  const preview=await call('multivision_review_current_checkout',credentials);
  assert.equal(preview.isError,undefined,preview.content[0].text);
  const plan=JSON.parse(preview.content[0].text);
  assert.equal(plan.project_key,'directedit');
  assert.deepEqual(plan.task_workspace,{path:fs.realpathSync.native(root),baseline:git('rev-parse','HEAD'),edit_in_place:true});
  assert.match(plan.next,/edit this exact folder directly/);
  const edit={project_key:plan.project_key,goal:'Implement a small approved website in this project.',allow_file_edits:true,
   task_scope:{implementation:true,testing:false},task_workspace:plan.task_workspace};
  assert.match((await call('multivision',{...elsewhere,...edit})).content[0].text,/current local Codex project/);
  assert.match((await call('multivision',{...credentials,...edit,task_scope:undefined})).content[0].text,/explicit scope/);
  assert.match((await call('multivision',{...credentials,...edit,task_workspace:{...edit.task_workspace,baseline:'0'.repeat(40)}})).content[0].text,/differs/);
  fs.writeFileSync(path.join(root,'notes.txt'),'not authorized');
  assert.match((await call('multivision',{...credentials,...edit})).content[0].text,/clean checkout/);
  fs.unlinkSync(path.join(root,'notes.txt'));
  const accepted=await call('multivision',{...credentials,...edit});
  assert.equal(accepted.isError,undefined,accepted.content[0].text);
  const answer=JSON.parse(accepted.content[0].text);
  assert.equal(answer.checkout,fs.realpathSync.native(root));
  assert.equal(answer.state,'queued');
  const snapshot=JSON.parse(fs.readFileSync(path.join(tmp,'data','state.json'),'utf8'));
  assert.equal(snapshot.sessions[credentials.session_id].tasks[0].checkoutMode,'in_place');
  assert.equal(snapshot.sessions[credentials.session_id].tasks[0].artifactStorage,'private_in_place');
  assert.equal(git('worktree','list','--porcelain').split('\n').filter(l=>l.startsWith('worktree ')).length,1);
  assert.deepEqual(fs.readdirSync(root),['.git']);
  const resolve = "const c=require('./src/common.cjs'); const w=require('./src/tasks/task-workspace.cjs'); w.resolve(c.readState().sessions.thr_MCP_direct_checkout.tasks[0]);";
  const run=()=>cp.spawnSync(process.execPath,['-e',resolve],{...opts,cwd:path.resolve(__dirname,'..'),env:fixtureEnv()});
  assert.equal(run().status,0);
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','Changed baseline');
  const changed=run();
  assert.equal(changed.status,1);
  assert.match(changed.stderr,/Approved task baseline changed/);
 }finally{
  fs.writeFileSync(file,prior);
 }
});

test('plain-folder setup and exact new-file evidence work even when Git is not on PATH',async()=>{
 const root=path.join(tmp,'empty-folder-project');
 fs.mkdirSync(root);
 const original=fs.readFileSync(file,'utf8'),cfg2=JSON.parse(original);
 cfg2.projects.push({key:'plain-demo',path:root,label:'Plain'});
 fs.writeFileSync(file,JSON.stringify(cfg2));
 const pathKey=Object.keys(process.env).find(k=>k.toLowerCase()==='path')||'PATH';
 const originalPath=process.env[pathKey];
 const withoutGit=path.join(tmp,'no-git-tools');
 fs.mkdirSync(withoutGit);
 process.env[pathKey]=withoutGit;
 try{
  assert.equal(cp.spawnSync('git',['--version'],{cwd:root}).error?.code,'ENOENT');
  const id='thr_MCP_plain_folder_trial';
  const out=JSON.parse(await hook('start',id,root)).hookSpecificOutput.additionalContext;
  const auth={session_id:id,session_token:out.match(/PRIVATE session_token is ([a-f0-9]{64})/)[1]};
  const names=['index.html','script.js','style.css'];
  const call=async(name,args)=>(await mcp([{jsonrpc:'2.0',id:90,method:'tools/call',params:{name,arguments:{...auth,...args}}}]))[0].result;
  const unsafe=await call('multivision_review_current_checkout',{edit_in_place:true,new_files:['../escape.txt']});
  assert.match(unsafe.content[0].text,/new file names/);
  const preview=await call('multivision_review_current_checkout',{new_files:names});
  assert.equal(preview.isError,undefined,preview.content[0].text);
  const plan=JSON.parse(preview.content[0].text);
  assert.equal(plan.project_key,'plain-demo');
  assert.equal(plan.task_workspace.plain_folder,true);
  assert.deepEqual(plan.task_workspace.new_files,names);
  assert.equal(plan.task_workspace.baseline,undefined);
  const ask={project_key:plan.project_key,goal:'Create the approved three-file website.',allow_file_edits:true,
   task_scope:{implementation:true,testing:false},task_workspace:plan.task_workspace};
  fs.writeFileSync(path.join(root,'prior.txt'),'prior content');
  assert.match((await call('multivision',ask)).content[0].text,/no longer empty/);
  fs.unlinkSync(path.join(root,'prior.txt'));
  assert.match((await call('multivision',{...ask,task_scope:{implementation:true,testing:true}})).content[0].text,/testing off/);
  const accepted=await call('multivision',ask);
  assert.equal(accepted.isError,undefined,accepted.content[0].text);
  assert.deepEqual(fs.readdirSync(root),[]);
  const state=JSON.parse(fs.readFileSync(path.join(tmp,'data','state.json'),'utf8'));
  const task=state.sessions[id].tasks[0],workspace=require('../src/tasks/task-workspace.cjs');
  assert.equal(task.checkoutMode,'plain_folder');
  assert.equal(task.gitCheckpoint.head,null);
  const initial=workspace.capture(task,root);
  const assignments=require('../src/assignments/assignment-evidence.cjs');
  const assignId='a'.repeat(24);
  assignments.start(task,'engineer',assignId,initial,new Date().toISOString());
  const report={assignmentId:assignId,outcome:'completed',requests:[]};
  const check=()=>assignments.record(task,'engineer',report,workspace.capture(task,root),new Date().toISOString());
  assert.throws(check,/exact approved file list/);
  for(const n of names)fs.writeFileSync(path.join(root,n),'fixture '+n);
  fs.writeFileSync(path.join(root,'extra.txt'),'unexpected');
  assert.throws(check,/exact approved file list/);
  fs.unlinkSync(path.join(root,'extra.txt'));
  assert.equal(check(),true);
  assert.deepEqual(fs.readdirSync(root).sort(),names);
  assert.ok(!fs.existsSync(path.join(root,'.git')));
 }finally{
  fs.writeFileSync(file,original);
  if(originalPath===undefined)delete process.env[pathKey];else process.env[pathKey]=originalPath;
 }
});

test('solo directory admission and managed execution',()=>currentFolderCases(true));
test('create-here remembers exact folder trust, supports revocation and never registers a project',async()=>{
 return currentFolderCases(false);
});
async function currentFolderCases(soloOnly){
 const statefile=path.join(tmp,'data','state.json'),permanent=fs.readFileSync(file,'utf8');
 const files=['index.html','style.css','script.js'];
 let root=path.join(tmp,soloOnly?'solo-site':'unregistered-site');
 const mockPath=path.join(tmp,'mock.json');
 fs.mkdirSync(root);
 const credentials=async name=>{
  const id='thr_native_approval_'+name;
  const raw=JSON.parse(await hook('start',id,root)).hookSpecificOutput.additionalContext;
  return {session_id:id,session_token:raw.match(/PRIVATE session_token is ([a-f0-9]{64})/)[1]};
 };
 function count(id){return JSON.parse(fs.readFileSync(statefile,'utf8')).sessions[id].tasks.length;}
 const models=path.join(tmp,'catalog.cjs');
 fs.writeFileSync(models,`
 if(process.env.MV_TEST_APPROVAL_CLOCK==='1'){
  const original=setTimeout;
  global.setTimeout=(fn,ms,...args)=>original(fn,ms===50000||ms===90000?ms/100:ms,...args);
 }
 require(${JSON.stringify(require.resolve('../dashboard/connections/model-catalog.cjs'))}).listCodexModels=async()=>({account:'connected',models:process.env.NO_MODELS==='codex'?[]:[{id:'gpt-6.1-sol'}]});
 require(${JSON.stringify(require.resolve('../src/runtimes/opencode-discovery.cjs'))}).listManagedOpenCodeModels=async()=>process.env.NO_MODELS?[]:[{id:'localtrial/qwen3-instruct-4b'}];`);
 async function run(auth,decision,{support=true,extra,onReview=()=>{},editHere=false,directoryHere=false,priorCount=0,offline=false}={}){
  const child=cp.spawn(process.execPath,['--require',models,path.join(__dirname,'..','src','mcp-server.cjs')],{env:{...fixtureEnv(),NO_MODELS:offline||'',MV_TEST_APPROVAL_CLOCK:(decision==='timeout'||decision==='slow'&&process.env.MV_REAL_APPROVAL_CLOCK!=='1')?'1':''},stdio:['pipe','pipe','pipe']});
  const send=q=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...q})+'\n');
  child.stderr.resume();
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{child.kill();reject(new Error('MCP approval test timed out'));},decision==='slow'&&process.env.MV_REAL_APPROVAL_CLOCK==='1'?75000:6000);
   let carry='',requests=0;
   function fail(e){clearTimeout(timer);child.kill();reject(e);}
   child.on('error',fail);
   child.stdout.on('data',chunk=>{
    carry+=chunk.toString();
    for(let offset;(offset=carry.indexOf('\n'))>=0;){
     const line=carry.slice(0,offset);carry=carry.slice(offset+1);
     if(!line)continue;
     try{
      const q=JSON.parse(line);
      if(q.id===1)send({id:2,method:'tools/call',params:{name:directoryHere?'multivision_work_here':editHere?'multivision_edit_here':'multivision_create_here',arguments:{
       ...auth,...(directoryHere?{goal:'Edit index.html and create src/main.js.'}:editHere?{goal:'Change the sample site button label.'}:
        {goal:'Build a small static website with these files.',new_files:files}),...extra}}});
      else if(q.method==='elicitation/create'){
       requests++;
       onReview(q.params.message);
       assert.equal(count(auth.session_id),priorCount);
       if(q.params.message.startsWith('Release the previous team'))assert.match(q.params.message,/team [a-f0-9]{10}/);
       else if(directoryHere){if(extra?.read_only===true){assert.match(q.params.message,/read-only inspection/);assert.match(q.params.message,/No file edits or test execution/);assert.ok(q.params.message.includes(fs.realpathSync.native(root)));}else{assert.match(q.params.message,/Allow MultiVision to work in this directory/);assert.ok(q.params.message.includes(fs.realpathSync.native(root)));if(extra?.verification)assert.match(q.params.message,/Independent verification:/);else assert.doesNotMatch(q.params.message,/No new files|No shell|No tests|Requested work:|Edit index.html/);}}else if(editHere){assert.match(q.params.message,/Allow MultiVision to make the requested edits in this folder/);assert.ok(q.params.message.includes(fs.realpathSync.native(root)));}
       else assert.equal(q.params.message,'Trust the current empty folder for MultiVision to create new files?');
       if(decision==='cancel')send({method:'notifications/cancelled',params:{requestId:2}});
       else if(decision==='client_cancel')send({id:q.id,result:{action:'cancel'}});
       else if(decision==='client_error')send({id:q.id,error:{code:-32603,message:'client failed'}});
       else if(decision==='timeout'){/* intentionally no reply */}
       else if(decision==='slow')setTimeout(()=>send({id:q.id,result:{action:'accept',content:{}}}),process.env.MV_REAL_APPROVAL_CLOCK==='1'?55000:650);
       else if(decision==='stale'){
        fs.writeFileSync(path.join(root,'keep.txt'),'user data');send({id:q.id,result:{action:'accept',content:{}}});
       }else{
        send({id:'unrelated-approval',result:{action:'accept',content:{}}});
        send({id:q.id,result:{action:decision,content:{}}});
       }
      }else if(q.id===2){if(q.error)throw Error(q.error.message);clearTimeout(timer);child.stdin.end();resolve({result:q.result,requests});}
     }catch(e){fail(e);}
    }
   });
   send({id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:support?{elicitation:{}}:{}}});
  });
 }
 if(soloOnly){
  const originalMock=fs.readFileSync(mockPath),priorState=fs.existsSync(statefile)?fs.readFileSync(statefile):null;
  try{
   const writer={role:'writer',displayName:'Solo Writer',harness:'codex',model:'gpt-6.1-sol',effort:'low',capability:'edit',instructions:'engineer.md',soloEnabled:true,directoryOnly:true,appsEnabled:false,mcpServers:{}};
   fs.writeFileSync(file,JSON.stringify({...cfg,useModelOverrides:true,agents:[...cfg.agents,writer]}));
   fs.writeFileSync(mockPath,JSON.stringify({agents:[],workspaces:[],panes:[],calls:[],fixtureEndpointReady:true}));
   const auth=await credentials('solo'),id=require('../src/config/team-catalog.cjs').rosterId('writer');
   const state=()=>JSON.parse(fs.readFileSync(statefile));
   const session=()=>state().sessions[auth.session_id];
   const catalog=require('../src/config/team-catalog.cjs'),team_id='a'.repeat(16),coordinator=catalog.rosterId('ceo');
   const saved=state(),owner=session().ownerId;
   saved.dashboardAgentPlans={...saved.dashboardAgentPlans,[owner]:{defaultTeamEnabled:false,agents:[],teams:[{id:team_id,name:'Writers',mode:'delegating',agents:[coordinator,id],coordinator}]}};
   fs.writeFileSync(statefile,JSON.stringify(saved));
   const [listed]=await mcp([{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'multivision_list_teams',arguments:auth}}]);
   const options=JSON.parse(listed.result.content[0].text);
   assert.equal(options.solo_agents[0].id,id);
   assert.equal(options.default_team_enabled,false);
   assert.equal(options.teams[0].supported_directory_route,true);
   assert.ok(!options.default_members.some(a=>a.id===id));
   const request=extra=>run(auth,'accept',{directoryHere:true,extra});
   for(const extra of [{}, {team_id:catalog.DEFAULT_TEAM_ID}, {team_id,required_roles:[catalog.rosterId('engineer')]},{team_id:'b'.repeat(16)},{solo_agent_id:'f'.repeat(16)},{solo_agent_id:id,team_id:'default'}]){
    const denied=await request(extra);
    assert.equal(denied.requests,0);
    assert.ok(denied.result.isError);
   }
   const accepted=await request({solo_agent_id:id});
   assert.equal(accepted.result.isError,undefined,accepted.result.content[0].text);
   assert.equal(accepted.requests,1);
   assert.deepEqual(Object.keys(session().tasks[0].directoryAgentPlan),['writer']);
   const initialState=fs.readFileSync(statefile),initialMock=fs.readFileSync(mockPath);
   const script=`
    require('./src/evidence/qa-transcript.cjs').assignmentFinal=(worker,task,role)=>{
     if(process.argv[2]==='bad-report')return 'Unverified completion without an assignment ID';
     require('fs').writeFileSync(require('path').join(worker.cwd,'index.html'),'fixture');
     return 'Completed.\\nHERDR_ASSIGNMENT_RESULT '+task.assignmentIds[role]+':{"outcome":"completed","requests":[]}';
    };
    require('./src/runner.cjs').runSession(process.argv[1]).catch(e=>{console.error(e);process.exitCode=1});
   `;
   const execute=mode=>cp.execFileSync(process.execPath,['-e',script,auth.session_id,mode],{cwd:path.join(__dirname,'..'),timeout:25000,env:{...fixtureEnv(),CODEX_HOME:path.join(tmp,'codex'),HSO_RUNNER_LAUNCH_ID:session().runnerLaunch?.id||''}});
   const cancelled=state();
   cancelled.sessions[auth.session_id].tasks[0].cancelRequestedAt=new Date().toISOString();
   fs.writeFileSync(statefile,JSON.stringify(cancelled));
   execute('cancel');
   assert.equal(session().tasks[0].state,'cancelled');
   assert.equal(JSON.parse(fs.readFileSync(mockPath)).agents.length,0);
   fs.writeFileSync(statefile,initialState);
   execute('bad-report');
   assert.equal(session().tasks[0].state,'failed');
   assert.match(session().tasks[0].error,/structured assignment report/);
   fs.writeFileSync(statefile,initialState);
   fs.writeFileSync(mockPath,initialMock);
   execute('success');
   const task=session().tasks[0];
   assert.equal(task.state,'reported',task.error);
   assert.ok(fs.existsSync(task.reportPath));
   assert.ok(fs.readFileSync(task.reportPath,'utf8').includes('HERDR_ASSIGNMENT_RESULT '+task.assignmentIds.writer));
   assert.deepEqual(Object.keys(session().workers),['writer']);
   assert.ok(session().workers.writer.releaseRequestedAt);
   const starts=JSON.parse(fs.readFileSync(mockPath)).calls.filter(a=>a[0]==='agent'&&a[1]==='start');
   assert.equal(starts.length,1);
   assert.match(starts[0].join(' '),/gpt-6\.1-sol/);
   const sweep=()=>cp.execFileSync(process.execPath,['-e',"require('./src/runner.cjs').sweep()"],{cwd:path.join(__dirname,'..'),timeout:15000,env:{...fixtureEnv(),CODEX_HOME:path.join(tmp,'codex')}});
   sweep();
   assert.ok(session().workers.writer.exitRequestedAt);
   sweep();
   assert.equal(session().workers.writer.phase,'exited');
   root=path.join(tmp,'named-team');fs.mkdirSync(root);
   const second=await credentials('named');
   const named=await run(second,'accept',{directoryHere:true,extra:{team_id,required_roles:[id]}});
   assert.equal(named.result.isError,undefined,named.result.content[0].text);
   const selected=state().sessions[second.session_id].tasks[0];
   assert.equal(selected.directoryTeamId,team_id);
   assert.deepEqual(selected.taskScope.required_roles,['writer']);
   assert.deepEqual(Object.keys(selected.directoryAgentPlan).sort(),['ceo','writer']);
   root=path.join(tmp,'read-only-research-team');fs.mkdirSync(root);fs.writeFileSync(path.join(root,'sample.txt'),'Synthetic reference');
   const researchAgent={role:'researcher',displayName:'Researcher',harness:'codex',model:'gpt-6.1-sol',effort:'low',capability:'read',instructions:'notetaker.md',directoryOnly:true};
   const researchCfg=JSON.parse(fs.readFileSync(file,'utf8'));researchCfg.agents.push(researchAgent);fs.writeFileSync(file,JSON.stringify(researchCfg));
   const research=await credentials('research_team'),researcher=catalog.rosterId('researcher'),researchTeam='c'.repeat(16),researchState=state();
   researchState.dashboardAgentPlans[owner].teams.push({id:researchTeam,name:'Research',mode:'delegating',agents:[coordinator,researcher],coordinator});fs.writeFileSync(statefile,JSON.stringify(researchState));
   const [researchList]=await mcp([{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'multivision_list_teams',arguments:research}}]);
   const rTeam=JSON.parse(researchList.result.content[0].text).teams.find(t=>t.id===researchTeam);assert.equal(rTeam.supported_directory_route,false);assert.equal(rTeam.supported_read_only_route,true);
   const researchRequest={team_id:researchTeam,read_only:true,goal:'Inspect the synthetic reference and report findings.',required_roles:[researcher]};
   const refused=await run(research,'accept',{directoryHere:true,extra:{...researchRequest,read_only:false}});assert.equal(refused.requests,0);assert.ok(refused.result.isError);
   const denyRead=await run(research,'decline',{directoryHere:true,extra:researchRequest});assert.equal(denyRead.requests,1);assert.equal(JSON.parse(denyRead.result.content[0].text).state,'not_submitted');
   const acceptedRead=await run(research,'accept',{directoryHere:true,extra:researchRequest});assert.equal(acceptedRead.requests,1);assert.equal(acceptedRead.result.isError,undefined,acceptedRead.result.content[0].text);
   const readTask=state().sessions[research.session_id].tasks[0];assert.equal(readTask.mode,'read_only');assert.equal(readTask.allowFileEdits,false);assert.equal(readTask.taskScope.testing,false);assert.deepEqual(Object.keys(readTask.directoryAgentPlan).sort(),['ceo','researcher']);assert.deepEqual(fs.readdirSync(root),['sample.txt']);
   root=path.join(tmp,'explicit-delivery-verification');fs.mkdirSync(root);const explicit=await credentials('explicit_verification');
   const wrong=await run(explicit,'accept',{directoryHere:true,extra:{team_id,verification:'required'}});assert.equal(wrong.requests,0);assert.ok(wrong.result.isError);assert.match(wrong.result.content[0].text,/independent verifier/);
   const allowed=await run(explicit,'accept',{directoryHere:true,extra:{team_id,verification:'none',goal:'Create a bounded sample without checks.'}});assert.equal(allowed.requests,1);assert.equal(allowed.result.isError,undefined,allowed.result.content[0].text);
   const explicitTask=state().sessions[explicit.session_id].tasks[0];assert.equal(explicitTask.taskScope.verification_policy,'none');assert.equal(explicitTask.taskScope.testing,false);
  }finally{
   fs.writeFileSync(file,permanent);fs.writeFileSync(mockPath,originalMock);
   if(priorState)fs.writeFileSync(statefile,priorState);
  }
  return;
 }
 async function forget(auth){
  const [row]=await mcp([{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'multivision_forget_folder',arguments:auth}}]);
  assert.equal(row.result.isError,undefined,row.result.content[0].text);
  return JSON.parse(row.result.content[0].text);
 }
 const no=await credentials('denied');
 const denied=await run(no,'decline');
 assert.equal(denied.requests,1);
 assert.equal(JSON.parse(denied.result.content[0].text).state,'not_submitted');
 assert.equal(count(no.session_id),0);
 assert.deepEqual(JSON.parse(fs.readFileSync(statefile,'utf8')).folderTrust??{},{});

 const noClient=await credentials('no_client');
 const unsupported=await run(noClient,'accept',{support:false});
 assert.equal(unsupported.requests,0);
 assert.match(unsupported.result.content[0].text,/cannot show an in-chat approval/);
 assert.equal(count(noClient.session_id),0);

 const supplied=await credentials('supplied_path');
 const refused=await run(supplied,'accept',{extra:{path:repo}});
 assert.equal(refused.requests,0);
 assert.match(refused.result.content[0].text,/Only the current local Codex folder/);

 const cancelled=await credentials('cancelled');
 assert.match((await run(cancelled,'cancel')).result.content[0].text,/approval was cancelled/i);
 assert.equal(count(cancelled.session_id),0);

 const race=await credentials('changed');
 const stale=await run(race,'stale');
 assert.match(stale.result.content[0].text,/no longer empty/);
 assert.equal(count(race.session_id),0);
 assert.equal(fs.readFileSync(path.join(root,'keep.txt'),'utf8'),'user data');
 fs.unlinkSync(path.join(root,'keep.txt'));

 const yes=await credentials('approved');
 const accepted=await run(yes,'accept');
 assert.equal(accepted.requests,1);
 assert.equal(accepted.result.isError,undefined,accepted.result.content[0].text);
 const response=JSON.parse(accepted.result.content[0].text);
 assert.equal(response.state,'queued');
 assert.equal(response.checkout,fs.realpathSync.native(root));
 assert.equal(count(yes.session_id),1);
 const saved=JSON.parse(fs.readFileSync(statefile,'utf8')).sessions[yes.session_id].tasks[0];
 assert.equal(saved.oneTimeFolder,true);
 assert.equal(saved.projectKey,'folder-'+saved.id);
 assert.equal(fs.readFileSync(file,'utf8'),permanent);
 assert.deepEqual(fs.readdirSync(root),[]);
 const runner=cp.spawnSync(process.execPath,['-e',"const c=require('./src/common.cjs');const p=require('./src/project-identity.cjs');const s=c.readState().sessions.thr_native_approval_approved;p.assertTask(s.tasks[0]);p.assertSession(s);"],{
  cwd:path.resolve(__dirname,'..'),env:fixtureEnv(),encoding:'utf8',windowsHide:true
 });
 assert.equal(runner.status,0,runner.stderr);
 const replay=await run(yes,'accept');
 assert.equal(replay.requests,0);
 assert.equal(count(yes.session_id),1);
 const prior=JSON.parse(fs.readFileSync(statefile,'utf8'));
 prior.sessions[yes.session_id].tasks[0].state='failed';
 fs.writeFileSync(statefile,JSON.stringify(prior));
 const retry=await credentials('already_trusted');
 const remembered=await run(retry,'accept',{support:false});
 assert.equal(remembered.requests,0);
 assert.equal(JSON.parse(remembered.result.content[0].text).state,'queued');
 assert.equal(count(retry.session_id),1);
 assert.deepEqual(fs.readdirSync(root),[]);

 const {trust_removed}=await forget(retry);
 assert.equal(trust_removed,true);
 assert.ok(!Object.keys(JSON.parse(fs.readFileSync(statefile,'utf8')).folderTrust).length);
 const revoked=await credentials('after_forget');
 const again=await run(revoked,'decline');
 assert.equal(again.requests,1);
 assert.equal(count(revoked.session_id),0);

 root=path.join(tmp,'general-directory');fs.mkdirSync(root);
 fs.writeFileSync(path.join(root,'index.html'),'existing');
 fs.mkdirSync(path.join(root,'assets'));
 fs.writeFileSync(path.join(root,'assets','style.css'),'keep');
 const directoryDenied=await credentials('dir_denied');
 assert.equal(JSON.parse((await run(directoryDenied,'decline',{directoryHere:true})).result.content[0].text).state,'not_submitted');
 assert.equal(count(directoryDenied.session_id),0);
 const directoryRace=await credentials('dir_stale');
 const raced=await run(directoryRace,'stale',{directoryHere:true});
 assert.match(raced.result.content[0].text,/Directory changed after owner review/);
 assert.equal(count(directoryRace.session_id),0);
 fs.unlinkSync(path.join(root,'keep.txt'));
 const directoryMockBefore=JSON.parse(fs.readFileSync(mockPath,'utf8'));
 fs.writeFileSync(mockPath,JSON.stringify({...directoryMockBefore,fixtureEndpointReady:true}));
 for(const [decision,pattern] of [['client_cancel',/approval was cancelled/i],['client_error',/approval client returned an error/i],['timeout',/approval timed out/i]]){
  const testAuth=await credentials('dir_'+decision);
  const result=await run(testAuth,decision,{directoryHere:true});
  assert.match(result.result.content[0].text,pattern);
  assert.equal(count(testAuth.session_id),0);
 }
 const directoryApproved=await credentials('dir_approved');
 const approvedDirectory=await run(directoryApproved,'slow',{directoryHere:true});
 assert.equal(approvedDirectory.requests,1);
 assert.equal(approvedDirectory.result.isError,undefined,approvedDirectory.result.content[0].text);
 const dirTask=JSON.parse(fs.readFileSync(statefile,'utf8')).sessions[directoryApproved.session_id].tasks[0];
 const dirScope=require('../src/tasks/task-scope.cjs');
 assert.equal(dirTask.directoryWork,true);
 assert.equal(dirTask.plainFolderFiles,undefined);
 assert.equal(dirTask.allowFileEdits,true);
 assert.equal(dirTask.taskScope.testing,true);
 assert.equal(dirScope.testingRequired(dirTask),false);
 assert.equal(dirScope.allowed(dirTask,'qa'),true);
 assert.match(dirScope.workerPolicy(dirTask,'engineer'),/Create and modify files and subdirectories/);
 assert.match(dirScope.workerPolicy(dirTask,'cto'),/No file edits authorized/);
 assert.equal(dirScope.testingRequired({...dirTask,assignmentIds:{qa:'test'}}),true);
 assert.equal(fs.readFileSync(path.join(root,'assets','style.css'),'utf8'),'keep');
 assert.equal(fs.existsSync(path.join(root,'src')),false);
 const dirEvidence=require('../src/assignments/assignment-evidence.cjs');
 assert.equal(dirScope.coordinatorReports(dirTask),true);
 assert.equal(dirScope.needsCheckpoint(dirTask),false);
 const directoryAssignment=dirEvidence.newId();
 require('../src/assignments/assignment-attempts.cjs').begin(dirTask,'engineer',directoryAssignment,'delegate',new Date().toISOString());
 dirEvidence.start(dirTask,'engineer',directoryAssignment,null);
 fs.writeFileSync(path.join(root,'index.html'),'edited');
 fs.mkdirSync(path.join(root,'src'));
 fs.writeFileSync(path.join(root,'src','main.js'),'created');
 const approvedReport=dirEvidence.parseReport('HERDR_ASSIGNMENT_RESULT '+directoryAssignment+': {"outcome":"completed"}',directoryAssignment,'engineer');
 for(let i=0;i<50;i++){const sub=path.join(root,'src','module-'+i);fs.mkdirSync(sub);fs.writeFileSync(path.join(sub,'file.js'),'export const n = '+i);}
 fs.unlinkSync(path.join(root,'assets','style.css'));
 assert.equal(dirEvidence.record(dirTask,'engineer',approvedReport,null,new Date().toISOString()),true);
 dirTask.delegations.engineer='done';dirTask.reportsRead={engineer:new Date().toISOString()};
 assert.deepEqual(require('../src/tasks/task-milestones.cjs').completionGaps(dirTask),[]);
 assert.equal(dirTask.engineerHandoff,undefined);
 assert.equal(fs.readFileSync(path.join(root,'index.html'),'utf8'),'edited');
 assert.equal(fs.readdirSync(path.join(root,'src')).length,51);
 assert.equal(fs.existsSync(path.join(root,'assets','style.css')),false);

 // Explicitly selected team in a clean Git root: use real owner MCP admission,
 // a synthetic Git fixture and stable IDs rather than a role name.
 root=path.join(tmp,'capability-team-git');fs.mkdirSync(root);
 fs.writeFileSync(path.join(root,'index.html'),'initial');
 cp.execFileSync('git',['-C',root,'init','-q']);
 cp.execFileSync('git',['-C',root,'add','index.html']);
 cp.execFileSync('git',['-C',root,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture']);
 const gitHead=cp.execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const teamConfig=JSON.parse(permanent);
 teamConfig.agents.find(a=>a.role==='cto').capabilities=['read','edit'];
 teamConfig.agents.find(a=>a.role==='security').capabilities=['test'];
 fs.writeFileSync(file,JSON.stringify(teamConfig));
 const teamAuth=await credentials('selected_team_git');
 const team='a'.repeat(16),lead='b'.repeat(16),writer='c'.repeat(16),checker='d'.repeat(16);
 const fixtureState=JSON.parse(fs.readFileSync(statefile,'utf8')),owner=fixtureState.sessions[teamAuth.session_id].ownerId;
 fixtureState.dashboardAgentPlans={[owner]:{agents:[
  {id:lead,name:'Studio Lead',instructions:'Coordinate the team',runtime:'codex',model:'gpt-6.1-sol',requiredCapabilities:['read'],legacyRole:'devops'},
  {id:writer,name:'QA',instructions:'Edit website source',runtime:'codex',model:'gpt-6.1-sol',requiredCapabilities:['read','edit'],legacyRole:'cto'},
  {id:checker,name:'Independent Checker',instructions:'Verify the checkout',runtime:'codex',model:'gpt-6.1-sol',requiredCapabilities:['test'],legacyRole:'security'}
 ],teams:[{id:team,name:'Studio Team',mode:'delegating',agents:[lead,writer,checker],coordinator:lead}]}};
 fs.writeFileSync(statefile,JSON.stringify(fixtureState));
 try {
  const [listed]=await mcp([{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'multivision_list_teams',arguments:teamAuth}}]);
  const teamList=JSON.parse(listed.result.content[0].text);
  assert.equal(teamList.teams[0].id,team);assert.equal(teamList.teams[0].supported_directory_route,true);
  const outsider=await run(teamAuth,'accept',{directoryHere:true,extra:{team_id:team,required_roles:['engineer']}});
  assert.equal(outsider.requests,0);assert.equal(count(teamAuth.session_id),0);
  const queuedTeam=await run(teamAuth,'accept',{directoryHere:true,extra:{team_id:team,required_roles:[writer,checker]},onReview:msg=>assert.match(msg,/Team: Studio Team/)});
  assert.equal(queuedTeam.requests,1);assert.equal(queuedTeam.result.isError,undefined,queuedTeam.result.content[0].text);
  const saved=JSON.parse(fs.readFileSync(statefile,'utf8')).sessions[teamAuth.session_id].tasks[0];
  assert.equal(saved.checkoutMode,'in_place');assert.equal(saved.directoryWork,true);assert.equal(saved.gitCheckpoint.head,gitHead);
  assert.equal(saved.directoryTeamId,team);
  assert.equal(saved.directoryCoordinatorRole,'devops');assert.equal(saved.directoryAgentPlan.ceo.id,lead);assert.equal(saved.directoryAgentPlan.ceo.name,'Studio Lead');assert.deepEqual(saved.directoryAgentPlan.ceo.capabilities,['delegate']);
  assert.deepEqual(Object.keys(saved.directoryAgentPlan).sort(),['ceo','cto','security']);
  assert.equal(saved.directoryAgentPlan.cto.id,writer);assert.equal(saved.directoryAgentPlan.cto.name,'QA');
  assert.equal(saved.taskScope.testing_role,'security');
  assert.equal(require('../src/tasks/task-scope.cjs').allowed(saved,'engineer'),false);
  assert.equal(cp.execFileSync('git',['-C',root,'status','--porcelain'],{encoding:'utf8'}).trim(),'');
  const proof=cp.spawnSync(process.execPath,['-e',`const c=require('./src/common.cjs'),w=require('./src/tasks/task-workspace.cjs');(async()=>{const t=c.readState().sessions.thr_native_approval_selected_team_git.tasks[0];w.resolve(t);const a=require('node:assert/strict');a.equal((await w.capture(t)).fingerprint,t.gitCheckpoint.fingerprint);a.equal(c.roleForName('ceo').coordinatorSourceRole,undefined);await c.withTaskCoordinator(t,async()=>{const selected=c.roleForName('ceo');a.equal(selected.coordinatorSourceRole,'devops');a.equal(selected.model,t.directoryAgentPlan.ceo.model);a.deepEqual(require('./src/config/permission-profiles.cjs').capabilitiesFor(selected),['delegate']);a.equal(selected.appsEnabled,false);});a.equal(c.roleForName('ceo').coordinatorSourceRole,undefined)})().catch(e=>{console.error(e);process.exitCode=1});`],{cwd:path.resolve(__dirname,'..'),env:fixtureEnv(),encoding:'utf8'});
  assert.equal(proof.status,0,proof.stderr);
 }finally{fs.writeFileSync(file,permanent);}
 fs.writeFileSync(mockPath,JSON.stringify(directoryMockBefore));
 root=path.join(tmp,'codex-site');fs.mkdirSync(root);
 fs.writeFileSync(path.join(root,'script.js'),'original');
 const codexSite=await credentials('codex_site');
 const unavailableCodex=await run(codexSite,'accept',{editHere:true,offline:'codex'});
 assert.match(unavailableCodex.result.content[0].text,/Codex.*unavailable/);
 assert.equal(count(codexSite.session_id),0);
 fs.mkdirSync(path.join(root,'not-a-root-file'));
 const unsafe=await run(codexSite,'accept',{editHere:true});
 assert.equal(unsafe.requests,0);
 assert.equal(count(codexSite.session_id),0);
 fs.rmdirSync(path.join(root,'not-a-root-file'));
 const website=['index.html','script.js','styles.css'];
 fs.writeFileSync(path.join(root,'index.html'),'<button>Next</button>');
 fs.writeFileSync(path.join(root,'styles.css'),'button { color: blue; }');
 const request={editHere:true,onReview:msg=>assert.doesNotMatch(msg,/index\.html|script\.js|styles\.css/)};
 cp.execFileSync('git',['-C',root,'init','-q']);
 const beforeHead=fs.readFileSync(path.join(root,'.git','HEAD'),'utf8');
 const folder=require('../src/tasks/folder-checkpoint.cjs');
 const originalFolder=folder.inspect(root,{existing:true,codexEdit:true});
 cp.execFileSync('git',['-C',root,'symbolic-ref','HEAD','refs/heads/other-preview']);
 assert.throws(()=>folder.assertCodexTargets(root,originalFolder,website),/Git folder changed/);
 fs.writeFileSync(path.join(root,'.git','HEAD'),beforeHead);
 const refusedSite=await run(codexSite,'decline',request);
 assert.equal(refusedSite.requests,1);
 assert.equal(count(codexSite.session_id),0);
 const endpoint=ready=>fs.writeFileSync(mockPath,JSON.stringify({...JSON.parse(fs.readFileSync(mockPath,'utf8')),fixtureEndpointReady:ready}));
 endpoint(false);
 const noServer=await run(codexSite,'accept',request);
 assert.equal(noServer.result.isError,true);
 assert.match(noServer.result.content[0].text,/reachable local Herdr server/);
 assert.equal(count(codexSite.session_id),0);
 endpoint(true);
 const codexAccepted=await run(codexSite,'accept',request);
 assert.equal(codexAccepted.requests,1);
 assert.equal(codexAccepted.result.isError,undefined,codexAccepted.result.content[0].text);
 const codexTask=JSON.parse(fs.readFileSync(statefile,'utf8')).sessions[codexSite.session_id].tasks[0];
 const adapter=require('../src/runtimes/codex.cjs');
 assert.equal(adapter.needsBroker({role:'ceo'},codexTask),true);
 assert.equal(adapter.needsBroker({role:'engineer'},codexTask),false);
 assert.equal(codexTask.taskScope.opencode_edit,undefined);
 assert.equal(codexTask.taskScope.testing,false);
 assert.equal(codexTask.plainFolderEdit,true);
 assert.match(require('../src/tasks/task-scope.cjs').workerPolicy(codexTask,'engineer'),/existing files: index.html, script.js, styles.css/);
 const resolved=cp.spawnSync(process.execPath,['-e',`const c=require('./src/common.cjs'),work=require('./src/tasks/task-workspace.cjs');
  const task=c.readState().sessions.thr_native_approval_codex_site.tasks[0];
  work.resolve(task);require('node:assert/strict').equal(work.capture(task).fingerprint,task.gitCheckpoint.fingerprint);`],
  {cwd:path.resolve(__dirname,'..'),env:fixtureEnv(),encoding:'utf8',windowsHide:true});
 assert.equal(resolved.status,0,resolved.stderr);
 const evidence=require('../src/assignments/assignment-evidence.cjs'),checkpoint=require('../src/tasks/folder-checkpoint.cjs');
 const assignment=evidence.newId();
 evidence.start(codexTask,'engineer',assignment,codexTask.gitCheckpoint);
 fs.writeFileSync(path.join(root,'script.js'),'document.querySelector("button").textContent="Continue"');
 fs.writeFileSync(path.join(root,'styles.css'),'button { color: navy; border-radius: 8px; }');
 const result=evidence.parseReport('HERDR_ASSIGNMENT_RESULT '+assignment+': {"outcome":"completed"}',assignment,'engineer');
 fs.writeFileSync(path.join(root,'extra.txt'),'unapproved');
 assert.throws(()=>evidence.record(codexTask,'engineer',result,checkpoint.inspect(root,{existing:true,codexEdit:true}),new Date().toISOString()),/approved existing files/);
 fs.unlinkSync(path.join(root,'extra.txt'));
 assert.equal(evidence.record(codexTask,'engineer',result,checkpoint.inspect(root,{existing:true,codexEdit:true}),new Date().toISOString()),true);
 assert.ok(codexTask.engineerHandoff);
 assert.equal(fs.readFileSync(path.join(root,'.git','HEAD'),'utf8'),beforeHead);
 assert.equal(fs.existsSync(path.join(root,'.git','worktrees')),false);
 cp.execFileSync('git',['-C',root,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','first']);
 assert.throws(()=>checkpoint.assertCodexTargets(root,codexTask.gitCheckpoint,website),/Git|changed/);
 codexTask.delegations.engineer='done';codexTask.reportsRead={engineer:new Date().toISOString()};
 assert.deepEqual(require('../src/tasks/task-milestones.cjs').completionGaps(codexTask),[]);
 root=path.join(tmp,'unregistered-site-opencode');fs.mkdirSync(root);
 const configured=JSON.parse(permanent);
 Object.assign(configured.agents.find(a=>a.role==='engineer'),{
  harness:'opencode',model:'localtrial/qwen3-instruct-4b',opencodeReviewed:true,appsEnabled:false});
 configured.useModelOverrides=true;
 try{
  const mockBefore=JSON.parse(fs.readFileSync(mockPath,'utf8'));
  fs.writeFileSync(mockPath,JSON.stringify({...mockBefore,fixtureEndpointReady:true}));
  fs.writeFileSync(file,JSON.stringify(configured));
  root=path.join(tmp,'general-directory-opencode');fs.mkdirSync(root);
  fs.writeFileSync(path.join(root,'index.html'),'original');
  const openDirectory=await credentials('opencode_directory');
  const downstreamGoal='Edit index.html and create src/main.js. Document the literal tool name multivision_work_here in the documentation.';
  const wrongProject=await run(openDirectory,'accept',{directoryHere:true,extra:{goal:downstreamGoal,required_roles:['Engineer','C_T_O'],project_key:'demo'}});
  assert.equal(wrongProject.requests,0);
  assert.equal(count(openDirectory.session_id),0);
  assert.match(wrongProject.result.content[0].text,/no task was submitted and no approval requested/);
  assert.match(wrongProject.result.content[0].text,/Do not send project_key/);
  const acceptedOpenDirectory=await run(openDirectory,'accept',{directoryHere:true,extra:{goal:downstreamGoal,required_roles:['Engineer','C_T_O']}});
  assert.equal(acceptedOpenDirectory.requests,1);
  assert.equal(acceptedOpenDirectory.result.isError,undefined,acceptedOpenDirectory.result.content[0].text);
  const savedOpenDirectory=JSON.parse(fs.readFileSync(statefile,'utf8')).sessions[openDirectory.session_id].tasks[0];
  assert.equal(savedOpenDirectory.directoryWork,true);
  assert.equal(savedOpenDirectory.directoryFilePolicy,require('../src/config/capability-approvals.cjs').DIRECTORY_FILE_POLICY);
  assert.equal(savedOpenDirectory.opencodeDirectoryEditModel,'localtrial/qwen3-instruct-4b');
  assert.equal(require('../src/tasks/task-scope.cjs').nativeDirectoryEdit(savedOpenDirectory).directory,true);
  assert.equal(savedOpenDirectory.plainFolderFiles,undefined);
  assert.deepEqual(savedOpenDirectory.taskScope.required_roles,['cto','engineer']);
  assert.equal(savedOpenDirectory.goal,downstreamGoal);
  // Exercise the actual runner-to-adapter call, not only the approval record.
  // Stop at the native launcher boundary; no real OpenCode instance is started.
  const beforeLaunchState=fs.readFileSync(statefile),beforeLaunchMock=fs.readFileSync(mockPath);
  const launch=cp.spawnSync(process.execPath,['-e',`const assert=require('node:assert/strict'),c=require('./src/common.cjs'),runner=require('./src/runner.cjs');
    const v2=require('./src/runtimes/opencode-v2-managed.cjs'),scope=require('./src/tasks/task-scope.cjs'),projects=require('./src/project-identity.cjs');
    const sid='thr_native_approval_opencode_directory';
    (async()=>{
     await c.withState(st=>{st.sessions[sid].tasks[0].state='starting';});
     const task=c.readState().sessions[sid].tasks[0];
     const codex=require('./src/runtimes/codex.cjs'),owned=require('./src/sessions/owned-agent.cjs'),fs=require('node:fs');
     let captured=false;
     v2.start=async(record,timeout,options)=>{
      assert.equal(options.task.id,task.id);
      assert.equal(scope.nativeDirectoryEdit(options.task,record.role).model,record.model);
      assert.equal(projects.equal(options.task.checkoutIdentity,record.checkoutIdentity),true);
      assert.equal(record.opencodeV2.directoryEdit,true);
      const policy=v2.directoryPermissions(record,options.task);assert.equal(policy[1].effect,'allow');assert.equal(policy[2].effect,'allow');assert.equal(policy.at(-1).effect,'deny');
      captured=true;
      throw new Error('fixture launcher boundary reached');
     };
     await c.withState(st=>{st.sessions[sid].tasks[0].specialists=[];});
     require.cache[require.resolve('./src/runtimes/codex.cjs')].exports={...codex,delegate:async(record,...args)=>{
      if(record.phase!=='ready')return codex.delegate(record,...args);
      assert.ok(args[0].includes(task.goal),'Literal goal preserved');
      assert.match(args[0],/originating conversation and is already fulfilled/);
      assert.match(args[0],/Do not call or ask for that owner-only tool here/);
      assert.match(args[0],/Call list_workers/);
      await c.withState(st=>{st.sessions[sid].tasks[0].specialists=['engineer'];});
      await assert.rejects(runner.ensureAgent(sid,'engineer',task.checkoutIdentity.path,task.mode),/fixture launcher boundary reached/);
      const agent=await owned.observe(record);
      return {result:{agent:{...agent,agent_status:'done'}}};
     }};
     await runner.runTask(sid,task.id);
     assert.equal(captured,true);
     const settled=c.readState().sessions[sid].tasks[0];
     assert.equal(settled.state,'incomplete');
     assert.match(settled.error,/engineer/);
     assert.match(fs.readFileSync(settled.reportPath,'utf8'),/Specialist startup was not verified; no assignment or report was recorded/);
    })().catch(error=>{console.error(error);process.exitCode=1;});`],
    {cwd:path.resolve(__dirname,'..'),env:{...fixtureEnv(),HERDR_SESSION:'fixture-directory-launch'},encoding:'utf8',windowsHide:true,timeout:30000});
  fs.writeFileSync(statefile,beforeLaunchState);fs.writeFileSync(mockPath,beforeLaunchMock);
  assert.equal(launch.status,0,launch.stderr||String(launch.error||''));
  // The actual runner must not settle when the coordinator stops while its
  // original specialist is blocked. Only resume the coordinator after approval.
  const approvalWait=cp.spawnSync(process.execPath,['-e',`const assert=require('node:assert/strict'),c=require('./src/common.cjs'),runner=require('./src/runner.cjs');
    const codex=require('./src/runtimes/codex.cjs'),owned=require('./src/sessions/owned-agent.cjs'),opencode=require('./src/runtimes/opencode.cjs');
    const sid='thr_native_approval_opencode_directory';
    (async()=>{
     await c.withState(st=>{st.sessions[sid].tasks[0].state='starting';st.sessions[sid].tasks[0].specialists=[];});
     const task=c.readState().sessions[sid].tasks[0];
     const observe=owned.observe,read=owned.read,states=['blocked','working','done'];
     let turns=0,workerPrompts=0;
     owned.observe=async r=>{
      if(r.role!=='engineer')return observe(r);
      if(states.length<3&&states.length>0)assert.equal(c.readState().sessions[sid].tasks[0].state,'awaiting_report');
      return {name:r.name,pane_id:r.paneId,workspace_id:r.workspaceId,agent:'opencode',interactive_ready:true,agent_status:states.shift()||'done'};
     };
     owned.read=async(r,...args)=>r.role==='engineer'?'Fixture settled worker; no verified assignment report.':read(r,...args);
     require.cache[require.resolve('./src/runtimes/opencode.cjs')].exports={...opencode,
      assignmentFailure:async()=>null,delegate:async()=>{workerPrompts++;throw new Error('Unexpected duplicate worker prompt');}};
     require.cache[require.resolve('./src/runtimes/codex.cjs')].exports={...codex,delegate:async(record,prompt,...args)=>{
      if(record.phase!=='ready')return codex.delegate(record,prompt,...args);
      if(++turns===1){
       await c.withState(st=>{
        const ss=st.sessions[sid],tt=ss.tasks[0],worker={name:runner.agentName(ss,'engineer'),role:'engineer',harness:'opencode',
         phase:'ready',initialized:true,initializationToken:'fixture-init',opencodeSessionId:'ses_fixture',
         cwd:task.checkoutIdentity.path,projectIdentity:task.projectIdentity,checkoutIdentity:task.checkoutIdentity,
         workspaceId:record.workspaceId,paneId:record.workspaceId+':fixture'};
        ss.workers.engineer=worker;tt.specialists=['engineer'];tt.assignmentIds={engineer:'fixture-assignment'};
        tt.assignmentWorkers={engineer:{...worker,assignmentId:'fixture-assignment'}};tt.delegations={engineer:'blocked'};
       });
      }else{
       assert.match(prompt,/do not resend or replace/i);
       assert.equal(c.readState().sessions[sid].tasks[0].delegations.engineer,'done');
      }
      return {result:{agent:{...await observe(record),agent_status:'done'}}};
     }};
     await runner.runTask(sid,task.id);
     assert.equal(turns,2);assert.equal(workerPrompts,0);
     assert.equal(c.readState().sessions[sid].tasks[0].state,'incomplete');
    })().catch(e=>{console.error(e);process.exitCode=1});`],
   {cwd:path.resolve(__dirname,'..'),env:{...fixtureEnv(),HERDR_SESSION:'fixture-directory-approval'},encoding:'utf8',windowsHide:true,timeout:30000});
  fs.writeFileSync(statefile,beforeLaunchState);fs.writeFileSync(mockPath,beforeLaunchMock);
  assert.equal(approvalWait.status,0,approvalWait.stderr||String(approvalWait.error||''));
  const generic=JSON.parse(permanent);
  generic.useModelOverrides=true;
  generic.agents.push({role:'documentation',capability:'edit',capabilities:['read','edit'],harness:'opencode',model:'localtrial/qwen3-instruct-4b',effort:'low',opencodeReviewed:true,appsEnabled:false,mcpServers:{}});
  fs.writeFileSync(file,JSON.stringify(generic));
  root=path.join(tmp,'capability-opencode-docs');fs.mkdirSync(root);
  const docAuth=await credentials('generic_directory_editor');
  const docAccepted=await run(docAuth,'accept',{directoryHere:true,extra:{goal:'Create a concise guide for this fixture.',required_roles:['documentation']}});
  assert.equal(docAccepted.result.isError,undefined,docAccepted.result.content[0].text);
  const docTask=JSON.parse(fs.readFileSync(statefile,'utf8')).sessions[docAuth.session_id].tasks[0];
  assert.equal(docTask.opencodeDirectoryEditRole,'documentation');
  assert.equal(require('../src/tasks/task-scope.cjs').nativeDirectoryEdit(docTask,'engineer'),null);
  assert.equal(require('../src/tasks/task-scope.cjs').nativeDirectoryEdit(docTask,'documentation').model,'localtrial/qwen3-instruct-4b');
  const roleRecord={role:'documentation',model:'localtrial/qwen3-instruct-4b',cwd:docTask.checkoutIdentity.path,checkoutIdentity:docTask.checkoutIdentity,opencodeV2:{directoryEdit:true,taskId:docTask.id}};
  const rules=require('../src/runtimes/opencode-v2-managed.cjs').directoryPermissions(roleRecord,docTask);
  assert.deepEqual(rules[0],{action:'*',resource:'*',effect:'deny'});assert.equal(rules[1].effect,'allow');assert.equal(rules[2].effect,'allow');assert.equal(rules.at(-1).effect,'deny');
  fs.writeFileSync(file,JSON.stringify(configured));
  root=path.join(tmp,'unregistered-site-opencode');
  const mismatch=await credentials('opencode_changed');
  const changed=await run(mismatch,'accept',{onReview:()=>fs.writeFileSync(file,permanent)});
  assert.equal(changed.requests,1);
  assert.equal(changed.result.isError,true);
  assert.match(changed.result.content[0].text,/OpenCode Engineer|changed during review/);
  assert.equal(count(mismatch.session_id),0);
  assert.equal((await forget(mismatch)).trust_removed,true);

  fs.writeFileSync(file,JSON.stringify(configured));
  const previousMock=JSON.parse(fs.readFileSync(mockPath,'utf8'));
  fs.writeFileSync(mockPath,JSON.stringify({...previousMock,fixtureEndpointReady:false}));
  const unavailable=await credentials('opencode_no_endpoint');
  const rejected=await run(unavailable,'accept');
  assert.equal(rejected.requests,1);
  assert.match(rejected.result.content[0].text,/Could not confirm a reachable local Herdr server/);
  assert.equal(count(unavailable.session_id),0);
  const mock=JSON.parse(fs.readFileSync(mockPath,'utf8'));
  fs.writeFileSync(mockPath,JSON.stringify({...mock,fixtureEndpointReady:true}));
  const allowed=await credentials('opencode_approved');
  const next=await run(allowed,'accept',{onReview:message=>assert.doesNotMatch(message,/OpenCode|Qwen|Engineer/)});
  assert.equal(next.requests,0);
  assert.equal(next.result.isError,undefined,next.result.content[0].text);
  const task=JSON.parse(fs.readFileSync(statefile,'utf8')).sessions[allowed.session_id].tasks[0];
  assert.equal(task.harnessPlan.engineer,'opencode');
  assert.equal(task.opencodeEditModel,'localtrial/qwen3-instruct-4b');
  assert.deepEqual(task.taskScope.opencode_edit.paths,[...files].sort());
  assert.equal(task.taskScope.testing,false);
  assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(configured));
  assert.deepEqual(fs.readdirSync(root),[]);
  fs.writeFileSync(path.join(root,'existing.txt'),'Do not modify.');
  const nonempty=await credentials('nonempty');
  const untouched=await run(nonempty,'accept');
  assert.equal(untouched.requests,0);
  assert.match(untouched.result.content[0].text,/limited to empty folders/);
  assert.equal(count(nonempty.session_id),0);
  assert.equal(fs.readFileSync(path.join(root,'existing.txt'),'utf8'),'Do not modify.');
  const editHere=true,priorCount=1;
  const originalScript='/* unique source text, not a saved backup */';
  fs.writeFileSync(path.join(root,'script.js'),originalScript);
  const active=await run(allowed,'accept',{editHere,priorCount});
  assert.equal(active.requests,0);
  assert.match(active.result.content[0].text,/Finish the current task/);
  const ended=JSON.parse(fs.readFileSync(statefile,'utf8'));
  ended.sessions[allowed.session_id].tasks[0].state='reported';
  fs.writeFileSync(statefile,JSON.stringify(ended));
  const anotherChat=await credentials('opencode_blocked_by_other_chat');
  const setEarlierCeo=phase=>{
   const state=JSON.parse(fs.readFileSync(statefile,'utf8'));
   const prior=state.sessions[allowed.session_id];
   prior.ceo={phase,role:'ceo',name:require('../src/runner.cjs').agentName(prior,'ceo'),workspaceId:'wReview',paneId:'wReview:p1',checkoutIdentity:task.checkoutIdentity};
   fs.writeFileSync(statefile,JSON.stringify(state));
  };
  const idle=JSON.parse(fs.readFileSync(mockPath,'utf8'));
  idle.panes.push({pane_id:'wReview:p1',workspace_id:'wReview'});
  fs.writeFileSync(mockPath,JSON.stringify(idle));
  setEarlierCeo('ready');
  const occupied=await run(anotherChat,'decline',{editHere});
  assert.equal(occupied.requests,1);
  assert.match(occupied.result.content[0].text,/reservation was kept/);
  assert.equal(count(anotherChat.session_id),0);
  assert.equal(count(allowed.session_id),1);
  setEarlierCeo('exited');
  const occupiedAfterReview=await run(anotherChat,'accept',{editHere,onReview:()=>setEarlierCeo('ready')});
  assert.equal(occupiedAfterReview.requests,1,occupiedAfterReview.result.content[0].text);
  assert.match(occupiedAfterReview.result.content[0].text,/Retire the other checkout occupants/);
  assert.equal(count(anotherChat.session_id),0);
  const declineEdit=await run(allowed,'decline',{editHere,priorCount});
  const noLocal=await run(allowed,'accept',{editHere,priorCount,offline:'opencode'});
  assert.match(noLocal.result.content[0].text,/OpenCode.*unavailable/);
  assert.equal(count(allowed.session_id),1);
  assert.equal(declineEdit.requests,1);
  assert.equal(JSON.parse(declineEdit.result.content[0].text).state,'not_submitted');
  assert.equal(count(allowed.session_id),1);
  assert.equal(fs.readFileSync(path.join(root,'script.js'),'utf8'),originalScript);
  const concurrent=await run(allowed,'accept',{editHere,priorCount,onReview:()=>{
   fs.writeFileSync(path.join(root,'script.js'),'/* newer saved change */');
  }});
  assert.equal(concurrent.requests,1);
  assert.match(concurrent.result.content[0].text,/Saved files changed after review/);
  assert.equal(count(allowed.session_id),1);
  assert.equal(fs.readFileSync(path.join(root,'script.js'),'utf8'),'/* newer saved change */');
  fs.mkdirSync(path.join(root,'.git'));
  fs.writeFileSync(path.join(root,'.git','HEAD'),'an untouched fixture');
  const acceptedEdit=await run(allowed,'accept',{editHere,priorCount,extra:{existing_files:['script.js']}});
  assert.equal(acceptedEdit.requests,1);
  const responseEdit=JSON.parse(acceptedEdit.result.content[0].text);
  assert.equal(responseEdit.state,'queued',JSON.stringify(responseEdit));
  assert.equal(responseEdit.project,task.projectKey);
  const stateText=fs.readFileSync(statefile,'utf8'),savedEdit=JSON.parse(stateText).sessions[allowed.session_id].tasks[1];
  assert.equal(savedEdit.plainFolderEdit,true);
  assert.equal(savedEdit.folderProjectId,task.id);
  assert.equal(savedEdit.worktreePath,task.worktreePath);
  assert.deepEqual(savedEdit.plainFolderFiles,['script.js']);
  assert.deepEqual(savedEdit.taskScope.opencode_edit.paths,['script.js']);
  assert.equal(savedEdit.gitCheckpoint.head,null);
  assert.doesNotMatch(stateText,/unique source text|newer saved change/);
  assert.equal(fs.readFileSync(path.join(root,'.git','HEAD'),'utf8'),'an untouched fixture');
  assert.deepEqual(fs.readdirSync(root).sort(),['.git','existing.txt','script.js']);
  const completed=JSON.parse(fs.readFileSync(statefile,'utf8'));
  completed.sessions[allowed.session_id].tasks[1].state='reported';
  fs.writeFileSync(statefile,JSON.stringify(completed));
  setEarlierCeo('ready');
  const reviewed=[];
  const continued=await run(anotherChat,'accept',{editHere,onReview:message=>reviewed.push(message)});
  assert.equal(continued.requests,2,continued.result.content[0].text);
  assert.match(reviewed[0],/^Release the previous team/);
  assert.match(reviewed[1],/^Allow MultiVision to make the requested edits in this folder/);
  assert.equal(continued.result.isError,undefined,continued.result.content[0].text);
  assert.equal(count(anotherChat.session_id),1);

  fs.renameSync(root,path.join(tmp,'original-open-code-folder'));
  fs.mkdirSync(root);
  const replacement=await credentials('replacement');
  const mustAsk=await run(replacement,'decline');
  assert.equal(mustAsk.requests,1);
  assert.equal(count(replacement.session_id),0);
 }finally{fs.writeFileSync(file,permanent);}
}

test('explicit workflow MCP submission requires the local owner token and native elicitation of the exact complete graph',async()=>{
 const folder=path.join(tmp,'owner-workflow-stdio');fs.mkdirSync(folder);const id='thr_MCP_explicit_workflow_review',raw=JSON.parse(await hook('start',id,folder)).hookSpecificOutput.additionalContext,auth={session_id:id,session_token:raw.match(/PRIVATE session_token is ([a-f0-9]{64})/)[1]},roster=require('../src/config/team-catalog.cjs');
 const graph={schema:1,steps:[{id:'read',goal:'Read fixture requirements',capability:'read',dependsOn:[],agentId:roster.rosterId('cto')},{id:'edit',goal:'Implement fixture changes',capability:'edit',dependsOn:['read'],agentId:roster.rosterId('engineer')},{id:'test',goal:'Run independent fixture checks',capability:'test',dependsOn:['edit'],agentId:roster.rosterId('qa')}]};
 const args={...auth,goal:'Implement and verify the fixture website.',required_roles:['engineer','qa'],workflow_plan:graph},modelMock=path.join(tmp,'workflow-catalog.cjs'),mockFile=path.join(tmp,'mock.json'),beforeMock=fs.readFileSync(mockFile,'utf8'),stateFile=path.join(tmp,'data','state.json');
 fs.writeFileSync(modelMock,`require(${JSON.stringify(require.resolve('../dashboard/connections/model-catalog.cjs'))}).listCodexModels=async()=>({account:'connected',models:[{id:'gpt-6.1-sol'}]});`);
 const requests=[];
 const call=(decision,input=args)=>new Promise((resolve,reject)=>{
  const ch=cp.spawn(process.execPath,['--require',modelMock,path.join(__dirname,'..','src','mcp-server.cjs')],{env:fixtureEnv(),stdio:['pipe','pipe','pipe']});let carry='',err='',final;const timer=setTimeout(()=>{ch.kill();reject(Error('Synthetic workflow approval timed out'));},15000);
  const send=x=>ch.stdin.write(JSON.stringify({jsonrpc:'2.0',...x})+'\n');ch.stderr.on('data',d=>err+=d);ch.on('error',e=>{clearTimeout(timer);reject(e);});ch.on('exit',code=>{clearTimeout(timer);code===0&&final?resolve(final):reject(Error(err||'No MCP result'));});
  ch.stdout.on('data',chunk=>{carry+=String(chunk);let idx;try{while((idx=carry.indexOf('\n'))>=0){const line=carry.slice(0,idx);carry=carry.slice(idx+1);if(!line.trim())continue;const q=JSON.parse(line);if(q.id===1)send({id:2,method:'tools/call',params:{name:'multivision_workflow_here',arguments:input}});else if(q.method==='elicitation/create'){requests.push(q.params.message);assert.equal(JSON.parse(fs.readFileSync(stateFile,'utf8')).sessions[id].tasks.length,0);send({id:q.id,result:{action:decision,content:{}}});}else if(q.id===2){final=q.result;ch.stdin.end();}}}catch(e){ch.kill();clearTimeout(timer);reject(e);}});
  send({id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{elicitation:{}}}});
 });
 try{
  fs.writeFileSync(mockFile,JSON.stringify({...JSON.parse(beforeMock),fixtureEndpointReady:true}));
  assert.equal((await call('accept',{...args,session_token:'a'.repeat(64)})).isError,true);assert.equal(requests.length,0);
  assert.equal((await call('accept',{...args,project_key:'demo'})).isError,true);assert.equal(requests.length,0);
  const decline=await call('decline');assert.equal(JSON.parse(decline.content[0].text).state,'not_submitted');assert.equal(requests.length,1);
  const result=await call('accept');assert.equal(result.isError,undefined,result.content[0].text);const accepted=JSON.parse(result.content[0].text),s=JSON.parse(fs.readFileSync(stateFile,'utf8')).sessions[id];
  assert.equal(requests.length,2);assert.match(requests[1],/Workflow review/);assert.match(requests[1],/Implement fixture changes/);assert.ok(requests[1].includes(folder));assert.equal(s.tasks.length,1);assert.equal(s.tasks[0].workflow.ledger.plan.fingerprint,accepted.workflow.plan_fingerprint);assert.equal(s.tasks[0].workflow.ledger.events.length,0);assert.equal(s.runnerPid,null);
 }finally{fs.writeFileSync(mockFile,beforeMock);}
});
