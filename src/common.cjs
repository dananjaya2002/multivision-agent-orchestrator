'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');

const {ROOT,DATA_DIR,LOCAL_CONFIG_PATH,STATE_PATH}=require('./data-paths.cjs');
let CONFIG_PATH = path.resolve(process.env.HSO_CONFIG || (fs.existsSync(LOCAL_CONFIG_PATH) ? LOCAL_CONFIG_PATH : path.join(ROOT, 'organization.json')));
const {ISO,sleep}=require('./time.cjs');
const clone = data => JSON.parse(JSON.stringify(data));
const {sessionTag,assertSessionId}=require('./session-identity.cjs');
function assertRole(role) {if (!config().agents.some(a=>a.role===role)) throw new Error('Invalid role: ' + role);}
const {createOrganizationReader}=require('./config/organization-reader.cjs');
const createOrganizationConfig=configPath=>createOrganizationReader(configPath,id=>require('./agent-adapters.cjs').resolve(id));
let organization=createOrganizationConfig(CONFIG_PATH);
const coordinatorContext=new (require('node:async_hooks').AsyncLocalStorage)();
const rawConfig=()=>organization.config();
const config=()=>{const raw=rawConfig(),task=coordinatorContext.getStore();return task?require('./config/task-coordinator.cjs').forTask(raw,task):raw;};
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
const {herdr,decodeHerdrResponse,readHerdrAgent,readHerdrPane,interactiveBlocker}=require('./runtimes/herdr-transport.cjs');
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
function appendLog(event,details){fs.mkdirSync(DATA_DIR,{recursive:true});fs.appendFileSync(path.join(DATA_DIR,'events.jsonl'),JSON.stringify({at:ISO(),event,details})+'\n');}
function runnerActive(pid) {if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}
function spawnRunner(sessionId,forceSweep=false,runnerEnv={}) {
 const args=[path.join(ROOT,'src','runner.cjs'),forceSweep?'sweep':'run'];
 if(sessionId)args.push(sessionId);
 const child=spawn(process.execPath,args,{detached:true,windowsHide:true,stdio:'ignore',env:{...process.env,...runnerEnv}});child.unref();return child.pid;
}

function capabilityToken(sessionId) {
  assertSessionId(sessionId);
  if(require('./session-identity.cjs').reservedClientId(sessionId))throw new Error('Local MCP client credentials cannot be issued through Codex SessionStart');
  fs.mkdirSync(DATA_DIR,{recursive:true});
  const keyPath=path.join(DATA_DIR,'capability.key');
  try {const handle=fs.openSync(keyPath,'wx',0o600);try{fs.writeFileSync(handle,crypto.randomBytes(32));}finally{fs.closeSync(handle);}}
  catch(e){if(e.code!=='EEXIST')throw e;}
  const key=fs.readFileSync(keyPath);
  if(key.length!==32)throw new Error('Capability key corrupted; stop and inspect data directory');
  return crypto.createHmac('sha256',key).update(sessionId).digest('hex');
}
// Owner context is derived from the local OS user, not from MCP arguments.
const {localOwnerId}=require('./local-owner-id.cjs');
function verifyCapability(sessionId, token) {
  assertSessionId(sessionId);
  if(typeof token!=='string' || !/^[a-f0-9]{64}$/.test(token))throw new Error('Missing or invalid session_token: use the token injected by SessionStart');
  const expected=Buffer.from(capabilityToken(sessionId),'hex');
  if(!crypto.timingSafeEqual(expected,Buffer.from(token,'hex')))throw new Error('Session token does not match this conversation; refusing cross-session access');
}

function shortSafe(text,max=600){return String(text||'').replace(/\u0000/g,'').slice(0,max);}
module.exports={ROOT,DATA_DIR,LOCAL_CONFIG_PATH,get CONFIG_PATH(){return CONFIG_PATH;},selectPrivateConfig,withTaskCoordinator,isTaskCoordinatorBound,STATE_PATH,ISO,sleep,sessionTag,assertSessionId,assertRole,config,rawConfig,projectForKey,roleForName,readState,withState,withStateLock,runCommand,herdr,decodeHerdrResponse,readHerdrAgent,readHerdrPane,modelArgs,roleText,roleInstructionParts,ownerGuidanceText,interactiveBlocker,appendLog,runnerActive,spawnRunner,capabilityToken,verifyCapability,localOwnerId,shortSafe,pendingEndPath};
