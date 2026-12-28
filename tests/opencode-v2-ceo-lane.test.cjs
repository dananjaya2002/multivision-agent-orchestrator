'use strict';

const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os');
const {configured,scoped,brokerProfile,selectApprovalProfile}=require('../src/runtimes/opencode-v2-ceo-lane.cjs');
const {digest}=require('../src/ceo-broker-mcp.cjs');

const ceo={role:'ceo',harness:'opencode',model:'localtrial/qwen',opencodeReviewed:true,appsEnabled:false,ceoBrokerMcp:true};
const reader={role:'notetaker',harness:'codex',permissionProfile:'note-taker'};
const config={agents:[ceo,reader,{role:'engineer',harness:'codex'},{role:'qa',harness:'codex'}]};
const scope={implementation:false,testing:false,required_roles:['notetaker'],qa_test_paths:[]};

test('the explicit CEO lane excludes every other role and disallows edits, testing and a runtime-swapped specialist',()=>{
 assert.equal(configured(ceo),true);
 assert.equal(configured({...ceo,ceoBrokerMcp:false}),false);
 assert.equal(configured({...ceo,ceoBrokerRoutineApprovals:true}),false);
 assert.equal(configured({...ceo,mcpServers:{other:true}}),false);
 assert.equal(configured({...ceo,permissionProfile:'ceo'}),false);
 assert.deepEqual(scoped(config,scope),{...scope,excluded_roles:['engineer','qa']});
 for(const unsafe of [null,{...scope,implementation:true},{...scope,testing:true},{...scope,required_roles:['engineer']},
  {...scope,required_roles:['notetaker','engineer']},{...scope,opencode_read:{role:'notetaker',path:'probe.txt'}}]){
  assert.throws(()=>scoped(config,unsafe),/inspection/);
 }
 assert.throws(()=>scoped({agents:[ceo,{...reader,harness:'opencode'}]},scope),/Codex inspection/);
});

test('Standard OpenCode CEO profile denies everything except explicit approvals for its fixed broker actions',()=>{
 const fixtureRoot=path.join(os.tmpdir(),'mv-ceo-profile-fixture');
 const grant='mvceo_'+'a'.repeat(64),taskId='abcde12345',identity='b'.repeat(64);
 const record={role:'ceo',harness:'opencode',model:ceo.model,cwd:fixtureRoot,allocationTerminalId:'terminal',
  opencodeV2:{ceo:true,taskId},brokerMcp:{taskId,digest:digest(grant),runtime:'opencode-v2'},
  permissionProfileIdentity:identity};
 const task={id:taskId,opencodeCeoModel:ceo.model,harnessPlan:{ceo:'opencode'},permissionProfilePlan:{ceo:identity}};
 const get=(r=record,t=task,g=grant,env={HERDR_SESSION:'isolated-ceo',OPENAI_API_KEY:'not-shared'})=>
  brokerProfile(r,t,g,path.join(fixtureRoot,'organization.json'),fixtureRoot,env);
 const p=get(),server=p.mcp.servers.multivision_ceo;
 assert.deepEqual(p.permissions,[{action:'*',resource:'*',effect:'deny'},
  ...['list_workers','request_worker','delegate_worker','worker_status','read_worker_report']
   .map(name=>({action:'multivision_ceo_'+name,resource:'*',effect:'ask'}))]);
 assert.equal(server.command[0],process.execPath);
 assert.equal(server.codemode,false);
 assert.equal(server.environment.HERDR_SESSION,'isolated-ceo');
 assert.equal(server.environment.HSO_CEO_MCP_OPENCODE_APPROVAL_PROFILE,'standard');
 assert.equal(server.environment.HERDR_PANE_ID,undefined);
 assert.equal(server.environment.OPENAI_API_KEY,undefined);
 const parentCodexHome=path.join(fixtureRoot,'parent-codex-home');
 const separate=path.join(fixtureRoot,'opencode-only-home');
 const pinned=get(record,task,grant,{HERDR_SESSION:'isolated-ceo',CODEX_HOME:parentCodexHome,HOME:separate,USERPROFILE:separate});
 assert.equal(pinned.mcp.servers.multivision_ceo.environment.HSO_CEO_CODEX_REPORT_HOME,parentCodexHome);
 assert.equal(pinned.mcp.servers.multivision_ceo.environment.CODEX_HOME,undefined);
 assert.throws(()=>get(record,task,grant,{HERDR_SESSION:'isolated-ceo',CODEX_HOME:'relative'}),/transcript home must be absolute/);
 assert.throws(()=>get({...record,brokerMcp:{...record.brokerMcp,routineApprovals:true}}),/not authorized/);
 assert.throws(()=>get(record,{...task,opencodeCeoModel:'other/model'}),/not authorized/);
 assert.throws(()=>get(record,task,grant,{}),/pinned Herdr/);
 assert.equal(selectApprovalProfile(),'standard');
 assert.equal(selectApprovalProfile('routine'),'routine');
 for(const invalid of ['always','Routine',true,null])assert.throws(()=>selectApprovalProfile(invalid),/Unknown/);
 const routine={...task,opencodeCeoApprovalProfile:'routine'};
 const boundRoutine={...record,brokerMcp:{...record.brokerMcp,approvalProfile:'routine'}};
 const isolated=get(boundRoutine,routine);
 assert.deepEqual(isolated.permissions,[{action:'*',resource:'*',effect:'deny'},
  ...['list_workers','request_worker','delegate_worker','worker_status','read_worker_report']
   .map(name=>({action:'multivision_ceo_'+name,resource:'*',effect:'allow'}))]);
 assert.equal(isolated.mcp.servers.multivision_ceo.environment.HSO_CEO_MCP_OPENCODE_APPROVAL_PROFILE,'routine');
 assert.throws(()=>get(record,routine),/not authorized/);
 assert.throws(()=>get(boundRoutine,task),/not authorized/);
 assert.throws(()=>get(boundRoutine,routine,'mvceo_'+'9'.repeat(64)),/not authorized/);
 assert.throws(()=>get(boundRoutine,{...routine,opencodeCeoApprovalProfile:'always'}),/not authorized/);
});
