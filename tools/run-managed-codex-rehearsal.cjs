'use strict';
// Local one-shot rehearsal. Explicit isolated Codex login, no existing project
// files, no normal-state writes or broad tool approvals.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process'),{setTimeout:sleep}=require('node:timers/promises');
const source=p.resolve(__dirname,'..'),model='gpt-6-luna';
const exactHome='mv-codex-isolated-9f9b74fc526e30c725c4df58';
const home=p.join(fs.realpathSync.native(os.tmpdir()),exactHome);
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const env={...process.env};
for(const key of Object.keys(env))if(/^(HERDR_|HSO_|CODEX_THREAD_ID$|OPENAI_API_KEY$|OPENAI_BASE_URL$|CODEX_API_BASE_URL$)/i.test(key))delete env[key];
env.CODEX_HOME=home;
const exe=String(env.PATH||env.Path||'').split(p.delimiter).filter(Boolean).map(d=>p.resolve(d,'herdr.exe')).find(x=>{try{return fs.statSync(x).isFile()}catch{return false}});
const codex=String(env.PATH||env.Path||'').split(p.delimiter).filter(Boolean).map(d=>p.resolve(d,'codex.exe')).find(x=>{try{return fs.statSync(x).isFile()}catch{return false}});
const privateDir=require('../src/client-auth.cjs').createPrivateWindowsDirectory;
const equal=(a,b)=>a.toLowerCase()===b.toLowerCase();
function command(args,cwd,settings=env){const r=spawnSync(exe,args,{cwd,env:settings,encoding:'utf8',windowsHide:true,timeout:9000,maxBuffer:256*1024});return {status:r.status,output:r.stdout||''};}
const {verifyNative}=require('../src/evidence/managed-codex-proof.cjs');
async function main(){
 if(process.argv.length!==3||process.argv[2]!=='--run'||process.platform!=='win32'||!exe||!codex||!equal(fs.realpathSync.native(home),home))throw Error('Reviewed isolated test home not available');
 const login=spawnSync(codex,['login','status'],{cwd:home,env,encoding:'utf8',windowsHide:true,timeout:20000});
 if(login.status!==0)throw Error('Isolated Codex login required');
 const configFile=p.join(home,'config.toml');
 if(fs.existsSync(configFile))throw Error('Isolated Codex config already exists; review before another attempt');
 const root=p.join(fs.realpathSync.native(os.tmpdir()),'mv-managed-ceo-'+crypto.randomBytes(12).toString('hex'));
 privateDir(root);
 const project=p.join(root,'mv-managed-codex-'+crypto.randomBytes(12).toString('hex')),state=p.join(root,'state'),config=p.join(root,'organization.json'),conf=p.join(root,'herdr.toml'),session='mv-codex-check-'+crypto.randomBytes(5).toString('hex');
 fs.mkdirSync(project);fs.mkdirSync(state);
 const marker='MV-'+crypto.randomBytes(12).toString('hex').toUpperCase(),probe=p.join(project,'probe.txt'),bytes=marker+'\n',hash=sha(bytes);
 fs.writeFileSync(probe,bytes,{flag:'wx'});
 const fixed=require.resolve('../src/setup/managed-codex-fixture.cjs');
 const toml=['model_provider = "openai"','sandbox_mode = "read-only"','approval_policy = "never"','web_search = "disabled"','project_doc_max_bytes = 0','check_for_update_on_startup = false','[features]','shell_tool = false','hooks = false','apps = false','plugins = false','image_generation = false','memories = false','multi_agent_v2 = false','[mcp_servers.mvread]','command = '+JSON.stringify(process.execPath),'args = '+JSON.stringify([fixed,project,hash,p.join(state,'state.json')]),'enabled = true','required = true','enabled_tools = ["read_fixture"]','[mcp_servers.mvread.tools.read_fixture]','approval_mode = "approve"',''].join('\n');
 // Only the freshly created test home, never the normal ~/.codex config.
 fs.writeFileSync(configFile,toml,{flag:'wx'});
 const defaults=command(['--default-config'],root);
 if(defaults.status!==0||!defaults.output.trim())throw Error('Herdr default config unavailable');
 fs.writeFileSync(conf,defaults.output,{flag:'wx'});
 const cfg=JSON.parse(fs.readFileSync(p.join(source,'examples','organization.example.json'),'utf8'));
 cfg.projects=[{key:'codex-probe',path:project}];cfg.useModelOverrides=true;cfg.maxActiveSpecialists=2;
 cfg.agents=[{role:'ceo',harness:'codex',model,effort:'low',instructions:'ceo.md',permissionProfile:'ceo',appsEnabled:false,ceoBrokerMcp:true,ceoBrokerRoutineApprovals:true,mcpSelectionOnly:true,mcpServers:{}},
 {role:'notetaker',harness:'codex',model,effort:'low',instructions:'notetaker.md',permissionProfile:'note-taker',appsEnabled:false,mcpSelectionOnly:true,mcpServers:{mvread:true}}];
 fs.writeFileSync(config,JSON.stringify(cfg,null,2),{flag:'wx'});
 Object.assign(env,{HSO_HERDR_BIN:exe,HERDR_SESSION:session,HERDR_CONFIG_PATH:conf,HSO_CONFIG:config,HSO_DATA_DIR:state});
 const owned=s=>s.replaceAll('/','\\').includes('\\sessions\\'+session+'\\herdr.sock');
 const status=()=>command(['--session',session,'status','server'],root).output;
 const before=status();if(!owned(before)||!/status: not running/.test(before))throw Error('Separate endpoint not fresh');
 const server=spawn(exe,['--session',session,'server'],{cwd:root,env,windowsHide:true,stdio:'ignore'});
 let error=false;server.once('error',()=>error=true);server.unref();
 let proof={passed:false,stage:'startup'};
 try{
  for(let i=0;i<18&&!error;i++){await sleep(350);if(/status: running/.test(status()))break;}
  const online=status();if(!owned(online)||!/status: running/.test(online))throw Error('Separate Herdr did not start');
  for(const k of Object.keys(process.env))if(/^(HERDR_|HSO_)/i.test(k))delete process.env[k];
  Object.assign(process.env,env);
  const clients=require('../src/client-auth.cjs'),manager=require('../src/manager.cjs'),common=require('../src/common.cjs');
  const {credential_file}=await clients.enroll('codex-probe','submit');
  const binding=clients.readCredential(credential_file);
  const payload={project_key:'codex-probe',goal:'Disposable read-only compatibility rehearsal. Use only scoped broker MCP to request notetaker, delegate exactly one assignment: call the mvread read_fixture tool once with no arguments, include its exact result as a standalone MARKER: line and the required assignment footer. Collect the actual worker report, release the owned worker and verify release receipt before final answer. Copy the worker marker into your final answer; do not guess the marker. No shell, files edits, other agents, retry, or other tools.',
   allow_file_edits:false,task_scope:{implementation:false,testing:false,required_roles:['notetaker']}};
  const request=await manager.requestTask(clients.authorize(binding,'multivision',payload),binding);
  const taskId=request.task_id;console.log('Isolated managed Codex rehearsal '+taskId);
  let last='',result,team;
  const deadline=Date.now()+200000;
  while(Date.now()<deadline){
   const sessions=Object.values(common.readState().sessions);team=sessions.find(s=>s.tasks?.some(t=>t.id===taskId));result=team?.tasks.find(t=>t.id===taskId);
   if(!result)throw Error('Missing exact task');
   const current=result.state+' / '+(result.assignmentResults?.notetaker?.outcome||result.delegations?.notetaker||'waiting');
   if(current!==last){console.log(current);last=current;}
   if(['reported','completed','incomplete','needs_attention','failed','cancelled'].includes(result.state))break;
   await sleep(1100);
  }
  proof=result&&['reported','completed'].includes(result.state)?verifyNative(team,result,marker,home):
   {passed:false,stage:result?.state||'timeout',startupFailure:/agent start failed/.test(result?.error||'')};
  if(fs.readdirSync(project).join(',')!=='probe.txt'||fs.readFileSync(probe,'utf8')!==bytes)proof={passed:false,stage:'fixture-changed'};
 }finally{
  const current=status();if(!owned(current))throw Error('Separate endpoint ownership changed');
  if(/status: running/.test(current)){command(['--session',session,'server','stop'],root);await require('../src/setup/ceo-rehearsal.cjs').waitForOwnedStop(status,owned);}
 }
 console.log(JSON.stringify(proof));return proof.passed;
}
main().then(pass=>process.exitCode=pass?0:1).catch(e=>{console.log(JSON.stringify({passed:false,stage:'rehearsal-error',errorCategory:String(e.message||'').slice(0,110)}));process.exitCode=1;});
