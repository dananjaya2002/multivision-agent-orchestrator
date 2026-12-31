'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const path=require('node:path'),{spawnSync}=require('node:child_process');

test('managed Edit planning does not load the runtime or dashboard execution layer',()=>{
 const script="const assert=require('node:assert/strict');const p=require('./src/tasks/managed-edit-plan.cjs');for(const name of ['./src/common.cjs','./src/manager.cjs','./src/runner.cjs','./src/runtimes/opencode-v2-managed.cjs','./src/lifecycle/resource-lifecycle.cjs','./dashboard/connections/test-workspace-managed-edit.cjs'])assert.equal(!!require.cache[require.resolve(name)],false,name);const facade=require('./dashboard/connections/test-workspace-managed-edit.cjs');for(const name of Object.keys(p))assert.equal(facade[name],p[name]);const policy=require('./src/runtimes/opencode-v2-eligibility.cjs'),runtime=require('./src/runtimes/opencode-v2-managed.cjs');for(const name of Object.keys(policy))assert.equal(runtime[name],policy[name]);";
 const result=spawnSync(process.execPath,['-e',script],{encoding:'utf8',cwd:path.resolve(__dirname,'..')});assert.equal(result.status,0,result.stderr);
});
test('managed Edit receipt retains the exact one-file goal, deadline, identity and hashes',()=>{
 const {target,prepare,prompt,matchesTarget}=require('../src/tasks/managed-edit-plan.cjs');
 const model='localtrial/qwen3-instruct-4b',ceo={role:'ceo',harness:'codex',model:'gpt-6-luna',ceoBrokerMcp:true,appsEnabled:false,mcpSelectionOnly:true,mcpServers:{}};
 const engineer={role:'engineer',harness:'opencode',model,opencodeReviewed:true,appsEnabled:false,mcpServers:{}};
 const cfg={useModelOverrides:true,agents:[ceo,engineer]},input={cfg,runtime:'opencode',model,fingerprint:'a'.repeat(64)};
 const selected=target(input);assert.ok(selected);
 assert.equal(matchesTarget(selected,{...selected,fingerprint:'b'.repeat(64)}),false);
 for(const change of [{opencodeReviewed:false},{appsEnabled:true},{mcpServers:{foreign:true}},{permissionProfile:'engineer'},{model:'wrong'}]){
  assert.equal(target({...input,cfg:{...cfg,agents:[ceo,{...engineer,...change}]}}),null);
 }
 const identity={schema:1,path:'fixture',device:'1',inode:'2'},ws={approved:true,state:'ready',mode:'fixture',workspacePath:'fixture',fixtureFile:'probe.txt',baseline:'before',expectedEdit:'after'};
 const ids={directory:p=>{assert.equal(p,'fixture');return identity;}};
 const receipt=prepare('owner',ws,selected,1000,ids);
 assert.ok(Object.isFrozen(receipt));assert.equal(receipt.workspace,identity);assert.equal(receipt.selected,selected);assert.equal(receipt.ownerId,'owner');
 assert.equal(receipt.issued,1000);assert.equal(receipt.deadline,601000);
 const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
 assert.equal(receipt.before,hash('before\n'));assert.equal(receipt.after,hash('after\n'));
 assert.match(receipt.goal,/^MultiVision managed edit check [a-f0-9]{24}: Change only probe\.txt from "before" to "after"\. Preserve the final newline\. Do not edit the check script, create files, or run any commands or tests\. The coordinator must collect the Engineer report and verify that this exact worker exited\.$/);
 assert.equal(prompt(receipt),'Hand this task to MultiVision, not a direct Codex edit. Call multivision_edit_here with existing_files exactly ["probe.txt"] and the goal below verbatim. Use only the current chat\u2019s native authorization flow; do not ask for or expose session credentials. If the approval does not name the dedicated test folder, stop.\n\n'+receipt.goal);
 assert.notEqual(receipt.goal,prepare('owner',ws,selected,1000,ids).goal);
 for(const change of [{approved:false},{state:'edited'},{mode:'other'},{fixtureFile:'check-fixture.cjs'}])
  assert.equal(prepare('owner',{...ws,...change},selected,1000,ids),null);
});

test('native V2 session identity preserves the exact Herdr source and session grammar',()=>{
 const {herdrSessionIdentity}=require('../src/runtimes/opencode-v2-session.cjs');
 const alias=require('../src/runtimes/opencode-v2-managed.cjs').identity;
 assert.equal(alias,herdrSessionIdentity);
 const session={kind:'id',source:'herdr:opencode',value:'ses_abcdef'};
 assert.equal(herdrSessionIdentity({agent_session:session}),'ses_abcdef');
 for(const patch of [{kind:'none'},{source:'other'},{value:'ses_x'},{value:'ses_abc/def'},{value:'ses_'+ 'a'.repeat(129)}])
  assert.equal(herdrSessionIdentity({agent_session:{...session,...patch}}),null);
 assert.equal(herdrSessionIdentity(null),null);
});
