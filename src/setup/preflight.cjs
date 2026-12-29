'use strict';
const fs=require('node:fs'),path=require('node:path');
const c=require('../common.cjs');
const {configOrUninitialized,nextStep}=require('./first-run.cjs');
const {assessNodeVersion}=require('./node-version-policy.cjs');
function findExecutable(names,env=process.env) {
 const parts=String(env.PATH||env.Path||'').split(path.delimiter).filter(Boolean);
 for(const directory of parts)for(const name of names){
  const candidate=path.join(directory,name);
  try{if(fs.statSync(candidate).isFile())return candidate;}catch{}
 }
 return null;
}
// The runtime is independent of project initialization. An empty roster still
// proves the selected local Herdr endpoint answered.
async function inspectHerdr(herdr=c.herdr){
 try{
  const response=await herdr(['agent','list'],{timeoutMs:5000});
  if(!Array.isArray(response?.result?.agents))throw new Error('Invalid roster');
  return {herdr_server:'reachable',herdr_agents:response.result.agents.length,server_error_category:null};
 }catch(error){
  const category=/permission|access.denied|elevat/i.test(String(error.message))?'permission_boundary':'connection_or_protocol';
  return {herdr_server:'unreachable',herdr_agents:null,server_error_category:category};
 }
}
// Only reads local configuration and the Herdr roster. Never starts the server
// or agents, asks for elevated access, or reads capability keys.
async function check(options={}) {
 const cfg=configOrUninitialized(c);
 const lookup=options.lookup||findExecutable,adapters=require('../agent-adapters.cjs');
 const {findOpenCode}=require('../runtimes/opencode-executable.cjs');
 const capabilities=cfg?adapters.list():[];
 const harnesses=cfg?capabilities.map(info=>info.harness):['codex','opencode'];
 const installed=harnesses.map(harness=>({harness,binary_present:harness==='opencode'?!!findOpenCode({find:lookup}):!!lookup(adapters.resolve(harness).executableNames())}));
 const codex=installed.find(x=>x.harness==='codex')?.binary_present;
 const herdr=process.env.HSO_HERDR_BIN||lookup(process.platform==='win32'?['herdr.exe','herdr.cmd']:['herdr']);
 const connection=await inspectHerdr(options.herdr);
 const node=options.nodeVersion||process.version,nodeCompatibility=assessNodeVersion(node);
 const runtime={node,node_compatibility:nodeCompatibility,harness_binaries:installed,codex_binary_present:!!codex,herdr_binary_present:!!herdr,...connection};
 if(!cfg)return {...runtime,config:c.CONFIG_PATH,config_status:'not_initialized',
  readiness:'attention_required',next_step:nextStep};
 const projects=cfg.projects.map(p=>({key:p.key,exists:fs.existsSync(p.path)}));
 const roles=cfg.agents.map(a=>{
  try{c.roleText(a.role);return {role:a.role,instructions:'valid',model:a.model,harness:adapters.resolve(a.harness).id,entitlement:'not_verified'};}
  catch{return {role:a.role,instructions:'missing_or_invalid',model:a.model,entitlement:'not_verified'};}
 });
 return {
  ...runtime,config:c.CONFIG_PATH,role_count:roles.length,specialist_limit:cfg.maxActiveSpecialists,
  projects,roles,agent_adapters:capabilities,
  readiness:nodeCompatibility.can_continue&&roles.every(r=>r.instructions==='valid')&&projects.every(p=>p.exists)&&installed.every(x=>x.binary_present)&&!!herdr&&connection.herdr_server==='reachable'?'basic_checks_pass':'attention_required',
  unverified:['Model/provider entitlement','CLI sandbox/resume argument compatibility','MCP approvals','Live CEO and specialist delegation',...(installed.some(x=>x.harness==='opencode')?['OpenCode native export and Herdr integration identity (v2 requires explicit task scope)','Owner-reviewed OpenCode agent permissions; no Codex-equivalent sandbox assumed']:[])]
 };
}
module.exports={check,findExecutable,inspectHerdr};
