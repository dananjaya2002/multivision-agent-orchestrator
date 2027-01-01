'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const policy=require('../src/config/mcp-tool-policy.cjs'),profiles=require('../src/config/capability-policy.cjs');
const registration=require('../src/runtimes/codex-mcp-registration.cjs');
const checkout={schema:1,path:path.resolve('synthetic-checkout'),device:'8',inode:'13'},transport={schema:1,command:process.execPath,commandSha256:'a'.repeat(64),args:[path.resolve('fixture.cjs')],cwd:checkout.path,scriptSha256:'b'.repeat(64)};
const selection={schema:1,server:'fixture',checkout,profile:{schema:1,transport,catalogFingerprint:'c'.repeat(64),tools:[{name:'lookup',descriptorFingerprint:'d'.repeat(64)}]}};
const base={role:'maker',capability:'edit',harness:'codex',appsEnabled:false,mcpSelectionOnly:true,mcpServers:{fixture:true,multivision:false}};
test('reviewed selection is opt-in and changes only the new identity; zero scope stays explicit',()=>{
 assert.equal(policy.validateSelection(base),null);
 const reviewed={...base,mcpToolSelection:selection};
 assert.deepEqual(policy.validateSelection(reviewed),selection);
 assert.notEqual(profiles.identity(reviewed),profiles.identity(base));
 const zero={...reviewed,mcpServers:{multivision:false},mcpToolSelection:{...selection,profile:{...selection.profile,tools:[]}}};
 assert.equal(policy.validateSelection(zero).profile.tools.length,0);
 assert.notEqual(profiles.identity(zero),profiles.identity({...base,mcpServers:zero.mcpServers}));
 for(const change of [{role:'ceo'},{capability:'delegate'},{appsEnabled:true},{harness:'opencode'},{mcpSelectionOnly:false},
  {mcpServers:{fixture:true,other:true}},{mcpServers:{}},{mcpToolSelection:{...selection,server:'MVScope_0123456789abcdef'}},
  {mcpToolSelection:{...selection,checkout:{...checkout,inode:'0'}}},{mcpToolSelection:{...selection,checkout:{...checkout,device:8}}},
  {mcpToolSelection:{...selection,profile:{...selection.profile,tools:[{name:'lookup',descriptorFingerprint:'bad'}]}}}])
  assert.throws(()=>policy.validateSelection({...reviewed,...change}));
});
test('registered metadata accepts only exact credential-free local stdio with no inherited broadening',()=>{
 const raw={name:'fixture',enabled:true,disabled_reason:null,transport:{type:'stdio',command:process.execPath,args:[path.resolve('fixture.cjs')],cwd:checkout.path,env:null,env_vars:[]},enabled_tools:null,disabled_tools:null,startup_timeout_sec:null,tool_timeout_sec:null};
 const actual=registration.parseRegisteredTransport(JSON.stringify(raw),'fixture',checkout.path);
 assert.deepEqual(actual,{command:raw.transport.command,args:raw.transport.args,cwd:checkout.path});
 for(const invalid of [{...raw,unknown:true},{...raw,name:'other'},{...raw,enabled:false},{...raw,enabled_tools:['lookup']},
  {...raw,disabled_tools:['other']},{...raw,transport:{...raw.transport,env:{token:'secret'}}},
  {...raw,transport:{...raw.transport,env_vars:['TOKEN']}},{...raw,transport:{...raw.transport,type:'http'}}])
  assert.throws(()=>registration.parseRegisteredTransport(JSON.stringify(invalid),'fixture',checkout.path));
});
