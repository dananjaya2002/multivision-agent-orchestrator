'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-preflight-'));
process.env.HSO_CONFIG=path.join(temp,'config.json');
process.env.HSO_DATA_DIR=path.join(temp,'data');
fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({
 maxActiveSpecialists:2,idleWorkerMinutes:30,
 agents:[{role:'ceo',instructions:'ceo.md',model:'gpt-6.1-sol',effort:'low'}],
 projects:[{key:'preflight',path:temp}]
}));
const {check}=require('../src/setup/preflight.cjs');
test('read-only preflight inspects config and roster without starting agents or writing state',async()=>{
 const calls=[];
 const result=await check({
  lookup:()=>path.join(temp,'mock.exe'),
  herdr:async(args)=>{calls.push(args);return {result:{agents:[]}};}
 });
 assert.equal(result.readiness,'basic_checks_pass');
 assert.deepEqual(calls,[['agent','list']]);
 assert.equal(result.roles[0].instructions,'valid');
 assert.equal(result.roles[0].harness,'codex');
 assert.deepEqual(result.harness_binaries,[{harness:'codex',binary_present:true}]);
 assert.equal(result.agent_adapters[0].usage,'unavailable');
 assert.equal(fs.existsSync(process.env.HSO_DATA_DIR),false);
});
test('preflight reports permission boundary without leaking exception contents',async()=>{
 const result=await check({lookup:()=>null,herdr:async()=>{throw new Error('PermissionDenied: PRIVATE_TOKEN=hidden');}});
 assert.equal(result.readiness,'attention_required');
 assert.equal(result.server_error_category,'permission_boundary');
 assert.equal(JSON.stringify(result).includes('PRIVATE_TOKEN'),false);
});

test('fresh package preflight guides initialization without creating configuration, but explicit failures stay visible',t=>{
 const {spawnSync}=require('node:child_process');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hso-packaged-preflight-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.cpSync(path.resolve(__dirname,'../src'),path.join(root,'src'),{recursive:true});
 const env={...process.env,HSO_DATA_DIR:path.join(root,'data')};
 delete env.HSO_CONFIG;
 const mock=path.join(root,'mock-herdr.cjs');
 fs.writeFileSync(mock,'if(process.argv.slice(2).join(" ")!=="agent list")process.exit(9);console.log(JSON.stringify({result:{agents:[]}}));');
 env.HSO_MOCK_HERDR=mock;
 const run=mode=>spawnSync(process.execPath,[path.join(root,'src','cli.cjs'),'preflight',mode],{env,encoding:'utf8'});
 fs.copyFileSync(path.resolve(__dirname,'../package.json'),path.join(root,'package.json'));
 const version=spawnSync(process.execPath,[path.join(root,'src','cli.cjs'),'--version'],{env,encoding:'utf8'});
 assert.equal(version.status,0,version.stderr);
 assert.equal(version.stdout.trim(),'MultiVision '+require('../package.json').version);
 const json=run('--json');
 assert.equal(json.status,0,json.stderr);
 assert.equal(JSON.parse(json.stdout).config_status,'not_initialized');
 assert.equal(JSON.parse(json.stdout).herdr_server,'reachable');
 assert.equal(JSON.parse(json.stdout).herdr_agents,0);
 assert.equal(fs.existsSync(env.HSO_DATA_DIR),false);
 const text=run('--text');
 assert.equal(text.status,0,text.stderr);
 assert.match(text.stdout,/multivision project init <project-key> from any terminal/);
 assert.match(text.stdout,/Herdr CLI:/);
 assert.match(text.stdout,/Herdr server: reachable/);
 const doctor=()=>spawnSync(process.execPath,[path.join(root,'src','cli.cjs'),'doctor'],{env,encoding:'utf8'});
 const doctorText=spawnSync(process.execPath,[path.join(root,'src','cli.cjs'),'doctor','--text'],{env,encoding:'utf8'});
 assert.equal(doctorText.status,0,doctorText.stderr);
 assert.match(doctorText.stdout,/^MultiVision doctor\nStatus: Not initialized/);
 assert.match(doctorText.stdout,/Herdr server: reachable/);
 assert.match(doctorText.stdout,/Installation\n  Version:/);
 assert.equal(fs.existsSync(env.HSO_DATA_DIR),false);
 const diagnosed=doctor();
 assert.equal(diagnosed.status,0,diagnosed.stderr);
 assert.equal(JSON.parse(diagnosed.stdout).config_status,'not_initialized');
 assert.equal(JSON.parse(diagnosed.stdout).herdr_server,'reachable');
 assert.equal(JSON.parse(diagnosed.stdout).herdr_agents,0);
 fs.writeFileSync(mock,'console.error("Permission denied");process.exit(9);');
 const blocked=JSON.parse(doctor().stdout);
 assert.equal(blocked.herdr_server,'unreachable');
 assert.equal(blocked.server_error_category,'permission_boundary');
 assert.equal(fs.existsSync(env.HSO_DATA_DIR),false);
 env.HSO_CONFIG=path.join(root,'missing-custom.json');
 assert.equal(run('--json').status,1);
 assert.equal(doctor().status,1);
 fs.writeFileSync(env.HSO_CONFIG,'{ broken json');
 assert.equal(run('--json').status,1);
 assert.equal(doctor().status,1);
});
test('npm update accepts a local archive only with an explicit checksum',()=>{
 const {updateRequest,globalPrefix}=require('../src/setup/npm-update.cjs');
 assert.equal(updateRequest([]),null);
 assert.throws(()=>updateRequest(['https://example.test/package.tgz','--sha256','a'.repeat(64)]),/Usage/);
 assert.throws(()=>updateRequest(['candidate.tgz']),/Usage/);
 assert.throws(()=>updateRequest(['candidate.tgz','--sha256','wrong']),/Usage/);
 assert.deepEqual(updateRequest(['candidate.tgz','--sha256','A'.repeat(64)]),{
  archive:path.resolve('candidate.tgz'),checksum:'a'.repeat(64)
 });
 assert.throws(()=>globalPrefix(path.resolve('checkout'),require('../package.json').name),/global npm install/);
});
test('Node runtime status is read-only and an older supported runtime remains usable',async()=>{
 const options={lookup:()=>path.join(temp,'mock.exe'),herdr:async()=>({result:{agents:[]}})};
 const old=await check({...options,nodeVersion:'v20.20.2'});
 const maintained=await check({...options,nodeVersion:'v22.14.0'});
 assert.equal(old.node_compatibility.status,'required');
 assert.equal(old.readiness,'attention_required');
 assert.equal(maintained.node_compatibility.status,'recommended');
 assert.equal(maintained.readiness,'basic_checks_pass');
 const {formatPreflight}=require('../src/setup/preflight-output.cjs');
 assert.match(formatPreflight(old),/requires Node\.js 22 or later/);
 assert.match(formatPreflight(maintained),/Node\.js 22 is supported/);
 const doctor=await require('../src/setup/doctor.cjs').check({herdr:options.herdr,nodeVersion:'v20.20.2'});
 assert.equal(doctor.node_compatibility.status,'required');
 assert.equal(fs.existsSync(process.env.HSO_DATA_DIR),false);
});

test('preflight distinguishes a detected Windows Codex launcher from a missing usable native binary without starting anything',async()=>{
 const dir=path.join(temp,'broken-codex-layout');fs.mkdirSync(dir,{recursive:true});const shim=path.join(dir,'codex.cmd');fs.writeFileSync(shim,'not executable fixture');
 const calls=[],result=await check({platform:'win32',lookup:names=>names.includes('codex.cmd')?shim:path.join(temp,'herdr.exe'),herdr:async args=>{calls.push(args);return {result:{agents:[]}};}});
 assert.deepEqual(result.harness_binaries,[{harness:'codex',binary_present:false,launcher_detected:true,binary_reason:'native_executable_unresolved'}]);
 assert.equal(result.codex_binary_present,false);assert.equal(result.readiness,'attention_required');assert.deepEqual(calls,[['agent','list']]);
 const output=require('../src/setup/preflight-output.cjs').formatPreflight(result);
 assert.match(output,/Codex CLI: launcher found, native executable unavailable/);
 assert.match(output,/Repair the Codex CLI installation/);assert.doesNotMatch(output,/Codex CLI: found/);
 assert.equal(fs.existsSync(process.env.HSO_DATA_DIR),false);
});