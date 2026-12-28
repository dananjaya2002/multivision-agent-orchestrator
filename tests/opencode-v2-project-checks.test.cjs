
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const approvals=require('../src/config/capability-approvals.cjs');
const profiles=require('../src/config/permission-profiles.cjs');
const opencode=require('../src/runtimes/opencode.cjs');
const agent={role:'qa',capability:'test',harness:'opencode',model:'localtrial/qwen3-instruct-4b',opencodeReviewed:true,appsEnabled:false,mcpServers:{}};
test('a pinned Routine named check is not native OpenCode shell authorization',()=>{
 const task={taskScope:{testing:true},routineApprovalPlan:{schema:1,profiles:{read:false,edit:false,test:true,delegate:false},enabledChecks:['npm-test']}};
 assert.equal(approvals.allowsExactCheck(task,agent,['npm','test']),true);
 assert.equal(approvals.allowsExactCheck(task,agent,['npm','test','--watch']),false);
 assert.equal(profiles.supportsRuntimeCapability(agent,'opencode'),false);
 assert.throws(()=>opencode.validateRole(agent),/OpenCode QA is unsupported.*complete command and project directory/);
 const cap=opencode.getCapabilities();
 assert.equal(cap.qa_supported,false);assert.equal(cap.execution_evidence,'unsupported');
 assert.equal(cap.named_project_checks.supported,false);
 assert.equal(cap.named_project_checks.automatic,false);
 assert.match(cap.named_project_checks.reason,/cannot be enforced without changing native approval behavior/);
 assert.equal(cap.named_project_checks.fixedSyntheticCheck,'available_separately_in_reviewed_diagnostic');
});
test('an arbitrary role that declares test capability cannot use OpenCode named project checks',()=>{
 const renamed={...agent,role:'quality-reviewer'};
 assert.deepEqual(profiles.capabilitiesFor(renamed),['test']);
 assert.equal(profiles.supportsRuntimeCapability(renamed,'opencode'),false);
 assert.throws(()=>opencode.validateRole(renamed),/OpenCode QA is unsupported/);
});
