'use strict';
const http = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { readCredential, authenticate, permittedTool } = require('../src/client-auth.cjs');
const {SUBMIT_TOOL}=require('../src/config/owner-mcp.cjs');
const common = require('../src/common.cjs');
const { config, projectForKey, withState, LOCAL_CONFIG_PATH } = common;
const { describeRoles } = require('./role-display.cjs');
const roleSettings = require('./role-settings.cjs');
const { describeRoleCompatibility, directRoleCapability } = require('./connections/role-compatibility.cjs');
const latestCapabilityBindings=new Map();
const currentCapabilityBinding=(runtime,model)=>latestCapabilityBindings.get(runtime)?.[model]??null;
function withRoleCompatibility(cfg,provider,checkedAt,canRunDirectRead=false){
  if(!provider.cached&&['codex','opencode'].includes(provider.id))latestCapabilityBindings.set(provider.id,provider.capabilityBindings??{});
  const {describeCapabilityCompatibility}=require('./connections/capability-compatibility.cjs');
  if(!cfg)return {...provider,checkedAt,capabilityCompatibility:describeCapabilityCompatibility(provider)};
  const ownerContext=ownerToken&&ownerMode!=='preview'?{state:common.readState(),owner:common.localOwnerId()}:{};
  const assignment=roleSettings.modelAvailability(cfg,provider,ownerContext);
  const capabilityPasses=require('./connections/compatibility-batch.cjs').passedCapabilities(ownerContext.state,ownerContext.owner,provider);
  const pilot=canRunDirectRead&&provider.id==='opencode'?require('../src/runtimes/opencode-v2-managed.cjs'):null;
  const codexReady=canRunDirectRead&&provider.id==='codex'&&provider.codexAccount==='connected';
  const direct={canRunDirectRead,canRunCodexText:codexReady,canRunCodexWork:codexReady,canRunDirectEdit:typeof pilot?.runDirectEditProbe==='function',canRunDirectTest:typeof pilot?.runDirectQaProbe==='function',
    canRunDirectCeo:!!pilot&&process.platform==='win32'&&typeof require('../src/setup/ceo-rehearsal.cjs').runDashboardProbe==='function',ceoModel:pilot?.MODEL};
  return {...provider,checkedAt,assignment,capabilityPasses,capabilityCompatibility:describeCapabilityCompatibility({...provider,managedCodexProfileReady:['codex','opencode'].includes(provider.id)&&require('../src/setup/managed-codex-profile.cjs').readProfile(require('../src/common.cjs').DATA_DIR)!==null},canRunDirectRead),roleCompatibility:describeRoleCompatibility(cfg.agents,{...provider,assignment,...direct})};
}

function canReviewTeam(enrollment){
 return !!ownerToken&&ownerMode==='edit'&&enrollment?.ownerId===common.localOwnerId()&&
  enrollment.clientProfile.access==='edit'&&permittedTool(enrollment,SUBMIT_TOOL);
}
function currentTeamProof({state,owner,teamId,revision,cfg,now}){
 const checks=require('./connections/capability-compatibility.cjs'),teams=require('../src/tasks/task-team.cjs');
 const {fingerprintCurrent}=require('./connections/runtime-binding.cjs');
 const plan=require('./agent-teams.cjs').select(state,owner,teamId,cfg);
 return teams.build({...plan,owner,reviewedRevision:revision,cfg,now,
  contract(bound){
   const runtimeFingerprint=currentCapabilityBinding(bound.runtime,bound.model);
   if(!runtimeFingerprint||fingerprintCurrent(bound.runtime,{id:bound.model})!==runtimeFingerprint)return null;
   return checks.targetCapability({...bound,runtimeFingerprint});
  },
  lookup(ownerId,target){
   const proof=checks.lookupCapabilityEvidence(state,ownerId,target);
   return proof?{...proof,target}:null;
  }
 });
}
const organization = LOCAL_CONFIG_PATH;
let allowRoleSettings = false, credential, ownerProject, ownerMode, ownerToken, started = false, herdrLifecycle;
const canRunRoleTests=(enrollment,cfg)=>!!ownerToken&&['unbound','edit','overview'].includes(ownerMode)&&!!cfg&&
  (ownerMode==='unbound'?common.CONFIG_PATH===organization:enrollment?.ownerId===common.localOwnerId()&&permittedTool(enrollment,SUBMIT_TOOL));
const canOpenHerdr=()=>!!ownerToken&&['unbound','edit','overview'].includes(ownerMode)&&process.platform==='win32';
const herdrTabUnavailable=()=>canOpenHerdr()?null:!ownerToken||ownerMode==='preview'?'owner_dashboard_required':'windows_required';
const canReviewSetup=()=>!!ownerToken&&process.platform==='win32'&&['unbound','edit','overview'].includes(ownerMode)&&
  (require('../src/setup/dashboard-owner.cjs').isOwnerTerminal()||require('../src/setup/dashboard-owner-admission.cjs').isAdmittedOwner());
const canStartHerdr=()=>!!ownerToken&&['unbound','edit','overview'].includes(ownerMode)&&herdrLifecycle?.available===true;
const { listCodexModels } = require('./connections/model-catalog.cjs');
const { checkConnections, runtimeIds } = require('./connections/ai-connections.cjs');
const { listMcpServers } = require('../src/runtimes/codex-cli.cjs');
let codexCatalog, preparedEdit, reviewedEdit, reviewedWorkspace, reviewedTeam, reviewedConnection, reviewedTeamRun, reviewedOwnerManagement;
let capabilityWorkspaceController,capabilityBatchController,idleCleanup,applicationResetController,resetShuttingDown=false;
const resourceInventoryReader=require('./resource-inventory.cjs').createResourceInventoryReader();

function pilotReadRoles(cfg, canSubmit) {
  if (!ownerToken || ownerMode !== 'edit' || !canSubmit) return [];
  return require('../src/runtimes/opencode-v2-managed.cjs').eligibleReadRoles(cfg);
}

function boundBrowser(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(ownerToken));
}

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/inventory.js', ['inventory.js', 'text/javascript']],
  ['/product.css', ['product.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']]
]);

function readTool(name, args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '../src/mcp-server.cjs')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, ...extraEnv, HSO_CLIENT_CREDENTIAL_FILE: credential }
    });
    let output = '';
    const timer = setTimeout(() => child.kill(), 10000);
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.length > 2_000_000) child.kill();
    });
    child.on('close', code => {
      clearTimeout(timer);
      try {
        if (code !== 0) throw new Error('The local MCP service did not complete the request.');
        const reply = output.trim().split('\n').map(line => JSON.parse(line)).find(item => item.id === 2);
        if (!reply || reply.error || reply.result?.isError) {
          throw new Error('MCP request failed. Check the client enrollment and local configuration.');
        }
        resolve(JSON.parse(reply.result.content[0].text));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }
    ].map(message => JSON.stringify(message)).join('\n') + '\n');
  });
}

let busy = false, stopping = false;
function profile(state) {
  const enrollment = authenticate(readCredential(credential), state);
  if (ownerProject && (enrollment.projectKey !== ownerProject || enrollment.clientProfile.access !== (ownerMode === 'preview' ? 'read' : 'edit')))
    throw new Error('Owner dashboard credential no longer matches the selected project.');
  return enrollment;
}

// Projectless authority is only the authenticated, interactive local owner.
function agentAccess(state){
  return ownerMode==='unbound'?null:profile(state);
}
function canEditAgents(enrollment){
  return enrollment===null
    ? !!ownerToken&&ownerMode==='unbound'&&allowRoleSettings&&require('../src/setup/dashboard-owner.cjs').hasEditableConfig()
    : roleSettings.canApply(allowRoleSettings,enrollment);
}
function sameAgentAccess(current,reviewed){
  return current===null||reviewed===null?current===reviewed:
    current.id===reviewed.id&&current.projectKey===reviewed.projectKey;
}
const agentInventoryDirectory=enrollment=>enrollment===null?os.homedir():projectForKey(enrollment.projectKey).path;
function mcpReviewTarget(request,state=common.readState()){
 const enrollment=agentAccess(state),owner=common.localOwnerId();
 if(!ownerToken||ownerMode!=='edit'||!enrollment||enrollment.ownerId!==owner||!canEditAgents(enrollment))
  throw Object.assign(Error('Open the normal private owner dashboard for the registered project.'),{status:403});
 const checkout=require('../src/project-identity.cjs').resolve(enrollment.projectKey).identity;
 const {profileIdentity}=roleSettings.readMcpToolTarget(organization,request,state);
 return {owner,enrollmentId:enrollment.id,checkout,profileIdentity};
}
let scopedMcpReview;
function scopedMcpToolReview(){
 if(!scopedMcpReview)scopedMcpReview=require('./connections/mcp-tool-review.cjs').createReview({
  readTarget:mcpReviewTarget,
  readRegistration:(server,cwd)=>require('../src/runtimes/codex-mcp-registration.cjs').registeredTransport(server,cwd),
  inspectCatalog:transport=>require('../src/runtimes/mcp-tool-proxy.cjs').inspectCatalog(transport),
  persist:(review,selection)=>withState(state=>{
   const current=mcpReviewTarget(review.request,state),prior=review.target;
   if(current.owner!==prior.owner||current.enrollmentId!==prior.enrollmentId||current.profileIdentity!==prior.profileIdentity||
      !require('../src/project-identity-comparison.cjs').equal(current.checkout,prior.checkout))
    throw Object.assign(Error('The owner role or checkout changed. Refresh and review again.'),{status:409});
   return roleSettings.applyMcpToolSelection(organization,{role:review.request.role,revision:review.request.revision,selection},state);
  })
 });
 return scopedMcpReview;
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

function folderQuery(url){
  const filter=url.searchParams.get('folder');
  if(filter!==null&&!/^[a-f0-9]{24}$/.test(filter))throw Object.assign(new Error('Choose a folder from the list.'),{status:400});
  return filter;
}

// A regular local owner terminal can open this project-free dashboard without
// enrolling a project client. The HTTP gate still requires the private token.
async function unboundOwnerRequest(request,response,url,match){
  const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
  if(request.method!=='GET')return reply({error:'Open the dashboard for a registered project to use this action.'},403);
  const cfg=require('../src/setup/config-readiness.cjs').configOrUninitialized(common);
  const projects=cfg?.projects||[];
  if(url.pathname==='/api/config')return reply({project:null,directory:null,roles:cfg?.agents?.map(({role,harness='codex',model})=>({role,harness,model}))||[],opencodeReadRoles:[],canRunRoleTests:canRunRoleTests(null,cfg),
    canSubmit:false,allProjectHistory:true,historyOnly:true,projectless:true,canRunDiagnostics:true,
    ceoBrokerApprovals:cfg&&common.CONFIG_PATH===organization&&canEditAgents(null)
      ?roleSettings.ceoBrokerApprovalStatus(organization,true):null,
    canUseSettings:false,canUseAppearance:true,canArchiveTasks:true,canCheckCliHooks:true,canReviewSetup:canReviewSetup(),canOpenHerdr:canOpenHerdr(),herdrTabUnavailable:herdrTabUnavailable(),canStartHerdr:canStartHerdr(),sampleRoles:[]});
  if(url.pathname==='/api/workspaces')return reply(await require('./workspace-inventory.cjs').managedWorkspaceInventory(common.readState(),common.localOwnerId()));
  if(url.pathname==='/api/diagnostics'){
    const kind=url.searchParams.get('check');
    if(!['doctor','preflight'].includes(kind))return reply({error:'Choose Doctor or Preflight.'},400);
    return reply(await require('./configuration.cjs').diagnostics(kind));
  }
  if(url.pathname==='/api/health')return reply({...await require('../src/setup/preflight.cjs').check(),
    dashboard_mcp:'Not enrolled',hooks:'Unverified in dashboard'});
  if(url.pathname==='/api/ai-connections'){
    const runtime=url.searchParams.get('runtime')??undefined;
    if(runtime!==undefined&&!runtimeIds.includes(runtime))return reply({error:'Unknown connection runtime'},400);
    if(url.searchParams.get('cached')==='1')return reply({source:'cache',providers:[],codexModels:[]});
    const pilot=require('../src/runtimes/opencode-v2-managed.cjs');
    const readers=cfg?pilot.eligibleReadRoles(cfg):[];
    const data=await checkConnections({runtime,projectDir:common.DATA_DIR,
      opencodeReadRoles:readers,opencodeRoleModels:Object.fromEntries((cfg?.agents||[]).filter(a=>readers.includes(a.role)).map(a=>[a.role,a.model])),
      opencodeEngineerModel:cfg&&pilot.eligibleEngineer(cfg)?cfg.agents.find(a=>a.role==='engineer').model:undefined,
      ...(canRunRoleTests(null,cfg)?{directProbeDirectory:common.DATA_DIR}:{})});
    const checkedAt=new Date().toISOString();
    if ((!runtime||runtime==='codex')&&data.models.length) codexCatalog={entries:data.models,expires:Date.now()+60000};
    return reply({herdrReachable:data.herdrReachable,codexModels:data.models,
      providers:data.providers.map(p=>withRoleCompatibility(cfg,p.id==='opencode'?{...p,recentNativeFailures:require('../src/runtimes/opencode-v2-failures.cjs').latestForOwner(common.readState(),common.localOwnerId())}:p,checkedAt,canRunRoleTests(null,cfg)))});
  }
  if(url.pathname==='/api/tasks'||match){
    const history=require('../src/tasks/task-history.cjs'),state=common.readState();
    if(!match)return reply(history.dashboardLocalList(state,projects,
      {archived:url.searchParams.get('archived')==='1',folder:folderQuery(url),canArchive:true}));
    let result;
    try{result=history.dashboardLocalRead(match[1],state,projects,!!match[2]);}
    catch{return reply({error:'Task not found for this owner.'},404);}
    return reply(match[2]?result:result.view);
  }
  return reply({error:'Open the dashboard for a registered project to use this action.'},403);
}

const server = http.createServer(async (request, response) => {
  if(stopping){response.writeHead(503).end();return;}
  const host = '127.0.0.1:' + server.address().port;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  if (!['GET', 'POST'].includes(request.method) || request.headers.host !== host ||
      (request.headers.origin && request.headers.origin !== 'http://' + host)) {
    response.writeHead(403).end();
    return;
  }
  const url = new URL(request.url, 'http://' + host);
  if(request.method==='GET'&&url.pathname==='/api/background-probe'&&!url.search){
    const proof=require('../src/setup/dashboard-background-owner.cjs').probe(request.headers['x-multivision-probe']);
    if(!proof){response.writeHead(404).end();return;}
    response.writeHead(200,{'Content-Type':'text/plain'}).end(proof);return;
  }
  if (request.method === 'GET' && url.pathname === '/favicon.ico') {
    response.writeHead(204).end();
    return;
  }
  const asset = assets.get(url.pathname);
  if (asset && request.method === 'GET') {
    response.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' });
    response.end(fs.readFileSync(path.join(__dirname, asset[0])));
    return;
  }
  if (request.headers['x-herdr-dashboard'] !== '1') {
    response.writeHead(403).end();
    return;
  }
  if (ownerToken && !boundBrowser(request.headers['x-multivision-owner'])) {
    response.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      error: 'Open the private dashboard link from the owner terminal.'
    }));
    return;
  }
  if (ownerToken && request.method === 'POST' && (request.headers.origin !== 'http://' + host ||
      request.headers['content-type']?.split(';')[0] !== 'application/json')) {
    response.writeHead(403).end();
    return;
  }
  if(resetShuttingDown){response.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Application reset completed. Run multivision to start again.'}));return;}
  // Appearance is a narrow local-owner preference, including projectless
  // dashboards. It cannot edit agent settings, projects or task permissions.
  if(url.pathname==='/api/dashboard-appearance'){
    const reply=(data,status=200)=>response.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
    if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode))return reply({error:'Open the normal private owner dashboard.'},403);
    if(url.search)return reply({error:'Appearance does not accept URL parameters.'},400);
    const ui=require('./configuration.cjs'),owner=common.localOwnerId();
    try{
      const enrollment=ownerMode==='unbound'?null:profile();
      const verify=state=>{if(common.localOwnerId()!==owner||enrollment&&(profile(state).id!==enrollment.id||profile(state).ownerId!==owner))throw ui.failure('Dashboard owner changed.',403);};
      if(request.method==='GET'){const state=common.readState();verify(state);return reply(ui.appearance(state,owner));}
      const body=await readJson(request);
      return reply(await withState(state=>{verify(state);return ui.saveAppearance(state,owner,body);}));
    }catch(error){return reply({error:[400,403,409].includes(error.status)?error.message:'Appearance could not be verified. Refresh and try again.'},[400,403,409].includes(error.status)?error.status:409);}
  }
  // Personal console preferences need no project enrollment and never expose
  // model/agent preset metadata. Keep the full project settings route separate.
  if(url.pathname==='/api/dashboard-local-preferences'){
    const reply=(data,status=200)=>response.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
    if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode))return reply({error:'Open the normal private owner dashboard.'},403);
    if(url.search)return reply({error:'Preferences do not accept URL parameters.'},400);
    const ui=require('./configuration.cjs'),owner=common.localOwnerId();
    try{
      const enrollment=ownerMode==='unbound'?null:profile();
      const verify=state=>{if(common.localOwnerId()!==owner||enrollment&&(profile(state).id!==enrollment.id||profile(state).ownerId!==owner))throw ui.failure('Dashboard owner changed.',403);};
      if(request.method==='GET'){const state=common.readState();verify(state);return reply(ui.localPreferences(state,owner));}
      const body=await readJson(request);
      return reply(await withState(state=>{verify(state);return ui.saveLocalPreferences(state,owner,body);}));
    }catch(error){return reply({error:[400,403,409].includes(error.status)?error.message:'Preferences could not be verified. Refresh and try again.'},[400,403,409].includes(error.status)?error.status:409);}
  }
  // A resource refresh reads only. It is intentionally outside the mutation
  // serialization gate so overlapping authorized reads can share one scan
  // without delaying unrelated task polling. Recheck the owner before reply.
  if(request.method==='GET'&&url.pathname==='/api/resource-inventory'){
    const reply=(data,status=200)=>response.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
    if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode)||!canOpenHerdr())return reply({error:'Open the normal private local Windows owner dashboard.'},403);
    if(url.search)return reply({error:'Resource inventory does not accept parameters.'},400);
    try{
      const owner=common.localOwnerId(),enrollment=ownerMode==='unbound'?null:profile();
      const verify=()=>{if(owner!==common.localOwnerId()||enrollment&&(profile().id!==enrollment.id||profile().ownerId!==owner))throw Error('Dashboard owner changed.');};
      verify();
      const data=await resourceInventoryReader.refresh(owner,JSON.stringify([ownerMode,enrollment?.id||null,common.CONFIG_PATH]));
      verify();
      return reply(data);
    }catch{return reply({error:'Resource inventory could not be verified. Refresh and try again.'},409);}
  }
  const applicationReset=request.method==='POST'&&url.pathname==='/api/application-reset';
  const idleCleanupSettings=['GET','POST'].includes(request.method)&&url.pathname==='/api/idle-cleanup';
  const match = /^\/api\/tasks\/([0-9a-f]{10})(\/report)?$/.exec(url.pathname);
  const submit = request.method === 'POST' && url.pathname === '/api/tasks';
  const roleTests = ['GET','POST'].includes(request.method) && url.pathname === '/api/role-tests';
  const capabilityTests = url.pathname === '/api/capability-tests';
  const capabilityBatches = url.pathname === '/api/capability-batches'&&['GET','POST'].includes(request.method);
  const capabilityWorkspace = url.pathname === '/api/capability-test-workspace' && ['GET','POST'].includes(request.method);
  const agentTeams = url.pathname === '/api/agent-teams';
  const teamReviewRoute=request.method==='POST'&&url.pathname==='/api/team-review';
  const prepareEdit = request.method === 'GET' && url.pathname === '/api/engineer-edit-options';
  const reviewEdit = request.method === 'POST' && url.pathname === '/api/engineer-edit-review';
  const archiveTask = request.method === 'POST' && /^\/api\/tasks\/([0-9a-f]{10})\/archive$/.exec(url.pathname);
  const openHerdr = request.method === 'POST' && url.pathname === '/api/open-herdr';
  const startHerdr = request.method === 'POST' && url.pathname === '/api/start-herdr';
  const ownerManagement=request.method==='POST'&&['/api/owner-management-review','/api/owner-management-apply','/api/herdr-session-view'].includes(url.pathname)||request.method==='GET'&&url.pathname==='/api/herdr-sessions';
  const cliHooks = request.method === 'GET' && url.pathname === '/api/cli-hooks';
  const connectionSetup=request.method==='POST'&&['/api/connection-review','/api/connection-apply'].includes(url.pathname);
  const ownerCanOpenHerdr = canOpenHerdr();
  const teamRecovery=(request.method==='GET'&&url.pathname==='/api/team-recovery')||
    (request.method==='POST'&&['/api/team-recovery-review','/api/team-recovery-apply'].includes(url.pathname));
  const extras = (request.method === 'GET' && ['/api/dashboard-preferences','/api/diagnostics','/api/workspaces'].includes(url.pathname)) ||
    (request.method === 'POST' && ['/api/dashboard-preferences','/api/agent-presets','/api/sample-task','/api/workspace-review','/api/workspace-close'].includes(url.pathname));
  const settings = request.method === 'GET' && url.pathname === '/api/config';
  const health = request.method === 'GET' && url.pathname === '/api/health';
  const roles = request.method === 'GET' && url.pathname === '/api/roles';
  const models = request.method === 'GET' && url.pathname === '/api/models';
  const aiConnections = request.method === 'GET' && url.pathname === '/api/ai-connections';
  const mcp = request.method === 'GET' && url.pathname === '/api/mcp-servers';
  const mcpToolReview = request.method === 'POST' && url.pathname === '/api/mcp-tool-review';
  const applyRole = request.method === 'POST' && url.pathname === '/api/role-settings';
  const rosterChange = request.method === 'POST' && url.pathname === '/api/agent-roster';
  const ceoBrokerApprovalChange = request.method === 'POST' && url.pathname === '/api/ceo-broker-approvals';
  const capabilityApprovals=['GET','POST'].includes(request.method)&&url.pathname==='/api/capability-approvals';
  const specialistCapacity=['GET','POST'].includes(request.method)&&url.pathname==='/api/specialist-capacity';
  if (!applicationReset && !ownerManagement && !teamRecovery && !extras && !roleTests && !capabilityTests && !capabilityBatches && !capabilityWorkspace && !agentTeams && !teamReviewRoute && !prepareEdit && !reviewEdit && !submit && !settings && !health && !roles && !models && !aiConnections && !mcp && !mcpToolReview && !applyRole && !rosterChange && !ceoBrokerApprovalChange && !capabilityApprovals && !specialistCapacity && !idleCleanupSettings && !archiveTask && !openHerdr && !startHerdr && !cliHooks && !connectionSetup && (request.method !== 'GET' || (url.pathname !== '/api/tasks' && !match))) {
    response.writeHead(404).end();
    return;
  }
  if (busy) {
    response.writeHead(429).end();
    return;
  }
  busy = true;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  try {
    if(applicationReset){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!canReviewSetup()||!allowRoleSettings||common.CONFIG_PATH!==organization||process.env.HSO_CONFIG||process.env.HSO_DATA_DIR||process.env.HSO_TEST_MODE)
        return reply({error:'Reset requires the normal private local Windows owner dashboard.'},403);
      const backend=require('../src/setup/application-reset.cjs'),owner=common.localOwnerId(),enrollment=ownerMode==='unbound'?null:profile();
      const verify=()=>{if(owner!==common.localOwnerId()||enrollment&&(profile().id!==enrollment.id||profile().ownerId!==owner))throw Error('Dashboard owner changed.');};
      const checkCleanup=()=>{if(idleCleanup?.status().running)throw Object.assign(Error('Wait for idle cleanup to finish before resetting.'),{status:409});};
      const idle=async()=>{checkCleanup();await backend.ensureNativeIdle();};
      const before=async()=>{checkCleanup();await backend.ensureNativeWorkIdle();};
      const reset=require('./application-reset.cjs');
      applicationResetController ||= reset.create({
        backend,context:()=>backend.nativeContext(),ensureIdle:idle,ensureBefore:before,
        dependencies:reset.createDependencies({lifecycle:herdrLifecycle,readState:()=>common.readState()}),
        lock:fn=>common.withStateLock(fn)
      });
      try{
        const body=await readJson(request);
        const result=await applicationResetController.action(owner,body,verify);
        if(result.reset===true){
          resetShuttingDown=true;idleCleanup?.stop();
          response.once('finish',()=>{
            console.log('MultiVision reset complete. A backup is retained. Run multivision to reopen the dashboard.');
            server.close();server.closeIdleConnections?.();
          });
        }
        return reply(result);
      }catch(error){return reply({error:error.status?String(error.message).slice(0,400):'Reset could not be verified. No unapproved data was changed.'},error.status===400?400:409);}
    }
    if(idleCleanupSettings){
      const reply=(data,code=200)=>response.writeHead(code).end(JSON.stringify(data));
      if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode)||common.CONFIG_PATH!==organization)return reply({error:'Open the normal private local owner dashboard.'},403);
      const enrollment=agentAccess(),canChange=canEditAgents(enrollment);
      try{
        const status=()=>idleCleanup?.status()||{enabled:false,intervalSeconds:60,running:false,nextAt:null,last:null};
        if(request.method==='GET')return reply({...status(),...roleSettings.idleTimeoutStatus(organization,canChange)});
        if(!canChange||request.headers.origin!=='http://'+host||request.headers['content-type']?.split(';')[0]!=='application/json')return reply({error:'Owner edit access is required.'},403);
        const body=await readJson(request);
        const result=await withState(state=>{const current=agentAccess(state);if(!sameAgentAccess(current,enrollment)||!canEditAgents(current))throw Object.assign(new Error('Dashboard access changed.'),{status:403});return roleSettings.applyIdleTimeout(organization,body,state);});
        return reply({...status(),...result});
      }catch(error){return reply({error:error.status?error.message:'Idle cleanup settings are unavailable.'},error.status||409);}
    }
    if(specialistCapacity){
      const reply=(data,code=200)=>response.writeHead(code).end(JSON.stringify(data));
      if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode)||common.CONFIG_PATH!==organization)return reply({error:'Open the normal private local owner dashboard.'},403);
      const enrollment=agentAccess(),canChange=canEditAgents(enrollment);
      try{
        if(request.method==='GET')return reply(roleSettings.specialistCapacityStatus(organization,common.readState(),canChange));
        if(!canChange||request.headers.origin!=='http://'+host||request.headers['content-type']?.split(';')[0]!=='application/json')return reply({error:'Owner edit access is required.'},403);
        const body=await readJson(request);
        const result=await withState(state=>{const current=agentAccess(state);if(!sameAgentAccess(current,enrollment)||!canEditAgents(current))throw Object.assign(new Error('Dashboard access changed.'),{status:403});return roleSettings.applySpecialistCapacity(organization,body,state);});
        return reply(result);
      }catch(error){return reply({error:error.status?error.message:'Specialist capacity is unavailable.'},error.status||409);}
    }
    if(capabilityApprovals){
      const reply=(data,code=200)=>response.writeHead(code).end(JSON.stringify(data));
      if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode)||common.CONFIG_PATH!==organization)return reply({error:'Open the normal private local owner dashboard.'},403);
      const enrollment=agentAccess(),canChange=canEditAgents(enrollment);
      try{
        if(request.method==='GET')return reply(roleSettings.capabilityApprovalStatus(organization,canChange));
        if(!canChange||request.headers.origin!=='http://'+host||request.headers['content-type']?.split(';')[0]!=='application/json')return reply({error:'Owner edit access is required.'},403);
        const body=await readJson(request);
        const result=await withState(state=>{const current=agentAccess(state);if(!sameAgentAccess(current,enrollment)||!canEditAgents(current))throw Object.assign(new Error('Dashboard access changed.'),{status:403});return roleSettings.applyCapabilityApprovals(organization,body,state);});
        return reply(result);
      }catch(error){return reply({error:error.status?error.message:'Capability approval settings are unavailable.'},error.status||409);}
    }
    if(cliHooks){
      if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode))
        return response.writeHead(403).end(JSON.stringify({error:'Open the normal owner dashboard to check CLI hooks.'}));
      if(ownerMode!=='unbound')profile();
      return response.end(JSON.stringify(await require('./configuration.cjs').cliHooks()));
    }
    if(capabilityBatches){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!canReviewSetup()||!['unbound','edit','overview'].includes(ownerMode))return reply({error:'Open the normal Windows owner dashboard to run a compatibility batch.'},403);
      const owner=common.localOwnerId();
      const verify=state=>owner===common.localOwnerId()&&(ownerMode==='unbound'||profile(state).ownerId===owner);
      if(!verify(common.readState()))return reply({error:'Dashboard owner could not be verified.'},403);
      const batch=require('./connections/compatibility-batch.cjs'),fixture=require('../src/setup/capability-test-workspace.cjs');
      const binding=require('./connections/runtime-binding.cjs');
      const controller=capabilityBatchController??=batch.create({data:common.DATA_DIR,readState:()=>common.readState(),withState,
       binding:currentCapabilityBinding,workspace:ownerId=>fixture.status({data:common.DATA_DIR,ownerId}),
       async afterBinding(runtime,model){
        const catalog=runtime==='codex'?(await listCodexModels({cwd:common.DATA_DIR,includeAccount:true}).catch(()=>null)):
         {account:'connected',models:await require('../src/runtimes/opencode-discovery.cjs').listManagedOpenCodeModels()};
        const selected=catalog?.account==='connected'&&catalog.models.find(item=>item.id===model);
        return selected?binding.fingerprintCurrent(runtime,selected):null;
       },providers:{codex:require('../src/setup/compatibility-codex-batch.cjs'),opencode:require('../src/setup/compatibility-opencode-batch.cjs')}
      });
      try{
       if(request.method==='GET')return reply({batches:controller.listing(owner)});
       const body=await readJson(request);
       if(body?.action==='review'){
        const model=typeof body.model==='string'?body.model:null;
        if(body.runtime==='codex'&&model){
         const catalog=await listCodexModels({cwd:common.DATA_DIR,includeAccount:true}).catch(()=>null);
         const selected=catalog?.account==='connected'&&catalog.models.find(x=>x.id===model);
         if(!selected||binding.fingerprintCurrent('codex',selected)!==body.fingerprint)
          return reply({error:'Refresh Connections and verify the selected Codex model before reviewing the batch.'},409);
        }
       }
       const result=await controller.action(owner,body,verify);return reply(result,body?.action==='run'?202:200);
      }catch(error){
       return reply({error:error.status&&/^(?:Dashboard owner|Choose one|A compatibility|Refresh Connections|Create or refresh|A shared managed|Confirm an exact|Review the selected|The selected model)/.test(error.message)?error.message:
        'The compatibility batch could not be verified.'},error.status===400?400:error.status===403?403:409);
      }
    }
    if(capabilityWorkspace){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!canReviewSetup())return reply({error:'Open the normal Windows owner dashboard to review a test workspace.'},403);
      const owner=common.localOwnerId(),verify=()=>ownerMode==='unbound'||profile().ownerId===owner;
      if(!verify())return reply({error:'Dashboard owner could not be verified.'},403);
      const controller=capabilityWorkspaceController??=require('./connections/test-workspace-actions.cjs').create({
        data:common.DATA_DIR,terminal:require('../src/setup/capability-test-terminal.cjs'),
        managedTerminal:require('../src/setup/capability-edit-terminal.cjs').create({data:common.DATA_DIR,readState:()=>common.readState(),
         readBinding:args=>require('../src/setup/capability-edit-terminal.cjs').read(args)||require('../src/setup/capability-qa-terminal.cjs').read(args)}),
        batchActive:ownerId=>(common.readState().dashboardCompatibilityBatches||[]).some(r=>r.ownerId===ownerId&&(r.status==='running'||r.cleanup==='pending')),
        async verifyIdle(directory,ownerId){
          const same=require('../src/project-identity.cjs').samePath;
          const state=common.readState(),active=new Set(['queued','starting','running','awaiting_report','awaiting_owner_approval']);
          const overlaps=Object.values(state.sessions||{}).some(s=>
            (s.tasks||[]).some(t=>active.has(t.state)&&(same(t.projectIdentity?.path,directory)||same(t.checkoutIdentity?.path,directory)))||
            [s.ceo,...Object.values(s.workers||{})].some(r=>r&&r.phase!=='exited'&&same(r.cwd,directory)));
          if(overlaps||ownerId!==common.localOwnerId())return false;
          try{
            const result=await common.herdr(['agent','list'],{timeoutMs:3000});
            const agents=result?.result?.agents;
            return Array.isArray(agents)&&agents.every(a=>typeof a.cwd==='string'&&!same(a.cwd,directory));
          }catch{return false;}
        },
        // Only freshly persisted exact task/endpoint bindings in the reviewed
        // workspace are eligible for native approval focus. No legacy inference.
        async terminalContext(ownerId,directory){
          const helper=require('../src/setup/capability-test-terminal.cjs');
          if(typeof helper.findWorkspaceContext!=='function')return null;
          return helper.findWorkspaceContext({ownerId,workspaceIdentity:require('../src/project-identity.cjs').directory(directory),
            dataDir:common.DATA_DIR,readState:()=>common.readState()});
        }
      });
      try{
        if(request.method==='GET')return reply(await controller.view(owner));
        const body=await readJson(request);
        if(!verify())return reply({error:'Dashboard owner could not be verified.'},403);
        if(['review-create','review-reset','apply','open-native-review'].includes(body?.action)&&require('./connections/compatibility-batch.cjs').busy(common.readState()))
          return reply({error:'Finish the compatibility batch before changing the test workspace.'},409);
        return reply(await controller.action(owner,body));
      }catch(error){
        const safe=/^(Choose |Open the normal|Review the workspace|Confirm a current|Workspace reviews|The exact test workspace|The reviewed test workspace|The test workspace|The owned synthetic|The owned test workspace|The requested test workspace|The pending native approval|The isolated test terminal|No verified pending|Create and review|This action does not accept|Close any test workspace|The approved test workspace|Unowned test workspace|Unexpected entries|Test workspace creation|Test workspace owner|An approved local owner|The workspace belongs)/.test(error.message||'');
        return reply({error:safe?error.message:'The test workspace action could not be verified. No native approval was applied.'},error.status===400?400:error.status===403?403:409);
      }
    }
    if(connectionSetup){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!canReviewSetup())
        return reply({error:'Open the normal Windows owner dashboard from a regular terminal.'},403);
      const verifyOwner=()=>{
        if(ownerMode!=='unbound'&&profile().ownerId!==common.localOwnerId())
          throw new Error('Dashboard owner could not be verified.');
      };
      const setup=require('./connections/setup-actions.cjs'),ui=require('./configuration.cjs');
      try{
        verifyOwner();
        const body=await readJson(request);
        if(url.pathname==='/api/connection-review'){
          reviewedConnection=undefined;
          const project=body?.action==='register-local-project';
          if(!ui.fields(body,project?['action','key','folder']:['action'])||
              !['register-local-project','multivision-codex','disconnect-multivision-codex','herdr-codex','herdr-opencode'].includes(body.action))
            return reply({error:'Choose a supported setup action.'},400);
          const {steps,proof}=await setup.preview(body.action,body);
          verifyOwner();
          if(!steps.length)return reply({steps});
          reviewedConnection={proof,token:randomBytes(20).toString('hex'),expires:Date.now()+120000};
          return reply({steps,review:reviewedConnection.token});
        }
        const plan=reviewedConnection;
        if(!ui.fields(body,['review'])||!plan||body.review!==plan.token||Date.now()>=plan.expires)
          return reply({error:'Review a current connection before applying changes.'},409);
        reviewedConnection=undefined;
        return reply(await setup.apply(plan.proof,verifyOwner));
      }catch(error){
        const expected=/^(Setup conflict|Setup changed|Run init|Finish active|Cannot verify|Could not verify the Codex|Detection changed|Herdr did not report|Herdr must be running|The native Codex|Choose an existing local folder|Choose a dedicated empty project folder|Enter a project key|Register an empty folder|That key or folder|Folder or organization settings changed|An explicit organization override)/.test(error.message);
        return reply({error:expected?error.message:'The connection could not be verified. Check the setup wizard or CLI for details.'},409);
      }
    }
    // Herdr startup itself takes no file, project, command, or agent arguments.
    if(startHerdr){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!canStartHerdr()||(ownerProject&&profile().ownerId!==common.localOwnerId()))
        return reply({error:'Open the normal owner dashboard to start Herdr.'},403);
      const body=await readJson(request);
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length)
        return reply({error:'This action does not accept arguments.'},400);
      try{return reply(await herdrLifecycle.start());}
      catch{return reply({error:'Herdr could not be started. Check Preflight or open Herdr in a separate terminal.'},409);}
    }
    if(ownerManagement){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      const ui=require('./configuration.cjs'),work=require('../src/lifecycle/workspace-lifecycle.cjs'),recovery=require('../src/team-recovery.cjs'),history=require('../src/tasks/task-history.cjs');
      if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode))return reply({error:'Open the normal private local owner dashboard.'},403);
      const owner=common.localOwnerId(),enrollment=ownerMode==='unbound'?null:profile();
      const verify=state=>{
        if(owner!==common.localOwnerId()||enrollment&&(profile(state).id!==enrollment.id||profile(state).ownerId!==owner))throw new Error('Dashboard owner changed.');
      };
      try{
        verify(common.readState());
        if(request.method==='GET'){
          if(!ownerCanOpenHerdr)return reply({error:'Herdr session controls require an owner dashboard on Windows.'},403);
          return reply(await require('./herdr-sessions.cjs').createSessionFinder().list({workspacesOnly:url.searchParams.get('view')==='workspaces'}));
        }
        const body=await readJson(request);
        if(url.pathname==='/api/herdr-session-view'){
          if(!ownerCanOpenHerdr||!ui.fields(body,['name']))return reply({error:'Choose a running local session.'},400);
          const action=await require('./herdr-sessions.cjs').openSessionView(body.name,{verify:()=>verify(common.readState())});
          return reply({requested:true,action});
        }
        if(url.pathname==='/api/owner-management-review'){
          reviewedOwnerManagement=undefined;
          const preview=await require('./owner-review.cjs').previewOwnerAction({body,owner,ownerCanOpenHerdr,verify});
          if(preview.error)return reply({error:preview.error},preview.status);
          const {kind,plan,view}=preview;
          verify(common.readState());
          if(view.eligible.length){
            reviewedOwnerManagement={kind,plan,owner,enrollmentId:enrollment?.id,token:randomBytes(20).toString('hex'),expires:Date.now()+120000};
          }
          return reply({...view,review:reviewedOwnerManagement?.token});
        }
        const saved=reviewedOwnerManagement;
        if(!ui.fields(body,['review'])||!saved||body.review!==saved.token||saved.owner!==owner||saved.enrollmentId!==enrollment?.id||Date.now()>=saved.expires)return reply({error:'Review this owner action again.'},409);
        reviewedOwnerManagement=undefined;
        if(saved.kind==='workspaces')return reply({results:await work.closeBulk(owner,saved.plan.eligible,verify)});
        if(saved.kind==='teams')return reply({results:await recovery.applyAllTeams(owner,saved.plan.eligible,verify)});
        if(saved.kind==='native-workspaces')return reply(await common.withStateLock(async()=>{const state=common.readState();verify(state);return require('./native-cleanup.cjs').createNativeCleanup().applyWorkspaces(saved.plan.eligible,state,verify);}));
        if(saved.kind.startsWith('native-'))return reply(await common.withStateLock(async()=>{const state=common.readState();verify(state);return require('./native-cleanup.cjs').createNativeCleanup().apply(saved.plan,state,verify);}));
        const result=await withState(async state=>{
          verify(state);
          if(saved.kind==='tasks')return history.ownerArchiveApply(state,owner,saved.plan);
          if(saved.kind==='restore'){
            const {task}=history.locate(saved.plan.id,owner,state);
            if(task.dashboardArchivedAt!==saved.plan.archivedAt)throw Error('Task changed after review.');
            return history.ownerRestore(state,owner,saved.plan.id);
          }
          return require('./herdr-sessions.cjs').createSessionFinder().apply(saved.plan,state);
        });
        return reply(result);
      }catch(error){
        return reply({error:String(error.message||'Owner review failed.').slice(0,220)},409);
      }
    }
    if(teamRecovery){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!ownerCanOpenHerdr)return reply({error:'Open the normal local Windows owner dashboard.'},403);
      const owner=common.localOwnerId(),verify=state=>{
        if(ownerMode!=='unbound'&&profile(state).ownerId!==owner)throw new Error('Dashboard owner could not be verified.');
      };
      const recovery=require('../src/team-recovery.cjs'),ui=require('./configuration.cjs');
      try{
        verify(common.readState());
        if(request.method==='GET')return reply({teams:recovery.rows(common.readState(),owner)});
        const body=await readJson(request);
        if(url.pathname==='/api/team-recovery-review'){
          reviewedTeam=undefined;
          if(!ui.fields(body,['team'])||typeof body.team!=='string'||!/^[a-f0-9]{10}$/.test(body.team))return reply({error:'Select a listed team.'},400);
          const {proof}=await recovery.recover(owner,body.team,undefined,verify);
          reviewedTeam={team:body.team,proof,token:randomBytes(20).toString('hex'),expires:Date.now()+120000};
          return reply({review:reviewedTeam.token});
        }
        const plan=reviewedTeam;
        if(!ui.fields(body,['review'])||!plan||body.review!==plan.token||Date.now()>=plan.expires)
          return reply({error:'Review the team again before releasing it.'},409);
        reviewedTeam=undefined;
        return reply(await recovery.recover(owner,plan.team,plan.proof,verify));
      }catch(error){
        return reply({error:recovery.recoveryMessage(error)},409);
      }
    }
    if(mcpToolReview){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!ownerToken||ownerMode!=='edit')return reply({error:'Open the normal private owner dashboard for the registered project.'},403);
      try{
        const enrollment=agentAccess();
        if(enrollment?.ownerId!==common.localOwnerId()||!canEditAgents(enrollment))return reply({error:'Owner edit access to the registered project is required.'},403);
        const body=await readJson(request);
        return reply(await scopedMcpToolReview()(body));
      }catch(error){
        const status=[400,403,409].includes(error.status)?error.status:409;
        return reply({error:error.status===status?error.message:'The scoped MCP review could not be verified. Review the exact local registration again.'},status);
      }
    }
    if(ownerMode==='unbound'&&!(roleTests||capabilityTests||agentTeams||roles||models||mcp||applyRole||rosterChange||openHerdr||ceoBrokerApprovalChange))
      return await unboundOwnerRequest(request,response,url,match);
    if (extras) {
      const ui=require('./configuration.cjs'),work=require('../src/lifecycle/workspace-lifecycle.cjs');
      if(!ownerToken||ownerMode==='preview'){
        response.writeHead(403).end(JSON.stringify({error:'Open the normal owner dashboard to use these controls.'}));return;
      }
      const enrollment=profile(),owner=enrollment.ownerId,cfg=config();
      if(owner!==common.localOwnerId()){
        response.writeHead(403).end(JSON.stringify({error:'Dashboard owner could not be verified.'}));return;
      }
      try{
        const route=url.pathname;
        if(request.method==='GET'){
          let data;
          if(route==='/api/dashboard-preferences')data=ui.view(common.readState(),owner,cfg);
          if(route==='/api/diagnostics')data=await ui.diagnostics(url.searchParams.get('check'));
          if(route==='/api/workspaces')data=await require('./workspace-inventory.cjs').managedWorkspaceInventory(common.readState(),owner);
          response.end(JSON.stringify(data));return;
        }
        const body=await readJson(request);
        const verify=state=>{if(profile(state).id!==enrollment.id)throw ui.failure('Dashboard access changed.',409);};
        if(route==='/api/dashboard-preferences'||route==='/api/agent-presets'){
          const data=await withState(state=>{verify(state);return ui.save(state,owner,route.endsWith('preferences')?'preferences':'preset',body,config());});
          response.end(JSON.stringify(data));return;
        }
        if(route==='/api/sample-task'){
          if(ownerMode!=='edit'||!permittedTool(enrollment,SUBMIT_TOOL))throw ui.failure('Open a normal dashboard for a project to run a sample task.',403);
          if(!ui.fields(body,['role'])||typeof body.role!=='string')throw ui.failure('Choose a sample role.');
          const role=cfg.agents.find(a=>a.role===body.role&&(a.harness||'codex')==='codex');
          if(!role||!['ceo','notetaker','cto','security','devops'].includes(role.role))throw ui.failure('This sample needs a compatible read-only Codex role.');
          const roles=role.role==='ceo'?[]:[role.role];
          const goal='MultiVision sample: report "MultiVision sample ready" from the requested '+role.role+
            ' session. Do not read project contents, edit files, run commands or tests. No other roles are needed.';
          const taskEnv=await require('../src/setup/dashboard-owner.cjs').taskEnvironment(cfg);
          verify(common.readState());
          const result=await readTool(SUBMIT_TOOL,{project_key:enrollment.projectKey,goal,allow_file_edits:false,
            task_scope:{implementation:false,testing:false,required_roles:roles,
             excluded_roles:cfg.agents.map(a=>a.role).filter(x=>x!=='ceo'&&!roles.includes(x))}},taskEnv);
          response.writeHead(202).end(JSON.stringify({task_id:result.task_id}));return;
        }
        if(!ownerCanOpenHerdr)throw ui.failure('Workspace cleanup requires a normal owner dashboard on Windows.',403);
        if(route==='/api/workspace-review'){
          if(!ui.fields(body,['id'])||typeof body.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(body.id))throw ui.failure('Select a listed workspace.');
          const plan=await work.previewOwnerClose(owner,body.id).catch(error=>{throw ui.failure(error.message,409);});
          verify(common.readState());
          reviewedWorkspace={...plan,token:randomBytes(20).toString('hex'),owner,enrollmentId:enrollment.id,expires:Date.now()+120000};
          response.end(JSON.stringify({workspace:plan.workspace,review:reviewedWorkspace.token}));return;
        }
        const plan=reviewedWorkspace;
        if(!ui.fields(body,['review'])||!plan||plan.owner!==owner||plan.enrollmentId!==enrollment.id||
          body.review!==plan.token||Date.now()>=plan.expires)throw ui.failure('Review a current workspace before closing it.',409);
        reviewedWorkspace=undefined;
        const result=await work.closeOwnerWorkspace(owner,plan.workspace.id,plan.proof,verify).catch(error=>{throw ui.failure(error.message,409);});
        response.end(JSON.stringify(result));return;
      }catch(error){
        response.writeHead(error.status||502).end(JSON.stringify({error:error.status?error.message:'The requested check could not be completed. Refresh and try again.'}));return;
      }
    }
    if (archiveTask || openHerdr) {
      if (archiveTask ? (!ownerToken || ownerMode !== 'edit') : !ownerCanOpenHerdr) {
        response.writeHead(403).end(JSON.stringify({error:'Open the normal owner dashboard to use this action.'}));
        return;
      }
      const enrollment = ownerMode==='unbound'?null:profile(), body = await readJson(request), history = require('../src/tasks/task-history.cjs');
      if (!body || Array.isArray(body) || (archiveTask
        ? Object.keys(body).length !== 1 || typeof body.archived !== 'boolean'
        : typeof body !== 'object' || Object.keys(body).length !== 0)) {
        response.writeHead(400).end(JSON.stringify({error:'Invalid Task Workflow action.'}));
        return;
      }
      if (archiveTask) {
        const result = await withState(state => {
          const current = profile(state);
          if (current.id !== enrollment.id) throw new Error('Dashboard access changed.');
          try { return history.dashboardArchive(current.id, archiveTask[1], body.archived, state); }
          catch { return undefined; }
        });
        if (result === undefined) response.writeHead(404).end(JSON.stringify({error:'Task not found in this project.'}));
        else if (result === null) response.writeHead(409).end(JSON.stringify({error:'Only finished tasks can be archived.'}));
        else response.end(JSON.stringify(result));
        return;
      }
      const terminal = require('./open-herdr.cjs');
      let plan;
      try { plan = await terminal.prepare(); }
      catch (error) {
        response.writeHead(409).end(JSON.stringify({error:error.message}));
        return;
      }
      if (enrollment && profile().id !== enrollment.id) throw new Error('Dashboard access changed.');
      try {
        const action = await terminal.open(plan);
        response.writeHead(action === 'opening' ? 202 : 200).end(JSON.stringify({requested:true,action}));
      } catch {
        response.writeHead(503).end(JSON.stringify({error:'Windows Terminal did not open. Use your existing Herdr terminal instead.'}));
      }
      return;
    }
    if (health) {
      profile();
      await readTool('herdr_tasks_list', { limit: 1 });
      const result = await require('../src/setup/preflight.cjs').check();
      response.end(JSON.stringify({ ...result, dashboard_mcp: 'Connected', hooks: 'Unverified in dashboard' }));
      return;
    }
    if (aiConnections) {
      const enrollment=profile();
      const runtime=url.searchParams.get('runtime')??undefined;
      if(runtime!==undefined&&!runtimeIds.includes(runtime)){
        response.writeHead(400).end(JSON.stringify({error:'Unknown connection runtime'}));
        return;
      }
      const project=projectForKey(enrollment.projectKey),cache=require('./connections/connection-cache.cjs');
      const scopeKey=JSON.stringify([common.CONFIG_PATH,project.key,enrollment.projectIdentity]);
      if(url.searchParams.get('cached')==='1'){
        response.end(JSON.stringify({source:'cache',providers:cache.load(common.DATA_DIR,scopeKey,runtime),codexModels:[]}));
        return;
      }
      const cfg=config(),pilot=require('../src/runtimes/opencode-v2-managed.cjs'),opencodeReadRoles=pilot.eligibleReadRoles(cfg);
      const opencodeRoleModels=Object.fromEntries(cfg.agents.filter(a=>opencodeReadRoles.includes(a.role)).map(a=>[a.role,a.model]));
      const canRunOpenCodeRead=!!ownerToken&&ownerMode==='edit'&&permittedTool(enrollment,SUBMIT_TOOL);
      const opencodeEngineerModel=pilot.eligibleEngineer(cfg)?cfg.agents.find(a=>a.role==='engineer').model:undefined;
      const data=await checkConnections({projectDir:project.path,runtime,opencodeReadRoles,opencodeRoleModels,
        canRunOpenCodeRead,opencodeEngineerModel,canRunOpenCodeEdit:canRunOpenCodeRead&&enrollment.clientProfile.access==='edit',
        ...(canRunRoleTests(enrollment,cfg)?{directProbeDirectory:common.DATA_DIR}:{})});
      profile();
      if ((!runtime||runtime==='codex')&&data.models.length) codexCatalog={entries:data.models,expires:Date.now()+60000};
      cache.save(common.DATA_DIR,scopeKey,data.providers);
      const checkedAt=new Date().toISOString();
      const providers=data.providers.map(connection=>withRoleCompatibility(cfg,connection.id==='opencode'&&ownerToken&&ownerMode!=='preview'&&enrollment?.ownerId===common.localOwnerId()?{...connection,recentNativeFailures:require('../src/runtimes/opencode-v2-failures.cjs').latestForOwner(common.readState(),common.localOwnerId())}:connection,checkedAt,canRunRoleTests(enrollment,cfg)));
      response.end(JSON.stringify({herdrReachable:data.herdrReachable,providers,codexModels:data.models}));
      return;
    }
    if (mcp) {
      const enrollment=agentAccess(),runtime=url.searchParams.get('runtime')??'codex';
      if(!['codex','opencode'].includes(runtime)){
        response.writeHead(400).end(JSON.stringify({error:'MCP inventory is not supported for this connection.'}));
        return;
      }
      let servers;
      try {
        servers=runtime==='opencode'?await require('./connections/connection-models.cjs').listOpenCodeMcpServers():
          await listMcpServers(agentInventoryDirectory(enrollment));
      }catch{
        response.writeHead(503).end(JSON.stringify({error:runtime==='opencode'?
          'Could not read the OpenCode profile’s MCP settings.':
          'Codex did not return a verified MCP inventory.'}));
        return;
      }
      agentAccess();
      response.end(JSON.stringify({runtime,servers,readOnly:runtime==='opencode'}));
      return;
    }
    if (models) {
      agentAccess();
      const cfg=require('../src/setup/config-readiness.cjs').configOrUninitialized(common);
      if (!cfg?.agents.some(agent => (agent.harness || 'codex') === 'codex')) {
        response.end(JSON.stringify({ catalogs: [] }));
        return;
      }
      try {
        if (!codexCatalog || codexCatalog.expires <= Date.now()) {
          const entries = await listCodexModels();
          codexCatalog = { entries, expires: Date.now()+60000 };
        }
        agentAccess();
        response.end(JSON.stringify({ catalogs: [{ harness:'codex', status:'reported', models:codexCatalog.entries }] }));
      } catch {
        agentAccess();
        response.end(JSON.stringify({ catalogs: [{ harness:'codex', status:'unavailable', models:[] }] }));
      }
      return;
    }
    if (ceoBrokerApprovalChange) {
      if(!ownerToken||ownerMode==='preview'||!allowRoleSettings||common.CONFIG_PATH!==organization){
        response.writeHead(403).end(JSON.stringify({error:'Open the normal owner dashboard to change CEO approvals.'}));
        return;
      }
      const enrollment=agentAccess();
      if(!canEditAgents(enrollment)){
        response.writeHead(403).end(JSON.stringify({error:'Owner edit access is required to change CEO approvals.'}));
        return;
      }
      const body=await readJson(request);
      try {
        const result=await withState(state=>{
          const current=agentAccess(state);
          if(!sameAgentAccess(current,enrollment)||!canEditAgents(current))
            throw Object.assign(new Error('Dashboard access changed. Reopen it and review again.'),{status:409});
          return roleSettings.applyCeoBrokerApprovals(organization,body,state);
        });
        response.end(JSON.stringify(result));
      }catch(error){
        if(!error.status)throw error;
        response.writeHead(error.status).end(JSON.stringify({error:error.message}));
      }
      return;
    }
    if (rosterChange) {
      if(!ownerToken||ownerMode==='preview'||!allowRoleSettings||request.headers.origin!=='http://'+host||
        request.headers['content-type']?.split(';')[0]!=='application/json'){
        response.writeHead(403).end(JSON.stringify({error:'Open the normal owner dashboard to change the team.'}));return;
      }
      const enrollment=agentAccess();
      if(!canEditAgents(enrollment)){
        response.writeHead(403).end(JSON.stringify({error:'Owner edit access is required to change the team.'}));return;
      }
      const body=await readJson(request);
      let models=[],openCodeModels=[],localConnection;
      try {
        if(['use-local','add-local'].includes(body?.action)){
          const result=await checkConnections({runtime:'opencode',projectDir:enrollment===null?common.DATA_DIR:agentInventoryDirectory(enrollment)});
          localConnection=result.providers.find(p=>p.id==='opencode');
        }else if(['add','use-codex'].includes(body?.action)){
          const result=await checkConnections({runtime:'codex',projectDir:agentInventoryDirectory(enrollment)});
          const connection=result.providers.find(p=>p.id==='codex');
          const available=connection&&roleSettings.modelAvailability(config(),connection);
          if(body.action==='add'?available?.canCreateAgent:available?.roles.includes(body.role))models=available.models;
        }
        const result=await withState(state=>{
          const current=agentAccess(state);
          if(!sameAgentAccess(current,enrollment)||!canEditAgents(current))
            throw Object.assign(new Error('Dashboard access changed. Reopen it and review again.'),{status:409});
          if(localConnection){const available=roleSettings.modelAvailability(config(),localConnection,{state,owner:common.localOwnerId()});openCodeModels=body.action==='add-local'?available.creationModels||[]:available.modelsByRole?.[body.role]||[];}
          if(body?.action==='remove'&&require('./agent-teams.cjs').referencedTeams(state,common.localOwnerId(),config(),body.role).length)throw Object.assign(new Error('Remove this agent from the saved teams before removing it from the roster.'),{status:409});
          return roleSettings.applyRoster(organization,body,{models,openCodeModels,state:()=>state});
        });
        response.end(JSON.stringify(result));
      }catch(error){
        if(!error.status)throw error;
        response.writeHead(error.status).end(JSON.stringify({error:error.message}));
      }
      return;
    }
    if (applyRole) {
      if (!allowRoleSettings || request.headers.origin !== 'http://' + host ||
          request.headers['content-type']?.split(';')[0] !== 'application/json') {
        console.warn('Herdr dashboard: role settings request refused (mode or request validation).');
        response.writeHead(403).end(JSON.stringify({ error:'Direct apply is not available for this dashboard session.' }));
        return;
      }
      const enrollment=agentAccess();
      if (!canEditAgents(enrollment)) {
        response.writeHead(403).end(JSON.stringify({error:'An edit-enrolled owner client is required for role changes.'}));
        return;
      }
      const body=await readJson(request);
      const isOpenCode=config().agents.some(a=>a.role===body?.role&&a.harness==='opencode');
      let openCodeModels=[];
      if(isOpenCode){
        if(!ownerToken||ownerMode==='preview'){
          response.writeHead(403).end(JSON.stringify({error:'Open the normal owner dashboard to update OpenCode models.'}));
          return;
        }
        const {providers}=await checkConnections({runtime:'opencode',projectDir:enrollment===null?common.DATA_DIR:agentInventoryDirectory(enrollment)});
        const connection=providers.find(p=>p.id==='opencode');
        openCodeModels=connection?roleSettings.modelAvailability(config(),connection,{state:common.readState(),owner:common.localOwnerId()}).modelsByRole?.[body.role]||[]:[];
      }else {
        try {
          if (!codexCatalog || codexCatalog.expires <= Date.now()) {
            codexCatalog={entries:await listCodexModels(),expires:Date.now()+60000};
          }
        } catch {
          response.writeHead(503).end(JSON.stringify({error:'Could not confirm model options from your Codex CLI.'}));
          return;
        }
      }
      let inventory;
      if (!isOpenCode&&(Array.isArray(body?.selectedMcpServers)||Object.hasOwn(body||{},'mcpOverrides'))) {
        try { inventory=await listMcpServers(agentInventoryDirectory(enrollment)); }
        catch {
          response.writeHead(503).end(JSON.stringify({error:'Could not verify the Codex MCP list. No settings were changed.'}));
          return;
        }
      }
      try {
        const result=await withState(state=>{
          const current=agentAccess(state);
          if (!canEditAgents(current)||!sameAgentAccess(current,enrollment))
            throw Object.assign(new Error('The enrolled client changed. Reload Agent Management and review again.'),{status:409});
          const actual=config().agents.find(a=>a.role===body?.role);
          if(isOpenCode!==(actual?.harness==='opencode'))throw Object.assign(new Error('The role runtime changed. Reload Agent Management.'),{status:409});
          return roleSettings.apply(organization,body,{models:isOpenCode?[]:codexCatalog?.entries,openCodeModels,state:()=>state,inventory});
        });
        console.log('Herdr dashboard: role settings '+(result.changed?'applied':'unchanged')+' for '+body.role+'.');
        response.end(JSON.stringify(result));
      } catch (error) {
        if (!error.status) throw error;
        console.warn('Herdr dashboard: role settings refused (HTTP '+error.status+').');
        response.writeHead(error.status).end(JSON.stringify({error:error.message}));
      }
      return;
    }
    if (roles) {
      const enrollment=agentAccess();
      if(enrollment===null&&!require('../src/setup/config-readiness.cjs').configOrUninitialized(common)){
        response.end(JSON.stringify({agents:[],mcpNames:[],opencodeModelRoles:[],canApply:false,canManage:false}));return;
      }
      const {mcpNames, agents, useModelOverrides} = describeRoles();
      const canApply = canEditAgents(enrollment) && useModelOverrides===true;
      const pilot=require('../src/runtimes/opencode-v2-managed.cjs'),cfg=config();
      const opencodeModelRoles=ownerToken?[...pilot.eligibleReadRoles(cfg),...cfg.agents.filter(a=>pilot.eligibleDirectoryEditor(cfg,a.role)).map(a=>a.role),...cfg.agents.filter(require('../src/runtimes/runtime-policy.cjs').configuredOpenCodeCoordinator).map(a=>a.role)]:[];
      response.end(JSON.stringify({mcpNames, canApply, canManage:!!ownerToken&&ownerMode!=='preview'&&canApply,
        canUseLocalEngineer:!!ownerToken&&roleSettings.canUseLocalEngineer(cfg),
        canRestoreCodexEngineer:!!ownerToken&&!!roleSettings.canRestoreCodex(cfg.agents.find(a=>a.role==='engineer')),
        canRestoreCodexRoles:ownerToken?cfg.agents.filter(roleSettings.canRestoreCodex).map(a=>a.role):[],
        revision:canApply ? roleSettings.revision(organization) : null, agents, opencodeModelRoles}));
      return;
    }
    if (prepareEdit) {
      const enrollment=profile(),cfg=config(),pilot=require('../src/runtimes/opencode-v2-managed.cjs');
      if(!ownerToken||ownerMode!=='edit'||enrollment.clientProfile.access!=='edit'||
         !permittedTool(enrollment,SUBMIT_TOOL)||!pilot.eligibleEngineer(cfg)){
        response.writeHead(403).end(JSON.stringify({error:'Open the normal owner dashboard with a reviewed OpenCode Engineer.'}));
        return;
      }
      const project=require('../src/project-identity.cjs').resolve(enrollment.projectKey);
      try {
        const {workspace,files}=require('../src/tasks/task-workspace.cjs').nativeEditOptions(project,randomBytes(6).toString('hex'));
        const token=randomBytes(24).toString('base64url'),model=cfg.agents.find(a=>a.role==='engineer').model;
        reviewedEdit=undefined;
        preparedEdit={token,workspace,model,enrollmentId:enrollment.id,projectKey:project.key,expires:Date.now()+15*60*1000};
        response.end(JSON.stringify({plan:token,files,model}));
      }catch{
        response.writeHead(409).end(JSON.stringify({error:'Could not prepare an isolated checkout. Check that the project is a Git repository with a supported committed baseline.'}));
      }
      return;
    }
    if (reviewEdit) {
      const enrollment=profile(),pilot=require('../src/runtimes/opencode-v2-managed.cjs'),cfg=config();
      if(!ownerToken||ownerMode!=='edit'||enrollment.clientProfile.access!=='edit'||
         !permittedTool(enrollment,SUBMIT_TOOL)||!pilot.eligibleEngineer(cfg)){
        response.writeHead(403).end(JSON.stringify({error:'Open the normal owner dashboard with a reviewed OpenCode Engineer.'}));
        return;
      }
      const input=await readJson(request);
      const goal=typeof input?.goal==='string'?input.goal.trim():'';
      const scopeApi=require('../src/tasks/task-scope.cjs');
      const keys=input&&Object.keys(input).sort().join(',');
      const fromPlan=keys==='files,goal,plan';
      const targets=keys==='baseline,file,goal,worktree'?{path:input.file}:
        keys==='baseline,files,goal,worktree'||fromPlan?{paths:input.files}:null;
      const files=scopeApi.nativeEditPaths(targets);
      if(!files||goal.length<12||goal.length>4000||!fromPlan&&(typeof input.worktree!=='string'||input.worktree.length>1024||
        typeof input.baseline!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.baseline))){
        response.writeHead(400).end(JSON.stringify({error:'Describe the edit and choose one to eight distinct tracked files.'}));
        return;
      }
      const model=cfg.agents.find(a=>a.role==='engineer').model,plan=fromPlan?preparedEdit:null;
      if(fromPlan&&(!plan||input.plan!==plan.token||plan.expires<=Date.now()||
         plan.projectKey!==enrollment.projectKey||plan.enrollmentId!==enrollment.id||plan.model!==model)){
        response.writeHead(409).end(JSON.stringify({error:'The file list or Engineer assignment changed. Reload files and review again.'}));
        return;
      }
      const workspace=plan?plan.workspace:{path:input.worktree,baseline:input.baseline};
      const project=require('../src/project-identity.cjs').resolve(enrollment.projectKey);
      const scope={role:'engineer',...(targets.paths?{paths:files}:targets),version:pilot.VERSION,model};
      let review;
      try {
        const engine=require('../src/tasks/task-workspace.cjs');
        review=plan?engine.reviewPlannedNativeEdit(project,workspace,scope):await engine.reviewNativeEdit(project,workspace,scope);
      }catch(error){
        response.writeHead(409).end(JSON.stringify({error:plan?error.message:
          'The chosen checkout must be a clean linked worktree of this project at the approved SHA, with every requested file already tracked.'}));
        return;
      }
      const data=await checkConnections({runtime:'opencode',projectDir:plan?path.dirname(workspace.path):review.checkout.path});
      if(!data.providers[0]?.pilotModels?.some(x=>x.id===model)){
        response.writeHead(409).end(JSON.stringify({error:'The reviewed OpenCode runtime and selected Engineer model are not available.'}));
        return;
      }
      const current=profile();
      if(current.id!==enrollment.id||(plan&&(preparedEdit!==plan||plan.expires<=Date.now()))||
         !pilot.eligibleEngineer(config())||config().agents.find(a=>a.role==='engineer').model!==model){
        response.writeHead(409).end(JSON.stringify({error:'The owner session or Engineer changed. Review the edit again.'}));
        return;
      }
      const token=randomBytes(24).toString('base64url');
      reviewedEdit={token,enrollmentId:enrollment.id,projectKey:project.key,goal,
        workspace:{...workspace,path:review.checkout.path},scope,model,fingerprint:review.checkpoint.fingerprint,
        expires:Date.now()+120000};
      response.end(JSON.stringify({review:token,worktree:review.checkout.path,baseline:workspace.baseline,
        ...(scope.path?{file:scope.path}:{}),...(plan?{newBranch:workspace.create_branch}:{}),files,model,goal}));
      return;
    }


    if(teamReviewRoute){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!ownerToken||ownerMode!=='edit')return reply({error:'Open a registered project in the normal owner dashboard to review a team run.'},403);
      const enrollment=profile();
      if(!canReviewTeam(enrollment))return reply({error:'Owner edit access to this project is required.'},403);
      const input=await readJson(request);
      if(!input||Object.keys(input).sort().join(',')!=='goal,revision,teamId'||typeof input.goal!=='string'||
         !/^[a-f0-9]{16}$/.test(input.teamId||'')||!/^[a-f0-9]{64}$/.test(input.revision||'')||
         input.goal.trim().length<12||input.goal.length>4000)
        return reply({error:'Choose a saved team and provide a text brief of 12 to 4000 characters.'},400);
      reviewedTeamRun=undefined;
      const owner=enrollment.ownerId,project=require('../src/project-identity.cjs').resolve(enrollment.projectKey);
      const now=Date.now(),goal=input.goal.trim();
      const pinned=currentTeamProof({state:common.readState(),owner,teamId:input.teamId,revision:input.revision,cfg:config(),now});
      const token=randomBytes(24).toString('base64url');
      reviewedTeamRun={token,owner,enrollmentId:enrollment.id,projectKey:enrollment.projectKey,projectIdentity:project.identity,
       goal,pinned,expires:now+120000};
      return reply({review:token,project:enrollment.projectKey,goal,
       approvalProfile:require('../src/config/capability-approvals.cjs').settings(config()).profiles.delegate&&Object.hasOwn(config(),'capabilityApprovals')?'Routine':'Standard',
       members:pinned.members.map(({role,model,capability})=>({role,model,capability}))});
    }
    if(agentTeams){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode))return reply({error:'Open the normal private dashboard as owner.'},403);
      const enrollment=agentAccess(),cfg=ownerMode==='unbound'?require('../src/setup/config-readiness.cjs').configOrUninitialized(common):config();
      if(!canRunRoleTests(enrollment,cfg))return reply({error:'A connected local owner dashboard is required.'},403);
      const owner=common.localOwnerId(),teams=require('./agent-teams.cjs'),checks=require('./connections/capability-compatibility.cjs');
      const runtimeEvidence=state=>input=>{
        const target=checks.targetCapability({...input,runtimeFingerprint:currentCapabilityBinding(input.runtime,input.model)});
        if(!target)return null;
        const proof=checks.lookupCapabilityEvidence(state,owner,target);
        return proof?{lastPass:proof.lastPass,latestAttempt:proof.latest}:null;
      };
      const present=(state,currentCfg,result)=>({...result,canReviewTeam:canReviewTeam(enrollment),teams:result.teams.map(team=>{
        if(!canReviewTeam(enrollment)||team.mode!=='delegating')return {...team,dispatchReady:false};
        try{currentTeamProof({state,owner,teamId:team.id,revision:result.revision,cfg:currentCfg,now:Date.now()});return {...team,dispatchReady:true};}
        catch(error){return {...team,dispatchReady:false,dispatchReason:error.status===409?error.message.replace(/^Team review: /,''):'Refresh Connections and review the selected team.'};}
      })});
      try{
        if(request.method==='GET'){
          const state=common.readState();
          return reply(present(state,cfg,teams.view(state,owner,cfg,{canEdit:true,runtimeEvidence:runtimeEvidence(state)})));
        }
        const body=await readJson(request);
        const result=await withState(state=>{
          const current=agentAccess(state);
          if(!sameAgentAccess(current,enrollment)||!canRunRoleTests(current,cfg))throw Object.assign(new Error('Dashboard access changed.'),{status:403});
          const latestCfg=ownerMode==='unbound'?require('../src/setup/config-readiness.cjs').configOrUninitialized(common):config();
          if(!latestCfg)throw Object.assign(new Error('The roster changed. Reopen Team Management.'),{status:409});
          return present(state,latestCfg,teams.save(state,owner,body,latestCfg,{runtimeEvidence:runtimeEvidence(state)}));
        });
        return reply(result);
      }catch(error){
        const status=Number.isInteger(error.status)&&error.status>=400&&error.status<500?error.status:500;
        return reply({error:status===500?'Team planning changes could not be saved.':error.message},status);
      }
    }

    if(capabilityTests){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode))return reply({error:'Open the normal private dashboard as owner.'},403);
      const enrollment=agentAccess(),cfg=ownerMode==='unbound'?require('../src/setup/config-readiness.cjs').configOrUninitialized(common):config();
      if(!canRunRoleTests(enrollment,cfg))return reply({error:'A connected local owner dashboard is required.'},403);
      const ownerId=common.localOwnerId(),checks=require('./connections/capability-compatibility.cjs');
      if(request.method==='GET')return reply({tests:checks.publicResults(common.readState(),ownerId,Date.now(),
        record=>currentCapabilityBinding(record.runtime,record.model)===record.runtimeFingerprint)});
      const body=await readJson(request);
      if(!body||typeof body!=='object'||Array.isArray(body)||
          !['capability,executionPath,model,runtime,runtimeFingerprint','capability,executionPath,model,runtime,runtimeFingerprint,workspaceRevision'].includes(Object.keys(body).sort().join(',')))return reply({error:'Choose a model, capability and execution path.'},400);
      const target=checks.targetCapability(body);
      if(!target)return reply({error:'No reviewed diagnostic is available for this exact model and execution path.'},409);
      if(target.requiresApprovedWorkspace!==true&&Object.hasOwn(body,'workspaceRevision'))return reply({error:'This check does not accept a workspace revision.'},400);
      if(target.requiresCodexProfile===true&&!require('../src/setup/managed-codex-profile.cjs').readProfile(common.DATA_DIR))return reply({error:'Prepare and sign in to the separate Codex compatibility profile first.'},409);
      const reported=target.runtime==='codex'?await listCodexModels({cwd:common.DATA_DIR,includeAccount:true}).catch(()=>null):null;
      const catalog=target.runtime==='codex'?(reported?.account==='connected'?reported.models:[]):await require('../src/runtimes/opencode-discovery.cjs').listManagedOpenCodeModels();
      const item=catalog.find(item=>item.id===target.model),binding=require('./connections/runtime-binding.cjs');
      const fresh=item?binding.fingerprintCurrent(target.runtime,item):null;
      if(!binding.validFingerprint(fresh)||target.runtimeFingerprint!==fresh||currentCapabilityBinding(target.runtime,target.model)!==fresh)
        return reply({error:'Refresh Connections. The selected native runtime and model no longer match the reviewed check.'},409);
      const taskId=randomBytes(5).toString('hex');
      const fixedQa=target.workspacePurpose==='fixed-qa';
      const diagnosticGrant=target.requiresApprovedWorkspace===true?(fixedQa?require('../src/tasks/capability-qa-grant.cjs'):require('../src/tasks/capability-edit-grant.cjs')):null;
      const candidate=cfg=>diagnosticGrant.candidate(fixedQa?{cfg,model:target.model,runtimeFingerprint:fresh}:{cfg,model:target.model,fingerprint:fresh});
      const stateMatches=sample=>fixedQa?sample.mode==='fixture'&&['ready','edited'].includes(sample.state):sample.state==='ready';
      let workspaceCandidate,reservation;
      if(diagnosticGrant){
        if(!['unbound','edit','overview'].includes(ownerMode))return reply({error:'An owner dashboard with edit approval is required for the synthetic fixture.'},403);
        workspaceCandidate=candidate(cfg);
        if(!workspaceCandidate)return reply({error:'Keep the existing Codex coordinator configured before reviewing this OpenCode test. No assignments were changed.'},409);
        const sample=require('../src/setup/capability-test-workspace.cjs').status({data:common.DATA_DIR,ownerId});
        if(!sample.approved||!stateMatches(sample)||typeof body.workspaceRevision!=='string'||sample.revision!==body.workspaceRevision)return reply({error:fixedQa?'Create the approved synthetic workspace, then review its current revision before starting the fixed check.':'Create or reset the approved synthetic workspace, then review its current revision before starting Managed Edit.'},409);
        try{
          const listing=await common.herdr(['agent','list'],{timeoutMs:3000}),agents=listing?.result?.agents;
          const same=require('../src/project-identity.cjs').samePath;
          if(!Array.isArray(agents)||agents.some(a=>typeof a.cwd!=='string'||same(a.cwd,sample.workspacePath)))
            return reply({error:'Close any session using this test workspace; its idle status could not be verified.'},409);
        }catch{return reply({error:'Herdr could not verify the test workspace is idle.'},409);}
      }
      let reserved;
      try{reserved=await withState(state=>{
        const current=agentAccess(state);
        if(!sameAgentAccess(current,enrollment)||!canRunRoleTests(current,cfg))throw new Error('Dashboard access changed.');
        if(require('./connections/compatibility-batch.cjs').busy(state)||state.dashboardDirectRoleTests?.some(row=>row.ownerId===ownerId&&!row.finishedAt&&row.deadline>Date.now()))return false;
        if(diagnosticGrant){
          const cfgNow=ownerMode==='unbound'?require('../src/setup/config-readiness.cjs').configOrUninitialized(common):config();
          const selected=candidate(cfgNow);
          const same=require('../src/project-identity.cjs').samePath;
          const currentSample=require('../src/setup/capability-test-workspace.cjs').status({data:common.DATA_DIR,ownerId});
          if(!currentSample.approved||!stateMatches(currentSample)||currentSample.revision!==body.workspaceRevision||JSON.stringify(selected)!==JSON.stringify(workspaceCandidate)||
             Object.values(state.sessions||{}).some(s=>(s.tasks||[]).some(t=>
              ['queued','starting','running','awaiting_report','awaiting_owner_approval'].includes(t.state)&&same(t.checkoutIdentity?.path,currentSample.workspacePath))||
              [s.ceo,...Object.values(s.workers||{})].some(r=>r&&r.phase!=='exited'&&same(r.cwd,currentSample.workspacePath))))
            throw Object.assign(Error('The test workspace or coordinator changed during review.'),{status:409});
        }
        if(!checks.begin(state,ownerId,target,taskId))return false;
        if(diagnosticGrant)reservation=diagnosticGrant.reserve(fixedQa?{data:common.DATA_DIR,ownerId,taskId,selected:workspaceCandidate,workspaceRevision:body.workspaceRevision}:
         {data:common.DATA_DIR,ownerId,runId:taskId,candidate:workspaceCandidate,workspaceRevision:body.workspaceRevision});
        return true;
      });}catch(error){
        if(reservation)diagnosticGrant.release(common.DATA_DIR,reservation);
        if(diagnosticGrant)return reply({error:'The exact synthetic workspace could not be reserved. Recheck its status and retry.'},409);
        throw error;
      }
      if(!reserved)return reply({error:'A diagnostic is already running.'},409);
      const {runSynthetic}=require('./connections/direct-role-test.cjs');
      void Promise.resolve().then(()=>target.executionPath!=='direct'?target.run({data:common.DATA_DIR,ownerId,taskId,candidate:workspaceCandidate,reservation}):runSynthetic(target.fixture,target.model,target.run))
       .then(async outcome=>{
        if(outcome?.result!=='passed')return outcome;
        const after=target.runtime==='opencode'?(await require('../src/runtimes/opencode-discovery.cjs').listManagedOpenCodeModels())
          .find(model=>model.id===target.model):item;
        if(!after||binding.fingerprintCurrent(target.runtime,after)!==fresh||currentCapabilityBinding(target.runtime,target.model)!==fresh)
          return {result:'failed',reason:'The runtime or model route changed during the diagnostic. Refresh and run it again.'};
        return outcome;
       })
       .catch(()=>({result:'failed',reason:'The isolated diagnostic could not finish.'}))
       .then(outcome=>withState(state=>checks.finish(state,ownerId,target,taskId,outcome)))
       .catch(()=>console.warn('Capability diagnostic result could not be saved.'));
      return reply({taskId},202);
    }
    if(roleTests){
      const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
      if(!ownerToken||!['unbound','edit','overview'].includes(ownerMode))return reply({error:'Open the normal private dashboard as owner.'},403);
      const enrollment=agentAccess(),cfg=ownerMode==='unbound'?require('../src/setup/config-readiness.cjs').configOrUninitialized(common):config();
      if(!canRunRoleTests(enrollment,cfg))return reply({error:'A local owner dashboard with a configured roster is required.'},403);
      const ownerId=common.localOwnerId(),profiles=require('../src/config/capability-policy.cjs');
      const pilot=require('../src/runtimes/opencode-v2-managed.cjs');
      const valid=require('../src/runtimes/opencode-model.cjs').validManagedModel;
      const codexProbe=require('../src/runtimes/codex-direct-text.cjs');
      const records=state=>Array.isArray(state.dashboardDirectRoleTests)?state.dashboardDirectRoleTests:[];
      const belongs=record=>record.ownerId===ownerId;
      const running=record=>!record.finishedAt&&record.deadline>Date.now();
      function target(role,runtime,capability){
        const matches=cfg.agents.filter(a=>a.role===role),agent=matches.length===1?matches[0]:null;
        const workflow=directRoleCapability(agent,runtime,capability);
        if(!workflow)return null;
        if(runtime==='codex'){
          if(workflow==='read')return {agent,workflow,fixture:'text',version:codexProbe.VERSION,run:codexProbe.runDirectCodexText};
          const work=require('../src/runtimes/codex-direct-work.cjs');
          if(workflow==='edit')return {agent,workflow,fixture:'codex-edit',version:work.VERSION,run:work.runDirectCodexEdit};
          if(workflow==='test')return {agent,workflow,fixture:'codex-test',version:work.VERSION,run:work.runDirectCodexQa};
          return null;
        }
        if(workflow==='read')return {agent,workflow,version:pilot.VERSION,run:pilot.runDirectReadProbe};
        const rehearsal=require('../src/setup/ceo-rehearsal.cjs');
        if(workflow==='delegate'&&process.platform==='win32'&&typeof rehearsal.runDashboardProbe==='function')
          return {agent,workflow,version:'ceo-rehearsal-v1',model:pilot.MODEL,run:rehearsal.runDashboardProbe};
        if(workflow==='edit')return {agent,workflow,version:pilot.VERSION,run:pilot.runDirectEditProbe};
        if(workflow==='test')return {agent,workflow,version:pilot.VERSION,run:pilot.runDirectQaProbe};
        return null;
      }
      if(request.method==='GET'){
        return reply({tests:records(common.readState()).filter(belongs).flatMap(record=>{
          const runtime=record.runtime??'opencode';
          if(!['codex','opencode'].includes(runtime))return [];
          const selected=target(record.role,runtime,record.workflow??'read');
          if(!selected||typeof selected.run!=='function'||selected.model&&selected.model!==record.model||profiles.identity(selected.agent)!==record.profileIdentity||record.version!==selected.version||
            selected.workflow!==(record.workflow??'read'))return [];
          return [{role:record.role,runtime,model:record.model,workflow:selected.workflow,capability:selected.workflow,scope:'direct',taskId:record.taskId,
            result:record.result??null,running:running(record),reason:record.reason||
            (!record.finishedAt&&!running(record)?'The diagnostic ended without a verified result.':undefined)}];
        })});
      }
      const body=await readJson(request);
      const keys=body&&typeof body==='object'&&!Array.isArray(body)?Object.keys(body).sort().join(','):'';
      const runtime=keys==='model,role'?'opencode':['model,role,runtime','capability,model,role,runtime'].includes(keys)?body.runtime:null;
      if(!['codex','opencode'].includes(runtime)||typeof body.role!=='string'||Object.hasOwn(body,'capability')&&!profiles.CAPABILITIES.includes(body.capability)||!(runtime==='codex'?codexProbe.validModel(body.model):valid(body.model)))
        return reply({error:'Choose a reported model and an eligible role.'},400);
      const selected=target(body.role,runtime,body.capability);
      if(!selected||typeof selected.run!=='function')return reply({error:'This role has no approved isolated diagnostic.'},409);
      const {agent,workflow,run,version,fixture=workflow}=selected;
      if(selected.model&&selected.model!==body.model)return reply({error:'Choose the reviewed local OpenCode model for this rehearsal.'},409);
      const reported=runtime==='codex'?await require('./connections/model-catalog.cjs').listCodexModels({cwd:common.DATA_DIR,includeAccount:true}).catch(()=>null):null;
      const catalog=runtime==='codex'?(reported?.account==='connected'?reported.models:[]):await require('../src/runtimes/opencode-discovery.cjs').listManagedOpenCodeModels();
      const model=catalog.find(item=>item.id===body.model);
      if(!model)return reply({error:'This exact model was not reported by the connected runtime. Refresh Connections first.'},409);
      const testId=randomBytes(5).toString('hex'),roleProfile=profiles.identity(agent);
      const record={taskId:testId,ownerId,
        role:agent.role,runtime,model:model.id,workflow,version,profileIdentity:roleProfile,deadline:Date.now()+(workflow==='delegate'?300000:240000)};
      const reserved=await withState(state=>{
        const current=agentAccess(state);
        if(!sameAgentAccess(current,enrollment)||!canRunRoleTests(current,cfg))throw new Error('Dashboard access changed.');
        const active=records(state);
        if(require('./connections/compatibility-batch.cjs').busy(state)||active.some(row=>belongs(row)&&running(row))||require('./connections/capability-compatibility.cjs').records(state)
          .some(row=>row.ownerId===ownerId&&require('./connections/capability-compatibility.cjs').running(row.latest)))return false;
        state.dashboardDirectRoleTests=[...active.filter(row=>!(belongs(row)&&row.role===record.role&&row.model===record.model&&(row.runtime??'opencode')===runtime&&(row.workflow??'read')===workflow)),record].slice(-256);
        return true;
      });
      if(!reserved)return reply({error:'A role diagnostic is already running.'},409);
      const {runSynthetic}=require('./connections/direct-role-test.cjs');
      void Promise.resolve().then(()=>workflow==='delegate'?run():runSynthetic(fixture,record.model,run))
      .catch(()=>({result:'failed',reason:'The isolated diagnostic could not finish.'})).then(outcome=>withState(state=>{
        const current=records(state).find(row=>row.taskId===testId&&belongs(row));
        if(!current||current.finishedAt)return;
        current.finishedAt=new Date().toISOString();
        current.result=outcome.result;
        current.reason=outcome.reason;
        if(outcome.summary)current.summary=outcome.summary;
      })).catch(()=>console.warn('Role diagnostic result could not be saved.'));
      return reply({taskId:testId},202);
    }
    if (settings || submit) {
      const enrollment = profile();
      const canSubmit = ownerMode!=='overview'&&permittedTool(enrollment, SUBMIT_TOOL);
      const cfg = config(), opencodeReadRoles = pilotReadRoles(cfg, canSubmit);
      if (settings) {
        response.end(JSON.stringify({
          project: enrollment.projectKey, directory: projectForKey(enrollment.projectKey).path, config:common.CONFIG_PATH, canSubmit,
          roles: cfg.agents.map(({ role, harness = 'codex', model }) => ({ role, harness, model })),
          canRunRoleTests:canRunRoleTests(enrollment,cfg),
          opencodeReadRoles,
          allProjectHistory:!!ownerToken&&ownerMode!=='preview',
          historyOnly:ownerMode==='overview',
          canArchiveTasks:!!ownerToken&&['edit','overview'].includes(ownerMode),
          canOpenHerdr:ownerCanOpenHerdr,
          canCheckCliHooks:!!ownerToken&&ownerMode!=='preview',canReviewSetup:canReviewSetup(),
          canStartHerdr:canStartHerdr(),
          canUseSettings:!!ownerToken&&ownerMode!=='preview',
          canUseAppearance:!!ownerToken&&['edit','overview'].includes(ownerMode),
          sampleRoles:ownerToken&&ownerMode==='edit'&&canSubmit?cfg.agents.filter(a=>(a.harness||'codex')==='codex'&&['ceo','notetaker','cto','security','devops'].includes(a.role)).map(a=>a.role):[],
          herdrTabUnavailable:herdrTabUnavailable(),
          ceoBrokerApprovals:ownerToken&&common.CONFIG_PATH===organization
            ?roleSettings.ceoBrokerApprovalStatus(organization,ownerMode!=='preview'&&roleSettings.canApply(allowRoleSettings,enrollment))
            :null,
          canReviewOpenCodeEdit:!!ownerToken&&ownerMode==='edit'&&canSubmit&&require('../src/runtimes/opencode-v2-managed.cjs').eligibleEngineer(cfg)
        }));
        return;
      }
      if (!canSubmit) {
        response.writeHead(403).end(JSON.stringify({ error: 'This client is enrolled for viewing only.' }));
        return;
      }
      const input = await readJson(request);

      if(input&&Object.hasOwn(input,'team_review')){
        const reply=(data,status=200)=>response.writeHead(status).end(JSON.stringify(data));
        const pending=reviewedTeamRun;
        if(!canReviewTeam(enrollment))return reply({error:'Owner edit access to this project is required.'},403);
        if(Object.keys(input).length!==1||typeof input.team_review!=='string'||!pending||
           input.team_review!==pending.token||pending.expires<=Date.now()||pending.enrollmentId!==enrollment.id||
           pending.projectKey!==enrollment.projectKey||pending.owner!==enrollment.ownerId)
          return reply({error:'This team approval is missing, expired, or out of date. Review again.'},409);
        reviewedTeamRun=undefined;
        const runnerEnv=await require('../src/setup/dashboard-owner.cjs').taskEnvironment(cfg,{requireBroker:true});
        const latest=(state,fresh,now)=>currentTeamProof({state,owner:pending.owner,teamId:pending.pinned.teamId,
          revision:pending.pinned.revision,cfg:fresh,now});
        const teamReview=require('../src/tasks/task-team.cjs').issueReview({...pending,latest,runnerEnv});
        const members=pending.pinned.members.map(m=>m.role),clients=require('../src/client-auth.cjs');
        const binding=readCredential(credential),args=clients.authorize(binding,SUBMIT_TOOL,{
          project_key:enrollment.projectKey,goal:pending.goal,allow_file_edits:false,
          task_scope:{implementation:false,testing:false,required_roles:members.filter(role=>role!=='ceo'),
           excluded_roles:cfg.agents.map(a=>a.role).filter(role=>!members.includes(role)).sort()}
        });
        const result=await require('../src/manager.cjs').requestTask(args,binding,null,null,{teamReview});
        return reply(result,202);
      }
      if(input&&Object.hasOwn(input,'edit_review')){
        const pilot=require('../src/runtimes/opencode-v2-managed.cjs');
        const review=reviewedEdit;
        if(!ownerToken||ownerMode!=='edit'||enrollment.clientProfile.access!=='edit'||Object.keys(input).length!==1||
           !review||typeof input.edit_review!=='string'||input.edit_review!==review.token||Date.now()>=review.expires||
           review.enrollmentId!==enrollment.id||review.projectKey!==enrollment.projectKey||
           !pilot.eligibleEngineer(cfg)||cfg.agents.find(a=>a.role==='engineer').model!==review.model){
          response.writeHead(409).end(JSON.stringify({error:'This Engineer approval is missing, expired, or out of date. Review again.'}));
          return;
        }
        reviewedEdit=undefined;
        const taskEnv=await require('../src/setup/dashboard-owner.cjs').taskEnvironment(cfg,{requireBroker:true});
        const project=require('../src/project-identity.cjs').resolve(enrollment.projectKey);
        let request;
        try {
          const engine=require('../src/tasks/task-workspace.cjs');
          request=await engine.approvedNativeEditRequest(project,enrollment.projectKey,review);
        }catch(error) {
          const message=error.message==='The worktree changed since review. Review again.' ? error.message :
            'The approved checkout or file list changed. Review again.';
          response.writeHead(409).end(JSON.stringify({error:message}));
          return;
        }
        const result=await readTool(SUBMIT_TOOL,request,taskEnv);
        response.writeHead(202).end(JSON.stringify(result));
        return;
      }
      const goal = typeof input?.goal === 'string' && input.goal.trim() && input.goal.length <= 4000 ? input.goal.trim() : null;
      if (!goal) {
        response.writeHead(400).end(JSON.stringify({ error: 'Enter a goal of 1 to 4000 characters.' }));
        return;
      }
      if (Object.keys(input).some(key => !['goal', 'opencode_read'].includes(key))) {
        response.writeHead(400).end(JSON.stringify({ error: 'The dashboard accepts read-only task requests only.' }));
        return;
      }
      const task_scope = { implementation: false, testing: false };
      if (Object.hasOwn(input, 'opencode_read')) {
        const read = input.opencode_read;
        if (!read || typeof read !== 'object' || Array.isArray(read) ||
            Object.keys(read).length !== 2 || !Object.hasOwn(read, 'role') || !Object.hasOwn(read, 'path') ||
            !opencodeReadRoles.includes(read.role) ||
            !require('../src/runtimes/opencode-v2-session.cjs').approvedFile(projectForKey(enrollment.projectKey).path, read.path)) {
          response.writeHead(400).end(JSON.stringify({ error: 'Choose an available OpenCode role and one existing file relative to this project (up to 64 KB).' }));
          return;
        }
        task_scope.required_roles = [read.role];
        task_scope.opencode_read = { role: read.role, path: read.path, version: '2.5.0' };
      }
      const taskEnv=ownerMode==='edit' ? await require('../src/setup/dashboard-owner.cjs').taskEnvironment(cfg) : {};
      const result = await readTool(SUBMIT_TOOL, {
        project_key: enrollment.projectKey, goal, allow_file_edits: false, task_scope
      },taskEnv);
      response.writeHead(202).end(JSON.stringify(result));
      return;
    }
    const history = require('../src/tasks/task-history.cjs');
    if (ownerToken) {
      const state = common.readState(), enrollment = profile(state), allOwnerProjects = ownerMode!=='preview';
      if(!match){
        response.end(JSON.stringify(history.list(enrollment.id,{limit:100},{state,archived:url.searchParams.get('archived')==='1',allOwnerProjects,folder:allOwnerProjects?folderQuery(url):null,canArchive:['edit','overview'].includes(ownerMode)})));
        return;
      }
      if(allOwnerProjects){
        const options={overview:ownerMode==='overview'};
        let snapshot;
        try{snapshot=history.dashboardOwnerRead(enrollment.id,match[1],state,options);}
        catch{response.writeHead(404).end(JSON.stringify({error:'Task not found for this owner.'}));return;}
        if(match[2]){
          response.end(JSON.stringify(history.dashboardOwnerRead(enrollment.id,match[1],state,{...options,reportOnly:true})));
          return;
        }
        if(!snapshot.inProject||url.searchParams.get('live')!=='1'){
          response.end(JSON.stringify(snapshot.view));return;
        }
        const live=await readTool('herdr_task_status',{task_id:match[1],include_live:true});
        const next=common.readState(), fresh=profile(next);
        if(fresh.id!==enrollment.id)throw new Error('Dashboard access changed.');
        live.dashboard=history.dashboardOwnerRead(fresh.id,match[1],next,options).view.dashboard;
        response.end(JSON.stringify(live));return;
      }
    }
    const result = match
      ? await readTool(match[2] ? 'herdr_task_report' : 'herdr_task_status', {
          task_id: match[1], ...(match[2] ? {} : { include_live: url.searchParams.get('live') === '1' })
        })
      : await readTool('herdr_tasks_list', { limit: 100 });
    if (ownerToken && match && !match[2]) {
      const state = common.readState(), enrollment = profile(state);
      result.dashboard = history.dashboardDetails(enrollment.id,match[1],state);
    }
    response.end(JSON.stringify(result));
  } catch (error) {
    if([400,404,409].includes(error.status))response.writeHead(error.status).end(JSON.stringify({error:error.message}));
    else if(error.code==='HSO_DASHBOARD_HERDR_UNAVAILABLE')response.writeHead(409).end(JSON.stringify({error:error.message}));
    else response.writeHead(502).end(JSON.stringify({ error: 'Could not read Herdr data. Check the local MCP service and client enrollment.' }));
  } finally {
    busy = false;
  }
});
function startDashboard(options = {}) {
  if (started) throw new Error('Dashboard is already starting.');
  credential = options.credentialFile ?? process.env.HSO_CLIENT_CREDENTIAL_FILE;
  ownerProject = options.ownerProject;
  ownerMode = options.ownerMode;
  herdrLifecycle = options.herdrLifecycle;
  const initialView=['connections','role-tests'].includes(options.initialView)?options.initialView:null;
  const unbound=ownerMode==='unbound';
  const background=require('../src/setup/dashboard-background-owner.cjs').onReady(options);
  if (!unbound&&(!credential || !path.isAbsolute(credential))) {
    throw new Error('Use multivision dashboard PROJECT, or set HSO_CLIENT_CREDENTIAL_FILE to an absolute path for an enrolled client.');
  }
  if (unbound||ownerProject) {
    const owner = require('../src/setup/dashboard-owner.cjs');
    if (!owner.isOwnerTerminal()&&!background) throw new Error('Open the owner dashboard from a regular interactive terminal outside Herdr.');
    if (!unbound){
      if (!['preview','edit','overview'].includes(ownerMode) || ownerMode !== 'preview' && !owner.hasEditableConfig())
        throw new Error('The normal dashboard requires private settings with model overrides enabled.');
      profile();
    }
    ownerToken = randomBytes(16).toString('base64url');
  }
  allowRoleSettings = (unbound|| (ownerProject ? ownerMode !== 'preview' : process.argv.includes('--allow-role-settings'))) && (process.stdin.isTTY === true||!!background) &&
    !['HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'].some(name => process.env[name]) &&
    !process.env.HSO_CONFIG && common.CONFIG_PATH === organization;
  if(ownerToken&&['unbound','edit','overview'].includes(ownerMode)){
    idleCleanup=require('./idle-cleanup.cjs').createPeriodicCleanup({
      enabled:()=>common.CONFIG_PATH===organization&&!process.env.HSO_CONFIG&&!process.env.HSO_DATA_DIR&&!process.env.HSO_TEST_MODE&&herdrLifecycle?.available===true,
      run:()=>require('../src/runner.cjs').sweepIdle(),latest:()=>require('../src/diagnostics/cleanup-log.cjs').latest(),idleMinutes:()=>common.config().idleWorkerMinutes,
      mayRun:()=>server.listening&&!busy&&!stopping});
    server.once('listening',()=>idleCleanup.start());server.once('close',()=>idleCleanup.stop());
  }
  let enrolledControl=false;
  // Enroll only normal local owner dashboards. The control receipt cannot
  // authorize browser requests or terminate any other process. Older instances
  // remain manual-close blockers. Never enroll an alternate configuration.
  if(ownerToken&&process.platform==='win32'&&!process.env.HSO_DATA_DIR&&!process.env.HSO_CONFIG&&!process.env.HSO_TEST_MODE){
    server.once('listening',()=>{
      try{
        const owner=common.localOwnerId();
        const controller=require('../src/setup/dashboard-control.cjs').createDashboardControl({data:common.DATA_DIR,root:common.ROOT,owner});
        const enrollment=controller.register({mode:ownerMode,mayClose:()=>{
          if(background)return !stopping&&mayCloseBackground();
          const entries=require('../src/setup/integration-blockers.cjs').recordedSessions(common.readState(),common.runnerActive);
          return server.listening&&!busy&&idleCleanup?.status().running!==true&&common.localOwnerId()===owner&&
            !!entries&&entries.every(row=>row.reasons.every(reason=>reason==='retained_agent'));
        },close:()=>{console.log('Closing this dashboard at the reviewed removal request.');if(background)void closeBackground(null);else server.close();}});
        enrolledControl=true;
        const timer=setInterval(enrollment.poll,1000);timer.unref();
        server.once('close',()=>{clearInterval(timer);enrollment.dispose();});
      }catch{console.warn('[!] Automatic dashboard close is unavailable; close this dashboard from its own terminal before removal.');}
    });
  }
  const mayCloseBackground=()=>{
    if(!server.listening||busy||idleCleanup?.status().running===true)return false;
    try{
      const state=common.readState(),entries=require('../src/setup/integration-blockers.cjs').recordedSessions(state,common.runnerActive);
      require('../src/setup/removal-preparation.cjs').assertCompatibilityIdle(state);
      const known=new Set(['completed','reported','failed','cancelled','incomplete','needs_review','needs_attention']);
      const reserves=require('../src/tasks/task-reservations.cjs').reservesCheckout;
      return !!entries&&entries.every(row=>Array.isArray(row.session.tasks)&&row.session.tasks.every(t=>known.has(t.state)&&t.resumePending!==true&&t.ceoStatus!=='blocked'&&t.ceoDispatchAttempt?.state!=='pending'&&!reserves(t))&&row.reasons.every(reason=>reason==='retained_agent')&&(!row.reasons.length||row.session.ownerId===common.localOwnerId()));
    }catch{return false;}
  };
  async function closeBackground(stopHerdr){
    if(stopping||!mayCloseBackground())return {closed:false};
    stopping=true;
    let herdr={action:'kept'};
    try{
      await common.withStateLock(()=>{if(!mayCloseBackground())throw Error('busy');});
      if(stopHerdr)try{herdr=await stopHerdr();}catch{herdr={action:'unverified'};}
      let completion;
      await common.withStateLock(()=>{
        if(!mayCloseBackground())throw Error('busy');
        completion=new Promise(resolve=>server.close(()=>resolve()));
        server.closeIdleConnections();
      });
      await completion;
      return {closed:true,herdr};
    }catch{stopping=false;return {closed:false,herdr};}
  }
  started = true;
  server.listen(0, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + server.address().port;
    if(background){
      if(!enrolledControl){server.close();process.exitCode=1;if(process.connected)process.disconnect();return;}
      void background({port:server.address().port,token:ownerToken,server,mayClose:mayCloseBackground,close:closeBackground});return;
    }
    if (ownerToken) {
      const color = process.stdout.isTTY === true && !process.env.NO_COLOR && process.env.TERM !== 'dumb' && process.stdout.hasColors?.() === true;
      const paint = (code, text) => color ? '\x1b[' + code + 'm' + text + '\x1b[0m' : text;
      console.log('MultiVision dashboard | ' + (ownerMode==='unbound'?'All tasks':ownerMode==='overview'?'All projects':ownerProject));
      console.log('Mode: ' + (ownerMode === 'preview' ? 'Preview' : ['overview','unbound'].includes(ownerMode)?'Normal (task overview)':'Normal'));
      if(initialView)console.log('View: '+(initialView==='connections'?'AI Connections':'Role Compatibility')+' (terminal status: multivision '+initialView+' --status)');
      console.log(paint(32, '[OK]') + ' Ready on this computer');
      console.log('Open privately: ' + paint(36, url + '/' + (initialView?'?view='+initialView:'') + '#k=' + ownerToken));
    } else {
      console.log(allowRoleSettings ? 'Role settings: Apply enabled for model, effort and reviewed MCP selections.' :
        'Role settings: draft-only. Use --allow-role-settings in an interactive owner terminal to enable Apply.');
      console.log('Herdr dashboard: ' + url);
      console.log('Organization config: ' + common.CONFIG_PATH);
    }
  });
  return server;
}
if (require.main === module) startDashboard();
module.exports = { startDashboard };
