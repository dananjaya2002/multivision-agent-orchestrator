'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
test('fixed QA protocol is exact, independent of runtime, and cannot replace bound native evidence',()=>{
 const script=`
 const assert=require('node:assert/strict'),path=require('node:path');
 const Q=require('./src/evidence/fixed-qa-contract.cjs');
 const id='a'.repeat(24),owner='owner',session='ses_qa_fixture',model='localtrial/qwen3-instruct-4b';
 assert.equal(Q.CONTRACT,'managed-opencode-fixed-check-v1');
 assert.equal(Q.NATIVE_TOOL,'mvmanagedqa_check');
 const expected='CHECK: PASS\\nMULTIVISION_FIXED_QA_RESULT '+id;
 assert.equal(Q.fixedReport(id,'PASS'),expected);
 assert.equal(Q.fixedReport(id,'FAIL'),'CHECK: FAIL\\nMULTIVISION_FIXED_QA_RESULT '+id);
 assert.equal(Q.instruction(id),'Call mvmanagedqa_check once with no arguments. Do not use any other tool, run commands, or edit files. After it returns, write exactly two lines: CHECK: followed by the actual PASS or FAIL result; then MULTIVISION_FIXED_QA_RESULT '+id+'. Do not guess a result or reuse an earlier check.');
 for(const bad of ['A'.repeat(24),'a'.repeat(23),'a'.repeat(25),null,'']){assert.throws(()=>Q.fixedReport(bad,'PASS'),/exact synthetic native QA assignment is not verified/);assert.throws(()=>Q.instruction(bad),/exact synthetic native QA assignment is not verified/);}
 for(const status of ['pass','passed','UNKNOWN',true,null])assert.throws(()=>Q.fixedReport(id,status),/exact synthetic native QA assignment is not verified/);
 const ws={schema:1,path:path.resolve('synthetic-uncreated-root'),device:'1',inode:'42'};
 const t={id:'0123456789',ownerId:owner,mode:'read_only',allowFileEdits:false,checkoutMode:'direct',artifactStorage:'private_read_only',checkoutIdentity:ws,taskScope:{implementation:false,testing:false},assignmentIds:{qa:id},assignmentWorkers:{qa:{assignmentId:id,opencodeSessionId:session}},capabilityQa:{contract:Q.CONTRACT,taskId:'0123456789',ownerId:owner,model,revision:'b'.repeat(64),workspace:ws}};
 const proof={contract:Q.CONTRACT,taskId:t.id,assignmentId:id,nativeSessionId:session,model,outcome:'passed',receiptHash:'c'.repeat(64)};
 const A=require('./src/assignments/assignment-evidence.cjs');
 const parse=(text,proof)=>A.parseCapturedReport(t,'qa',text,null,{text,evidence:proof});
 assert.equal(parse(expected,proof).fixedCheck,'passed');
 assert.equal(parse(Q.fixedReport(id,'FAIL'),{...proof,outcome:'failed'}).fixedCheck,'failed');
 assert.equal(parse(expected,null),null);
 assert.equal(parse(expected,{...proof,nativeSessionId:'ses_other'}),null);
 assert.equal(parse(expected,{...proof,assignmentId:'d'.repeat(24)}),null);
 assert.equal(parse(expected,{...proof,outcome:'failed'}),null);
 assert.equal(parse(expected+'\\nextra',proof),null);
 for(const name of ['./src/runtimes/opencode-v2-managed-qa.cjs','./src/runtimes/opencode.cjs','./src/agent-adapters.cjs','./src/common.cjs','./src/runner.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'fixed report loaded '+name);
 assert.equal(Q.arm,undefined);assert.equal(Q.createTool,undefined);assert.equal(Q.verifyNative,undefined);
 const legacy=require('./src/runtimes/opencode-v2-managed-qa.cjs');
 for(const k of ['CONTRACT','NATIVE_TOOL','fixedReport','instruction'])assert.equal(legacy[k],Q[k]);
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
