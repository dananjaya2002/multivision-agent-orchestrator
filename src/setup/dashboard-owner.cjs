'use strict';
const path=require('node:path');
const clients=require('../client-auth.cjs');
const c=require('../common.cjs');
const herdrMarkers=['HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'];

function isOwnerTerminal(){
 return process.stdin.isTTY===true&&process.stdout.isTTY===true&&
  !herdrMarkers.some(name=>process.env[name]);
}
function hasEditableConfig(){
 return !process.env.HSO_CONFIG&&c.CONFIG_PATH===c.LOCAL_CONFIG_PATH&&c.config().useModelOverrides===true;
}

async function prepareOwnerDashboard(args){
 if(!isOwnerTerminal())throw new Error('Open the dashboard from a regular interactive terminal outside Herdr.');
 const words=args.slice();let mode=words[0]==='preview'?(words.shift(),'preview'):'edit';
 const explicit=words[0]==='--project';
 if(explicit)words.shift();
 if(words.length>1||explicit&&!words.length||words[0]?.startsWith('-'))
  throw new Error('Usage: multivision dashboard [preview] [PROJECT]');
 const {configOrUninitialized,nextStep}=require('./config-readiness.cjs');
 const config=configOrUninitialized(c);
 if((!config||!config.projects.length)&&!words.length&&mode==='edit'){
  if(!process.env.HSO_CONFIG&&!hasEditableConfig())
   await require('./setup-lifecycle.cjs').prepareProjectlessDashboardConfig();
  return {ownerMode:'unbound'};
 }
 if(!config)throw new Error('No project configured. '+nextStep);
 const keys=config.projects.map(project=>project.key);
 if(!keys.length)throw new Error('No projects configured. '+nextStep);
 if(mode==='edit'&&!words.length)mode='overview';
 const project=words[0]??(keys.length===1||mode==='overview'?keys[0]:null);
 if(!project)throw new Error('Specify a project: multivision dashboard '+(mode==='preview'?'preview ':'')+'PROJECT. Configured projects: '+keys.join(', ')+'.');
 if(!keys.includes(project))throw new Error('Choose a configured project: '+keys.join(', ')+'.');
 c.projectForKey(project);
 if(mode!=='preview'&&!hasEditableConfig()){
  if(!await require('./setup-lifecycle.cjs').prepareDashboardConfig())
   throw new Error('Normal dashboard needs private settings with model overrides enabled and no HSO_CONFIG override. To inspect now: multivision dashboard preview '+project);
  c.projectForKey(project);
 }
 // The first project backs the private owner's existing preferences only.
 // In overview mode the HTTP server rejects project-bound task actions.
 const access=mode==='preview'?'read':'edit';
 const options={ownerProject:project,ownerMode:mode};
 const candidates=clients.list().filter(row=>row.project_key===project&&row.active&&row.access===access)
  .sort((a,b)=>Date.parse(b.expires_at)-Date.parse(a.expires_at));
 for(const row of candidates){
  const file=path.join(c.DATA_DIR,'clients',row.session_id+'.json');
  try{
   const s=clients.authenticate(clients.readCredential(file));
   if(s.projectKey===project&&s.clientProfile.access===access)return {...options,credentialFile:file};
  }catch{} // Expired, changed, missing or invalid credentials are not reused.
 }
 // The explicit launch in an interactive owner terminal is the startup action.
 // Browser authorization and approval checks still apply to dashboard requests.
 const enrollment=await clients.enroll(project,access);
 return {...options,credentialFile:enrollment.credential_file};
}
const {taskEnvironment}=require('./herdr-task-environment.cjs');
module.exports={isOwnerTerminal,hasEditableConfig,prepareOwnerDashboard,taskEnvironment};
