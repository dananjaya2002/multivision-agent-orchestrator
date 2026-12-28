'use strict';

// Scoped OpenCode CEO lane: one read-only task and one Codex reader.
// The dashboard must not present this as an assignable capability without E2E proof.
const {validManagedModel}=require('./opencode-model.cjs');
const profiles=require('../config/permission-profiles.cjs');
const OPEN_CODE_V2='opencode-v2';
const path=require('node:path'),os=require('node:os');
const actions=Object.freeze(['list_workers','request_worker','delegate_worker','worker_status','read_worker_report']);
const approvalProfiles=new Set(['standard','routine']);
function selectApprovalProfile(value='standard'){
 if(!approvalProfiles.has(value))throw new Error('Unknown OpenCode CEO approval profile.');
 return value;
}
function taskApprovalProfile(task){
 if(!task)return null;
 const value=task.opencodeCeoApprovalProfile===undefined?'standard':task.opencodeCeoApprovalProfile;
 return approvalProfiles.has(value)?value:null;
}
function matchesApprovalProfile(record,task,expected){
 const profile=taskApprovalProfile(task),broker=record?.brokerMcp;
 const recorded=broker?.approvalProfile===undefined?'standard':broker.approvalProfile;
 return !!profile&&!!broker&&broker.routineApprovals!==true&&recorded===profile&&
  (expected===undefined||expected===profile);
}

function configured(agent){
 return agent?.role==='ceo'&&profiles.supportsLegacyLane(agent)&&profiles.capabilitiesFor(agent).includes('delegate')&&agent.harness==='opencode'&&agent.ceoBrokerMcp===true&&
  agent.opencodeReviewed===true&&agent.appsEnabled===false&&agent.ceoBrokerRoutineApprovals!==true&&
  !Object.hasOwn(agent,'permissionProfile')&&!agent.mcpSelectionOnly&&
  !Object.values(agent.mcpServers||{}).some(Boolean)&&validManagedModel(agent.model);
}

function scoped(config,scope){
 const ceo=config.agents.find(a=>a.role==='ceo');
 if(!configured(ceo)||!scope||scope.implementation!==false||scope.testing!==false||scope.opencode_read||scope.opencode_edit||
    scope.required_roles?.length!==1||scope.qa_test_paths?.length)
  throw new Error('The scoped OpenCode CEO pilot requires one explicit read-only inspection role, without edits or testing.');
 const role=scope.required_roles[0],reader=config.agents.find(a=>a.role===role);
 if(!reader||(reader.harness||'codex')!=='codex'||!profiles.supportsLegacyLane(reader)||
    !profiles.capabilitiesFor(reader).includes('read'))
  throw new Error('The scoped OpenCode CEO pilot requires one configured Codex inspection specialist.');
 return {...scope,excluded_roles:config.agents.filter(a=>a.role!=='ceo'&&a.role!==role).map(a=>a.role).sort()};
}

function brokerProfile(record,task,grant,configPath,dataDir,env=process.env){
 const {digest}=require('../ceo-broker-mcp.cjs');
 if(!task||record.role!=='ceo'||record.harness!=='opencode'||record.opencodeV2?.ceo!==true||
    record.opencodeV2.taskId!==task.id||record.brokerMcp?.taskId!==task.id||record.brokerMcp.runtime!==OPEN_CODE_V2||
    !matchesApprovalProfile(record,task)||!/^mvceo_[a-f0-9]{64}$/.test(grant||'')||
    record.brokerMcp.digest!==digest(grant)||task.opencodeCeoModel!==record.model||
    task.harnessPlan?.ceo!=='opencode'||!record.permissionProfileIdentity||
    task.permissionProfilePlan?.ceo!==record.permissionProfileIdentity||
    !record.allocationTerminalId||!path.isAbsolute(configPath)||!path.isAbsolute(dataDir))
  throw new Error('Native OpenCode CEO broker launch is not authorized for this task.');
 const approvalProfile=taskApprovalProfile(task);
 // Native OpenCode intentionally replaces HOME/USERPROFILE. Pin the Codex
 // transcript home from the trusted parent, only inside the scoped broker.
 const codexHome=env.CODEX_HOME||path.join(os.homedir(),'.codex');
 if(!path.isAbsolute(codexHome))throw new Error('The native Codex transcript home must be absolute.');
 const environment={HSO_CONFIG:configPath,HSO_DATA_DIR:dataDir,HSO_CEO_MCP_GRANT:grant,HSO_CEO_MCP_RUNTIME:OPEN_CODE_V2,
  HSO_CEO_MCP_OPENCODE_APPROVAL_PROFILE:approvalProfile,HSO_CEO_CODEX_REPORT_HOME:codexHome};
 for(const key of ['HSO_HERDR_BIN','HERDR_CONFIG_PATH','XDG_CONFIG_HOME','HERDR_SESSION','HERDR_SOCKET_PATH'])
  if(env[key])environment[key]=env[key];
 if(!environment.HERDR_SESSION&&!environment.HERDR_SOCKET_PATH)
  throw new Error('Native OpenCode CEO broker requires a pinned Herdr endpoint.');
 return {
  permissions:[{action:'*',resource:'*',effect:'deny'},
   ...actions.map(name=>({action:'multivision_ceo_'+name,resource:'*',effect:approvalProfile==='routine'?'allow':'ask'}))],
  mcp:{servers:{multivision_ceo:{type:'local',protocol:'legacy',codemode:false,cwd:record.cwd,
   command:[process.execPath,path.resolve(__dirname,'../ceo-broker-mcp.cjs')],environment,
   timeout:{startup:10000,catalog:10000,execution:300000}}}}
 };
}
module.exports={configured,scoped,brokerProfile,selectApprovalProfile,taskApprovalProfile,matchesApprovalProfile};
