'use strict';
// Pure profile validation: no filesystem, process launch or environment reads.
const path=require('node:path');
const HEX=/^[a-f0-9]{64}$/,NAME=/^[A-Za-z0-9._-]{1,128}$/,MAX_PROFILE=8192,MAX_SELECTED=32;
const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const exact=(x,keys)=>object(x)&&Object.keys(x).length===keys.length&&keys.every(key=>Object.hasOwn(x,key));
const fail=message=>{throw Error(message);};
const bytes=value=>Buffer.byteLength(JSON.stringify(value),'utf8');
const absolute=value=>typeof value==='string'&&value.length<=1024&&path.isAbsolute(value)&&!/[\x00-\x1f\x7f]/.test(value);
const order=(a,b)=>a<b?-1:a>b?1:0;
function argumentShape(command,args){
 if(!Array.isArray(args)||args.some(arg=>typeof arg!=='string'))fail('Unsupported MCP transport arguments.');
 const program=path.basename(command).replace(/\.exe$/i,'').toLowerCase(),node=program==='node';
 // Reject known generic command interpreters and launchers even if the name
 // points to a real signed binary. This is not a semantic malware detector.
 if(!node&&/^(?:cmd|command|powershell|pwsh|bash|sh|dash|zsh|ksh|fish|busybox|wscript|cscript|rundll32|mshta|regsvr32|python(?:\d+(?:\.\d+)*)?|py|ruby|perl|lua|javaw?|dotnet|deno|bun|nodejs|npm|npx|pnpm|yarn|wsl|ssh)$/i.test(program))
  fail('Generic shell, interpreter or package launcher is not a supported MCP server.');
 if(node){
  if((args.length!==1&&!(args.length===2&&args[1]==='--stdio'))||!absolute(args[0])||!/\.(?:js|cjs|mjs)$/i.test(args[0]))
   fail('The credential-free Node MCP transport requires one absolute reviewed script and optional --stdio.');
 }else if(args.length!==0&&!(args.length===1&&args[0]==='--stdio'))
  fail('Unsupported MCP transport arguments. Only a direct executable with no arguments or --stdio is supported.');
 return node;
}
function validateTransport(value){
 if(!object(value)||value.schema!==1||!absolute(value.command)||!absolute(value.cwd)||!HEX.test(value.commandSha256||''))
  fail('Invalid MCP transport profile.');
 const node=argumentShape(value.command,value.args),keys=['schema','command','commandSha256','args','cwd',...(node?['scriptSha256']:[])];
 if(!exact(value,keys)||node&&!HEX.test(value.scriptSha256||''))fail('Invalid MCP transport profile.');
 return {schema:1,command:value.command,commandSha256:value.commandSha256,args:value.args.slice(),cwd:value.cwd,...(node?{scriptSha256:value.scriptSha256}:{})};
}
function validateProfile(value){
 if(!exact(value,['schema','transport','catalogFingerprint','tools'])||value.schema!==1||!HEX.test(value.catalogFingerprint||'')||
   !Array.isArray(value.tools)||value.tools.length>MAX_SELECTED)fail('Invalid scoped MCP profile.');
 const tools=value.tools.map(row=>{
  if(!exact(row,['name','descriptorFingerprint'])||typeof row.name!=='string'||!NAME.test(row.name)||!HEX.test(row.descriptorFingerprint||''))fail('Invalid scoped MCP tool selection.');
  return {name:row.name,descriptorFingerprint:row.descriptorFingerprint};
 }).sort((a,b)=>order(a.name,b.name));
 if(new Set(tools.map(row=>row.name)).size!==tools.length)fail('Invalid duplicate scoped MCP tool selection.');
 const profile={schema:1,transport:validateTransport(value.transport),catalogFingerprint:value.catalogFingerprint,tools};
 if(bytes(profile)>MAX_PROFILE)fail('Scoped MCP profile exceeds its byte limit.');
 return profile;
}
module.exports={validateProfile,validateTransport,argumentShape,absolute,exact,object,bytes,HEX,NAME,MAX_PROFILE,MAX_SELECTED,order};