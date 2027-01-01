'use strict';
const path = require('node:path');
const {isProtectedMcpServer,selectedProtectedMcp}=require('../config/owner-mcp.cjs');

const {codexExecutable}=require('./codex-executable.cjs');

const validName=value=>typeof value==='string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
function parseMcpInventory(raw) {
  const data=JSON.parse(raw);
  if (!Array.isArray(data)) throw new Error('Invalid Codex MCP inventory');
  const records=new Map();
  for (const row of data) {
    if (!validName(row?.name) || typeof row.enabled!=='boolean' || records.has(row.name)) throw new Error('Invalid Codex MCP inventory');
    records.set(row.name,{name:row.name,enabled:row.enabled});
  }
  return [...records.values()].sort((a,b)=>a.name.localeCompare(b.name));
}
async function listMcpServers(cwd,{run=require('../process-command.cjs').runCommand,executable=codexExecutable(),launchFlags=[],timeoutMs=7000}={}) {
  if (!executable || !cwd || !path.isAbsolute(cwd)) throw new Error('Codex MCP inventory unavailable for the selected checkout');
  try { return parseMcpInventory(await run(executable,[...launchFlags,'mcp','list','--json'],{cwd,timeoutMs})); }
  catch { throw new Error('Could not verify Codex MCP inventory for this checkout; check Codex configuration.'); }
}
function assertNoProtectedSelection(overrides){
 const name=selectedProtectedMcp(overrides);
 if(name)throw new Error(name+' is reserved for MultiVision owner or internal runtime tools.');
}
function mcpOverrideArgs(overrides, inventory, selectionOnly=false) {
  assertNoProtectedSelection(overrides);
  if(selectionOnly){
    if(!Array.isArray(inventory)) throw new Error('Codex MCP inventory required for the saved role selection.');
    if(Object.entries(overrides||{}).some(([name,value])=>value===true&&!inventory.some(server=>server.name===name)))
      throw new Error('A selected MCP server is no longer registered. Refresh and review this role in the dashboard.');
    return inventory.flatMap(({name,enabled})=>{
      const want=!isProtectedMcpServer(name) && Object.hasOwn(overrides||{},name) && overrides[name]===true;
      return enabled===want?[]:['-c','mcp_servers.'+name+'.enabled='+want];
    });
  }
  const names=inventory==null?null:new Set(inventory.map(row=>row.name));
  const args=[];
  for(const [name,enabled] of Object.entries(overrides||{})){
    if(names && !names.has(name)){
      if(enabled) throw new Error('Codex MCP server "'+name+'" is enabled for this role but not registered in the selected checkout.');
      // A verified missing server is already unavailable. Retain the false setting in organization.json.
      continue;
    }
    args.push('-c','mcp_servers.'+name+'.enabled='+enabled);
  }
  return args;
}
async function verifiedMcpSelection(cwd, overrides, baseFlags, inventory=listMcpServers) {
  assertNoProtectedSelection(overrides);const selected=new Set(Object.entries(overrides||{}).filter(([,value])=>value===true).map(([name])=>name));
  const flags=[...baseFlags];
  const probe=launchFlags=>inventory(cwd,{launchFlags,timeoutMs:12000});
  let rows=await probe(flags);
  // Codex reports the bundled Computer Use MCP in its inventory, but it
  // rejects direct CLI transport overrides for that plugin-managed server.
  if (!selected.has('cua_repl') && rows.some(row=>row.name==='cua_repl' && row.enabled)) {
    flags.push('--disable','plugins');
    rows=await probe(flags);
    if (rows.some(row=>row.name==='cua_repl' && row.enabled))
      throw new Error('Bundled Computer Use could not be disabled for this role. Launch was blocked.');
  }
  const remaining=mcpOverrideArgs(overrides,rows,true);
  const launchFlags=[...flags,...remaining];
  const effective=remaining.length ? await probe(launchFlags) : rows;
  const enabled=new Set(effective.filter(row=>row.enabled).map(row=>row.name));
  if (enabled.size!==selected.size || [...selected].some(name=>!enabled.has(name)))
    throw new Error('The effective Codex MCP inventory does not match the reviewed role selection. Launch was blocked.');
  return launchFlags;
}
async function verifiedMcpOverrides(cwd,overrides,baseFlags,inventory=listMcpServers){
  assertNoProtectedSelection(overrides);const rows=await inventory(cwd,{launchFlags:baseFlags,timeoutMs:12000});
  const protectedOverrides=Object.fromEntries(rows.filter(row=>isProtectedMcpServer(row.name)).map(row=>[row.name,false]));
  const managedOverrides={...overrides,...protectedOverrides};
  const flags=[...baseFlags,...mcpOverrideArgs(managedOverrides,rows)];
  const effective=flags.length===baseFlags.length?rows:await inventory(cwd,{launchFlags:flags,timeoutMs:12000});
  if(Object.entries(managedOverrides).some(([name,want])=>(effective.find(row=>row.name===name)?.enabled===true)!==want)||effective.some(row=>row.enabled===true&&isProtectedMcpServer(row.name)))
    throw new Error('Could not verify the effective Codex MCP overrides. Launch was blocked.');
  return flags;
}
module.exports={verifiedMcpOverrides,codexExecutable,parseMcpInventory,listMcpServers,mcpOverrideArgs,verifiedMcpSelection};
