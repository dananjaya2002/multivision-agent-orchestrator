'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const legacy=require('../src/config/organization-config.cjs');
const ceo={role:'ceo',model:'choose-with-codex',effort:'low',instructions:'ceo.md'};
const reader={role:'reader',harness:'opencode',model:'localtrial/qwen',effort:'medium',capability:'read',opencodeReviewed:true,appsEnabled:false,mcpServers:{}};
function fixture(t){
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-org-reader-'))),file=path.join(root,'organization.json');
 t.after(()=>{if(path.dirname(root)===fs.realpathSync.native(os.tmpdir())&&/^mv-org-reader-[a-zA-Z0-9]{6}$/.test(path.basename(root))&&fs.realpathSync.native(root)===root)fs.rmSync(root,{recursive:true,force:true});});
 const write=(agents=[ceo,reader],extra={})=>fs.writeFileSync(file,JSON.stringify({projects:[{key:'demo',path:root}],agents,...extra}));
 write();return {root,file,write};
}
test('organization validation preserves defaults, fresh reads and project/role lookup',t=>{
 const {root,file,write}=fixture(t),r=legacy.createOrganizationConfig(file);
 const original=r.config();
 assert.equal(original.maxActiveSpecialists,2);assert.equal(original.idleWorkerMinutes,30);
 assert.deepEqual(original.agents,[ceo,reader]);assert.equal(r.projectForKey('demo').path,root);
 assert.deepEqual(r.roleForName('reader'),reader);
 assert.throws(()=>r.projectForKey('missing'),/not allowlisted/);
 assert.throws(()=>r.roleForName('missing'),/Missing role config/);
 write([ceo,{...reader,model:'localtrial/other'}]);assert.equal(r.roleForName('reader').model,'localtrial/other');
});
test('organization validation keeps the native and general error ordering and rejects unbound OpenCode QA',t=>{
 const {file,write}=fixture(t),r=legacy.createOrganizationConfig(file);
 for(const [agent,error] of [
  [{...reader,role:'bad role',harness:'unknown'},/Invalid role ID/],
  [{...reader,capability:'unknown',harness:'bad'},/Unknown agent capability/],
  [{...reader,harness:null,ceoBrokerMcp:true},/Unsupported agent harness/],
  [{...reader,ceoBrokerMcp:true,opencodeReviewed:false},/ceoBrokerMcp requires/],
  [{...reader,mcpServers:{multivision_ceo:true},opencodeReviewed:false},/reserved for the task-scoped CEO broker/],
  [{...reader,opencodeReviewed:false,instructions:'../unsafe.md'},/OpenCode requires explicit owner-reviewed permissions/],
  [{...reader,role:'qa',capability:'test'},/OpenCode QA is unsupported/],
  [{...reader,instructions:'../unsafe.md'},/Instructions must stay/],
  [{...reader,model:'unqualified-model'},/explicit provider\/model catalog ID/],
  [{...reader,effort:'unsafe'},/Invalid reasoning effort/]
 ]){write([ceo,agent]);assert.throws(()=>r.config(),error);}
 write([ceo,{...ceo}]);assert.throws(()=>r.config(),/Duplicate role ID/);
});
test('organization reader requires a trusted adapter resolver and rejects invalid returned contracts',t=>{
 const {file,write}=fixture(t),{createOrganizationReader}=require('../src/config/organization-reader.cjs');
 const adapters=require('../src/runtimes/agent-adapters.cjs');
 assert.throws(()=>createOrganizationReader(file),/trusted runtime resolver/i);
 assert.throws(()=>createOrganizationReader(file,()=>null).config(),/Invalid built-in harness adapter contract/);
 assert.throws(()=>createOrganizationReader(file,()=>({id:'codex'})).config(),/Invalid built-in harness adapter contract/);
 assert.throws(()=>createOrganizationReader(file,()=>adapters.resolve('opencode')).config(),/Invalid built-in harness adapter contract/);
 assert.throws(()=>createOrganizationReader(file,id=>{
  const a=adapters.resolve(id);return id==='opencode'?{...a,validateRole:undefined}:a;
 }).config(),/Invalid built-in harness adapter contract/);
 const calls=[],r=createOrganizationReader(file,id=>{calls.push(id);return adapters.resolve(id);});
 assert.deepEqual(r.config(),legacy.createOrganizationConfig(file).config());assert.deepEqual(calls,[undefined,'opencode']);
 write([{...ceo,harness:null}]);calls.length=0;assert.throws(()=>r.config(),/Unsupported agent harness/);assert.deepEqual(calls,[]);
});
test('configuration reader module loads independently of runtime adapters and the orchestration engine',()=>{
 const {spawnSync}=require('node:child_process');
 const script="const assert=require('node:assert/strict');const {createOrganizationReader}=require('./src/config/organization-reader.cjs');assert.throws(()=>createOrganizationReader('unused'),/trusted runtime resolver/i);for(const name of ['./src/common.cjs','./src/config/organization-config.cjs','./src/agent-adapters.cjs','./src/runtimes/agent-adapters.cjs','./src/runtimes/codex.cjs','./src/runtimes/opencode.cjs','./src/tasks/capability-qa-grant.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Reader loaded '+name);";
 const result=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true,timeout:10000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
});
test('configuration rejects every protected enabled MCP and preserves exact false keys in legacy selected mode',t=>{
 const {file,write}=fixture(t),r=legacy.createOrganizationConfig(file),reserved=require('../src/config/owner-mcp.cjs').PROTECTED_MCP_NAMES;
 const engineer={role:'engineer',harness:'codex',model:'fixture',effort:'low',mcpSelectionOnly:true};
 for(const name of reserved){
  write([ceo,{...engineer,mcpServers:{[name]:true}}]);assert.throws(()=>r.config(),/reserved/);
 }
 const mcpServers={...Object.fromEntries(reserved.map(name=>[name,false])),playwright:true};
 write([ceo,{...engineer,mcpServers}]);assert.deepEqual(r.roleForName('engineer').mcpServers,mcpServers);
 const capabilities=require('../src/config/capability-policy.cjs');
 assert.deepEqual(capabilities.capabilitiesFor(r.roleForName('engineer')),['edit']);
 assert.equal(capabilities.brokerDecision(r.roleForName('engineer'),'delegate'),'block');
 assert.equal(capabilities.identity(r.roleForName('engineer')),capabilities.identity({...engineer,mcpServers}));
});
