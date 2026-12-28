'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs');
const os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {receipt,runDirectCodexEdit,runDirectCodexQa}=require('../src/runtimes/codex-direct-work.cjs');
const {runSynthetic}=require('../dashboard/connections/direct-role-test.cjs');
const model='selected-codex-model',threadId='abcd1234-abcd-1234-abcd-1234abcd1234';
const payload=(item,reply)=>[{type:'thread.started',thread_id:threadId},{type:'turn.started'},
 {type:'item.started',item:{...item,status:'in_progress'}},
 {type:'item.completed',item},{type:'item.completed',item:{type:'agent_message',text:reply}},
 {type:'turn.completed',usage:{output_tokens:5}}];
const lines=rows=>rows.map(x=>JSON.stringify(x)).join('\n');
const edit={id:'edit-1',type:'file_change',status:'completed',changes:[{path:'probe.txt',kind:'update'}]};
const nonce='a'.repeat(32);
const qa=value=>({id:'qa-1',type:'mcp_tool_call',status:'completed',server:'mvqa',tool:'check',arguments:{},
 result:{content:[{type:'text',text:'MV_QA_CHECK '+value+' PASS'}]}});
test('receipts reject other files, other tools, failed operations and prose-only success',()=>{
 const cwd=os.tmpdir(),good=payload(edit,'EDIT COMPLETE');
 assert.match(receipt(lines(good),'edit',cwd,'EDIT COMPLETE'),/^[a-f0-9]{64}$/);
 for(const wrong of [
  good.filter(e=>e.item?.type!=='file_change'),
  payload({...edit,changes:[{path:'../probe.txt',kind:'update'}]},'EDIT COMPLETE'),
  payload({...edit,changes:[{path:'probe.txt',kind:'update'},{path:'another.txt',kind:'add'}]},'EDIT COMPLETE'),
  payload({...edit,status:'failed'},'EDIT COMPLETE'),
  [...good.slice(0,4),{type:'item.completed',item:{type:'command_execution'}},...good.slice(4)],
  [...good.slice(0,-1),{type:'turn.failed'}],
 ])assert.equal(receipt(lines(wrong),'edit',cwd,'EDIT COMPLETE'),null);
 assert.match(receipt(lines(payload(qa(nonce),'QA PASS')),'test',cwd,'QA PASS',nonce),/^[a-f0-9]{64}$/);
 for(const wrong of [{...qa(nonce),arguments:{path:'probe.txt'}},{...qa(nonce),tool:'other'},qa('b'.repeat(32))])
  assert.equal(receipt(lines(payload(wrong,'QA PASS')),'test',cwd,'QA PASS',nonce),null);
});
test('Engineer uses the selected model and exact permitted fixture bytes',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-codex-check-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const run=({afterMarker,...options})=>runDirectCodexEdit({afterMarker,...options},{executable:'codex-exact',
  run:async(exe,args,{cwd})=>{
   assert.equal(exe,'codex-exact');
   assert.equal(args[args.indexOf('--model')+1],model);
   assert.equal(args[args.indexOf('--sandbox')+1],'workspace-write');
   assert.ok(args.includes('shell_tool'));assert.ok(!args.some(x=>x.includes('mcp_servers')));
   fs.writeFileSync(path.join(cwd,'probe.txt'),afterMarker+'\n');
   return lines(payload(edit,'EDIT COMPLETE'));
  }});
 assert.equal((await runSynthetic('codex-edit',model,run,root)).result,'passed');
 const reject=options=>runDirectCodexEdit(options,{executable:'codex-exact',run:async()=>lines(payload(edit,'EDIT COMPLETE'))});
 assert.equal((await runSynthetic('codex-edit',model,reject,root)).result,'failed');
});
test('QA uses one zero-argument verified private fixture tool, and does not accept a marker invented in the reply',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-codex-check-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const run=options=>runDirectCodexQa(options,{executable:'codex-exact',
  run:async(_exe,args,{cwd})=>{
   assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
   assert.equal(args[args.indexOf('--model')+1],model);
   assert.ok(args.includes('shell_tool'));assert.ok(args.includes('mcp_servers.mvqa.enabled_tools=["check"]'));
   const config=args.find(x=>x.startsWith('mcp_servers.mvqa.args='));
   const [script,boundCwd,file,fileHash,expectedHash,boundNonce]=JSON.parse(config.split('=').slice(1).join('='));
   assert.match(script,/opencode-v2-qa-tool\.cjs$/);assert.equal(cwd,boundCwd);assert.equal(file,'probe.txt');
   assert.equal(fileHash,crypto.createHash('sha256').update(fs.readFileSync(path.join(cwd,file))).digest('hex'));
   assert.equal(fileHash,expectedHash);assert.ok(!args.at(-1).includes(boundNonce));
   return lines(payload(qa(boundNonce),'QA PASS'));
  }});
 assert.equal((await runSynthetic('codex-test',model,run,root)).result,'passed');
 const reject=options=>runDirectCodexQa(options,{executable:'codex-exact',
  run:async()=>lines(payload(qa(nonce),'QA PASS').filter(e=>e.item?.type!=='mcp_tool_call'))});
 assert.equal((await runSynthetic('codex-test',model,reject,root)).result,'failed');
});

test('Codex 0.180 transport metadata never replaces verified native QA evidence',()=>{
 const base=payload(qa(nonce),'QA PASS');
 const wrapper=(state,id='raw1',tool='exec')=>({type:'item.'+state,item:{id,type:'tool_call',tool}});
 const withWrapper=[...base.slice(0,2),wrapper('started'),...base.slice(2,-2),wrapper('completed'),...base.slice(-2)];
 assert.match(receipt(lines(withWrapper),'test',os.tmpdir(),'QA PASS',nonce),/^[a-f0-9]{64}$/);
 assert.equal(receipt(lines(withWrapper.filter(e=>e.item?.type!=='mcp_tool_call')),'test',os.tmpdir(),'QA PASS',nonce),null);
 assert.equal(receipt(lines(withWrapper.filter(e=>!(e.type==='item.completed'&&e.item?.type==='tool_call'))),'test',os.tmpdir(),'QA PASS',nonce),null);
 assert.equal(receipt(lines(withWrapper.map(e=>e.item?.type==='tool_call'?wrapper(e.type.split('.')[1],e.item.id,'shell'):e)),'test',os.tmpdir(),'QA PASS',nonce),null);
});
test('Codex direct read uses a single fixed fixture tool and excludes the marker from the prompt',async t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-codex-read-check-'));
 t.after(()=>fs.rmdirSync(root)); // runSynthetic cleans its exact owned file and directory
 const {runDirectCodexRead}=require('../src/runtimes/codex-direct-work.cjs');
 const run=options=>runDirectCodexRead(options,{executable:'codex-exact',run:async(exe,args,{cwd})=>{
  assert.equal(exe,'codex-exact');
  assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
  assert.ok(args.includes('mcp_servers.mvread.enabled_tools=["read_fixture"]'));
  assert.ok(args.includes('mcp_servers.mvread.tools.read_fixture.approval_mode="approve"'));
  assert.ok(!args.at(-1).includes(options.marker));
  const native={id:'read-1',type:'mcp_tool_call',status:'completed',server:'mvread',tool:'read_fixture',arguments:{},
   result:{content:[{type:'text',text:fs.readFileSync(path.join(cwd,'probe.txt'),'utf8').trim()}]}};
  return lines(payload(native,options.marker));
 }});
 assert.equal((await runSynthetic('codex-read',model,run,root)).result,'passed');
 const reject=options=>runDirectCodexRead(options,{executable:'codex-exact',run:async()=>lines(payload(qa(nonce),options.marker))});
 assert.equal((await runSynthetic('codex-read',model,reject,root)).result,'failed');
});

test('native direct checks can use a closed input pipe without passing input',async()=>{
 const {runCommand}=require('../src/process-command.cjs');
 const output=await runCommand(process.execPath,['-e','let n=0;process.stdin.on("data",d=>n+=d.length);process.stdin.on("end",()=>console.log(n));'],{stdinClosedPipe:true,timeoutMs:5000});
 assert.equal(output,'0');
});
test('edit and QA failure codes identify only proven native outcomes, never raw details',async t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-codex-failure-'));
 t.after(()=>fs.rmdirSync(root));
 async function evidence(workflow,probe,run){
  let observed;
  const outcome=await runSynthetic(workflow,model,async options=>{
   observed=await probe(options,{executable:'codex-exact',run});
   return observed;
  },root);
  assert.equal(outcome.result,'failed');
  assert.deepEqual(Object.keys(observed).sort(),['failureCode','result']);
  return observed.failureCode;
 }
 const editResponse=(change={})=>lines(payload({...edit,status:'failed',...change},'EDIT COMPLETE'));
 assert.equal(await evidence('codex-edit',runDirectCodexEdit,async()=>editResponse()),'native_patch_failed');
 assert.equal(await evidence('codex-edit',runDirectCodexEdit,async()=>editResponse({error:{code:'sandbox_denied',message:'PRIVATE'}})),'native_sandbox_denied');
 assert.equal(await evidence('codex-edit',runDirectCodexEdit,async()=>editResponse({changes:[{path:'other.txt',kind:'update'}]})),'evidence_unverified');
 assert.equal(await evidence('codex-edit',runDirectCodexEdit,async()=>lines(payload(edit,'EDIT COMPLETE'))),'fixture_mismatch');
 assert.equal(await evidence('codex-edit',runDirectCodexEdit,async()=>{throw Object.assign(new Error('PRIVATE'),{category:'permission denied (elevated server or sandbox access)'});}),'native_permission_denied');
 assert.equal(await evidence('codex-edit',runDirectCodexEdit,async()=>{throw new Error('sandbox denied PRIVATE');}),'invocation_failed');
 assert.equal(await evidence('codex-test',runDirectCodexQa,async(_exe,args)=>{
  const toolArgs=JSON.parse(args.find(v=>v.startsWith('mcp_servers.mvqa.args=')).split('=').slice(1).join('='));
  const item=qa(toolArgs.at(-1));item.result.content[0].text=item.result.content[0].text.replace(/PASS$/,'FAIL');
  return lines(payload(item,'QA PASS'));
 }),'native_qa_failed');
 assert.equal(await evidence('codex-test',runDirectCodexQa,async()=>lines([{type:'turn.failed',error:{message:'PRIVATE'}}])),'native_turn_failed');
 assert.equal(await evidence('codex-test',runDirectCodexQa,async()=>{throw Object.assign(new Error('PRIVATE'),{category:'operation timed out'});}),'invocation_timeout');
});

test('direct read failed native invocation reports a safe reason, never a managed pass',async t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-codex-read-failure-'));
 t.after(()=>fs.rmdirSync(root));
 const {runDirectCodexRead}=require('../src/runtimes/codex-direct-work.cjs');
 const failed=await runSynthetic('codex-read',model,o=>runDirectCodexRead(o,{executable:'codex-exact',run:async()=>{throw Object.assign(new Error('private'),{category:'permission denied (elevated server or sandbox access)'})}}),root);
 assert.equal(failed.result,'failed');assert.match(failed.reason,/permission or Windows sandbox/);
 const rejected=await runSynthetic('codex-read',model,o=>runDirectCodexRead(o,{executable:'codex-exact',run:async()=>lines(payload({id:'read-1',type:'mcp_tool_call',status:'failed',server:'mvread',tool:'read_fixture'},o.marker))}),root);
 assert.equal(rejected.result,'failed');assert.match(rejected.reason,/fixed native file read failed/);
});