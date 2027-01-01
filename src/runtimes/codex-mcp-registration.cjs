'use strict';
// Query only native registration metadata. Never start a server during
// prepare, expose raw metadata, or bypass configured native restrictions.
const path=require('node:path'),{validServer}=require('../config/mcp-tool-policy.cjs');
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===[...keys].sort().join(',');
const fail=()=>{throw Error('The registered MCP is not a supported credential-free local stdio transport. Review an unrestricted local registration.');};
function parseRegisteredTransport(raw,server,checkout){
 if(!validServer(server)||typeof checkout!=='string'||!path.isAbsolute(checkout)||typeof raw!=='string'||raw.length>65536)fail();
 let value;try{value=JSON.parse(raw);}catch{fail();}
 if(!exact(value,['name','enabled','disabled_reason','transport','enabled_tools','disabled_tools','startup_timeout_sec','tool_timeout_sec'])||
  value.name!==server||value.enabled!==true||value.disabled_reason!==null||value.enabled_tools!==null||
  value.disabled_tools!==null||value.startup_timeout_sec!==null||value.tool_timeout_sec!==null)fail();
 const transport=value.transport;
 if(!exact(transport,['type','command','args','env','env_vars','cwd'])||transport.type!=='stdio'||
  typeof transport.command!=='string'||!path.isAbsolute(transport.command)||
  !Array.isArray(transport.args)||transport.args.some(x=>typeof x!=='string')||
  !(transport.env===null||exact(transport.env,[]))||!Array.isArray(transport.env_vars)||transport.env_vars.length||
  transport.cwd!==null&&(typeof transport.cwd!=='string'||!path.isAbsolute(transport.cwd)))fail();
 return {command:transport.command,args:[...transport.args],cwd:transport.cwd??checkout};
}
async function registeredTransport(server,checkout,{run=require('../process-command.cjs').runCommand,executable=require('./codex-executable.cjs').codexExecutable()}={}){
 if(!validServer(server)||typeof checkout!=='string'||!path.isAbsolute(checkout)||!executable)fail();
 try{
  const raw=await run(executable,['mcp','get',server,'--json'],{cwd:checkout,timeoutMs:7000,maxStdoutChars:65536});
  return require('./mcp-tool-proxy.cjs').reviewTransport(parseRegisteredTransport(raw,server,checkout));
 }catch{fail();}
}
module.exports={parseRegisteredTransport,registeredTransport};
