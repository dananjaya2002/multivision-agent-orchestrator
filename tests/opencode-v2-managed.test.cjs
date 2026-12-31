'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const digest=x=>createHash('sha256').update(x).digest('hex');
const id='ses_v2_fixture';
const model={providerID:'localtrial',id:'qwen3-instruct-4b',variant:'default'};
const prompt='Read one exact approved test file. Current assignment: 7c54912b.';
function fixture(cwd){
 return {info:{id,location:{directory:cwd},agent:'build',model:{...model},outcome:'succeeded',time:{idle:109}},messages:[
  {id:'msg_native_user',type:'user',text:prompt,files:[],time:{created:100}},
  {id:'msg_native_tool',type:'assistant',agent:'build',model:{...model},finish:'tool-calls',time:{created:101,completed:105},content:[
   {id:'native_read_1',type:'tool',name:'read',executed:true,time:{created:102,ran:103,completed:104},state:{
    status:'completed',input:{path:'probe.txt'},content:[{type:'text',text:'sample contents'}]}}
  ]},
  {id:'msg_native_final',type:'assistant',agent:'build',model:{...model},finish:'stop',time:{created:106,completed:108},content:[{type:'text',text:'Current verified report.'}]},
  {id:'msg_native_idle',type:'idle',outcome:'succeeded',time:{created:109}}
 ]};
}
test('plain-folder OpenCode prompt keeps a simple website task small and scopes every write',()=>{
 const {creationPrompt}=require('../src/runtimes/opencode-v2-managed.cjs');
 const id='b'.repeat(24),goal='Build a small responsive sample landing page with HTML, CSS and JavaScript.';
 const text=creationPrompt({id:'task',goal,plainFolderFiles:['index.html','script.js','styles.css']},id);
 assert.ok(text.length<=700);
 assert.match(text,/only: index\.html, script\.js, styles\.css/);
 assert.match(text,/single native write/i);
 assert.match(text,/small native edits/i);
 assert.match(text,/relative/i);
 assert.ok(text.includes(goal));
 assert.ok(text.includes(`HERDR_ASSIGNMENT_RESULT ${id}:{"outcome":"completed","requests":[]}`));
 assert.match(text,/no other files, shell, formatting or tests/i);
 assert.doesNotMatch(text,/artifact|AGENTS\.md|workspace path|handover|credentials/i);
});
test('ordinary directory prompt applies only the pinned editor guidance, without weakening native restrictions',()=>{
 const {directoryPrompt}=require('../src/runtimes/opencode-v2-managed.cjs');
 const guidance='Explain installation in three steps.',detail='Create docs/guide.md.',report='Return your current assignment report.';
 const task={directoryAgentPlan:{writer:{guidance},other:{guidance:'Unrelated instruction.'}}};
 const prompt=directoryPrompt(task,'writer',detail,report);
 assert.equal(prompt.split(guidance).length,2);
 assert.match(prompt,/approved role and task scope/);
 assert.ok(prompt.includes(detail));
 assert.match(prompt,/No shell, external directories, other agents/);
 assert.match(prompt,/Follow native approval prompts; never approve them yourself/);
 assert.ok(prompt.endsWith(report));
 assert.doesNotMatch(prompt,/Unrelated instruction/);
 assert.doesNotMatch(directoryPrompt({},'writer',detail,report),/Owner instructions/);
 const reviewed=directoryPrompt({...task,workflow:{schema:1}},'writer',detail,report);assert.match(reviewed,/native edit or write tool call/i);assert.match(reviewed,/reading or describing.*not a completed edit/i);assert.match(reviewed,/Status: blocked/);assert.doesNotMatch(prompt,/reading or describing.*not a completed edit/i);
});

test('a v2 read is verified against only the current native session, prompt, model and authorized file',t=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-evidence-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const file=path.join(cwd,'probe.txt');
 fs.writeFileSync(file,'sample contents');
 const {verifyV2ReadTurn}=require('../src/runtimes/opencode-v2-session.cjs');
 const opts={hash:digest(prompt),model:'localtrial/qwen3-instruct-4b',agent:'build',readPath:'probe.txt',
  fileHash:digest('sample contents'),notBefore:99};
 const verify=(mutate=()=>{},edits={})=>{const x=fixture(cwd);mutate(x);return verifyV2ReadTurn(JSON.stringify(x),id,cwd,{...opts,...edits});};
 const verified=verify();
 assert.equal(verified.text,'Current verified report.');
 assert.equal(verified.evidence.path,'probe.txt');
 assert.match(verified.evidence.receiptHash,/^[a-f0-9]{64}$/);
 assert.equal(verify(x=>{x.info.id='ses_other_session';}),null);
 assert.equal(verify(x=>{x.messages[0].text='Older prompt';}),null);
 assert.equal(verify(x=>{x.messages.push({...x.messages[0],id:'msg_extra_prompt'});}),null);
 assert.equal(verify(x=>{x.messages[1].content[0].state.input.path='../probe.txt';}),null);
 assert.equal(verify(x=>{x.messages[1].content[0].state.status='error';}),null);
 assert.equal(verify(x=>{x.messages[1].content.push({type:'tool',name:'shell'});}),null);
 assert.equal(verify(x=>{x.messages[1].model={...model,providerID:'different'};}),null);
 assert.equal(verify(x=>{x.messages[1].content[0].time.completed=200;}),null);
 assert.equal(verify(x=>{x.messages[3].outcome='failed';}),null);
 assert.equal(verify(()=>{},{notBefore:101}),null);
 fs.writeFileSync(file,'changed');
 assert.equal(verify(),null);
});

test('native edit evidence requires the current verified model, changed bytes and the exact approved file',t=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-edit-evidence-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 fs.writeFileSync(path.join(cwd,'probe.txt'),'changed');
 const {verifyV2EditTurn}=require('../src/runtimes/opencode-v2-session.cjs');
 const opts={hash:digest(prompt),model:'localtrial/qwen3-instruct-4b',agent:'build',editPath:'probe.txt',
   beforeHash:digest('sample contents'),notBefore:99};
 const verify=(mutate=()=>{},overrides={})=>{
  const x=fixture(cwd);
  Object.assign(x.messages[1].content[0],{name:'edit',state:{status:'completed',input:{path:'probe.txt',oldString:'sample',newString:'changed'},content:[{type:'text',text:'Edit applied.'}]}});
  mutate(x);
  return verifyV2EditTurn(JSON.stringify(x),id,cwd,{...opts,...overrides});
 };
 const result=verify();
 assert.equal(result.evidence.path,'probe.txt');
 assert.equal(result.evidence.afterHash,digest('changed'));
 assert.match(result.evidence.receiptHash,/^[a-f0-9]{64}$/);
 assert.equal(verify(x=>x.messages[1].content[0].state.input.path='different.txt'),null);
 assert.equal(verify(x=>x.messages[1].content[0].state.status='error'),null);
 assert.equal(verify(x=>delete x.messages[1].content[0].state),null);
 assert.equal(verify(x=>x.messages[1].content[0].name='write'),null);
 assert.equal(verify(x=>x.messages[1].content[0].name='read'),null);
 assert.equal(verify(x=>x.messages[1].content.push({...x.messages[1].content[0],id:'extra_call'})),null);
 assert.equal(verify(x=>x.messages[1].content[0].time.completed=120),null);
 assert.equal(verify(x=>x.messages[2].model={...model,id:'different'}),null);
 assert.equal(verify(()=>{},{notBefore:110}),null);
 assert.equal(verify(()=>{},{beforeHash:digest('changed')}),null);
});


test('v2 multi-file native evidence allows bounded tool rounds in the same turn and rejects unmatched edits',t=>{
 const cwd=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-v2-file-list-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const beforeHashes={'one.txt':digest('before one'),'two.txt':digest('before two')};
 for(const [name,bytes] of [['one.txt','after one'],['two.txt','after two'],['other.txt','unapproved']])fs.writeFileSync(path.join(cwd,name),bytes);
 const {verifyV2FileEdits}=require('../src/runtimes/opencode-v2-session.cjs');
 const opts={hash:digest(prompt),model:'localtrial/qwen3-instruct-4b',agent:'build',beforeHashes,notBefore:99};
 const verify=(mutate=()=>{})=>{
  const x=fixture(cwd),call=(name,file,key)=>({
   type:'tool',name,id:key,time:{created:102,ran:103,completed:104},state:{
    status:'completed',input:{path:file,...(name==='edit'?{oldString:'before',newString:'after'}:{})},
    content:[{type:'text',text:'Completed'}]}});
  x.messages[1].content=[call('read','one.txt','read1'),call('edit','one.txt','edit1'),call('edit',path.join(cwd,'two.txt'),'edit2')];
  mutate(x);
  return verifyV2FileEdits(JSON.stringify(x),id,cwd,opts);
 };
 assert.deepEqual(verify()?.evidence.files,[
  {path:'one.txt',beforeHash:beforeHashes['one.txt'],afterHash:digest('after one')},
  {path:'two.txt',beforeHash:beforeHashes['two.txt'],afterHash:digest('after two')}
 ]);
 const comp=r=>({id:'msg_compaction_test',type:'compaction',status:'completed',reason:'auto',model:r.messages[1].model,summary:'bounded summary',time:{created:r.messages[1].time.completed}});
 assert.ok(verify(x=>x.messages.splice(2,0,comp(x))));
 assert.ok(verify(x=>x.messages.splice(2,0,{...comp(x),metadata:{keepID:x.messages[0].id}})));
 assert.equal(verify(x=>x.messages.splice(2,0,{...comp(x),metadata:{keepID:x.messages[2].id}})),null);
 assert.equal(verify(x=>x.messages.splice(2,0,{...comp(x),metadata:{keepID:x.messages[0].id,tool:'write'}})),null);
 assert.equal(verify(x=>x.messages.splice(2,0,{...comp(x),status:'failed'})),null);
 assert.equal(verify(x=>x.messages.splice(2,0,{...comp(x),content:[{type:'tool',name:'shell'}]})),null);
 assert.equal(verify(x=>x.messages.splice(1,0,comp(x))),null);
 assert.equal(verify(x=>x.messages[1].content.pop()),null);
 assert.equal(verify(x=>x.messages[1].content[1].state.input.path='other.txt'),null);
 assert.equal(verify(x=>x.messages[1].content[1].name='bash'),null);
 assert.equal(verify(x=>x.messages[1].content[1].id='read1'),null);
 assert.equal(verify(x=>x.messages[1].content[1].state.status='failed'),null);
 assert.equal(verify(x=>x.messages[2].model={...model,id:'different'}),null);
});


test('native OpenCode creation requires one Write to each exact file and matches the bytes',t=>{
 const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-create-')));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const files={'index.html':'<p>Local test</p>\n','style.css':'p { color: teal; }\n'};
 for(const [file,contents] of Object.entries(files))fs.writeFileSync(path.join(cwd,file),contents);
 const {verifyV2FileCreations,verifyV2FileEdits}=require('../src/runtimes/opencode-v2-session.cjs');
 const opts={hash:digest(prompt),model:'localtrial/qwen3-instruct-4b',agent:'build',newFiles:Object.keys(files),notBefore:99};
 const verify=(change=()=>{},check=verifyV2FileCreations)=>{
  const data=fixture(cwd);
  data.messages[1].content=Object.entries(files).map(([file,content],i)=>({
   type:'tool',name:'write',id:'write_'+i,executed:false,time:{created:102,ran:103,completed:104},
   state:{status:'completed',input:{path:i?path.join(cwd,file):file,content},content:[{type:'text',text:'Wrote file.'}]}}));
  change(data.messages[1].content,data);
  return check(JSON.stringify(data),id,cwd,opts);
 };
 assert.deepEqual(verify().evidence.files,Object.entries(files).map(([file,content])=>
  ({path:file,beforeHash:null,afterHash:digest(content)})));
 assert.equal(verify(calls=>calls.pop()),null);
 assert.equal(verify(calls=>calls[0].state.input.path='../index.html'),null);
 assert.equal(verify(calls=>calls[0].state.input.content='Wrong bytes'),null);
 const appendEdit=(calls,old='<p>PLACEHOLDER</p>\n',next=files['index.html'])=>{
  calls[0].state.input.content='<p>PLACEHOLDER</p>\n';
  calls.push({type:'tool',name:'edit',id:'edit_new',executed:false,time:{created:102,ran:103,completed:104},
   state:{status:'completed',input:{path:'index.html',oldString:old,newString:next},content:[{type:'text',text:'Edited exact text.'}]}});
 };
 assert.ok(verify(calls=>appendEdit(calls)));
 assert.equal(verify(calls=>appendEdit(calls,'missing')),null);
 assert.equal(verify(calls=>{appendEdit(calls);calls.push({...calls[0],id:'second_write'});}),null);
 assert.equal(verify(calls=>{appendEdit(calls);calls.push({...calls.at(-1),id:'duplicate_edit'});}),null);
 assert.equal(verify(calls=>{appendEdit(calls);calls.at(-1).state.input.replaceAll=true;}),null);
 assert.equal(verify(calls=>calls[0].name='edit'),null);
 assert.equal(verify(calls=>calls[0].executed=true),null);
 assert.equal(verify(calls=>delete calls[0].time.ran),null);
 assert.equal(verify((_,data)=>data.messages[0].text='Stale'),null);
 assert.equal(verify(()=>{},verifyV2FileEdits),null);
 fs.writeFileSync(path.join(cwd,'extra.txt'),'Not approved');
 assert.equal(verify(),null);
 fs.unlinkSync(path.join(cwd,'extra.txt'));
 fs.unlinkSync(path.join(cwd,'style.css'));
 assert.equal(verify(),null);
});

test('plain-folder creation can record a missing footer only from the exact current native file evidence',t=>{
 const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-create-report-')));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const {inspect}=require('../src/tasks/folder-checkpoint.cjs');
 const {parseCapturedReport,record}=require('../src/assignments/assignment-evidence.cjs');
 const role='engineer',assignmentId='a'.repeat(24),taskId='9cb29f8161',paths=['index.html','script.js','style.css'];
 const initial=inspect(cwd);
 const task={id:taskId,checkoutMode:'plain_folder',plainFolderFiles:paths,allowFileEdits:true,gitCheckpoint:initial,
  assignmentIds:{engineer:assignmentId},assignmentCheckpoints:{engineer:initial},
  taskScope:{implementation:true,testing:false,opencode_edit:{role,paths,version:'2.5.0',model:'localtrial/qwen3-instruct-4b'}}};
 for(const file of paths)fs.writeFileSync(path.join(cwd,file),file);
 const checkpoint=inspect(cwd);
 const evidence={taskId,assignmentId,receiptHash:'0'.repeat(64),
  files:paths.map(path=>({path,beforeHash:null,afterHash:checkpoint.manifest[path]}))};
 const summary='Three files created. Browser not tested.';
 const parse=(text=summary,final={text,evidence},state=task,snapshot=checkpoint)=>parseCapturedReport(state,role,text,snapshot,final);
 const report=parse();
 assert.equal(report?.outcome,'completed');
 assert.equal(report.source,'native_file_creation');
 assert.equal(parse(summary,null),null);
 assert.equal(parse(summary,{text:'Different capture',evidence}),null);
 assert.equal(parse(summary,{text:summary,evidence:{...evidence,assignmentId:'b'.repeat(24)}}),null);
 assert.equal(parse(summary,{text:summary,evidence:{...evidence,files:evidence.files.slice(0,-1)}}),null);
 assert.equal(parse(summary,{text:summary,evidence:{...evidence,files:evidence.files.map(f=>({...f,afterHash:'1'.repeat(64)}))}}),null);
 assert.equal(parse(summary,undefined,{...task,checkoutMode:'git'}),null);
 assert.equal(parse(summary,undefined,task,{...checkpoint,manifest:{...checkpoint.manifest,extra:'0'.repeat(64)}}),null);
 assert.equal(parse(''),null);
 assert.equal(parse('ROLE_READY_223052eebe8b'),null);
 assert.equal(parse(summary+'\nHERDR_ASSIGNMENT_RESULT '+assignmentId+':not json'),null);
 assert.equal(parse(summary+'\nHERDR_ASSIGNMENT_RESULT '+'b'.repeat(24)+':{"outcome":"completed"}'),null);
 for(const outcome of ['blocked','failed']){
  const text=summary+'\nHERDR_ASSIGNMENT_RESULT '+assignmentId+':'+JSON.stringify({outcome});
  assert.equal(parse(text)?.outcome,outcome);
 }
 assert.equal(record(task,role,report,checkpoint,new Date().toISOString(),evidence),true);
 assert.equal(task.engineerHandoff,checkpoint);
 assert.equal(task.assignmentResults.engineer.nativeEditEvidence,evidence);
 assert.equal(task.resourceReleases,undefined);
});
test('only a version-explicit, owner-scoped single-file task opts into managed v2',()=>{
 const scope=require('../src/tasks/task-scope.cjs');
 const {validateSelection}=require('../src/runtimes/opencode-v2-managed.cjs');
 const read={role:'notetaker',path:'probe.txt',version:'2.5.0'};
 const plan={implementation:false,testing:false,required_roles:['notetaker'],opencode_read:read};
 const norm=scope.normalize(plan,false,['notetaker','security','qa']);
 assert.deepEqual(scope.nativeV2Read({taskScope:norm,allowFileEdits:false},'notetaker'),read);
 assert.equal(scope.allowed({taskScope:norm,allowFileEdits:false},'security'),false);
 assert.equal(scope.nativeV2Read({taskScope:{...norm,opencode_read:{role:read.role,path:read.path}}}),null);
 assert.throws(()=>scope.normalize({...plan,testing:true},false),/one required read-only/);
 assert.throws(()=>scope.normalize({...plan,required_roles:['security','notetaker']},false),/one required read-only/);
 assert.throws(()=>scope.normalize({...plan,opencode_read:{...read,version:'2.6.0'}},false),/opt-in/);
 assert.throws(()=>validateSelection({agents:[{role:'notetaker',harness:'codex'}]},norm),/OpenCode inspection role/);
 assert.doesNotThrow(()=>validateSelection({agents:[{role:'ceo',harness:'codex'},
  {role:'notetaker',harness:'opencode',model:'localtrial/qwen3-instruct-4b'}]},norm));
});

test('OpenCode 2.5 Engineer is an explicit one-file edit with a scoped Git diff',()=>{
 const scope=require('../src/tasks/task-scope.cjs');
 const edit={role:'engineer',path:'src/example.js',version:'2.5.0',model:'localtrial/qwen3-instruct-4b'};
 const inputs={implementation:true,testing:false,opencode_edit:edit};
 const taskScope=scope.normalize(inputs,true,['engineer','qa','notetaker']);
 const t={taskScope,allowFileEdits:true};
 assert.deepEqual(scope.nativeV2Edit(t,'engineer'),edit);
 assert.equal(scope.nativeV2(t,'notetaker'),null);
 assert.equal(scope.allowed(t,'notetaker'),false);
 assert.equal(scope.allowed(t,'engineer'),true);
 const cfg={agents:[{role:'ceo',harness:'codex'},
  {role:'engineer',harness:'opencode',model:edit.model,appsEnabled:false,opencodeReviewed:true}]};
 const {validateSelection}=require('../src/runtimes/opencode-v2-managed.cjs');
 assert.doesNotThrow(()=>validateSelection(cfg,taskScope));
 assert.throws(()=>validateSelection(cfg,{...taskScope,opencode_edit:{...edit,model:'localtrial/changed'}}),/approved model/);
 for(const bad of [{testing:true},{implementation:false},{required_roles:['notetaker']},
    {opencode_edit:{...edit,path:'../other.js'}},{opencode_edit:{...edit,role:'qa'}},{opencode_edit:{...edit,version:'2.0.0'}}]){
  assert.throws(()=>scope.normalize({...inputs,...bad},true,['engineer','qa','notetaker']));
 }
 const beforeHash=digest('before'),afterHash=digest('after');
 const before={indexFingerprint:'index',head:'sha',branch:'trial',dirty:false,manifest:{[edit.path]:beforeHash,'other.txt':digest('untouched')}};
 const after={...before,dirty:true,trackedChanges:1,untrackedFiles:0,manifest:{...before.manifest,[edit.path]:afterHash}};
 const proof={path:edit.path,beforeHash,afterHash,receiptHash:digest('verified')};
 assert.equal(scope.nativeEditCompatible(before,after,edit.path,proof),true);
 assert.equal(scope.nativeEditCompatible(before,after,edit.path,{...proof,afterHash:digest('wrong')}),false);
 assert.equal(scope.nativeEditCompatible(before,{...after,indexFingerprint:'changed'},edit.path,proof),false);
 assert.equal(scope.nativeEditCompatible({...before,dirty:true},after,edit.path,proof),false);
 assert.equal(scope.nativeEditCompatible(before,{...after,manifest:{...after.manifest,'other.txt':digest('changed')}},edit.path,proof),false);
});

test('a native read is not a completed task until the same assigned worker has an exit receipt',()=>{
 const {completionGaps}=require('../src/tasks/task-milestones.cjs');
 const role='notetaker',assignmentId='a'.repeat(24),time='2026-12-09T12:00:00.000Z';
 const rec={harness:'opencode',role,name:'mv-reader',paneId:'pane',workspaceId:'workspace',
  initializationToken:'init',opencodeSessionId:id,assignmentId};
 const task={id:'task',allowFileEdits:false,taskScope:{implementation:false,testing:false,required_roles:[role],
  opencode_read:{role,path:'probe.txt',version:'2.5.0'}},
  delegations:{[role]:'idle'},reportsRead:{[role]:time},assignmentIds:{[role]:assignmentId},
  assignmentWorkers:{[role]:rec},assignmentResults:{[role]:{assignmentId,outcome:'completed',
   nativeReadEvidence:{taskId:'task',assignmentId,path:'probe.txt',receiptHash:'0'.repeat(64)}}}};
 assert.match(completionGaps(task).join(),/verified OpenCode 2.5 worker exit/);
 const verified={...rec,status:'verified',exitVerifiedAt:time};
 task.resourceReleases=[{...verified,opencodeSessionId:'ses_wrong_session'}];
 assert.match(completionGaps(task).join(),/worker exit/);
 task.resourceReleases=[{...verified,assignmentId:'b'.repeat(24)}];
 assert.match(completionGaps(task).join(),/worker exit/);
 task.resourceReleases=[verified];
 assert.deepEqual(completionGaps(task),[]);
});

test('Engineer completion needs native edit evidence and release of that exact worker',()=>{
 const {completionGaps}=require('../src/tasks/task-milestones.cjs');
 const {record}=require('../src/assignments/assignment-evidence.cjs');
 const role='engineer',assignmentId='a'.repeat(24),time='2026-12-09T12:00:00.000Z',file='example.js';
 const beforeHash=digest('before'),afterHash=digest('after');
 const before={indexFingerprint:'index',head:'sha',branch:'trial',dirty:false,manifest:{[file]:beforeHash}};
 const after={...before,dirty:true,fingerprint:'verified',trackedChanges:1,untrackedFiles:0,manifest:{[file]:afterHash}};
 const worker={harness:'opencode',role,name:'mv-editor',paneId:'pane',workspaceId:'workspace',
   initializationToken:'init',opencodeSessionId:id,assignmentId};
 const task={id:'task',allowFileEdits:true,gitCheckpoint:before,
   taskScope:{implementation:true,testing:false,opencode_edit:{role,path:file,version:'2.5.0',model:'localtrial/qwen3-instruct-4b'}},
   delegations:{[role]:'idle'},reportsRead:{[role]:time},assignmentIds:{[role]:assignmentId},
   assignmentWorkers:{[role]:worker},assignmentCheckpoints:{[role]:before}};
 const report={assignmentId,outcome:'completed',requests:[],qa:null};
 record(task,role,report,after,time,null);
 assert.equal(task.assignmentResults[role].outcome,'unverified');
 assert.ok(!task.engineerHandoff);
 const proof={taskId:'task',assignmentId,path:file,beforeHash,afterHash,receiptHash:digest('verified')};
 record(task,role,report,after,time,proof);
 assert.equal(task.assignmentResults[role].outcome,'completed');
 assert.match(completionGaps(task).join(),/verified OpenCode 2.5 worker exit/);
 task.resourceReleases=[{...worker,status:'verified',exitVerifiedAt:time,opencodeSessionId:'ses_wrong'}];
 assert.match(completionGaps(task).join(),/verified OpenCode 2.5 worker exit/);
 task.resourceReleases=[{...worker,status:'verified',exitVerifiedAt:time}];
 assert.deepEqual(completionGaps(task),[]);
});

test('only the verified idle v2 worker receives Ctrl+D; a new shell cannot prove its exit',async t=>{
 const c=require('../src/common.cjs'),O=require('../src/runtimes/opencode.cjs');
 const r={harness:'opencode',role:'notetaker',name:'mv-reader',paneId:'pane',workspaceId:'workspace',
  opencodeSessionId:id,opencodeV2:{shellPid:45}};
 const live={name:r.name,pane_id:r.paneId,workspace_id:r.workspaceId,agent:'opencode',interactive_ready:true,
  agent_status:'idle',agent_session:{kind:'id',source:'herdr:opencode',value:id}};
 const calls=[];
 t.mock.method(c,'readHerdrAgent',async()=> 'ready');
 t.mock.method(c,'herdr',async(args,options)=>{
  calls.push({args,options});
  return args[1]==='get'?{result:{agent:live}}:{result:{}};
 });
 await O.stop(r);
 assert.deepEqual(calls.filter(x=>x.args[1]!=='get').map(x=>x.args),[['agent','send-keys',r.name,'ctrl+d']]);
 live.agent_session.value='ses_wrong_session';
 await assert.rejects(O.stop(r),/native session identity changed/);
 assert.equal(calls.filter(x=>x.args[1]==='send-keys').length,1);
 const shell=require('../src/reconcile-exited-worker.cjs').verifyShell;
 const pane={pane_id:r.paneId,workspace_id:r.workspaceId};
 const processInfo=pid=>({pane_id:r.paneId,shell_pid:pid,foreground_process_group_id:pid,
  foreground_processes:[{pid,name:'powershell.exe'}]});
 assert.doesNotThrow(()=>shell(r,[],pane,processInfo(45)));
 assert.throws(()=>shell(r,[],pane,processInfo(46)),/Original OpenCode 2.5 foreground shell changed/);
 assert.throws(()=>shell(r,[live],pane,processInfo(45)),/still occupies/);
});

test('the assignment reservation rejects a second v2 dispatch even after the first report settled',()=>{
 const A=require('../src/assignments/assignment-evidence.cjs');
 const role='notetaker', first='a'.repeat(24), next='b'.repeat(24);
 const plan={implementation:false,testing:false,required_roles:[role],
  opencode_read:{role,path:'probe.txt',version:'2.5.0'}};
 const t={id:'trial',taskScope:plan,allowFileEdits:false};
 A.start(t,role,first,null,'2026-12-09T12:00:00.000Z');
 t.delegations[role]='idle';t.reportsRead={[role]:'2026-12-09T12:00:01.000Z'};
 t.assignmentResults[role]={assignmentId:first,outcome:'completed'};
 assert.throws(()=>A.start(t,role,next,null,'2026-12-09T12:00:02.000Z'),/one assignment/);
 assert.equal(t.assignmentIds[role],first);
});

test('uncertain dispatch is visible for the current v2 assignment only and never replaces settled work',()=>{
 const A=require('../src/assignments/assignment-evidence.cjs');
 const M=require('../src/tasks/task-milestones.cjs');
 const role='notetaker',current='a'.repeat(24),stale='b'.repeat(24);
 const t={id:'trial',taskScope:{implementation:false,testing:false,required_roles:[role],
  opencode_read:{role,path:'probe.txt',version:'2.5.0'}},allowFileEdits:false,
  assignmentIds:{[role]:current},delegations:{[role]:'running'}};
 assert.equal(A.markDispatchUncertain(t,role,stale),false);
 assert.equal(A.markDispatchUncertain(t,role,current),true);
 assert.equal(t.delegations[role],'dispatch_uncertain');
 assert.match(JSON.stringify(M.view(t)),/Dispatch uncertain.*Do not resend/i);
 t.delegations[role]='idle';
 assert.equal(A.markDispatchUncertain(t,role,current),false);
 assert.equal(t.delegations[role],'idle');
});

test('the v2 version probe distinguishes slow startup, an incompatible version, and launch failure',async()=>{
 const {probeVersion}=require('../src/runtimes/opencode-v2-managed.cjs');
 assert.equal(await probeVersion(async(args,ms)=>{
  assert.deepEqual(args,['--version']);assert.equal(ms,15000);return 'opencode v2.5.0';
 }),'2.5.0');
 await assert.rejects(probeVersion(async()=>{throw Object.assign(new Error('process terminated'),{category:'operation timed out'});}),/version probe timed out/);
 await assert.rejects(probeVersion(async()=> 'opencode v1.19.6'),/version mismatch/);
 await assert.rejects(probeVersion(async()=>{throw new Error('cannot launch');}),/could not run the version probe/i);
 const run=require('../src/common.cjs').runCommand;
 await assert.rejects(run(process.execPath,['-e','setTimeout(()=>{},500)'],{timeoutMs:30}),{category:'operation timed out'});
});

test('a fresh managed v2 launch can observe its shell before pinning; exit still requires the original pin',async t=>{
 const c=require('../src/common.cjs');
 const {start}=require('../src/runtimes/opencode-v2-managed.cjs');
 const {verifyShell}=require('../src/reconcile-exited-worker.cjs');
 const r={role:'engineer',harness:'opencode',name:'mv-engineer',paneId:'p',workspaceId:'w',
  phase:'workspace_created',opencodeV2:{taskId:'task',editPath:'README.md'}};
 const pane={pane_id:'p',workspace_id:'w'};
 const processInfo={pane_id:'p',shell_pid:45,foreground_process_group_id:45,
  foreground_processes:[{pid:45,name:'powershell.exe'}]};
 const options={persistLaunch:()=>assert.fail('no profile or process may be persisted'),active:()=>true};
 let agents=[];
 const commands=[];
 t.mock.method(c,'herdr',async args=>{
  commands.push(args.slice(0,2).join(' '));
  if(args[0]==='agent'&&args[1]==='list')return {result:{agents}};
  if(args[1]==='get')return {result:{pane}};
  if(args[1]==='process-info')return {result:{process_info:processInfo}};
  assert.fail('unexpected Herdr action: '+args.join(' '));
 });
 // An intentionally unbound fixture must reach the next validation step, without running OpenCode.
 await assert.rejects(start(r,5000,options),/Unbound OpenCode 2.5 inspection request/);
 assert.deepEqual(commands,['agent list','pane get','pane process-info']);
 assert.throws(()=>verifyShell(r,[],pane,processInfo),/Original OpenCode 2.5 foreground shell changed/);
 const pinned={...r,opencodeV2:{...r.opencodeV2,shellPid:45}};
 assert.doesNotThrow(()=>verifyShell(pinned,[],pane,processInfo));
 await assert.rejects(start(pinned,5000,options),/fresh persisted owner-reviewed launch/);
 assert.throws(()=>verifyShell({...pinned,opencodeV2:{shellPid:46}},[],pane,processInfo),/Original OpenCode 2.5 foreground shell changed/);
 pane.workspace_id='other';
 await assert.rejects(start(r,5000,options),/Owned pane is missing, moved, or still reports an agent/);
 pane.workspace_id='w'; agents=[{name:'other agent',pane_id:'p'}];
 await assert.rejects(start(r,5000,options),/An agent still occupies/);
 assert.equal(Object.hasOwn(r.opencodeV2,'shellPid'),false);
});

test('v2 initialization accepts one observed terminal trailing space without relaxing native evidence',t=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-initialization-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const {verifyV2NoToolTurn}=require('../src/runtimes/opencode-v2-session.cjs');
 const ready='ROLE_READY_123456789abc';
 const opts={hash:digest(prompt),model:'localtrial/qwen3-instruct-4b',agent:'build'};
 const verify=(s,mutate=()=>{})=>{
  const data=fixture(cwd);
  data.messages.splice(1,1);
  data.messages[0].text=s;
  data.messages[1].content=[{type:'text',text:ready}];
  mutate(data);
  return verifyV2NoToolTurn(JSON.stringify(data),id,cwd,opts);
 };
 assert.equal(verify(prompt)?.text,ready);
 assert.equal(verify(prompt+' ')?.text,ready);
 assert.equal(verify(prompt+'  '),null);
 assert.equal(verify(prompt+'\t'),null);
 assert.equal(verify(prompt+' changed'),null);
 assert.equal(verify(prompt+' ',d=>{d.messages[1].content.push({type:'tool',name:'read'});}),null);
 assert.equal(verify(prompt+' ',d=>{d.messages[1].model.id='different';}),null);
 assert.equal(verify(prompt+' ',d=>{d.messages[2].outcome='failed';}),null);
});


test('an existing-folder edit verifies native before and after hashes without original copies',t=>{
 const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-edit-existing-')));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const folder=require('../src/tasks/folder-checkpoint.cjs');
 const {parseCapturedReport,record}=require('../src/assignments/assignment-evidence.cjs');
 const role='engineer',paths=['index.html','script.js'],taskId='3cceccce34',assignmentId='a'.repeat(24);
 fs.writeFileSync(path.join(cwd,'index.html'),'<button id="demo">Start</button>');
 fs.writeFileSync(path.join(cwd,'script.js'),'button.textContent = "Start";');
 fs.writeFileSync(path.join(cwd,'style.css'),'button { color: navy; }');
 const capture=()=>folder.inspect(cwd,{existing:true});
 const initial=capture();
 const task={id:taskId,checkoutMode:'plain_folder',plainFolderEdit:true,plainFolderFiles:paths,allowFileEdits:true,gitCheckpoint:initial,
  assignmentIds:{engineer:assignmentId},assignmentCheckpoints:{engineer:initial},
  taskScope:{implementation:true,testing:false,opencode_edit:{role,paths,version:'2.5.0',model:'localtrial/qwen3-instruct-4b'}}};
 fs.writeFileSync(path.join(cwd,'script.js'),'button.textContent = "Done";');
 const after=capture(),text='Updated the sample button.';
 const evidence={taskId,assignmentId,receiptHash:'0'.repeat(64),
  files:[{path:'script.js',beforeHash:initial.manifest['script.js'],afterHash:after.manifest['script.js']}]};
 const parse=(checkpoint=after,actual=evidence)=>parseCapturedReport(task,role,text,checkpoint,{text,evidence:actual});
 assert.equal(parse(initial),null);
 assert.equal(parse(after,{...evidence,files:[{...evidence.files[0],beforeHash:null}]}),null);
 fs.writeFileSync(path.join(cwd,'style.css'),'button { color: green; }');
 const outside=capture();
 assert.equal(parse(outside),null);
 assert.throws(()=>folder.verifyTask(task,outside,false),/did not match/);
 fs.writeFileSync(path.join(cwd,'style.css'),'button { color: navy; }');
 fs.writeFileSync(path.join(cwd,'unexpected.html'),'');
 assert.equal(parse(capture()),null);
 fs.unlinkSync(path.join(cwd,'unexpected.html'));
 const report=parse();
 assert.equal(report.source,'native_file_edit');
 assert.equal(record(task,role,report,after,new Date().toISOString(),evidence),true);
 assert.equal(task.assignmentResults.engineer.outcome,'completed');
 assert.doesNotMatch(JSON.stringify(task),/button.textContent|color: navy/);
 assert.equal(fs.existsSync(path.join(cwd,'.git')),false);
 assert.deepEqual(fs.readdirSync(cwd).sort(),['index.html','script.js','style.css']);
});
test('directory native receipts prove mixed edit and creation and reject unreported or external changes',t=>{
 const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-directory-')));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const checkpoint=require('../src/tasks/directory-checkpoint.cjs');
 const {verifyV2DirectoryEdit}=require('../src/runtimes/opencode-v2-session.cjs');
 fs.writeFileSync(path.join(cwd,'index.html'),'old');
 const before=checkpoint.inspect(cwd);
 fs.writeFileSync(path.join(cwd,'index.html'),'new');
 fs.mkdirSync(path.join(cwd,'src'));
 fs.writeFileSync(path.join(cwd,'src','main.js'),'created');
 const opts={hash:digest(prompt),model:'localtrial/qwen3-instruct-4b',agent:'build',before,notBefore:99,reportTool:true,role:'notetaker',assignmentId:'b'.repeat(24)};
 const verify=(mutate=()=>{})=>{
  const data=fixture(cwd);
  data.messages[1].content=[
   {type:'tool',name:'edit',id:'edit1',time:{created:102,ran:103,completed:104},state:{status:'completed',
    input:{path:'index.html',oldString:'old',newString:'new'},content:[{type:'text',text:'Edited'}]}},
   {type:'tool',name:'write',id:'write1',executed:false,time:{created:102,ran:103,completed:104},state:{status:'completed',
    input:{path:'src/main.js',content:'created'},content:[{type:'text',text:'Created'}]}}
  ];
  mutate(data);
  return verifyV2DirectoryEdit(JSON.stringify(data),id,cwd,opts);
 };
 const result=verify();
 assert.deepEqual(result?.evidence.files,[
  {path:'index.html',beforeHash:digest('old'),afterHash:digest('new')},
  {path:'src/main.js',beforeHash:null,afterHash:digest('created')}
 ]);
 assert.equal(verify(x=>x.messages[1].content.pop()),null);
 assert.equal(verify(x=>x.messages[1].content[1].state.input.path='../outside.js'),null);
 assert.equal(verify(x=>x.messages[1].content[1].state.input.content='not actual bytes'),null);
 assert.equal(verify(x=>x.messages[1].content[1].name='shell'),null);
 const R=require('../src/assignments/report-tool.cjs');
 const reportCall={type:'tool',name:R.NATIVE,id:'receipt',time:{created:102,ran:103,completed:104},state:{status:'completed',input:{},content:[{type:'text',text:R.ACK}]}};
 const reported=mutate=>verify(x=>{x.messages[1].content.push(structuredClone(reportCall));mutate?.(x);});
 assert.match(reported()?.text,/HERDR_ASSIGNMENT_RESULT b{24}/);
 assert.equal(reported(x=>x.messages[1].content.at(-1).state.input.assignment_id='a'.repeat(24)),null);
 assert.equal(reported(x=>x.messages[1].content.at(-1).state.content[0].text='fake'),null);
 assert.equal(reported(x=>x.messages[1].content.push(structuredClone(reportCall))),null);
 assert.equal(reported(x=>x.messages[1].content.shift()),null);
 const missing=(file,message='File not found: '+file)=>({type:'tool',name:'read',id:'missing-'+file,
  time:{created:102,ran:103,completed:104},state:{status:'error',input:{path:file},error:{type:'tool.execution',message}}});
 assert.equal(verify(x=>x.messages[1].content.unshift(missing('notes.md')))?.evidence.files.length,2);
 assert.equal(verify(x=>x.messages[1].content.unshift(missing('src/main.js')))?.evidence.files.length,2);
 assert.equal(verify(x=>x.messages[1].content.unshift(missing('index.html'))),null);
 assert.equal(verify(x=>x.messages[1].content.unshift(missing('../outside.md'))),null);
 assert.equal(verify(x=>x.messages[1].content.unshift(missing('notes.md','Permission denied'))),null);
 assert.equal(verify(x=>x.messages[1].content.push(missing('src/main.js'))),null);
 const noMatch=(path='src/main.js',oldString='not present',message='Could not find oldString in '+path+'. It must match exactly, including whitespace and indentation.')=>({type:'tool',name:'edit',id:'no-match',time:{created:102,ran:103,completed:104},state:{status:'error',input:{path,oldString,newString:'unused'},error:{type:'tool.execution',message}}});
 const replay=(mutate=()=>{},failed=noMatch())=>verify(x=>{const calls=x.messages[1].content;calls[1].state.input.content='initial';calls.push(failed,{type:'tool',name:'edit',id:'successful',time:{created:102,ran:103,completed:104},state:{status:'completed',input:{path:'src/main.js',oldString:'initial',newString:'created'},content:[{type:'text',text:'Edited'}]}});mutate(calls);});
 assert.equal(replay()?.evidence.files.length,2);
 const compact=(keepID)=>verify(data=>{data.messages.splice(2,0,{id:'msg_compaction_dir',type:'compaction',status:'completed',reason:'auto',model:{...model},metadata:{keepID},summary:'Validated same-turn checkpoint',time:{created:105}});});
 assert.equal(compact('msg_native_user')?.evidence.files.length,2);
 assert.equal(compact('msg_native_tool')?.evidence.files.length,2);
 // Normal directory tasks do not require a particular compaction marker.
 assert.equal(compact('msg_unrelated_or_missing')?.evidence.files.length,2);
 assert.equal(compact('msg_native_final')?.evidence.files.length,2);
 const beforeWrite=(mutate=()=>{})=>verify(data=>{const row=data.messages[1];row.time={created:102,completed:105};
  const read={...row,id:'msg_dir_read',time:{created:100,completed:101},content:[{id:'pre_read',type:'tool',name:'read',time:{created:100,ran:100,completed:101},state:{status:'completed',input:{path:'index.html'},content:[{type:'text',text:'old'}]}}]};
  const comp={id:'msg_dir_before_write',type:'compaction',status:'completed',reason:'auto',model:{...model},metadata:{keepID:'msg_native_user'},summary:'Current turn read retained',time:{created:101}};
  data.messages.splice(1,0,read,comp);mutate(data);});
 assert.equal(beforeWrite()?.evidence.files.length,2);
 assert.equal(beforeWrite(x=>x.messages.splice(1,1))?.evidence.files.length,2);
 assert.equal(beforeWrite(x=>x.messages[2].metadata.keepID='msg_future')?.evidence.files.length,2);
 assert.equal(beforeWrite(x=>{x.messages[2].status='failed';delete x.messages[2].summary;})?.evidence.files.length,2);
 assert.equal(beforeWrite(x=>{x.messages[2].content=[{type:'tool',name:'shell'}];}),null);
 assert.equal(beforeWrite(x=>{x.messages[3].content=[];}),null);
 assert.equal(beforeWrite(x=>x.messages[1].content[0].state.input.path='../outside.txt'),null);
 assert.equal(beforeWrite(x=>x.messages[3].content.pop()),null);
 assert.equal(replay(()=>{},noMatch('src/main.js','not present','Could not find oldString in src/main.js. It must match exactly, including whitespace and indentation.\n\nThe closest lines in the file:\n1: initial'))?.evidence.files.length,2);
 assert.equal(replay(()=>{},noMatch('src/main.js','initial')),null);
 assert.equal(replay(()=>{},noMatch('src/main.js','not present','Permission denied')),null);
 assert.equal(replay(()=>{},noMatch('../outside.js')),null);
 assert.equal(replay(calls=>calls[3].state.input.newString='different'),null);
 assert.equal(verify(x=>x.messages[1].content.unshift(noMatch('index.html'))),null);
 const recovered=(mutate=()=>{})=>verify(x=>{const row=x.messages[1];const truncated={...row,id:'msg_length',finish:'length',time:{created:100,completed:101},content:[{id:'truncated',type:'tool',name:'edit',executed:false,time:{created:100,completed:101},state:{status:'error',input:{},error:{type:'tool.input-incomplete',message:'The tool call was not executed because the output token limit (stop reason: length) was reached before you could complete the arguments. Break large payloads into smaller tool calls and reissue the call with complete arguments.'}}}]};
  row.content.unshift(noMatch('index.html'));row.content[1].name='write';row.content[1].state.input={path:'index.html',content:'new'};x.messages.splice(1,0,truncated);mutate(x,truncated,row);});
 assert.equal(recovered()?.evidence.files.length,2);
 assert.equal(recovered((x,t)=>{t.content[0].state.error.message+='\n\nInput excerpt (first 2048 of 4938 characters):\n'+ 'x'.repeat(2048)+'\n[truncated]';})?.evidence.files.length,2);
 assert.equal(recovered((x,t)=>{t.content[0].state.error.message+='\nOther error';}),null);
 assert.equal(recovered((x,t)=>{t.content[0].executed=true;}),null);
 assert.equal(recovered((x,t)=>{t.content[0].time.ran=100;}),null);
 assert.equal(recovered((x,t)=>{t.content[0].state.input={path:'../outside'};}),null);
 assert.equal(recovered((x,t)=>{t.content[0].state.error.type='permission.denied';}),null);
 assert.equal(recovered((x,t)=>{t.content[0].state.error.message='Permission denied';}),null);
 assert.equal(recovered((x,t,row)=>{row.content[1].state.input.content='wrong';}),null);
 assert.equal(recovered((x,t,row)=>{row.content.splice(1,1);}),null);
 // More than the old 128 native calls, over 250KB of raw receipt, and many files.
 const extraNames=Array.from({length:12},(_,i)=>'src/file-'+i+'.txt');
 for(const name of extraNames)fs.writeFileSync(path.join(cwd,name),'new '+name);
 const larger=(mutate=()=>{})=>verify(x=>{const calls=x.messages[1].content;
  for(let i=0;i<150;i++)calls.push({type:'tool',id:'read-large-'+i,name:'read',time:{created:102,ran:103,completed:104},state:{status:'completed',input:{path:'index.html'},content:[{type:'text',text:'x'.repeat(2050)}]}});
  for(const [i,name] of extraNames.entries())calls.push({type:'tool',id:'write-extra-'+i,name:'write',time:{created:102,ran:103,completed:104},state:{status:'completed',input:{path:name,content:'new '+name},content:[{type:'text',text:'Created'}]}});
  mutate(calls);});
 assert.equal(larger()?.evidence.files.length,14);
 assert.equal(larger(calls=>calls.pop()),null);
 assert.equal(larger(calls=>calls.at(-1).state.input.path='../outside.txt'),null);
 fs.writeFileSync(path.join(cwd,'unreported.txt'),'extra');
 assert.equal(larger(),null);
});
test('historical OpenCode directory approvals retain native read and edit prompts',()=>{
 const permissions=require('../src/runtimes/opencode-v2-managed.cjs').directoryPermissions();
 assert.ok(permissions.every(p=>p.effect!=='allow'));
 assert.ok(permissions.some(p=>p.action==='external_directory'&&p.effect==='deny'));
 assert.deepEqual(permissions.filter(p=>p.effect==='ask').map(p=>p.action),['read','edit']);
});

test('fresh approved Edit capability permits ordinary native file work but not external access or shell',t=>{
 const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-directory-policy-')));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 fs.writeFileSync(path.join(cwd,'fixture.txt'),'synthetic');
 const {directoryPermissions}=require('../src/runtimes/opencode-v2-managed.cjs'),scope=require('../src/tasks/task-scope.cjs');
 const identity=require('../src/project-identity.cjs').directory(cwd),model='localtrial/qwen3-instruct-4b';
 const task={id:'1234567890',directoryWork:true,oneTimeFolder:true,allowFileEdits:true,approvedAt:new Date().toISOString(),checkoutMode:'plain_folder',
  checkoutIdentity:identity,directoryFilePolicy:require('../src/config/capability-approvals.cjs').DIRECTORY_FILE_POLICY,
  harnessPlan:{engineer:'opencode'},opencodeDirectoryEditModel:model,directoryCapabilityPlan:{engineer:['edit']},
  taskScope:scope.normalize({implementation:true,testing:false,directory_work:true},true)};
 const record={role:'engineer',model,cwd,checkoutIdentity:identity,opencodeV2:{taskId:task.id,directoryEdit:true}};
 const rules=directoryPermissions(record,task);
 assert.deepEqual(rules.slice(0,3),[{action:'*',resource:'*',effect:'deny'},{action:'read',resource:'*',effect:'allow'},{action:'edit',resource:'*',effect:'allow'}]);
 assert.deepEqual(rules.at(-1),{action:'external_directory',resource:'*',effect:'deny'});
 assert.equal(rules.some(r=>r.action==='shell'&&r.effect==='allow'),false);
 assert.ok(rules.some(r=>r.action==='read'&&r.resource==='*.env'&&r.effect==='ask'));
 assert.throws(()=>directoryPermissions(record,{...task,approvedAt:null}),/approved|binding/i);
 assert.throws(()=>directoryPermissions(record,{...task,directoryCapabilityPlan:{engineer:['read']}}),/capability/i);
 assert.throws(()=>directoryPermissions({...record,model:'localtrial/other'},task),/capability/i);
 assert.throws(()=>directoryPermissions({...record,cwd:path.dirname(cwd)},task),/capability/i);
 assert.throws(()=>directoryPermissions({...record,opencodeV2:{taskId:'different',directoryEdit:true}},task),/capability/i);
 assert.equal(directoryPermissions(record,{...task,directoryFilePolicy:undefined})[1].effect,'ask');
});
test('ordinary OpenCode reports use the exact native turn, not file replay',t=>{
 const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-report-')));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const {verifyV2DirectoryReport}=require('../src/runtimes/opencode-v2-session.cjs');
 const R=require('../src/assignments/report-tool.cjs');
 const opts={hash:digest(prompt),model:'localtrial/qwen3-instruct-4b',agent:'build',notBefore:99,reportTool:true,role:'notetaker',assignmentId:'b'.repeat(24)};
 const verify=(mutate=()=>{})=>{const x=fixture(cwd);x.messages[2].content=[{type:'text',text:'Created documentation.'},{type:'text',text:'Status: completed'}];mutate(x);return verifyV2DirectoryReport(JSON.stringify(x),id,cwd,opts);};
 const receipt={id:'report',type:'tool',name:R.NATIVE,state:{status:'completed',input:{},content:[{type:'text',text:R.ACK}]}};
 assert.equal(verify().text,'Created documentation.\nStatus: completed');
 assert.equal(verify().evidence.kind,'native_assignment_report');
 assert.match(verify(x=>x.messages[1].content.push(receipt)).text,/\nHERDR_ASSIGNMENT_RESULT b{24}/);
 assert.equal(verify(x=>x.messages.push({...x.messages[0],id:'msg_other_prompt'})),null);
 assert.equal(verify(x=>x.messages[2].content[1].text='Status: failed')?.text,'Created documentation.\nStatus: failed');
 assert.equal(verify(x=>{x.messages[1].content.push(receipt);x.messages[2].content[1].text='Status: failed';}),null);
 assert.equal(verify(x=>x.messages[3].outcome='failed'),null);
});

test('ordinary managed OpenCode edit evidence is narrow, scoped and honest',t=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mv-native-write-'));t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const {verifyV2DirectoryReport}=require('../src/runtimes/opencode-v2-session.cjs');
 const assignment='Objective: Create docs/guide.md.\nCURRENT ASSIGNMENT ID: '+ 'a'.repeat(24);
 const opts={hash:digest(assignment),model:'localtrial/qwen3-instruct-4b',agent:'build',notBefore:99,role:'writer',assignmentId:'a'.repeat(24)};
 const verify=(report,modify=()=>{},objective=assignment)=>{
  const x=fixture(cwd);x.messages[0].text=objective;x.messages[2].content=[{type:'text',text:report}];modify(x);
  return verifyV2DirectoryReport(JSON.stringify(x),id,cwd,{...opts,hash:digest(objective)})?.evidence.writeStatus;
 };
 const claim='New file created: docs/guide.md\nStatus: completed';
 assert.equal(verify(claim,x=>x.messages[1].content=[]),'unconfirmed_claim');
 const write=(x,target='docs/guide.md')=>{Object.assign(x.messages[1].content[0],{name:'write'});x.messages[1].content[0].state.input={path:target,content:'Guide'};};
 assert.equal(verify(claim,write),'observed_write');
 assert.equal(verify(claim,x=>write(x,'../escape.md')),'evidence_unavailable');
  assert.equal(verify(claim,x=>{write(x);x.messages[1].content[0].executed=false;}),'observed_write');
 assert.equal(verify(claim,x=>{write(x);delete x.messages[1].content[0].time.ran;}),'evidence_unavailable');
 assert.equal(verify('Already present and checked.\nChanges: none\nStatus: completed'),'reported_no_change');
 assert.equal(verify('Already present.\nChanges: none\nStatus: completed',x=>x.messages[1].content=[]),'unconfirmed_claim');
 const readTask='NEW ASSIGNMENT: startup complete.\nWork only inside approved directory. Create or edit as many files as required.\nObjective: Read and report heading.\nCURRENT ASSIGNMENT ID: '+ 'a'.repeat(24);
 assert.equal(verify('Heading reviewed.\nStatus: completed',()=>{},readTask),undefined);
 assert.equal(verify('No files were changed.\nStatus: completed',()=>{},readTask),undefined);
 assert.equal(verify('The Engineer created the guide earlier. Reviewed the updated file.\nStatus: completed',()=>{},readTask),undefined);
 assert.equal(verify('I created documentation.\nStatus: completed',()=>{},readTask),'unconfirmed_claim');
 const mixed='NEW ASSIGNMENT: startup complete.\nObjective: Read the site.\nCreate docs/guide.md.\nDo not edit index.html.\nCURRENT ASSIGNMENT ID: '+ 'a'.repeat(24);
 assert.equal(verify('Done.\nStatus: completed',x=>x.messages[1].content=[],mixed),'unconfirmed_claim');
 assert.equal(verify('Already inspected the guide.\nChanges: none\nStatus: completed',()=>{},mixed),'reported_no_change');
});