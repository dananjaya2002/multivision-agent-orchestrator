'use strict';
// The selected MCP transport is independent of native file/check/delegation
// permissions. This validator is pure and never opens a server or a project.
const path=require('node:path');
const {isProtectedMcpServer}=require('./owner-mcp.cjs');
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===[...keys].sort().join(',');
const validServer=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(v)&&!isProtectedMcpServer(v);
const fail=()=>{throw Error('Invalid reviewed MCP tool selection. Reopen the owner review.');};
function validateSelection(agent){
 if(!agent||!Object.hasOwn(agent,'mcpToolSelection'))return null;
 const selection=agent.mcpToolSelection;
 if(!exact(selection,['schema','server','checkout','profile'])||selection.schema!==1||!validServer(selection.server)||
  !exact(selection.checkout,['schema','path','device','inode'])||selection.checkout.schema!==1||
  typeof selection.checkout.path!=='string'||!path.isAbsolute(selection.checkout.path)||selection.checkout.path.length>1024||/[\x00-\x1f\x7f]/.test(selection.checkout.path)||
  typeof selection.checkout.device!=='string'||typeof selection.checkout.inode!=='string'||!/^[1-9][0-9]*$/.test(selection.checkout.device)||!/[1-9]/.test(selection.checkout.inode)||
  !/^[0-9]+$/.test(selection.checkout.inode||'')||
  (agent.harness||'codex')!=='codex'||agent.role==='ceo'||agent.capability==='delegate'||agent.permissionProfile==='ceo'||
  ['backend-engineer','ui-ux-engineer'].includes(agent.permissionProfile)||agent.capabilities?.includes('delegate')||agent.ceoBrokerMcp===true||agent.ceoBrokerRoutineApprovals===true||
  agent.appsEnabled!==false||agent.mcpSelectionOnly!==true||!agent.mcpServers||typeof agent.mcpServers!=='object'||Array.isArray(agent.mcpServers))fail();
 const profile=require('./mcp-tool-profile.cjs').validateProfile(selection.profile);
 const enabled=profile.tools.length>0,server=selection.server;
 if(Object.entries(agent.mcpServers).some(([name,value])=>name===server?value!==enabled:
   !(isProtectedMcpServer(name)&&value===false))||enabled&&agent.mcpServers[server]!==true)fail();
 return {schema:1,server,checkout:{schema:1,path:selection.checkout.path,device:selection.checkout.device,inode:selection.checkout.inode},profile};
}
function publicSelection(agent){
 const value=validateSelection(agent);
 return value?{server:value.server,checkout:value.checkout.path,catalogFingerprint:value.profile.catalogFingerprint,
  tools:value.profile.tools.map(({name,descriptorFingerprint})=>({name,descriptorFingerprint}))}:null;
}
module.exports={validateSelection,publicSelection,validServer};
