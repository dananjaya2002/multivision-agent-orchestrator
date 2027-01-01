'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path');
const {listMcpServers,mcpOverrideArgs,parseMcpInventory}=require('../src/runtimes/codex-cli.cjs');
test('runtime inventory loads lazily outside the checkout with a spaced working directory',t=>{
  const fs=require('node:fs'),os=require('node:os'),{spawnSync}=require('node:child_process');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'codex inventory '));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const modulePath=path.resolve(__dirname,'../src/runtimes/codex-cli.cjs');
  const script="const assert=require('node:assert/strict');const m=require(process.argv[1]);const pre=require.resolve(process.argv[2]);const common=require.resolve(process.argv[3]);assert.equal(!!require.cache[pre],false);assert.equal(!!require.cache[common],false);m.listMcpServers(process.cwd(),{executable:'fixture',run:async()=>JSON.stringify([{name:'fixture',enabled:true}])}).then(r=>assert.deepEqual(r,[{name:'fixture',enabled:true}])).catch(e=>{console.error(e);process.exitCode=1});";
  const result=spawnSync(process.execPath,['-e',script,modulePath,path.resolve(__dirname,'../src/setup/preflight.cjs'),path.resolve(__dirname,'../src/common.cjs')],{cwd:dir,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});
test('inventory discovery is read-only in the selected checkout and exposes only names and enabled state',async()=>{
  const cwd=path.resolve('fixture');
  const data=await listMcpServers(cwd,{executable:'fixture-codex',run:async(exe,args,options)=>{
    assert.equal(exe,'fixture-codex');
    assert.deepEqual(args,['mcp','list','--json']);
    assert.equal(options.cwd,cwd);
    return JSON.stringify([{name:'playwright',enabled:true,transport:{type:'stdio',command:'private fixture'}}]);
  }});
  assert.deepEqual(data,[{name:'playwright',enabled:true}]);
});
test('leaves active restrictions intact and skips only disabled servers confirmed absent',()=>{
  const inventory=parseMcpInventory('[{"name":"playwright","enabled":true},{"name":"microsoft-learn","enabled":false}]');
  const overrides={stitch:false,playwright:false,'microsoft-learn':true};
  assert.deepEqual(mcpOverrideArgs(overrides,inventory),['-c','mcp_servers.playwright.enabled=false','-c','mcp_servers.microsoft-learn.enabled=true']);
  assert.equal(overrides.stitch,false);
  assert.throws(()=>mcpOverrideArgs({stitch:true},inventory),/not registered/);
  assert.throws(()=>parseMcpInventory('{}'),/Invalid/);
  assert.throws(()=>parseMcpInventory('[{"name":"playwright"}]'),/Invalid/);
});

test('an applied selection disables unselected and newly registered MCP servers without storing false entries',()=>{
 const inventory=[{name:'playwright',enabled:true},{name:'stitch',enabled:true},{name:'herdr-session',enabled:true},{name:'multivision',enabled:true}];
 assert.deepEqual(mcpOverrideArgs({playwright:true},inventory,true),['-c','mcp_servers.stitch.enabled=false','-c','mcp_servers.herdr-session.enabled=false','-c','mcp_servers.multivision.enabled=false']);
 assert.deepEqual(mcpOverrideArgs({},inventory,true).filter((_,i)=>i%2),inventory.map(({name})=>'mcp_servers.'+name+'.enabled=false'));
 assert.throws(()=>mcpOverrideArgs({missing:true},inventory,true),/no longer registered/);
 assert.throws(()=>mcpOverrideArgs({},undefined,true),/inventory required/);
});

test('strict launch removes unselected bundled Computer Use and verifies the resulting allowlist',async()=>{
 const {verifiedMcpSelection}=require('../src/runtimes/codex-cli.cjs');
 const rows=(...pairs)=>pairs.map(([name,enabled])=>({name,enabled}));
 const calls=[];
 const probe=async(cwd,{launchFlags})=>{calls.push(launchFlags.slice());return !launchFlags.includes('plugins') ?
   rows(['cua_repl',true],['playwright',true],['microsoft-learn',true]) :
   rows(['playwright',!launchFlags.includes('mcp_servers.playwright.enabled=false')],['microsoft-learn',true]);};
 const flags=await verifiedMcpSelection('test',{'microsoft-learn':true},['--disable','apps'],probe);
 assert.deepEqual(flags,['--disable','apps','--disable','plugins','-c','mcp_servers.playwright.enabled=false']);
 assert.equal(calls.length,3); assert.ok(!flags.some(flag=>flag.includes('cua_repl')));
 await assert.rejects(()=>verifiedMcpSelection('test',{playwright:true},[],probe),/does not match/);
 const selected=await verifiedMcpSelection('test',{cua_repl:true},[],async()=>rows(['cua_repl',true]));
 assert.deepEqual(selected,[]);
});

test('explicit Codex MCP Disable requires effective inventory confirmation',async()=>{
 const {verifiedMcpOverrides}=require('../src/runtimes/codex-cli.cjs');
 const probe=async(cwd,{launchFlags})=>[{name:'playwright',enabled:!launchFlags.includes('mcp_servers.playwright.enabled=false')}];
 assert.deepEqual(await verifiedMcpOverrides('fixture',{playwright:false},[],probe),['-c','mcp_servers.playwright.enabled=false']);
 await assert.rejects(verifiedMcpOverrides('fixture',{playwright:false},[],async()=>[{name:'playwright',enabled:true}]),/Launch was blocked/);
});

test('default inventory uses bounded process runner without loading orchestration configuration',()=>{
 const script=`
 const assert=require('node:assert/strict'),runner=require('./src/process-command.cjs'),cli=require('./src/runtimes/codex-cli.cjs');
 let calls=0;
 (async()=>{
  runner.runCommand=async(exe,args,options)=>{
   calls++;
   assert.equal(exe,'synthetic-codex');
   assert.deepEqual(args,['-c','fixture.enabled=true','mcp','list','--json']);
   assert.deepEqual(options,{cwd:process.cwd(),timeoutMs:1234});
   return JSON.stringify([{name:'fixture',enabled:true,transport:{command:'private fixture'}}]);
  };
  const opts={executable:'synthetic-codex',launchFlags:['-c','fixture.enabled=true'],timeoutMs:1234};
  assert.deepEqual(await cli.listMcpServers(process.cwd(),opts),[{name:'fixture',enabled:true}]);
  assert.equal(calls,1);
  runner.runCommand=async()=>{throw Error('sensitive synthetic subprocess output');};
  await assert.rejects(cli.listMcpServers(process.cwd(),opts),e=>e.message==='Could not verify Codex MCP inventory for this checkout; check Codex configuration.');
  for(const name of ['./src/common.cjs','./src/manager.cjs','./src/state-repository.cjs','./src/runner.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'inventory loaded '+name);
 })().catch(e=>{console.error(e);process.exitCode=1});
 `;
 const result=require('node:child_process').spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});

test('all internal MCP names reject true selection but historical false entries do not alter selected external server',async()=>{
 const policy=require('../src/config/owner-mcp.cjs'),cli=require('../src/runtimes/codex-cli.cjs');
 const protectedNames=['multivision','herdr-session','multivision_ceo','multivision_report','mvreport'];
 assert.deepEqual(policy.PROTECTED_MCP_NAMES,protectedNames);
 for(const name of protectedNames){
  const rows=[{name,enabled:true},{name:'playwright',enabled:true}];
  assert.throws(()=>cli.mcpOverrideArgs({[name]:true},rows,true),/reserved|protected/i);
  assert.throws(()=>cli.mcpOverrideArgs({[name]:true},rows),/reserved|protected/i);
  const saved={playwright:true,[name]:false};
  assert.deepEqual(cli.mcpOverrideArgs(saved,rows,true),['-c','mcp_servers.'+name+'.enabled=false']);
  assert.deepEqual(saved,{playwright:true,[name]:false});
  const probe=async(_cwd,{launchFlags})=>[{name:'playwright',enabled:true},{name,enabled:!launchFlags.includes('mcp_servers.'+name+'.enabled=false')}];
  assert.deepEqual(await cli.verifiedMcpSelection('fixture',saved,[],probe),['-c','mcp_servers.'+name+'.enabled=false']);
  assert.deepEqual(await cli.verifiedMcpSelection('fixture',saved,[],async()=>[{name:'playwright',enabled:true}]),[]);
 }
});
