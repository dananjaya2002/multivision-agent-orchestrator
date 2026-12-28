'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {findOpenCode}=require('../src/runtimes/opencode-executable.cjs');
const {runLocalAi}=require('../src/runtimes/local-ai-cli.cjs');
function temp(t){
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv local ai ')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return dir;
}

test('finds native OpenCode on PATH or in the npm package beside the Windows shim',t=>{
 const dir=temp(t);
 const direct=path.join(dir,'direct.exe'),shim=path.join(dir,'opencode.cmd');
 const pkg=path.join(dir,'node_modules','opencode-ai'),bin=path.join(pkg,'bin','opencode.exe');
 fs.mkdirSync(path.dirname(bin),{recursive:true});
 fs.writeFileSync(shim,'untrusted contents are never interpreted');
 fs.writeFileSync(bin,'fixture');
 fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'opencode-ai'}));
 assert.deepEqual(findOpenCode({platform:'win32',find:([name])=>name==='opencode.exe'?direct:shim}),{path:direct,source:'PATH'});
 const options={platform:'win32',localAppData:dir,find:([name])=>name==='opencode.cmd'?shim:null};
 assert.deepEqual(findOpenCode(options),{path:fs.realpathSync(bin),source:'npm'});
 fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'other'}));
 assert.equal(findOpenCode(options),null);
 assert.equal(findOpenCode({...options,platform:'linux'}),null);
 assert.equal(findOpenCode({platform:'win32',localAppData:dir,find:()=>'.\\relative.exe'}),null);
 const installed=path.join(dir,'Programs','OpenCode-v2.5.0','bin','opencode.exe');
 fs.mkdirSync(path.dirname(installed),{recursive:true});fs.writeFileSync(installed,'fixture v2');
 assert.deepEqual(findOpenCode(options),{path:installed,source:'installed-v2'});
});

test('status separates managed version and local models, and neither status nor list launches anything',async()=>{
 const out=[],bin=path.resolve('opencode.exe');
 const deps={
  models:async()=>[{id:'local/qwen',name:'Qwen'}],find:()=>({path:bin,source:'npm'}),
  version:async()=> '1.17.12',write:line=>out.push(line),
  docker:()=>assert.fail('Docker must not run'),spawnInTerminal:()=>assert.fail('OpenCode must not launch')
 };
 assert.equal(await runLocalAi(['status'],deps),0);
 assert.match(out.join('\n'),/1\.17\.12 \(npm\)/);
 assert.match(out.join('\n'),/1\.18\.29/);
 assert.match(out.join('\n'),/models online: 1/);
 out.length=0;
 await runLocalAi(['models'],deps);
 assert.deepEqual(out,['local/qwen  Qwen']);
});

test('run requires an interactive owner and launches only the chosen reported model',async()=>{
 const calls=[],bin=path.resolve('opencode.exe'),cwd=path.resolve('project');
 const deps={stdin:{isTTY:true},stdout:{isTTY:true},env:{HSO_CLIENT_CREDENTIAL_FILE:'not-for-child'},cwd,
  models:async()=>[{id:'local/qwen',name:'Qwen'}],find:()=>({path:bin,source:'PATH'}),
  version:async()=> '1.17.12',question:async()=> '1',write:()=>{},spawnInTerminal:async(...args)=>{calls.push(args);return 4;}
 };
 assert.equal(await runLocalAi(['run'],deps),4);
 assert.deepEqual(calls,[[bin,['--model','local/qwen'],{cwd,env:{},windowsHide:false}]]);
 await assert.rejects(runLocalAi(['run','remote/other'],deps),/exact local model ID/);
 await assert.rejects(runLocalAi(['run'],{...deps,stdin:{isTTY:false}}),/interactive owner/);
 await assert.rejects(runLocalAi(['run'],{...deps,env:{HERDR_ENV:'1'}}),/outside Herdr/);
 await assert.rejects(runLocalAi(['run'],{...deps,models:async()=>[]}),/No configured local model is online/);
 assert.equal(await runLocalAi(['run'],{...deps,question:async()=>''}),0);
 assert.equal(calls.length,1);
});

test('start previews by default and applies only to an explicit local Docker endpoint',async t=>{
 const dir=temp(t),file=path.join(dir,'compose file.yml'),bin=path.join(dir,'docker.exe');
 fs.writeFileSync(file,'services: {}');
 const calls=[],prompts=[];
 const deps={stdin:{isTTY:true},stdout:{isTTY:true},env:{DOCKER_CONTEXT:'desktop-linux'},write:()=>{},
  docker:()=>bin,dockerEndpoint:async()=> 'npipe:////./pipe/dockerDesktopLinuxEngine',
  question:async p=>{prompts.push(p);return 'y';},spawnInTerminal:async(...args)=>{calls.push(args);return 0;}
 };
 assert.equal(await runLocalAi(['start',file,'laptop-llama'],deps),0);
 assert.equal(calls.length,0);
 await assert.rejects(runLocalAi(['start',file,'laptop-llama','--apply'],{...deps,dockerEndpoint:async()=> 'ssh://remote'}),/local Docker engine/);
 assert.equal(prompts.length,0);
 assert.equal(await runLocalAi(['start',file,'laptop-llama','--apply'],{...deps,question:async()=>''}),0);
 assert.equal(calls.length,0);
 assert.equal(await runLocalAi(['start',file,'laptop-llama','--apply'],deps),0);
 assert.deepEqual(calls,[[bin,['--host','npipe:////./pipe/dockerDesktopLinuxEngine','compose','--file',fs.realpathSync(file),'start','laptop-llama'],{cwd:fs.realpathSync(dir),env:{},windowsHide:true}]]);
 assert.equal(prompts.length,1);
});

test('v2 status distinguishes managed Windows reads and edits from standalone use',async t=>{
 const folder=temp(t),native=path.join(folder,'opencode.exe'),profile=path.join(folder,'isolated profile');
 fs.writeFileSync(native,'fake executable');fs.mkdirSync(profile);
 const config=path.join(profile,'config','opencode','opencode.json');
 const runs=[],lookups=[],ts=[];
 const deps={
   env:{HOME:'regular-home',USERPROFILE:'regular-home',OPENCODE_CONFIG:'regular-config',OPENCODE_SERVER_URL:'external',HSO_CLIENT_CREDENTIAL_FILE:'private'},
   stdin:{isTTY:true},stdout:{isTTY:true},version:async()=> 'opencode v2.5.0',
   find:()=>({path:native,source:'PATH'}),
   models:async opts=>{lookups.push(opts);return [{id:'local/qwen',name:'Qwen'}];},
   spawnInTerminal:async (...args)=>{runs.push(args);return 0;},write:x=>ts.push(x)
 };
 await runLocalAi(['status','--opencode',native],deps);
 assert.match(ts.join('\n'),/2\.5\.0 \(explicit\)/);
 assert.match(ts.join('\n'),/managed tasks support approved reads and Engineer edits on Windows/);
 assert.equal(require('../src/runtimes/opencode.cjs').validVersion('opencode v2.5.0'),false);
 await assert.rejects(runLocalAi(['run','local/qwen'],deps),/requires --profile/);
 assert.equal(runs.length,0);
 await runLocalAi(['run','local/qwen','--opencode',native,'--profile',profile],deps);
 assert.deepEqual(runs[0][1],['mini','--standalone','--model','local/qwen']);
 const env=runs[0][2].env;
 assert.equal(env.HOME,fs.realpathSync(profile));
 assert.equal(env.OPENCODE_CONFIG,config);
 assert.equal(env.OPENCODE_SERVER_URL,undefined);
 assert.equal(env.HSO_CLIENT_CREDENTIAL_FILE,undefined);
 assert.equal(lookups.at(-1).configFile,config);
});

test('v2 export identity rejects wrong roots, nested sessions, mixed rows and legacy exports',t=>{
 const cwd=temp(t),other=temp(t),id='ses_abc123',wrong='ses_xyz123';
 const {v2ExportArgs,inspectV2Export}=require('../src/runtimes/opencode-v2-session.cjs');
 const info={id,location:{directory:cwd}};
 const messages=[{id:'msg_readme1',type:'user'},{id:'msg_reply2',type:'assistant'}];
 const inspect=x=>inspectV2Export(JSON.stringify(x),id,cwd);
 assert.deepEqual(v2ExportArgs(id),['session','export',id,'--standalone']);
 assert.throws(()=>v2ExportArgs('--recent'),/explicit OpenCode session ID/);
 assert.deepEqual(inspect({info,messages}),{sessionId:id,directoryVerified:true,messageCount:2});
 assert.equal(inspect({info:{...info,id:wrong},messages}),null);
 assert.equal(inspect({info:{...info,parentID:wrong},messages}),null);
 assert.equal(inspect({info:{...info,location:{directory:other}},messages}),null);
 assert.equal(inspect({info:{id,directory:cwd},messages}),null);
 assert.equal(inspect({info,messages:[...messages,messages[0]]}),null);
 assert.equal(inspect({info,messages:[{...messages[0],sessionID:wrong}]}),null);
 assert.equal(inspect({info,messages:[{info:{id:'msg_v1abc0'},parts:[]}]}),null);
});

test('v2 no-tool proof binds the exact prompt, agent, model and successful final idle event',t=>{
 const cwd=temp(t),id='ses_abc123',model={providerID:'localtrial',id:'v2-fixture',variant:'default'};
 const text='Return a fixed marker.';
 const {createHash}=require('node:crypto');
 const {verifyV2NoToolTurn}=require('../src/runtimes/opencode-v2-session.cjs');
 const hash=createHash('sha256').update(text).digest('hex');
 const options={hash,model:'localtrial/v2-fixture',agent:'herdr-managed'};
 const data={
  info:{id,location:{directory:cwd},model,outcome:'succeeded',time:{idle:13}},
  messages:[
   {id:'msg_user123',type:'user',text,files:[],time:{created:10}},
   {id:'msg_asst123',type:'assistant',agent:'herdr-managed',model,finish:'stop',
    time:{created:11,completed:12},content:[{type:'text',text:'MV_V2_FIXTURE_OK'}]},
   {id:'msg_idle123',type:'idle',outcome:'succeeded',time:{created:13}}
  ]
 };
 const verify=(fixture=data,opts=options)=>verifyV2NoToolTurn(JSON.stringify(fixture),id,cwd,opts);
 assert.deepEqual(verify(),{text:'MV_V2_FIXTURE_OK',assistantId:'msg_asst123',completedAt:13});
 for(const differing of [{model:'localtrial/other'},{agent:'build'},{hash:'0'.repeat(64)}])
  assert.equal(verify(data,{...options,...differing}),null);
 for(const [row,changes] of [
  [0,{files:[{}]}],[1,{finish:'error'}],[1,{content:[{type:'tool'}]}],
  [1,{time:{created:11,completed:14}}],[2,{outcome:'failed'}]
 ]){
  const changed=structuredClone(data);Object.assign(changed.messages[row],changes);
  assert.equal(verify(changed),null);
 }
 const later=structuredClone(data);
 later.messages.push({id:'msg_user_new',type:'user',text:'Next turn',files:[],time:{created:14}});
 assert.equal(verify(later),null);
 assert.equal(verify(later,{...options,latest:false})?.text,'MV_V2_FIXTURE_OK');
 later.messages.at(-1).text=text;
 assert.equal(verify(later,{...options,latest:false}),null);
});
