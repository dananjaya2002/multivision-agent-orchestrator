'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'),{prepare,launch,open,attach}=require('../dashboard/open-herdr.cjs');

test('CLI hook diagnostics distinguish configuration from native Herdr integration',async()=>{
 const {cliHooks}=require('../dashboard/configuration.cjs');
 const rows=await cliHooks({platform:'win32',find:()=> 'fixture',inspect:async()=>({hooks:'partial',mcp:'owned'}),
  run:async()=> 'codex: current (v10)\nopencode: not installed'});
 assert.deepEqual(rows,[
  {id:'codex',detected:true,hooks:'partial',mcp:'owned',herdr:'Installed'},
  {id:'opencode',detected:true,hooks:'not_applicable',mcp:'not_applicable',herdr:'Not installed'}
 ]);
 const failed=await cliHooks({platform:'win32',find:()=> 'fixture',inspect:async()=>({hooks:'review',mcp:'unverified'}),
  run:async()=>{throw Error('private details');}});
 assert.equal(failed[0].herdr,'Unknown');
 assert.equal(failed[0].hooks,'review');
 assert.ok(!JSON.stringify(failed).includes('private details'));
});

const socket=String.raw`C:\Herdr\session.sock`;
const installed=String.raw`C:\Tools\Herdr\herdr.exe`;
const options={platform:'win32',nodePath:'C:\\node.exe',helperPath:'C:\\repo\\dashboard\\open-herdr.cjs',env:{LOCALAPPDATA:String.raw`C:\Users\Fixture\AppData\Local`,Path:String.raw`.;C:\Tools\Herdr`,
  HSO_CLIENT_CREDENTIAL_FILE:'not-inherited',HERDR_CLIENT_SOCKET_PATH:'not-inherited',HERDR_PANE_ID:'not-inherited'},
 exists:()=>true};
const status=(override={})=>JSON.stringify({socket,running:true,compatible:true,endpoint_compatible:true,...override});

test('Herdr button only opens the pinned existing client in Windows Terminal',async()=>{
 const probes=[];
 const plan=await prepare({...options,run:async(bin,args,{env})=>{
  assert.equal(bin,installed); probes.push([args,env.HERDR_SOCKET_PATH]);
  return args[0]==='--version'?'herdr 0.9.5':status();
 }});
 assert.deepEqual(probes,[[['status','server','--json'],undefined],[['status','server','--json'],socket],[['--version'],undefined]]);
 assert.deepEqual(plan.args,['--window','new','new-tab',options.nodePath,options.helperPath,installed,socket]);
 assert.match(plan.terminal,/WindowsApps\\wt\.exe$/);
 for(const name of ['HSO_CLIENT_CREDENTIAL_FILE','HERDR_CLIENT_SOCKET_PATH','HERDR_PANE_ID'])assert.equal(plan.env[name],undefined);
 let unref=false;
 await launch(plan,(command,args,cfg)=>{
  assert.equal(command,plan.terminal); assert.equal(args,plan.args); assert.equal(cfg.shell,false); assert.equal(cfg.windowsHide,false);
  const child=new EventEmitter();child.unref=()=>{unref=true;};queueMicrotask(()=>child.emit('spawn'));return child;
 });
 assert.equal(unref,true);
 const attached=attach(installed,socket,{env:{HERDR_SOCKET_PATH:'wrong',HERDR_SESSION:'wrong',HSO_CLIENT_CREDENTIAL_FILE:'private'},
   start:(bin,args,cfg)=>{
    assert.equal(bin,installed);assert.deepEqual(args,['client']);
    assert.equal(cfg.shell,false);assert.equal(cfg.stdio,'inherit');
    assert.deepEqual(cfg.env,{HERDR_SOCKET_PATH:socket});
    return true;
   }});
 assert.equal(attached,true);
 assert.throws(()=>attach(installed,'wrong'),/Invalid existing Herdr session/);
});

test('Herdr button refuses a stopped, incompatible, moved, or overridden endpoint',async()=>{
 for(const result of [
  {running:false},{endpoint_compatible:false},{compatible:false},{restart_needed:true},
  {socket:'untrusted;command.sock'},{socket:String.raw`\\remote\session.sock`}
 ])await assert.rejects(prepare({...options,run:async()=>status(result)}),/cannot reach/);
 await assert.rejects(prepare({...options,run:async()=>status({running:false})}),/server is stopped/);
 await assert.rejects(prepare({...options,run:async()=>{throw Error('Access is denied. Private detail');}}),error=>
  /Windows denied access/.test(error.message)&&!error.message.includes('Private detail'));
 let n=0;
 await assert.rejects(prepare({...options,run:async()=>status(n++===0?{}:{socket:String.raw`C:\Herdr\another.sock`})}),/cannot reach/);
 await assert.rejects(prepare({...options,env:{...options.env,HERDR_SOCKET_PATH:String.raw`C:\Herdr\another.sock`},run:async()=>status()}),/cannot reach/);
 await assert.rejects(prepare({...options,run:async(_bin,args)=>args[0]==='--version'?'herdr 0.8.0':status()}),/not been verified/);
 await assert.rejects(prepare({...options,exists:()=>false}),/Windows Terminal was not found/);
 await assert.rejects(prepare({...options,platform:'linux'}),/local terminal/);
});

test('Herdr reuses a verified window and never launches when an existing client is ambiguous',async()=>{
 const plan=await prepare({...options,run:async(_bin,args)=>args[0]==='--version'?'herdr 0.9.5':status()});
 let launched=0,clock=10;
 const start=async()=>{launched++;};
 for(const [state,outcome] of [['focused','focused'],['ambiguous','ambiguous'],['unverified','unverified'],['switch','switch'],['unknown','switch']]){
  assert.equal(await open(plan,{focus:async()=>state,start,now:()=>clock}),outcome);
  assert.equal(launched,0);
 }
 assert.equal(await open(plan,{focus:async()=> 'none',start,now:()=>clock}),'opening');
 clock+=300;
 assert.equal(await open(plan,{focus:async()=> 'none',start,now:()=>clock}),'opening');
 assert.equal(launched,1);
});

test('explicit reviewed session view opens a new pinned client when focus is ambiguous, without guessing a tab',async()=>{
 const plan=await prepare({...options,run:async(_bin,args)=>args[0]==='--version'?'herdr 0.9.5':status()});
 let launched=0;const start=async p=>{assert.equal(p.session.socket,plan.session.socket);launched++;};
 const opts={focus:async()=> 'unverified',start,now:()=>90000,pause:async()=>{},allowPinnedNewClient:true};
 assert.equal(await open(plan,opts),'opening');assert.equal(launched,1);
 assert.equal(await open(plan,opts),'opening');assert.equal(launched,1);
});

test('Windows focus uses a fixed local helper, with the pinned identity passed as data',async()=>{
 const {focusWindowsTerminal}=require('../dashboard/focus-herdr-window.cjs');
 const plan={env:{SystemRoot:'C:\\Windows'},session:{binary:installed,socket,node:options.nodePath,helper:options.helperPath}};
 const result=await focusWindowsTerminal(plan,{inspect:true,run:async(bin,args,{env})=>{
  assert.match(bin,/WindowsPowerShell.*powershell\.exe$/);
  assert.deepEqual(args.slice(0,3),['-NoProfile','-NonInteractive','-EncodedCommand']);
  assert.equal(args.length,4);
  assert.equal(env.MV_HERDR_SOCKET,socket);
  assert.equal(env.MV_HERDR_INSPECT,'1');
  assert.ok(!Buffer.from(args[3],'base64').toString('utf16le').includes(socket));
  return 'match';
 }});
 assert.equal(result,'match');
 assert.equal(await focusWindowsTerminal(plan,{run:async()=>{throw Error('Windows refused focus');}}),'switch');
});


test('the focus helper selects the uniquely pinned client among unrelated Herdr processes', {skip:process.platform!=='win32',timeout:10000},async()=>{
 const {focusWindowsTerminal}=require('../dashboard/focus-herdr-window.cjs');
 const cp=require('node:child_process');
 const plan={env:{SystemRoot:process.env.SystemRoot,Path:process.env.Path},session:{binary:installed,socket,node:options.nodePath,helper:options.helperPath}};
 const q=v=>"'"+v.replaceAll("'","''")+"'";
 const row=(fields)=>'[pscustomobject]@{'+Object.entries(fields).map(([key,value])=>key+'='+(typeof value==='string'?q(value):value)).join(';')+'}';
 const mk=(id,parent,name,exe,args)=>row({ProcessId:id,ParentProcessId:parent,CreationDate:id,Name:name,ExecutablePath:exe,CommandLine:args});
 const command=(...a)=>a.map(x=>'"'+x+'"').join(' ');
 const win='C:\\Terminal\\WindowsTerminal.exe',otherSock='C:\\Other\\herdr.sock';
 const terminal=mk(1,0,'WindowsTerminal.exe',win,command(win));
 const runner=mk(2,1,'node.exe',options.nodePath,command(options.nodePath,options.helperPath,installed,socket));
 const target=mk(3,2,'herdr.exe',installed,command(installed,'client'));
 const otherRunner=mk(4,1,'node.exe',options.nodePath,command(options.nodePath,options.helperPath,installed,otherSock));
 const other=mk(5,4,'herdr.exe',installed,command(installed,'client'));
 const dup=mk(6,2,'herdr.exe',installed,command(installed,'client'));
 const namedDaemon=mk(7,0,'herdr.exe',installed,command(installed,'--session','old-test','server'));
 const defaultDaemon=mk(8,0,'herdr.exe',installed,command(installed,'server'));
 async function observe(rows){
  let emitted;
  const state=await focusWindowsTerminal(plan,{inspect:true,run:async(shell,args,{env})=>{
   const original=Buffer.from(args[3],'base64').toString('utf16le');
   const ui=original.indexOf('  Add-Type -AssemblyName');
   assert.ok(ui>0);
   const injected='function Get-Process { @{SessionId=1} }\nfunction Get-CimInstance {\n'+rows.join('\n')+'\n}\n'+
     original.slice(0,ui)+"  'pid:'+[string]$client.ProcessId\n} catch { 'switch' }\n";
   emitted=cp.execFileSync(shell,[...args.slice(0,3),Buffer.from(injected,'utf16le').toString('base64')],{env,encoding:'utf8',windowsHide:true}).trim();
   return emitted.startsWith('pid:')?'match':emitted;
  }});
  return {emitted,state};
 }
 assert.deepEqual(await observe([terminal,runner,target,otherRunner,other]),{emitted:'pid:3',state:'match'});
 assert.deepEqual(await observe([terminal,runner,target,otherRunner,other,dup]),{emitted:'ambiguous',state:'ambiguous'});
 assert.deepEqual(await observe([terminal,otherRunner,other]),{emitted:'unverified',state:'unverified'});
 assert.deepEqual(await observe([terminal,namedDaemon,defaultDaemon]),{emitted:'none',state:'none'});
 assert.deepEqual(await observe([terminal,runner,target,namedDaemon,defaultDaemon]),{emitted:'pid:3',state:'match'});
 assert.deepEqual(await observe([terminal,otherRunner,other,namedDaemon,defaultDaemon]),{emitted:'unverified',state:'unverified'});
 assert.deepEqual(await observe([terminal]),{emitted:'none',state:'none'});
});

test('Herdr attach chooses the same current Windows PATH for discovery, verification and native child launch',async()=>{
 const env={...options.env,PATH:'C:\\New Runtime Path',Path:'C:\\Old Runtime Path'},selected='C:\\New Runtime Path\\herdr.exe',calls=[];
 const plan=await prepare({...options,env,run:async(bin,args,{env:child})=>{
  calls.push(args[0]);assert.equal(bin,selected);
  assert.equal(child.PATH,'C:\\New Runtime Path');assert.equal(Object.keys(child).filter(k=>k.toLowerCase()==='path').length,1);
  return args[0]==='--version'?'herdr 0.9.5':status();
 }});
 assert.equal(plan.session.binary,selected);assert.deepEqual(calls,['status','status','--version']);
 assert.equal(plan.env.PATH,'C:\\New Runtime Path');assert.equal(Object.keys(plan.env).filter(k=>k.toLowerCase()==='path').length,1);
 assert.equal(env.Path,'C:\\Old Runtime Path');assert.equal(plan.args.at(-1),socket);
});

test('normal dashboard retries unverified client identification once, never launches a duplicate',async()=>{
 const plan=await prepare({...options,run:async(_bin,args)=>args[0]==='--version'?'herdr 0.9.5':status()});
 for(const [second,expected] of [['focused','focused'],['unverified','unverified'],['ambiguous','ambiguous'],['none','unverified'],['switch','switch']]){
  let calls=0,waits=0;
  assert.equal(await open(plan,{focus:async()=>++calls===1?'unverified':second,
   start:async()=>{assert.fail('Unverified client must never launch a duplicate');},
   pause:async ms=>{assert.ok(ms>0&&ms<=1000);waits++;}}),expected);
  assert.equal(calls,2);assert.equal(waits,1);
 }
});
