'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {guidedSetup:runWizard,inspect,select}=require('../src/setup/guided-wizard.cjs');
const {setupOpenCode,localEndpoint,saveProfile}=require('../src/setup/opencode-demo.cjs');
const {managedHerdrExecutable,addManagedHerdrToProcessPath}=require('../src/setup/herdr-path.cjs');
const guidedSetup=(args,options)=>runWizard(args,{nodeVersion:'v24.24.0',inspectConnection:async()=>({mcp:'absent',hooks:'absent'}),...options});
const scripted=answers=>async()=>answers.shift()??null;
const discovered=(codex='not installed',agents=0)=>({herdr:'herdr.exe',agents,providers:[
 {id:'codex',version:'0.174.0',supported:true,detected:true,integration:codex},
 {id:'opencode',version:'1.19.6',supported:true,detected:true,integration:'current'}
]});

test('detected managed Herdr works with a stale PATH and retains other entries',t=>{
 const home=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-herdr-path-')));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const directory=path.join(home,'Programs','MultiVision Herdr'), exe=path.join(directory,'herdr.exe');
 const env={LOCALAPPDATA:home,Path:'existing'};
 assert.equal(managedHerdrExecutable(env,'win32'),null);
 fs.mkdirSync(directory,{recursive:true});fs.writeFileSync(exe,'fixture only');
 assert.equal(managedHerdrExecutable(env,'win32'),exe);
 assert.equal(addManagedHerdrToProcessPath(env,'win32'),true);
 assert.equal(env.PATH,'existing'+path.delimiter+directory);
 assert.equal(addManagedHerdrToProcessPath(env,'win32'),false);
});

test('missing Herdr offers the official guide, then finishes setup without starting a server',async()=>{
 const output=[],events=[];
 const snapshots=[{herdr:null,agents:null,providers:[]},{...discovered('not installed',null),providers:[]}];
 await guidedSetup([],{
  inspectRuntime:async()=>snapshots.shift(),ask:scripted(['3','2']),
  write:line=>output.push(line),openGuide:async()=>events.push('opened'),
  run:()=>assert.fail('no integration changes without confirmation')
 });
 assert.deepEqual(events,['opened']);
 assert.match(output.join('\n'),/Open the official install guide/);
 assert.match(output.join('\n'),/Server connection unverified/);
 assert.match(output.join('\n'),/^MultiVision setup  \|  v\d+\.\d+\.\d+/);
 assert.doesNotMatch(output.join('\n'),/second PowerShell window/);
 assert.doesNotMatch(output.join('\n'),/OpenCode CLI|optional local|choose a project/i);
});

test('missing Herdr can be deferred and read-only checks never open the guide',async()=>{
 for(const args of [[],['--check']]){
  const output=[];
  await guidedSetup(args,{inspectRuntime:async()=>({herdr:null,agents:null,providers:[]}),
   ask:args.length?()=>assert.fail('unexpected prompt'):scripted(['0']),
   write:line=>output.push(line),openGuide:()=>assert.fail('unexpected browser'),
   run:()=>assert.fail('unexpected external change')});
  assert.match(output.join('\n'),args.length?/"herdr_detected": false/:/Resume with multivision init/);
 }
});

test('verified Herdr install requires separate consent and does not wait for server startup',async()=>{
 for(const approval of ['n','y']){
  let installs=0;
  const release={version:'0.9.5',sha256:'a'.repeat(64)}, output=[];
  const options=approval==='y'?['1','y']:['1','n','0'];
  const ask=async()=>options.shift()??null;
  await guidedSetup([],{ask,write:line=>output.push(line),
   readRelease:async()=>release,openGuide:()=>assert.fail('unexpected browser'),
   installRelease:async r=>{assert.equal(r,release);installs++;return {version:r.version,directory:'test-folder'};},
   inspectRuntime:async()=>({herdr:installs?'herdr.exe':null,agents:null,providers:[]}),
   run:()=>assert.fail('unexpected integration change')});
  assert.ok(output.includes('  The archive checksum will be verified (SHA-256).'));
  assert.match(output.join('\n'),/Herdr TUI 0.9.5.*Windows x64/);
  if(approval==='y')assert.equal(output.filter(line=>line.startsWith('[OK] Herdr')).length,1);
  assert.equal(installs,approval==='y'?1:0);
  assert.match(output.join('\n'),approval==='y'?/Server connection unverified/:/Skipped.*Herdr installation/);
 }
});

test('wizard connects only a chosen compatible CLI after explicit review',async()=>{
 const output=[],calls=[];
 await guidedSetup([],{
  inspectRuntime:async()=>discovered(calls.length?'current':'not installed'),
  ask:scripted(['1','y']),write:line=>output.push(line),
  run:async(file,args)=>calls.push([file,args]),lock:async action=>action(),idle:async()=>{}
 });
 assert.deepEqual(calls,[['herdr.exe',['integration','install','codex']]]);
 assert.match(output.join('\n'),/Codex CLI connected to Herdr/);
 assert.doesNotMatch(output.join('\n'),/after choosing a project|Agent assignments/);
});

test('wizard skips without approval and refuses to change Herdr integration with open agents',async()=>{
 for(const [answers,agents] of [[['1','n'],0],[['1','y'],1],[[''],0]]) {
  await guidedSetup([],{
   inspectRuntime:async()=>discovered('not installed',agents),
   ask:scripted(answers),write:()=>{},run:()=>assert.fail('unexpected external change'),
   lock:async action=>action(),idle:async()=>{}
  });
 }
 assert.deepEqual(select('2,2,1',discovered().providers),['opencode','codex']);
 assert.throws(()=>select('3',discovered().providers),/listed CLI numbers/);
});

test('wizard offers Codex owner connection separately, even when Herdr is not running',async()=>{
 for(const consent of ['n','y']){
  const output=[],prompts=[],calls=[];
  await guidedSetup([],{
   inspectRuntime:async()=>discovered('current',null),
   ask:async prompt=>{prompts.push(prompt);return consent;},
   write:line=>output.push(line),run:()=>assert.fail('should not start Herdr'),
   connectCodex:async()=>{calls.push('connect');return {changed:true};}
  });
  assert.deepEqual(prompts,['Review MultiVision MCP and session hooks in Codex? [y/N] ']);
  assert.deepEqual(calls,consent==='y'?['connect']:[]);
  assert.doesNotMatch(output.join('\n'),/OpenCode|choosing a project/);
  assert.match(output.join('\n'),/Codex CLI 0.174.0/);
 }
});

test('detection uses versions and status without reading or assigning roles',async()=>{
 const result=await inspect({
  find:()=>'/bin/herdr.exe',codex:()=>'/bin/codex.exe',openCode:()=>({path:'/bin/opencode.exe'}),
  run:async(file,args)=>{
   if(file.endsWith('codex.exe'))return 'codex-cli 0.174.0';
   if(file.endsWith('opencode.exe'))return '2.5.0';
   return args[0]==='agent'?JSON.stringify({result:{agents:[]}}):'codex: current (5)\nopencode: current (5)';
  }
 });
 assert.equal(result.agents,0);
 assert.equal(result.providers[0].supported,true);
 assert.equal(result.providers[1].supported,false);
 assert.equal(result.providers[1].integrationSupported,true,'Native 2.5.0 integration does not enable general managed capability');
});

test('OpenCode demo accepts only loopback, and cancellation does not write',async()=>{
 for(const url of ['https://127.0.0.1:11434/v1','http://example.test:11434/v1','http://127.0.0.1:11434/v1?x=1','http://127.0.0.1:11434/admin'])
  assert.throws(()=>localEndpoint(url),/local endpoint/);
 await setupOpenCode([],{
  find:()=>({path:'opencode.exe'}),run:async()=> '1.19.6',
  ask:scripted(['1','http://127.0.0.1:11434/v1','1','n']),
  read:async()=>({data:[{id:'qwen3:1.7b'}]}),write:()=>{},save:()=>assert.fail('unexpected profile write')
 });
});

test('existing-model demo writes an isolated provider config without choosing an agent',async t=>{
 const data=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-demo-')));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const existing=path.join(data,'organization.json');
 fs.writeFileSync(existing,'preserve');
 const endpoint='http://127.0.0.1:11434/v1',model='qwen3:1.7b';
 await setupOpenCode([],{
  find:()=>({path:'opencode.exe'}),run:async()=> '1.19.6',
  ask:scripted(['1',endpoint,'1','y']),
  read:async url=>{assert.equal(url,endpoint+'/models');return {data:[{id:model}]};},
  write:()=>{},save:(e,m)=>saveProfile(e,m,data)
 });
 const out=path.join(data,'opencode-demo','config','opencode','opencode.json');
 const cfg=JSON.parse(fs.readFileSync(out,'utf8'));
 assert.equal(cfg.provider['multivision-local'].options.baseURL,endpoint);
 assert.equal(Object.hasOwn(cfg,'model'),false);
 assert.equal(Object.hasOwn(cfg,'agents'),false);
 assert.equal(fs.readFileSync(existing,'utf8'),'preserve');
 assert.doesNotThrow(()=>saveProfile(endpoint,model,data));
 assert.throws(()=>saveProfile(endpoint,'different',data),/not overwritten/);
});

test('model download is opt-in and mismatched downloads never create a profile',async()=>{
 for(const [choice,pullCount,existing] of [['n',0,false],['y',1,false],['y',0,true]]){
  const calls=[];
  const run=async()=> '1.19.6';
  const invoke=()=>setupOpenCode([],{
   find:()=>({path:'opencode.exe'}),findOllama:()=> 'ollama.exe',run,pull:async(file,model)=>calls.push([file,['pull',model]]),
   ask:scripted(['2',choice]),write:()=>{},save:()=>assert.fail('unexpected profile write'),
   read:async()=>({models:existing||calls.length?[{name:'qwen3:1.7b',digest:'not the reviewed digest'}]:[]})
  });
  if(choice==='y')await assert.rejects(invoke(),/digest/);else await invoke();
  assert.equal(calls.length,pullCount);
  if(pullCount)assert.deepEqual(calls[0],['ollama.exe',['pull','qwen3:1.7b']]);
 }
});

test('default wizard connection resolves the real lifecycle module, not an injected replacement',async t=>{
 const lifecycle=require('../src/setup/setup-lifecycle.cjs'), calls=[], output=[];
 const run=lifecycle.run;
 t.after(()=>{lifecycle.run=run;});
 lifecycle.run=async (...args)=>{calls.push(args);return {changed:true};};
 await guidedSetup([],{
  inspectRuntime:async()=>discovered('current',0),ask:scripted(['y']),write:line=>output.push(line)
 });
 assert.deepEqual(calls,[['setup',['connect','--apply']]]);
 assert.match(output.join('\n'),/now registered in Codex/);
});

test('automatic guided setup distinguishes cancellation and a failed chosen connection',async()=>{
 const fixture=()=>discovered('current',null);
 const cancelled=await guidedSetup([],{openingDashboard:true,inspectRuntime:async()=>fixture(),ask:async()=>null,write:()=>{},connectCodex:()=>assert.fail('cancelled')});
 assert.deepEqual(cancelled,{completed:false});
 const failed=await guidedSetup([],{openingDashboard:true,inspectRuntime:async()=>fixture(),ask:async()=>'y',write:()=>{},connectCodex:async()=>{throw Error('fixture failure')}});
 assert.deepEqual(failed,{completed:false});
 const declined=await guidedSetup([],{openingDashboard:true,inspectRuntime:async()=>fixture(),ask:async()=>'n',write:()=>{},connectCodex:()=>assert.fail('declined')});
 assert.deepEqual(declined,{completed:true});
});

test('init skips Codex review only when both owner records are current',async()=>{
 for(const state of [{mcp:'owned',hooks:'owned'},{mcp:'outdated',hooks:'owned'},{mcp:'owned',hooks:'installed_copy'},null]){
  const output=[],prompts=[];
  const result=await guidedSetup([],{
   inspectRuntime:async()=>discovered('current'),
   inspectConnection:async()=>{if(!state)throw Error('unavailable');return state;},
   ask:async prompt=>{prompts.push(prompt);return 'n';},write:text=>output.push(text),
   connectCodex:()=>assert.fail('No approval')
  });
  const current=state?.mcp==='owned'&&state.hooks==='owned';
  assert.equal(prompts.length,current?0:1);
  assert.match(output.join('\n'),current?/hooks are current/:/Skipped.*Codex/);
  assert.equal(result.completed,true);
 }
});

test('OpenCode-only setup shows its version and preserves the integration opt-in',async()=>{
 const output=[],prompts=[];
 const provider={...discovered().providers[1],integration:'outdated'};
 await guidedSetup([],{
  inspectRuntime:async()=>({...discovered(),providers:[provider]}),
  inspectConnection:()=>assert.fail('No Codex inspection'),
  ask:async prompt=>{prompts.push(prompt);return '';},write:text=>output.push(text),
  run:()=>assert.fail('No approval')
 });
 assert.equal(prompts.length,1);
 assert.match(output.join('\n'),/OpenCode CLI 1.19.6 \(outdated\)/);
 assert.doesNotMatch(output.join('\n'),/Codex|MM       MM/);
});

test('first-run transcript preserves release review and scopes later cancellation to Codex',async()=>{
 const {runGuidedInit}=require('../src/setup/first-run.cjs');
 const lines=[],release={version:'0.9.5',sha256:'b'.repeat(64)};
 let installed=false;
 const answers=['1','y','y'];
 const completed=await runGuidedInit([],{
  c:{config:()=>({projects:[]})},openingDashboard:true,write:text=>lines.push(text),
  guidedSetup:args=>guidedSetup(args,{
   inspectRuntime:async()=>installed?discovered('current',null):{herdr:null},
   readRelease:async()=>release,installRelease:async r=>{assert.equal(r,release);installed=true;return r;},
   write:text=>lines.push(text),ask:async prompt=>{lines.push(prompt);return answers.shift();},
   connectCodex:async()=>({changed:false,cancelled:true})
  })
 });
 assert.equal(completed,false);
 assert.match(lines.join('\n'),/Windows x64.*\n  The archive checksum will be verified \(SHA-256\)[\s\S]*PATH[\s\S]*Download, verify and install Herdr\? \[y\/N\][\s\S]*0.9.5 installed[\s\S]*Codex settings were unchanged[\s\S]*Resume/);
 assert.doesNotMatch(lines.join('\n'),/Nothing changed|Opening the dashboard|\[Ready\]/);
});

test('init --check is JSON only and never inspects owner connection settings',async()=>{
 const lines=[];
 await guidedSetup(['--check'],{inspectRuntime:async()=>discovered('current'),write:text=>lines.push(text),
  ask:()=>assert.fail('Unexpected prompt'),inspectConnection:()=>assert.fail('Unexpected inspection')});
 assert.equal(lines.length,1);
 assert.deepEqual(JSON.parse(lines[0]),{herdr_detected:true,herdr_reachable:true,clis:discovered('current').providers,node_compatibility:require('../src/setup/node-version-policy.cjs').assessNodeVersion('v24.24.0')});
});

test('first install offers verified offline integrations without starting Herdr',async()=>{
 const calls=[],prompts=[],output=[];
 const snapshot=()=>({...discovered(calls.length?'current':'not installed',null),offlineIdle:true});
 const result=await guidedSetup([],{
  inspectRuntime:async()=>snapshot(),ask:async prompt=>{prompts.push(prompt);return ['1','y','n'][prompts.length-1];},
  write:line=>output.push(line),run:async(file,args)=>calls.push([file,args]),lock:async fn=>fn(),idle:async()=>{}
 });
 assert.deepEqual(calls,[['herdr.exe',['integration','install','codex']]]);
 assert.match(output.join('\n'),/Codex CLI connected to Herdr/);
 assert.equal(result.completed,true);
});

test('offline integration requires verified stopped default and no running named sessions',async()=>{
 for(const mode of ['stopped','named-running','unknown','wrong-endpoint','malformed']){
  const socket='C:\\Fixture\\herdr.sock';
  const result=await inspect({
   find:()=> 'herdr.exe',codex:()=> 'codex.exe',openCode:()=>null,
   run:async(file,args)=>{
    if(file==='codex.exe')return 'codex-cli 0.180.0';
    if(args[0]==='integration')return 'codex: not installed';
    if(args[0]==='agent')throw Error('offline');
    if(args[0]==='status')return JSON.stringify({status:mode==='unknown'?'unknown':'not_running',running:false,socket});
    if(args[0]==='session')return JSON.stringify({sessions:[{name:'default',default:true,running:false,socket_path:mode==='wrong-endpoint'?'C:\\Other\\herdr.sock':socket},{name:'test',default:false,running:mode==='named-running'?true:mode==='malformed'?null:false,socket_path:'C:\\Fixture\\sessions\\test\\herdr.sock'}]});
    throw Error('unexpected command');
   }
  });
  assert.equal(result.agents,null);
  assert.equal(result.offlineIdle,mode==='stopped',mode);
 }
});

test('offline setup refuses an integration when its idle evidence changes after consent',async()=>{
 let inspections=0;
 const result=await guidedSetup([],{
  inspectRuntime:async()=>({...discovered('not installed',null),offlineIdle:++inspections===1}),
  ask:scripted(['1','y','n']),write:()=>{},run:()=>assert.fail('must not mutate'),
  lock:async fn=>fn(),idle:async()=>{}
 });
 assert.equal(result.completed,false);
});

test('unverified Herdr inventory explains why integration was deferred',async()=>{
 const lines=[];
 await guidedSetup([],{
  inspectRuntime:async()=>discovered('not installed',null),
  ask:scripted(['n']),write:line=>lines.push(line),run:()=>assert.fail('must not mutate')
 });
 assert.match(lines.join('\n'),/Herdr integrations deferred/);
 assert.match(lines.join('\n'),/multivision init/);
});

test('fresh owner wizard preselects scoped Routine coordination only after review',async()=>{
 for(const [answer,expected] of [['',true],['y',true],['n',false],[null,null]]){
  const prompts=[],lines=[];
  const result=await guidedSetup([],{reviewApprovalDefault:true,inspectRuntime:async()=>discovered('current'),inspectConnection:async()=>({mcp:'owned',hooks:'owned'}),
   ask:async prompt=>{prompts.push(prompt);return answer;},write:text=>lines.push(text)});
  assert.equal(result.completed,expected!==null);
  if(expected!==null)assert.equal(result.routineCoordination,expected);
  assert.match(prompts.at(-1),/\[Y\/n\]/);
  assert.match(lines.join('\n'),/native.*manual/i);
 }
});
