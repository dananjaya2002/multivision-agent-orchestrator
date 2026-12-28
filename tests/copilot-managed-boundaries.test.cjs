'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os');
const registry=require('../src/runtimes/agent-adapters.cjs');
const {checkConnections}=require('../dashboard/connections/ai-connections.cjs');

test('Copilot cannot be selected as a managed harness even if a pane appears ready',()=>{
 const ready={agent:'copilot',agent_status:'idle',interactive_ready:true,pane_id:'fixture-pane',workspace_id:'fixture-workspace',agent_session:{kind:'id',source:'herdr:copilot',value:'synthetic-session'}};
 for(const record of [{harness:'copilot'},{harness:'copilot',paneId:'fixture-pane',workspaceId:'fixture-workspace'},
  {harness:'copilot',paneId:'other-pane',workspaceId:'other-workspace',copilotSessionId:'stale-session'}]){
  assert.throws(()=>registry.forRecord(record),/Unsupported agent harness/);
  assert.throws(()=>registry.assertLive(record,ready),/Unsupported agent harness/);
 }
 assert.throws(()=>registry.resolve('copilot'),/Unsupported agent harness/);
});

test('Copilot discovery reports unavailable even when integration and simulated pane are ready',async()=>{
 const calls=[];
 const result=await checkConnections({runtime:'copilot',platform:'win32',find:names=>path.join(os.tmpdir(),names[0]),
  run:async(bin,args)=>{calls.push(args);return 'copilot: current (v4)';},
  roster:async()=>({result:{agents:[{agent:'copilot',agent_status:'idle',interactive_ready:true}]}})});
 assert.equal(result.providers[0].detected,true);
 assert.equal(result.providers[0].readiness,'managed_unavailable');
 assert.deepEqual(result.providers[0].models,[]);
 assert(calls.every(args=>args[0]==='integration'));
});
