'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');

// A real Windows read handle denies delete/rename sharing. Hold it until the
// test has observed a native sharing violation, not for a guessed startup time.
function startWindowsSharingReader(statePath,readyPath,releasePath){
 const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const script="$ErrorActionPreference='Stop'; $f=[IO.File]::Open($env:MV_STATE_TEST_PATH,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read); try {[IO.File]::WriteAllText($env:MV_STATE_TEST_MARKER,'ready'); $clock=[Diagnostics.Stopwatch]::StartNew(); while(-not [IO.File]::Exists($env:MV_STATE_TEST_RELEASE)){if($clock.ElapsedMilliseconds -gt 30000){throw 'Fixture release signal timed out'}; Start-Sleep -Milliseconds 20}} finally {$f.Dispose()}; [IO.File]::WriteAllText($env:MV_STATE_TEST_RELEASED,'released')";
 const child=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{
  env:{...process.env,MV_STATE_TEST_PATH:statePath,MV_STATE_TEST_MARKER:readyPath,MV_STATE_TEST_RELEASE:releasePath,MV_STATE_TEST_RELEASED:releasePath+'.released'},windowsHide:true,stdio:['ignore','ignore','pipe']
 });
 let stderr='',spawnError,closed=false;
 child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-1200);});
 child.on('error',e=>{spawnError=e;});
 const exited=new Promise(resolve=>child.once('close',(code,signal)=>{closed=true;resolve({code,signal,stderr,spawnError});}));
 async function ready(){
  const deadline=Date.now()+20000;
  while(!fs.existsSync(readyPath)&&!closed&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
  if(!fs.existsSync(readyPath)||closed)throw Error('Windows sharing reader did not open within its readiness deadline: '+(spawnError?.message||stderr||'no readiness marker'));
 }
 function release(){releaseWindowsSharingReader(releasePath,'release');}
 async function dispose(){if(!closed){child.kill();}return exited;}
 return {ready,release,exited,dispose};
}
 // Synchronize only the fixture: once the native rename has actually failed,
 // wait for the reader to confirm handle disposal before returning that error.
 // Node's production retry budget and persistent-failure test are unchanged.
function releaseWindowsSharingReader(releasePath,contents){
 fs.writeFileSync(releasePath,contents);
 const released=releasePath+'.released',deadline=Date.now()+5000;
 const sleeper=new Int32Array(new SharedArrayBuffer(4));
 while(!fs.existsSync(released)){
  if(Date.now()>=deadline)throw Error('Windows sharing fixture did not acknowledge handle release');
  Atomics.wait(sleeper,0,0,20);
 }
}
module.exports={startWindowsSharingReader,releaseWindowsSharingReader};
