// Explicit Windows acceptance command; never touches Herdr or the installed task.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),fixture=path.join(root,'test-output','launcher spaces');
fs.mkdirSync(path.join(fixture,'src'),{recursive:true});
const cli=path.join(fixture,'src','cli.cjs');
const marker=path.join(fixture,'completed.json');
fs.writeFileSync(cli,"require('node:fs').writeFileSync(process.env.HSO_LAUNCHER_MARKER,JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()}));process.exit(7);");
const hosts=[{name:'wscript',bin:path.join(process.env.WINDIR,'System32','wscript.exe'),args:['//B','//Nologo',path.join(root,'windows','Cleanup.js')]},{name:'native',bin:path.join(fixture,'CleanupNative.exe'),args:[]}];
for(const host of hosts){
 const env={...process.env,LOCALAPPDATA:fixture,HSO_LAUNCHER_MARKER:marker};
 const run=spawnSync(host.bin,[...host.args,process.execPath,cli],{env,windowsHide:true,timeout:15000});
 assert.ifError(run.error);assert.equal(run.status,7,host.name+' child exit propagation');
 const output=JSON.parse(fs.readFileSync(marker));assert.deepEqual(output.args,['sweep']);assert.equal(output.cwd.toLowerCase(),fixture.toLowerCase());
 for(const args of [[path.join(fixture,'missing node.exe'),cli],[process.execPath,path.join(fixture,'missing cli.cjs')]]){
  const failure=spawnSync(host.bin,[...host.args,...args],{env,windowsHide:true,timeout:15000});assert.ifError(failure.error);assert.equal(failure.status,1);
  assert.match(fs.readFileSync(path.join(fixture,'HerdrSessionOrchestrator','cleanup-launcher-error.txt'),'utf8'),/launcher_failed/);
 }
 console.log(host.name+': PASS real Windows launch, paths with spaces, working directory, wait, exit 7, missing Node/script diagnostics');
}
console.log('Desktop visibility and installed Task Scheduler execution remain unverified.');
