'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');

const {ROOT,DATA_DIR,LOCAL_CONFIG_PATH,STATE_PATH}=require('./data-paths.cjs');
let CONFIG_PATH = path.resolve(process.env.HSO_CONFIG || (fs.existsSync(LOCAL_CONFIG_PATH) ? LOCAL_CONFIG_PATH : path.join(ROOT, 'organization.json')));
const ISO = () => new Date().toISOString();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const clone = data => JSON.parse(JSON.stringify(data));
function sessionTag(sessionId) { return crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 10); }
function assertSessionId(id) { if (typeof id !== 'string' || !/^[A-Za-z0-9_:.\-]{8,128}$/.test(id)) throw new Error('session_id must be the session ID from the Codex SessionStart hook'); }
function assertRole(role) {if (!config().agents.some(a=>a.role===role)) throw new Error('Invalid role: ' + role);}
const {createOrganizationConfig}=require('./config/organization-config.cjs');
let organization=createOrganizationConfig(CONFIG_PATH);
const coordinatorContext=new (require('node:async_hooks').AsyncLocalStorage)();
const config=()=>{const raw=organization.config(),task=coordinatorContext.getStore();return task?require('./config/task-coordinator.cjs').forTask(raw,task):raw;};
const withTaskCoordinator=(task,fn)=>task?.directoryCoordinatorRole?coordinatorContext.run(task,fn):fn();
const isTaskCoordinatorBound=task=>coordinatorContext.getStore()?.id===task?.id;
const projectForKey=key=>organization.projectForKey(key);
const roleForName=role=>{const a=config().agents.find(x=>x.role===role);if(!a)throw Error('Missing role config: '+role);return a;};
function selectPrivateConfig(){
 if(process.env.HSO_CONFIG)throw new Error('An explicit organization override is already selected.');
 const next=createOrganizationConfig(LOCAL_CONFIG_PATH);
 if(next.config().useModelOverrides!==true)return false;
 organization=next;
 CONFIG_PATH=LOCAL_CONFIG_PATH;
 return true;
}
function pendingEndPath(id){return path.join(DATA_DIR,'end-'+sessionTag(id)+'.pending');}
function applyPendingEnds(state){
 for(const s of Object.values(state.sessions||{})){
  const marker=pendingEndPath(s.id);
  if(!fs.existsSync(marker))continue;
  const source=fs.readFileSync(marker,'utf8').trim();
  if(source==='hook-background'){
   s.parentEndedAt=s.parentEndedAt||ISO();s.detachedAt=s.detachedAt||ISO();
   if(!(s.tasks||[]).some(t=>t.background&&['queued','starting','running','awaiting_report'].includes(t.state)&&!t.cancelRequestedAt)&&!s.endRequestedAt){
    s.endRequestedAt=ISO();s.status='ending';
   }
   continue;
  }
  if(source==='hook'&&!s.parentEndedAt)s.parentEndedAt=ISO();
  if(!s.endRequestedAt){
   s.endRequestedAt=ISO();s.status='ending';
   for(const t of s.tasks||[])if(['queued','awaiting_owner_approval'].includes(t.state)){
    t.state='cancelled';t.error='Parent Codex session ended before starting';
   }
  }
 }
}
const {readState,withState,withStateLock}=require('./state-repository.cjs').createStateRepository({
 applyPendingEnds,
 beforeWrite:st=>require('./tasks/task-milestones.cjs').syncTrackedTasks(st,ISO())
});
const {runCommand}=require('./process-command.cjs');
async function herdr(args,opt={}) {
 const mock=process.env.HSO_MOCK_HERDR;
 const raw = mock ? await runCommand(process.execPath,[mock,...args],opt) : await runCommand(process.env.HSO_HERDR_BIN||'herdr',args,opt);
 if(opt.allowV2Action===true&&!raw.trim()&&(
  args[0]==='pane'&&args[1]==='run'||
  args[0]==='agent'&&args[1]==='send-keys'&&args[3]==='ctrl+d'||
  args[0]==='agent'&&args[1]==='start'&&args.includes('--standalone')&&args.includes('--session')))
  return {result:{type:'v2_input_acknowledged'}};
 return decodeHerdrResponse(raw,args,opt.allowEmpty===true);
}
function decodeHerdrResponse(raw,args,allowEmpty=false){
 // Display-only CLI commands may acknowledge success with exit code 0 and no
 // stdout. Never accept empty identity, topology, startup or prompt responses.
 if(allowEmpty&&!raw.trim()&&args[0]==='pane'&&['rename','report-metadata'].includes(args[1]))
  return {result:{type:'display_update_accepted'}};
 try{return JSON.parse(raw);}catch{throw new Error(`Herdr ${args.slice(0,2).join(' ')} did not return JSON: `+raw.slice(0,200));}
}
async function readHerdrAgent(name,source='recent-unwrapped',lines=150,options={}) {
  const args=['agent','read',name,'--source',source,'--lines',String(lines)];
  const mock=process.env.HSO_MOCK_HERDR;
  return mock ? runCommand(process.execPath,[mock,...args],options) : runCommand(process.env.HSO_HERDR_BIN||'herdr',args,options);
}
async function readHerdrPane(paneId,source='recent-unwrapped',lines=150,options={}){
 const args=['pane','read',paneId,'--source',source,'--lines',String(lines)];
 const mock=process.env.HSO_MOCK_HERDR;
 return mock?runCommand(process.execPath,[mock,...args],options):runCommand(process.env.HSO_HERDR_BIN||'herdr',args,options);
}
// Compatibility entrypoint; harness-specific argument translation is in the adapter.
function modelArgs(role){return require('./agent-adapters.cjs').forRole(role).modelArgs(role);}
function roleInstructionParts(role){
 assertRole(role);
 const agent=roleForName(role),root=fs.realpathSync(path.join(ROOT,'roles')),file=fs.realpathSync(path.join(root,agent.instructions||role+'.md'));
 if(!file.startsWith(root+path.sep))throw new Error('Instructions must stay within roles directory');
 return {coreInstructions:fs.readFileSync(file,'utf8'),guidance:agent.guidance||''};
}
function ownerGuidanceText(guidance){return guidance?'Owner instructions within the approved role and task scope:\n'+guidance:'';}
function roleText(role){
 const {coreInstructions,guidance}=roleInstructionParts(role);
 return guidance?coreInstructions+'\n\n'+ownerGuidanceText(guidance):coreInstructions;
}
function interactiveBlocker(screen){
 const text=String(screen||'').replace(/\s+/g,' ');
 if(/Approaching rate limits|Switch to gpt-|Keep current model|use existing model|choose a model|select a model/i.test(text))return 'model_choice';
 if(/would you like to run the following command|permission request|allow command\?|Do you trust the contents|Trust this folder\?/i.test(text))return 'approval_or_trust';
 return null;
}
function appendLog(event,details){fs.mkdirSync(DATA_DIR,{recursive:true});fs.appendFileSync(path.join(DATA_DIR,'events.jsonl'),JSON.stringify({at:ISO(),event,details})+'\n');}
function runnerActive(pid) {if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}
function spawnRunner(sessionId,forceSweep=false,runnerEnv={}) {
 const args=[path.join(ROOT,'src','runner.cjs'),forceSweep?'sweep':'run'];
 if(sessionId)args.push(sessionId);
 const child=spawn(process.execPath,args,{detached:true,windowsHide:true,stdio:'ignore',env:{...process.env,...runnerEnv}});child.unref();return child.pid;
}

function capabilityToken(sessionId) {
  assertSessionId(sessionId);
  if(require('./client-auth.cjs').reserved(sessionId))throw new Error('Local MCP client credentials cannot be issued through Codex SessionStart');
  fs.mkdirSync(DATA_DIR,{recursive:true});
  const keyPath=path.join(DATA_DIR,'capability.key');
  try {const handle=fs.openSync(keyPath,'wx',0o600);try{fs.writeFileSync(handle,crypto.randomBytes(32));}finally{fs.closeSync(handle);}}
  catch(e){if(e.code!=='EEXIST')throw e;}
  const key=fs.readFileSync(keyPath);
  if(key.length!==32)throw new Error('Capability key corrupted; stop and inspect data directory');
  return crypto.createHmac('sha256',key).update(sessionId).digest('hex');
}
// Owner context is derived from the local OS user, not from MCP arguments.
function localOwnerId(){
 const info=os.userInfo();
 return crypto.createHash('sha256').update(process.platform+'|'+info.username+'|'+os.homedir()).digest('hex');
}
function verifyCapability(sessionId, token) {
  assertSessionId(sessionId);
  if(typeof token!=='string' || !/^[a-f0-9]{64}$/.test(token))throw new Error('Missing or invalid session_token: use the token injected by SessionStart');
  const expected=Buffer.from(capabilityToken(sessionId),'hex');
  if(!crypto.timingSafeEqual(expected,Buffer.from(token,'hex')))throw new Error('Session token does not match this conversation; refusing cross-session access');
}

function shortSafe(text,max=600){return String(text||'').replace(/\u0000/g,'').slice(0,max);}
module.exports={ROOT,DATA_DIR,LOCAL_CONFIG_PATH,get CONFIG_PATH(){return CONFIG_PATH;},selectPrivateConfig,withTaskCoordinator,isTaskCoordinatorBound,STATE_PATH,ISO,sleep,sessionTag,assertSessionId,assertRole,config,projectForKey,roleForName,readState,withState,withStateLock,runCommand,herdr,decodeHerdrResponse,readHerdrAgent,readHerdrPane,modelArgs,roleText,roleInstructionParts,ownerGuidanceText,interactiveBlocker,appendLog,runnerActive,spawnRunner,capabilityToken,verifyCapability,localOwnerId,shortSafe,pendingEndPath};
