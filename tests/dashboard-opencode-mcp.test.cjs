'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {listOpenCodeMcpServers}=require('../dashboard/connections/connection-models.cjs');
test('OpenCode inventory reports only safe server names and profile flags',async()=>{
 const cfg={mcp:{servers:{
  'fixture-local':{type:'local',disabled:true,command:['do-not-run'],environment:{KEY:'fixture-secret'}},
  'fixture-remote':{type:'remote',url:'https://example.invalid',headers:{key:'fixture-secret'}},
  'legacy':{type:'local',enabled:false},'unsafe name':{type:'local'},timeout:200}},
  providers:{private:{options:{apiKey:'fixture-secret'}}}};
 const result=await listOpenCodeMcpServers({files:['fixture-path'],readConfig:async()=>cfg});
 assert.deepEqual(result,[{name:'fixture-local',enabled:false},{name:'fixture-remote',enabled:true},{name:'legacy',enabled:false}]);
 const old=await listOpenCodeMcpServers({files:['old-path'],readConfig:async()=>({mcp:{legacy:{type:'remote',enabled:false}}})});
 assert.deepEqual(old,[{name:'legacy',enabled:false}]);
 const fallback=await listOpenCodeMcpServers({files:['missing','user','not-read'],readConfig:async file=>{
  if(file==='missing')throw Object.assign(new Error('missing'),{code:'ENOENT'});
  assert.equal(file,'user');return {};
 }});
 assert.deepEqual(fallback,[]);
});
