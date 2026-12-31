'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
test('persisted execution receipt status is independent of native observation and rejects stale or conflicting evidence',()=>{
 const script=`
 const assert=require('node:assert/strict'),crypto=require('node:crypto');
 const V=require('./src/evidence/execution-receipts.cjs'),S=require('./src/tasks/task-scope.cjs');
 const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
 const id='a'.repeat(24),q={passed:true,commands:['synthetic-check'],exitCodes:[0]};
 const checkpoint={fingerprint:'checkout',indexFingerprint:'index'};
 const t={evidenceSchema:1,allowFileEdits:false,taskScope:S.normalize({implementation:false,testing:true},false,['qa']),gitCheckpoint:checkpoint,qaFinalCheckpoint:checkpoint,assignmentIds:{qa:id},qaEvidence:{...q,assignmentId:id},qaExecutionEvidence:{schema:1,assignmentId:id,source:'synthetic',status:'verified',claimSha256:sha(JSON.stringify(q)),handoffFingerprint:'checkout',checkoutFingerprint:'checkout',indexFingerprint:'index',sourceSha256:'b'.repeat(64),checks:[{command_sha256:sha('synthetic-check'),execution_sha256:sha('fixture-event'),exit_code:0}]}};
 assert.equal(V.required(t),true);
 assert.equal(V.current(t),true);
 assert.equal(V.passed(t),true);
 assert.equal(V.publicView(t).status,'passed');
 for(const changed of [{...t,qaFinalCheckpoint:{...checkpoint,fingerprint:'changed'}},{...t,assignmentIds:{qa:'c'.repeat(24)}},{...t,qaExecutionEvidence:{...t.qaExecutionEvidence,checks:[{...t.qaExecutionEvidence.checks[0],exit_code:1}]}},{...t,qaExecutionEvidence:null}]){
  assert.equal(V.passed(changed),false);
  assert.notEqual(V.publicView(changed).status,'passed');
 }
 assert.equal(V.compare(q,[{id:'event',command:'synthetic-check',exitCode:1}]).status,'mismatch');
 for(const name of ['./src/evidence/execution-verification.cjs','./src/agent-adapters.cjs','./src/runtimes/codex.cjs','./src/runtimes/opencode.cjs','./src/common.cjs','./src/runner.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'receipt projection loaded '+name);
 assert.equal(V.capture,undefined);
 const legacy=require('./src/evidence/execution-verification.cjs');
 for(const name of Object.keys(V))assert.equal(legacy[name],V[name]);
 assert.equal(typeof legacy.capture,'function');
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
