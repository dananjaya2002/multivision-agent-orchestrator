'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..');

test('legacy CEO broker launch metadata retains its protocol name and exact digest',()=>{
 const broker=require('../src/ceo-broker-mcp.cjs');
 assert.equal(broker.NAME,'multivision_ceo');
 assert.equal(broker.OPEN_CODE_V2,'opencode-v2');
 assert.equal(broker.digest('mvceo_'+'a'.repeat(64)),'632f38f11926d7f15842166993f8e3657a4b42bb924969c740e66c7ef1d73e99');
 assert.equal(broker.isBound(Object.freeze({taskId:'synthetic'})),false);
});

test('OpenCode launch profile can be constructed without loading live broker authority',()=>{
 const script=`
 const assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os');
 const lane=require('./src/runtimes/opencode-v2-ceo-lane.cjs');
 const root=path.join(os.tmpdir(),'mv-broker-contract-fixture'),grant='mvceo_'+'a'.repeat(64),id='abcde12345',identity='b'.repeat(64);
 const recorded={role:'ceo',harness:'opencode',model:'fixture/model',cwd:root,allocationTerminalId:'terminal',opencodeV2:{ceo:true,taskId:id},brokerMcp:{taskId:id,digest:'632f38f11926d7f15842166993f8e3657a4b42bb924969c740e66c7ef1d73e99',runtime:'opencode-v2'},permissionProfileIdentity:identity};
 const task={id,opencodeCeoModel:'fixture/model',harnessPlan:{ceo:'opencode'},permissionProfilePlan:{ceo:identity}};
 const profile=lane.brokerProfile(recorded,task,grant,path.join(root,'organization.json'),root,{HERDR_SESSION:'synthetic',CODEX_HOME:path.join(root,'codex')});
 assert.deepEqual(profile.mcp.servers.multivision_ceo.command,[process.execPath,path.resolve('src/ceo-broker-mcp.cjs')]);
 assert.equal(profile.mcp.servers.multivision_ceo.environment.HSO_CEO_MCP_GRANT,grant);
 for(const name of ['./src/common.cjs','./src/worker-bridge.cjs','./src/ceo-broker-mcp.cjs','./src/runner.cjs','./src/manager.cjs','./src/runtimes/agent-adapters.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Launch profile loaded '+name);
 const contract=require('./src/ceo-broker-contract.cjs');
 assert.deepEqual(Object.keys(contract).sort(),['NAME','digest']);
 assert.equal(contract.NAME,'multivision_ceo');
 assert.equal(contract.digest(grant),recorded.brokerMcp.digest);
 const legacy=require('./src/ceo-broker-mcp.cjs');
 assert.equal(legacy.digest,contract.digest);
 assert.equal(legacy.NAME,contract.NAME);
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:root,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
