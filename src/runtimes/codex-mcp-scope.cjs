'use strict';
// The selected ordinary MCP tool profile is pinned to one owner-approved
// directory assignment. Native sandbox and owner approval policy are unchanged.
const path=require('node:path'),{createHash}=require('node:crypto');
const directories=require('../project-directory.cjs');
const profiles=require('../config/capability-policy.cjs');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function scopeForTask(agent,task,cwd){
 if(!Object.hasOwn(agent,'mcpToolSelection'))return null;
 const selection=require('../config/mcp-tool-policy.cjs').validateSelection(agent);
 if(!selection||task?.directoryWork!==true||task.approvedTeam||task.workflow||
    !task.approvedAt||typeof task.id!=='string'||!task.id||
    agent.role==='ceo'||(agent.harness||'codex')!=='codex'||
    profiles.capabilitiesFor(agent).includes('delegate'))
  throw Error('Reviewed MCP tools require an exact non-delegating Codex directory task.');
 const profileIdentity=profiles.identity(agent);
 if(task.directoryAgentPlan?.[agent.role]?.profileIdentity!==profileIdentity||
    task.permissionProfilePlan?.[agent.role]!==profileIdentity||
    !directories.equal(task.checkoutIdentity,selection.checkout))
  throw Error('Reviewed MCP tools differ from the approved task or checkout; review again.');
 directories.assertDirectory(selection.checkout,cwd);
 const binding={taskId:task.id,profileIdentity};
 return {selection,binding,alias:selection.profile.tools.length?'mvscope_'+digest([agent.role,selection.server,profileIdentity]).slice(0,16):null};
}
function assertRecord(record,scope){
 if(scope){
  if(!record?.mcpScopeBinding||JSON.stringify(record.mcpScopeBinding)!==JSON.stringify(scope.binding)||record.resumeSessionId||
     !directories.equal(record.checkoutIdentity,scope.selection.checkout))
   throw Error('Owned worker MCP tool scope changed; retire it before starting a new task.');
 }else if(record?.mcpScopeBinding)throw Error('Owned worker has a previous MCP tool scope; retire it before reuse.');
}
async function verifyRegistration(scope,{registeredTransport=require('./codex-mcp-registration.cjs').registeredTransport}={}){
 if(!scope)return;
 const {selection}=scope;
 const actual=await registeredTransport(selection.server,selection.checkout.path);
 if(digest(actual)!==digest(selection.profile.transport))throw Error('Reviewed MCP server configuration changed; review again.');
}
function proxyArgs(scope){
 if(!scope?.alias)return [];
 const profile=JSON.stringify(scope.selection.profile);
 if(Buffer.byteLength(profile,'utf8')>8192)throw Error('Reviewed MCP tool scope is too large.');
 const base='mcp_servers.'+scope.alias;
 const settings={command:process.execPath,args:[path.resolve(__dirname,'mcp-tool-proxy.cjs'),profile],cwd:scope.selection.checkout.path,enabled:true,required:true,enabled_tools:scope.selection.profile.tools.map(tool=>tool.name)};
 return Object.entries(settings).flatMap(([key,value])=>['-c',base+'.'+key+'='+JSON.stringify(value)]);
}
async function verifyProxy(scope,flags,{run=require('../process-command.cjs').runCommand,executable=require('./codex-executable.cjs').codexExecutable()}={}){
 if(!scope?.alias)return;
 let row;
 try{
  row=JSON.parse(await run(executable,[...flags,'mcp','get',scope.alias,'--json'],{cwd:scope.selection.checkout.path,timeoutMs:12000}));
 }catch{throw Error('Could not verify the scoped Codex MCP proxy configuration.');}
 const exact=(value,keys)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.sort().join(',');
 const t=row?.transport,expectedArgs=[path.resolve(__dirname,'mcp-tool-proxy.cjs'),JSON.stringify(scope.selection.profile)];
 if(!exact(row,['name','enabled','disabled_reason','transport','enabled_tools','disabled_tools','startup_timeout_sec','tool_timeout_sec'])||
    !exact(t,['type','command','args','cwd','env','env_vars'])||row.name!==scope.alias||row.enabled!==true||row.disabled_reason!==null||
    t?.type!=='stdio'||t.command!==process.execPath||t.cwd!==scope.selection.checkout.path||
    JSON.stringify(t.args)!==JSON.stringify(expectedArgs)||t.env!==null||
    !Array.isArray(t.env_vars)||t.env_vars.length!==0||
    JSON.stringify(row.enabled_tools)!==JSON.stringify(scope.selection.profile.tools.map(tool=>tool.name))||
    row.disabled_tools!==null||row.startup_timeout_sec!==null||row.tool_timeout_sec!==null)
  throw Error('The effective Codex MCP proxy differs from the exact reviewed tool scope.');
}
module.exports={scopeForTask,assertRecord,verifyRegistration,proxyArgs,verifyProxy};
