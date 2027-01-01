'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),crypto=require('node:crypto');
const {observe,VERSION,turnState}=require('../src/evidence/managed-codex-work-evidence.cjs');
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const reply=(role,text,phase)=>({type:'response_item',payload:{type:'message',role,phase,content:[{text}]}});
const event=(type,value={})=>({type:'event_msg',payload:{type,...value}});
const tool=(type,value)=>({type:'response_item',payload:{type,...value}});
const file='probe.txt',oneDiff='@@ -1 +1 @@\n-Feature status: draft\n+Feature status: ready\n';
const PATCH='*** Begin Patch\n*** Update File: probe.txt\n@@\n-Feature status: draft\n+Feature status: ready\n*** End Patch';
const at='2026-12-23T06:00:00.000Z',id='a'.repeat(24),sid='1234abcd-5678-4abc-b123-000000000005',turnId='native-turn';
const ctx=(operation='edit')=>{
 const e=operation==='edit',role=e?'engineer':'qa',cwd=path.resolve('synthetic-owned-workspace');
 const model='selected-codex-model',initializationToken='ROLE_READY_123456abcdef';
 const prompt='TASK exact-task / PROJECT codex-synthetic / ROLE '+role+' / MODE regular\nCURRENT ASSIGNMENT ID: '+id+'.';
 const final='Native synthetic verification.\nHERDR_ASSIGNMENT_RESULT '+id+':'+JSON.stringify({outcome:'completed',requests:[],
  ...(e?{}:{qa:{passed:true,commands:['node ./check-fixture.cjs'],exitCodes:[0]}})});
 const item=e?{type:'FileChange',id:'question-1',status:'completed',changes:{[path.join(cwd,file)]:{type:'update',move_path:null,unified_diff:oneDiff}}}:
  {type:'CommandExecution',id:'question-1',command:['node','./check-fixture.cjs'],cwd,status:'completed',
   source:'agent',exit_code:0,model_context:{model_slug:model},aggregated_output:'PASS: synthetic feature is ready\r\n'};
 const rows=[
  {type:'session_meta',payload:{id:sid,cwd}},
  reply('assistant',initializationToken,'final_answer'),
  {...event('task_started',{turn_id:turnId}),timestamp:at},
  {type:'turn_context',payload:{turn_id:turnId,cwd,model}},
  reply('user',prompt),
  e?tool('custom_tool_call',{name:'apply_patch',call_id:'question-1',input:PATCH}):
    tool('function_call',{name:'exec_command',call_id:'question-1',arguments:JSON.stringify({cmd:'node ./check-fixture.cjs',workdir:cwd})}),
  event('item_completed',{turn_id:turnId,item}),
  tool(e?'custom_tool_call_output':'function_call_output',{call_id:'question-1',output:'native output'}),
  reply('assistant',final,'final_answer'),event('task_complete',{turn_id:turnId})
 ];
 return {rows,item,input:{operation,sessionId:sid,assignmentId:id,cwd,taskId:'exact-task',projectKey:'codex-synthetic',
  promptSha256:sha(prompt),initializationToken,model,dispatchedNotBefore:Date.parse(at),final}};
};
const rejected=(operation,mutate)=>{
 const {rows,input,item}=ctx(operation);mutate(rows,input,item);
 assert.equal(observe(rows,input).receipt,null);
};
test('observes only a named native synthetic patch completion; exact legacy patch mirror independently supported',()=>{
 const {rows,input,item}=ctx();
 const actual=observe(rows,input);
 assert.equal(actual.stage,'native-receipt');
 assert.equal(actual.receipt.version,VERSION);
 assert.equal(actual.receipt.operation,'edit');
 assert.equal(actual.receipt.model,input.model);
 assert.equal(actual.receipt.assignmentId,id);
 assert.match(actual.receipt.proofSha256,/^[a-f0-9]{64}$/);
 rows[6]=event('patch_apply_end',{turn_id:turnId,call_id:item.id,status:'completed',success:true,changes:item.changes});
 assert.equal(observe(rows,input).stage,'native-receipt');
 assert.notEqual(observe(rows,input).receipt.proofSha256,actual.receipt.proofSha256);
});
test('QA records only the actual fixed native command, exact model, output and zero exit, not prose or MCP evidence',()=>{
 const {rows,input}=ctx('test');
 assert.equal(observe(rows,input).receipt.operation,'test');
 for(const mutate of [
  (r,_i,x)=>{x.exit_code=1;},
  (r,_i,x)=>{x.source='user_shell';},
  (r,_i,x)=>{x.command=['pwsh','-Command','node ./check-fixture.cjs'];},
  (r,_i,x)=>{x.command.push('extra');},
  (r,_i,x)=>{x.model_context.model_slug='different';},
  (r,_i,x)=>{delete x.model_context;},
  (r,_i,x)=>{x.aggregated_output='FAKE PASS';},
  (r,_i,x)=>{x.type='McpToolCall';},
  (r,i,x)=>{x.cwd=path.join(i.cwd,'nested');},
  r=>{r[5].payload.arguments='{"cmd":"node ./check-fixture.cjs; any-other-command"}';},
  r=>{r[5].payload.arguments='{"cmd":"node ./check-fixture.cjs","sandbox_permissions":"require_escalated"}';},
  r=>{r[6]=event('exec_command_end',{turn_id:turnId,call_id:'question-1',exit_code:0});}
 ])rejected('test',mutate);
});
test('rejects stale/mismatched model, task, exact prompt, session, turn, role, final, or missing initialization',()=>{
 for(const mutate of [
  (r,i)=>{i.dispatchedNotBefore++;},
  (r,i)=>{i.sessionId='b'+i.sessionId.slice(1);},
  (r,i)=>{i.taskId='foreign-task';},
  (r,i)=>{i.final='different stored report';},
  (r,i)=>{i.assignmentId='d'.repeat(24);},
  (r,i)=>{i.promptSha256='d'.repeat(64);},
  (r,i)=>{i.initializationToken='ROLE_READY_ffffffffffff';},
  r=>{r[3].payload.model='wrong-model';},
  r=>{r[3].payload.turn_id='wrong-turn';},
  r=>{r.splice(3,1);},
  r=>{r.splice(5,0,r[4]);},
  r=>{r[6].payload.turn_id='other-turn';},
  r=>{r[7].payload.call_id='other-call';},
  r=>{r.splice(6,1);},
  r=>{r[9]=event('turn_aborted',{turn_id:turnId});}
 ])rejected('edit',mutate);
});
test('settlement requires the exact pinned assignment and terminal event, never an old idle or another turn',()=>{
 const x=ctx();assert.equal(turnState(x.rows,x.input),'complete');
 const early=x.rows.slice(0,5);
 assert.equal(turnState(early,x.input),'pending');
 const aborted=[...early,event('turn_aborted',{turn_id:turnId,reason:'interrupted'})];
 assert.equal(turnState(aborted,x.input),'interrupted');
 assert.equal(observe(aborted,x.input).receipt,null);
 assert.equal(turnState([...aborted,event('task_started',{turn_id:'new'})],x.input),'unverified');
 assert.equal(turnState([...early,event('task_complete',{turn_id:'wrong-turn'})],x.input),'unverified');
 assert.equal(turnState(aborted,{...x.input,model:'wrong-model'}),'unverified');
 assert.equal(turnState(aborted,{...x.input,promptSha256:'0'.repeat(64)}),'unverified');
});
test('does not mistake failed, renamed, extra, wrapped, or direct edits for exact managed native proof',()=>{
 for(const mutate of [
  (r,_i,x)=>{x.status='failed';},
  (r,_i,x)=>{x.status='declined';},
  (r,_i,x)=>{Object.values(x.changes)[0].move_path='other.txt';},
  (r,_i,x)=>{Object.values(x.changes)[0].type='add';},
  (r,_i,x)=>{Object.values(x.changes)[0].unified_diff+='+unexpected';},
  (r,i,x)=>{x.changes[path.join(i.cwd,'extra.txt')]=Object.values(x.changes)[0];},
  (r,i,x)=>{x.changes={['probe.txt:stream']:Object.values(x.changes)[0]};},
  (r,i,x)=>{x.changes={[i.cwd+path.sep+'..'+path.sep+'probe.txt']:Object.values(x.changes)[0]};},
  r=>{r[5].payload.name='exec';},
  r=>{r[5].payload.input=PATCH.replace('probe.txt','unrelated.txt');},
  r=>{r[6]={type:'item.completed',item:{type:'file_change',status:'completed'}};},
  r=>{r.splice(6,0,event('item_completed',{turn_id:turnId,item:{type:'CommandExecution'}}));},
  r=>{r.splice(9,0,event('mcp_tool_call_end',{turn_id:turnId}));},
  r=>{r.splice(9,0,r[6]);}
 ])rejected('edit',mutate);
});

test('native 0.180 Code Mode patch with exact passive lookup, literal local result and one exact successful FileChange',()=>{
 function replay(){
  const x=ctx(), {rows,item}=x;
  item.id='host-patch-native-id';item.stdout='Success. Updated the following files:';item.stderr='';
  rows[5]=tool('custom_tool_call',{name:'exec',call_id:'selected-patch-outer',input:'const result = await tools.apply_patch('+JSON.stringify(PATCH)+'); text(result)\n'});
  rows[7].payload.call_id='selected-patch-outer';
  rows.splice(5,0,
   tool('custom_tool_call',{name:'exec',call_id:'catalog-outer',input:'const names = ALL_TOOLS.filter(x => /apply_patch/.test(x.name)); text(names)\n'}),
   tool('custom_tool_call_output',{call_id:'catalog-outer',output:'[{"name":"apply_patch"}]'}));
  rows.splice(8,0,event('raw_response_completed'));
  return x;
 }
 const p=replay();
 assert.equal(observe(p.rows,p.input).stage,'native-receipt');
 const fourth=replay();
 fourth.rows[5].payload.input='const t = ALL_TOOLS.find(x => x.name === "apply_patch");\ntext(t ? t.name : "not found");\n';
 fourth.rows[7].payload.input='text(await tools.apply_patch('+JSON.stringify(PATCH)+'));\n';
 assert.equal(observe(fourth.rows,fourth.input).stage,'native-receipt');
 for(const change of [
  s=>s.replace('x.name','other.name'),
  s=>s.replace('t.name','other.name'),
  s=>s.replace('"not found"','tools.exec_command({})'),
  s=>s+'; text(other)',
  s=>s.replace('"apply_patch"','"mcp_unrelated"'),
  s=>s.replace('.find(','.map(')
 ]) {
  const bad=structuredClone(fourth.rows);
  bad[5].payload.input=change(bad[5].payload.input);
  assert.equal(observe(bad,fourth.input).receipt,null);
 }
 const renamed=replay();
 renamed.rows[5].payload.input='const matches = ALL_TOOLS.filter(tool => /apply_patch/.test(tool.name)); text(matches)';
 renamed.rows[7].payload.input='const actual = await tools.apply_patch('+JSON.stringify(PATCH)+'); text(actual)';
 assert.equal(observe(renamed.rows,renamed.input).stage,'native-receipt');
 for(const mutate of [
  r=>{r[5].payload.input+='; await tools.exec_command({})';},
  r=>{r[5].payload.input=r[5].payload.input.replace(/apply_patch/g,'exec_command');},
  r=>{r[6].payload.call_id='unpaired';},
  r=>{r[7].payload.input+='; text(await tools.exec_command({}))';},
  r=>{r[7].payload.input=r[7].payload.input.replace('text(result)','text(other)');},
  r=>{r[7].payload.input=r[7].payload.input.replace('probe.txt','elsewhere.txt');},
  r=>{r.splice(9,0,structuredClone(r[9]));},
  r=>{r[9].payload.item.status='failed';},
  (r,i)=>{r[9].payload.item.changes[path.join(i.cwd,'unapproved.txt')]={type:'update',move_path:null,unified_diff:oneDiff};}
 ]) {const e=replay();mutate(e.rows,e.input);assert.equal(observe(e.rows,e.input).receipt,null);}
});

test('read-only workflow start is an exact pinned Codex turn, not a transport receipt or final claim',()=>{
 const observeStart=require('../src/evidence/managed-codex-work-evidence.cjs').observeReaderStart;
 function reader(){
  const x=ctx(),prompt='TASK '+x.input.taskId+' / PROJECT '+x.input.projectKey+' / ROLE notetaker / MODE regular\nCURRENT ASSIGNMENT ID: '+id+'.';
  x.input={...x.input,operation:'read',promptSha256:sha(prompt)};x.rows=x.rows.slice(0,5);x.rows[4]=reply('user',prompt);
  return x;
 }
 const x=reader(),actual=observeStart(x.rows,x.input,'notetaker');
 assert.equal(actual.sessionId,sid);assert.equal(actual.assignmentId,id);assert.equal(actual.turnId,turnId);assert.equal(actual.startedAt,at);assert.equal(actual.promptSha256,x.input.promptSha256);assert.match(actual.proofSha256,/^[a-f0-9]{64}$/);
 assert.equal(Object.hasOwn(actual,'final'),false);assert.equal(JSON.stringify(actual).includes('CURRENT ASSIGNMENT ID'),false);
 const completed=[...x.rows,reply('assistant','Done reading','final_answer'),event('task_complete',{turn_id:turnId})];
 assert.deepEqual(observeStart(completed,x.input,'notetaker'),actual);
 for(const mutate of [
  (r,i)=>{i.dispatchedNotBefore++;},(r,i)=>{i.sessionId='b'+i.sessionId.slice(1);},(r,i)=>{i.cwd=path.join(i.cwd,'foreign');},
  (r,i)=>{i.promptSha256='d'.repeat(64);},(r,i)=>{i.initializationToken='ROLE_READY_ffffffffffff';},
  r=>{r[3].payload.model='wrong-model';},r=>{r[3].payload.turn_id='different';},r=>{r.splice(3,1);},
  r=>{r.splice(4,1);},r=>{r.push(structuredClone(r[4]));},r=>{r.push(event('turn_aborted',{turn_id:turnId}));},
  r=>{r.push(event('task_complete',{turn_id:'foreign-turn'}));},r=>{r.push(event('task_complete',{turn_id:turnId}),event('task_started',{turn_id:'subsequent'}));}
 ]){const y=reader();mutate(y.rows,y.input);assert.equal(observeStart(y.rows,y.input,'notetaker'),null);}
 assert.equal(observeStart(x.rows,x.input,'ceo'),null);
 assert.equal(observeStart(x.rows,{...x.input,operation:'edit'},'notetaker'),null);
});
