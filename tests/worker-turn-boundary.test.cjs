'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),cp=require('node:child_process');
test('native assignment execution and resource evidence load without broker and runner commands',()=>{
 const script=`
 const assert=require('node:assert/strict');
 const evidence=require('./src/lifecycle/resource-evidence.cjs'),review=require('./src/assignments/assignment-review-policy.cjs'),turn=require('./src/assignments/worker-turn.cjs');
 for(const name of ['./src/worker-bridge.cjs','./src/runner.cjs','./src/ceo-broker-mcp.cjs','./src/lifecycle/resource-lifecycle.cjs','./src/lifecycle/specialist-lifecycle.cjs'])assert.equal(!!require.cache[require.resolve(name)],false,name);
 assert.equal(evidence.release,undefined);
 assert.equal(review.request,undefined);
 const c=require('./src/common.cjs');
 c.readState=()=>({sessions:{}});
 c.herdr=()=>{throw Error('Unexpected native action');};
 const legacy=require('./src/worker-bridge.cjs'),resource=require('./src/lifecycle/resource-lifecycle.cjs'),specialist=require('./src/lifecycle/specialist-lifecycle.cjs');
 assert.equal(legacy.runSoloAssignment,turn.runSoloAssignment);
 assert.equal(legacy.validateLive,turn.validateLive);
 assert.equal(legacy.assertRole,turn.assertRole);
 for(const name of Object.keys(evidence))assert.equal(resource[name],evidence[name],name);
 assert.equal(specialist.requireEngineerForReview,review.requireEngineerForReview);
 (async()=>assert.rejects(turn.runSoloAssignment('unbound-session','unbound-task'),/Solo assignment is no longer authorized/))().catch(e=>{console.error(e);process.exitCode=1;});
 `;
 const r=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});assert.equal(r.status,0,r.stderr);
});
