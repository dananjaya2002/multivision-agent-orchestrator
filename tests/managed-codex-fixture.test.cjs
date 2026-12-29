'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {FILE,TOOL,bind}=require('../src/setup/managed-codex-fixture.cjs');
function fixture(t){
 const parent=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-test-codex-'));
 const directory=path.join(parent,'mv-managed-codex-'+crypto.randomBytes(12).toString('hex'));
 fs.mkdirSync(directory);
 // Cleanup removes only the unique parent created above, independent of caller input.
 t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
 const file=path.join(directory,FILE),marker='MV-0123456789ABCDEF01234567';
 fs.writeFileSync(file,marker+'\n',{flag:'wx'});
 const hash=crypto.createHash('sha256').update(marker+'\n').digest('hex');
 return {directory,file,marker,hash};
}
test('receipt requires one exact zero-argument read and returns nothing before it',t=>{
 const {directory,marker,hash}=fixture(t),fixed=bind(directory,hash);
 assert.equal(fixed.receipt(),null);
 for(const request of [ {name:'health',args:{}}, {name:TOOL,args:{path:'outside'}},
   {name:TOOL,args:[]}, {name:TOOL} ])assert.throws(()=>fixed.call(request),/zero-argument/);
 assert.equal(fixed.call({name:TOOL,args:{}}),marker);
 assert.deepEqual(fixed.receipt(),{marker,hash});
 assert.throws(()=>fixed.call({name:TOOL,args:{}}),/already read/);
});
test('mutation, extra file, hardlink, wrong hash and non-owned directory do not verify',t=>{
 const {directory,file,hash}=fixture(t),fixed=bind(directory,hash);
 assert.throws(()=>bind(directory,'0'.repeat(64)),/invalid/);
 assert.throws(()=>bind(path.dirname(directory),hash),/invalid/);
 const alias=path.join(path.dirname(directory),'hardlink');
 fs.linkSync(file,alias);
 assert.throws(()=>fixed.call({name:TOOL,args:{}}),/changed/);
 fs.unlinkSync(alias);
 fixed.call({name:TOOL,args:{}});
 fs.writeFileSync(path.join(directory,'unexpected'),'',{flag:'wx'});
 assert.equal(fixed.receipt(),null);
 fs.unlinkSync(path.join(directory,'unexpected'));
 fs.writeFileSync(file,'MV-ZZZZZZZZZZZZZZZZZZZZZZZZ\n');
 assert.equal(fixed.receipt(),null);
});

test('MCP exposes only the fixed read, rejects arguments, and returns one verified marker',t=>{
 const {directory,marker,hash}=fixture(t);
 const {createReadTool}=require('../src/setup/managed-codex-fixture.cjs');
 const request=createReadTool(directory,hash);
 const call=(method,params)=>request({jsonrpc:'2.0',id:1,method,params});
 const list=call('tools/list').result.tools;
 assert.deepEqual(list.map(tool=>tool.name),[TOOL]);
 assert.equal(list[0].inputSchema.additionalProperties,false);
 assert.ok(call('tools/call',{name:TOOL,arguments:{path:'other'}}).error);
 assert.ok(call('tools/call',{name:'shell',arguments:{}}).error);
 assert.deepEqual(call('tools/call',{name:TOOL,arguments:{}}).result.content,[{type:'text',text:marker}]);
 assert.ok(call('tools/call',{name:TOOL,arguments:{}}).error);
});
test('MCP fails closed if the bound fixture changes before a call',t=>{
 const {directory,file,hash}=fixture(t);
 const request=require('../src/setup/managed-codex-fixture.cjs').createReadTool(directory,hash);
 fs.appendFileSync(file,'changed');
 assert.ok(request({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:TOOL,arguments:{}}}).error);
});

function managedFixture(t){
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-gate-'));
 const parent=path.join(root,'mv-managed-ceo-'+crypto.randomBytes(12).toString('hex'));
 const directory=path.join(parent,'mv-managed-codex-'+crypto.randomBytes(12).toString('hex'));
 const stateDir=path.join(parent,'state'),statePath=path.join(stateDir,'state.json'),receiptFile=path.join(stateDir,'managed-codex-read-receipt.json');
 fs.mkdirSync(directory,{recursive:true});fs.mkdirSync(stateDir);
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const fixtureFile=path.join(directory,FILE),marker='MV-0123456789ABCDEF01234567',sha=value=>crypto.createHash('sha256').update(value).digest('hex');
 const hash=sha(marker+'\n'),nonce=crypto.randomBytes(16).toString('hex'),session={id:'synthetic',tasks:[],workers:{}};
 fs.writeFileSync(fixtureFile,marker+'\n',{flag:'wx'});
 const save=()=>fs.writeFileSync(statePath,JSON.stringify({sessions:{[session.id]:session}}));
 const arm=()=>{
  const id='a'.repeat(24),worker={phase:'ready',harness:'codex',sandboxMode:'read-only',name:'fixture',paneId:'pane',workspaceId:'workspace',initializationToken:'test-only'};
  session.workers.notetaker=worker;
  const task={id:'1234567890',projectKey:'codex-probe',mode:'read_only',allowFileEdits:false,state:'running',checkoutIdentity:{path:directory},
   assignmentIds:{notetaker:id},assignmentWorkers:{notetaker:{...worker,assignmentId:id}},delegations:{notetaker:'running'}};
  session.tasks.push(task);save();
  return {task,worker,id};
 };
 save();
 const lib=require('../src/setup/managed-codex-fixture.cjs');
 const makeTool=()=>lib.createReadTool(directory,hash,lib.managedOptions(directory,hash,statePath,nonce));
 const call=(tool,params={name:TOOL,arguments:{}})=>tool({jsonrpc:'2.0',id:1,method:'tools/call',params});
 return {directory,statePath,receiptFile,fixtureFile,marker,hash,nonce,session,save,arm,lib,makeTool,call,sha};
}
test('managed fixed read writes no startup receipt and binds one exact active assignment',t=>{
 const x=managedFixture(t),request=x.makeTool();
 assert.equal(fs.existsSync(x.receiptFile),false);
 assert.match(x.call(request).error.message,/not armed/);
 const {task,worker,id}=x.arm();
 const binding=x.lib.assignmentBinding(x.session.id,task,worker,x.directory,x.hash);
 assert.equal(binding.taskId,task.id);assert.equal(binding.sessionId,x.session.id);assert.equal(binding.role,'notetaker');
 assert.equal(binding.assignmentId,id);assert.equal(binding.paneId,worker.paneId);assert.equal(binding.workspaceId,worker.workspaceId);
 assert.equal(binding.initializationSha256,x.sha(worker.initializationToken));assert.ok(Object.isFrozen(binding));
 assert.equal(binding.fixturePath,x.fixtureFile);assert.equal(binding.fixtureSha256,x.hash);
 assert.ok(x.call(request,{name:TOOL,arguments:{path:'other.txt'}}).error);
 assert.equal(fs.existsSync(x.receiptFile),false);
 const response=x.call(request);
 assert.deepEqual(response.result.content,[{type:'text',text:x.marker}]);
 assert.ok(x.call(request).error);
 assert.ok(x.call(x.makeTool()).error);
 const verify={directory:x.directory,statePath:x.statePath,nonce:x.nonce,binding,marker:x.marker};
 const expected={schema:1,nonce:x.nonce,binding,markerSha256:x.sha(x.marker),resultSha256:x.sha(JSON.stringify(response.result))};
 assert.deepEqual(x.lib.verifyManagedReadReceipt(verify),expected);
 task.state='reported';worker.phase='exited';x.save();
 assert.deepEqual(x.lib.assignmentBinding(x.session.id,task,worker,x.directory,x.hash),binding);
 assert.deepEqual(x.lib.verifyManagedReadReceipt(verify),expected);
 for(const changes of [{nonce:'0'.repeat(32)},{statePath:x.statePath+'.wrong'},{marker:'different'},
  {binding:{...binding,paneId:'foreign'}},{binding:{...binding,assignmentId:'b'.repeat(24)}},
  {binding:{...binding,fixturePath:'elsewhere'}},{binding:{...binding,unexpected:true}}])
  assert.equal(x.lib.verifyManagedReadReceipt({...verify,...changes}),null);
 fs.writeFileSync(x.receiptFile,JSON.stringify({...expected,extra:true}));
 assert.equal(x.lib.verifyManagedReadReceipt(verify),null);
 fs.writeFileSync(x.receiptFile,JSON.stringify({...expected,resultSha256:'0'.repeat(64)}));
 assert.equal(x.lib.verifyManagedReadReceipt(verify),null);
 fs.writeFileSync(x.receiptFile,JSON.stringify(expected));
 fs.appendFileSync(x.fixtureFile,'mutated');
 assert.equal(x.lib.verifyManagedReadReceipt(verify),null);
});
test('managed fixed read refuses changed assignment state and invalid startup location or nonce',t=>{
 const x=managedFixture(t),{task,worker,id}=x.arm(),request=x.makeTool();
 assert.throws(()=>x.lib.managedOptions(x.directory,x.hash,x.statePath+'.wrong',x.nonce),/state path/);
 assert.throws(()=>x.lib.managedOptions(x.directory,x.hash,x.statePath,'short'),/nonce/);
 task.assignmentWorkers.notetaker.assignmentId='b'.repeat(24);x.save();
 assert.match(x.call(request).error.message,/not armed/);
 task.assignmentWorkers.notetaker.assignmentId=id;worker.sandboxMode='workspace-write';x.save();
 assert.match(x.call(request).error.message,/not armed/);
 worker.sandboxMode='read-only';task.cancelRequestedAt='cancelled';x.save();
 assert.match(x.call(request).error.message,/not armed/);
 delete task.cancelRequestedAt;x.save();
 fs.appendFileSync(x.fixtureFile,'mutated');
 assert.ok(x.call(request).error);
 assert.equal(fs.existsSync(x.receiptFile),false);
});

test('only the exact pending one-use synthetic assignment is armed after a transport ambiguity',t=>{
 const x=managedFixture(t),{task,worker,id}=x.arm(),tool=x.makeTool();
 task.delegations.notetaker='dispatch_uncertain';x.save();
 assert.match(x.call(tool).error.message,/not armed/);
 task.assignmentWorkers.notetaker.promptHash='a'.repeat(64);task.assignmentWorkers.notetaker.dispatchedNotBefore=Date.now();
 for(const state of ['queued','done','reported','completed']){
  task.state=state;x.save();assert.match(x.call(tool).error.message,/not armed/);
 }
 task.state='running';task.cancelRequestedAt='cancelled';x.save();assert.match(x.call(tool).error.message,/not armed/);
 delete task.cancelRequestedAt;task.assignmentWorkers.notetaker.assignmentId='b'.repeat(24);x.save();assert.match(x.call(tool).error.message,/not armed/);
 task.assignmentWorkers.notetaker.assignmentId=id;worker.exitRequestedAt='retiring';x.save();assert.match(x.call(tool).error.message,/not armed/);
 delete worker.exitRequestedAt;x.save();assert.deepEqual(x.call(tool).result.content,[{type:'text',text:x.marker}]);assert.ok(x.call(tool).error);
});
