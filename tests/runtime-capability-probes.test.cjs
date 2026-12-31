'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{spawnSync}=require('node:child_process');
// This subprocess only selects diagnostic metadata on a simulated OS. No
// native probe runner is invoked, no model is discovered or contacted.
const fixture=String.raw`
const crypto=require('node:crypto'),platform=process.argv[1];
Object.defineProperty(process,'platform',{value:platform});
const c=require('./dashboard/connections/capability-compatibility.cjs');
const models={codex:['choose-with-codex','gpt-selected-codex','bad model','constructor'],opencode:['localtrial/qwen3-instruct-4b','localtrial/other','invalid','constructor/x'],copilot:['copilot-model'],unknown:['sample'],constructor:['sample']};
const matrix=[];
for(const [runtime,ids] of Object.entries(models)){
 for(const model of ids)for(const capability of ['read','edit','test','delegate','invalid'])for(const executionPath of ['direct','managed-worker','managed-coordinator','invalid']){
  const result=c.targetCapability({runtime,model,capability,executionPath,runtimeFingerprint:'d'.repeat(64)});if(result){const {run,...metadata}=result;matrix.push([runtime,model,capability,executionPath,typeof run,metadata]);}else matrix.push([runtime,model,capability,executionPath,null]);
 }
 for(const managedCodexProfileReady of [false,true])for(const allow of [false,true]){
  const entries=ids.map(id=>({id,name:id})),provider={id:runtime,models:entries,pilotModels:entries,directModels:entries,codexAccount:'connected',managedCodexProfileReady,capabilityBindings:Object.fromEntries(ids.map(id=>[id,'d'.repeat(64)]))};
  matrix.push([runtime,managedCodexProfileReady,allow,c.describeCapabilityCompatibility(provider,allow)]);
 }
}
console.log(JSON.stringify({platform,records:matrix.length,sha256:crypto.createHash('sha256').update(JSON.stringify(matrix)).digest('hex')}));
`;
test('reviewed diagnostic matrix preserves exact existing profile/version/fixture/availability metadata across Windows and Linux policy',()=>{
 const digests={win32:'096c1c97606c3d8474c8975daa4aef003261166e64080f6157a6b1041e896ea2',linux:'281df23f7819f2b066b31c3d90e097ef19b92c9aa06e8e141100b13705c7f39d'};
 for(const [platform,sha256] of Object.entries(digests)){
  const r=spawnSync(process.execPath,['-e',fixture,platform],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),{platform,records:240,sha256});
 }
});
test('only explicit built-in reviewed probe lanes resolve and use their native selection methods',()=>{
 const r=require('../src/setup/capability-probe-registry.cjs');
 const spec={runtime:'codex',model:'gpt-selected-codex',capability:'read',executionPath:'direct'};
 assert.equal(r.select(spec).run,require('../src/runtimes/codex-direct-work.cjs').runDirectCodexRead);
 const open=r.select({...spec,runtime:'opencode',model:'localtrial/qwen3-instruct-4b'});
 assert.equal(open.run,require('../src/runtimes/opencode-v2-managed.cjs').runDirectReadProbe);
 for(const runtime of [undefined,'copilot','unknown','constructor','__proto__','../codex',null,{},['codex']])assert.equal(r.select({...spec,runtime}),null);
 for(const changed of [{capability:'invalid'},{executionPath:'managed-coordinator'},{executionPath:'unknown'},{model:'bad model'},{capability:'delegate'}])assert.equal(r.select({...spec,...changed}),null);
 assert.deepEqual(r.pathsFor('invalid'),[]);
 assert.equal(r.select({...spec,capability:'test',executionPath:'managed-worker'}),null);
 assert.equal(r.unavailableReason({...spec,runtime:'copilot',executionPath:'managed-worker'}),null);
});
