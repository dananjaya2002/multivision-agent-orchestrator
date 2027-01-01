'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mv-scope-launch-'));
after(()=>{if(path.dirname(dir)===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('mv-scope-launch-'))fs.rmSync(dir,{recursive:true,force:true});});
process.env.HSO_CONFIG=path.join(dir,'organization.json');
process.env.HSO_DATA_DIR=path.join(dir,'data');
const c=require('../src/common.cjs'),codex=require('../src/runtimes/codex.cjs');
const scopePolicy=require('../src/runtimes/codex-mcp-scope.cjs');
const profiles=require('../src/config/capability-policy.cjs');
const directories=require('../src/project-directory.cjs');
const proxy=require('../src/runtimes/mcp-tool-proxy.cjs');
const marker=path.join(dir,'fixture.cjs');
fs.writeFileSync(marker,'// inert synthetic fixture, never started by these tests\n');
const transport=proxy.reviewTransport({command:fs.realpathSync.native(process.execPath),args:[fs.realpathSync.native(marker)],cwd:fs.realpathSync.native(dir)});
const checkout=directories.directory(dir);
const selected={name:'lookup',descriptorFingerprint:'a'.repeat(64)};
const ceo={role:'ceo',harness:'codex',model:'fixture',effort:'low'};
const roleFor=tools=>({role:'engineer',harness:'codex',model:'fixture',effort:'low',appsEnabled:false,mcpSelectionOnly:true,
 mcpServers:tools.length?{fixture:true}:{},
 mcpToolSelection:{schema:1,server:'fixture',checkout,profile:{schema:1,transport,catalogFingerprint:'b'.repeat(64),tools}}});
const taskFor=role=>{const identity=profiles.identity(role);return {id:'0123456789',directoryWork:true,approvedAt:'2027-01-01T00:00:00.000Z',checkoutIdentity:checkout,
 directoryAgentPlan:{engineer:{profileIdentity:identity}},permissionProfilePlan:{engineer:identity}};};
const configFor=role=>fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({projects:[{key:'test',path:dir}],maxActiveSpecialists:2,idleWorkerMinutes:30,agents:[ceo,role]}));
const recFor=scope=>({role:'engineer',name:'fixture-engineer',paneId:'fixture-pane',workspaceId:'fixture-workspace',cwd:dir,sandboxMode:'workspace-write',checkoutIdentity:checkout,reportTool:true,mcpScopeBinding:scope.binding});
const metadata=(scope,overrides={})=>({name:scope.alias,enabled:true,disabled_reason:null,transport:{type:'stdio',command:process.execPath,
 args:[path.resolve(__dirname,'../src/runtimes/mcp-tool-proxy.cjs'),JSON.stringify(scope.selection.profile)],cwd:checkout.path,env:null,env_vars:[]},
 enabled_tools:scope.selection.profile.tools.map(t=>t.name),disabled_tools:null,startup_timeout_sec:null,tool_timeout_sec:null,...overrides});
function mockInventory(scope,{collision=false,broaden=false}={}){
 return async(_cwd,{launchFlags})=>{
  const enabled=name=>launchFlags.includes('mcp_servers.'+name+'.enabled=true');
  return [{name:'fixture',enabled:!launchFlags.includes('mcp_servers.fixture.enabled=false')},
   {name:'unreviewed',enabled:!launchFlags.includes('mcp_servers.unreviewed.enabled=false')},
   ...(collision?[{name:scope.alias.toUpperCase(),enabled:false}]:scope.alias&&enabled(scope.alias)?[{name:scope.alias,enabled:true}]:[]),
   ...(enabled('multivision_report')?[{name:'multivision_report',enabled:true}]:[]),
   ...(broaden&&enabled('multivision_report')?[{name:'extra',enabled:true}]:[])];
 };
}
test('selection is bound to exact approved directory task and cannot adopt or resume previous scope',()=>{
 const role=roleFor([selected]),task=taskFor(role),scope=scopePolicy.scopeForTask(role,task,dir),record=recFor(scope);
 assert.match(scope.alias,/^mvscope_[a-f0-9]{16}$/);
 assert.doesNotThrow(()=>scopePolicy.assertRecord(record,scope));
 assert.throws(()=>scopePolicy.scopeForTask(role,undefined,dir),/exact non-delegating/);
 assert.throws(()=>scopePolicy.scopeForTask(role,{...task,workflow:{}},dir),/exact non-delegating/);
 assert.throws(()=>scopePolicy.scopeForTask(role,{...task,checkoutIdentity:{...checkout,inode:'0'}},dir),/approved task or checkout/);
 assert.throws(()=>scopePolicy.scopeForTask(role,{...task,permissionProfilePlan:{engineer:'changed'}},dir),/approved task or checkout/);
 assert.throws(()=>scopePolicy.assertRecord({...record,mcpScopeBinding:undefined},scope),/retire/);
 assert.throws(()=>scopePolicy.assertRecord({...record,resumeSessionId:'old'},scope),/retire/);
 assert.throws(()=>scopePolicy.assertRecord(record,null),/retire/);
 assert.throws(()=>scopePolicy.assertRecord(record,scopePolicy.scopeForTask(role,{...task,id:'different'},dir)),/retire/);
});
test('Codex launch disables original and other servers; injects only scoped alias and reporting tool, native sandbox unchanged',async()=>{
 const role=roleFor([selected]),task=taskFor(role),scope=scopePolicy.scopeForTask(role,task,dir),record=recFor(scope);
 configFor(role);
 const calls=[],original=c.herdr;c.herdr=async args=>{calls.push(args);return {result:{}};};
 const opts={task,inventory:mockInventory(scope),registrationOptions:{registeredTransport:async()=>transport},
  proxyVerificationOptions:{executable:'fixture',run:async(_exe,args)=>{assert.equal(args.at(-2),scope.alias);return JSON.stringify(metadata(scope));}}};
 try{
  await codex.start(record,30000,opts);
  assert.equal(calls.length,1);
  const args=calls[0],base='mcp_servers.'+scope.alias+'.';
  for(const flag of ['mcp_servers.fixture.enabled=false','mcp_servers.unreviewed.enabled=false',base+'enabled=true',base+'required=true',base+'enabled_tools=["lookup"]','mcp_servers.multivision_report.enabled_tools=["record_result"]','--sandbox','workspace-write'])assert.ok(args.includes(flag),flag);
  assert.ok(!args.some(a=>a.startsWith(base+'tools.')));
  assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox'));
  await assert.rejects(codex.start(record,30000,{...opts,registrationOptions:{registeredTransport:async()=>({...transport,cwd:dir+'x'})}}),/configuration changed/);
  await assert.rejects(codex.start(record,30000,{...opts,inventory:mockInventory(scope,{collision:true})}),/collision/);
  await assert.rejects(codex.start(record,30000,{...opts,inventory:mockInventory(scope,{broaden:true})}),/exact scoped internal MCP inventory|reviewed MCP selection/);
  await assert.rejects(codex.start(record,30000,{...opts,proxyVerificationOptions:{executable:'fixture',run:async()=>JSON.stringify(metadata(scope,{enabled_tools:['lookup','unselected']}))}}),/differs/);
  await assert.rejects(codex.start({...record,mcpScopeBinding:null},30000,opts),/retire/);
  assert.equal(calls.length,1);
 }finally{c.herdr=original;}
});
test('zero reviewed tools disables original and does not create or verify a proxy alias',async()=>{
 const role=roleFor([]),task=taskFor(role),scope=scopePolicy.scopeForTask(role,task,dir);
 assert.equal(scope.alias,null);
 configFor(role);const calls=[],original=c.herdr;c.herdr=async args=>{calls.push(args);return {result:{}};};
 try{
  await codex.start(recFor(scope),30000,{task,inventory:mockInventory(scope),registrationOptions:{registeredTransport:async()=>transport},
   proxyVerificationOptions:{run:async()=>{throw Error('must not verify an absent alias');}}});
  assert.equal(calls.length,1);
  assert.ok(calls[0].includes('mcp_servers.fixture.enabled=false'));
  assert.ok(!calls[0].some(a=>a.startsWith('mcp_servers.mvscope_')));
 }finally{c.herdr=original;}
});
