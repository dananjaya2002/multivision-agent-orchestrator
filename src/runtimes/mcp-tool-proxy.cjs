'use strict';
// Owner-reviewed tool-only MCP transport. Upstream process is NOT an OS
// sandbox. No external calls during structural validation/transport review.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto'),{spawn}=require('node:child_process');
const {validateProfile,validateTransport,argumentShape,absolute,exact,object,bytes,NAME,MAX_PROFILE,order}=require('../config/mcp-tool-profile.cjs');
const PROTOCOL='2025-11-25',PROTOCOLS=new Set([PROTOCOL,'2025-06-18']),MAX_LINE=524288,MAX_TOTAL=16777216,MAX_TOOLS=128,MAX_FILE=268435456,MAX_RPC=256,MAX_PAGES=4;
const fail=message=>{throw Error(message);};
const hash=value=>createHash('sha256').update(value).digest('hex');
const compare=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function canonical(value,depth=0){
 if(depth>40)fail('MCP catalog nesting exceeds its limit.');
 if(value===null||typeof value==='boolean'||typeof value==='string'||typeof value==='number'&&Number.isFinite(value))return value;
 if(Array.isArray(value))return value.map(item=>canonical(item,depth+1));
 if(!object(value))fail('Invalid MCP catalog value.');
 return Object.fromEntries(Object.keys(value).sort(order).map(key=>[key,canonical(value[key],depth+1)]));
}
const digest=value=>hash(JSON.stringify(canonical(value)));
const finiteTimeout=value=>Number.isInteger(value)&&value>=100&&value<=20000?value:8000;
function fileIdentity(input,{binary=false}={}){
 if(!absolute(input))fail('MCP transport requires an absolute local file.');
 try{
  const full=fs.realpathSync.native(input);
  if(!compare(path.resolve(input),full))throw Error();
  if(binary){
   if(process.platform==='win32'&&!/\.exe$/i.test(full))throw Error();
   if(process.platform!=='win32')fs.accessSync(full,fs.constants.X_OK);
  }
  // Reuse exact-file verifier: full-width IDs and an independent native
  // handle when Windows path metadata omits the volume serial (Node 22).
  const {bytes:content}=require('../verified-file.cjs').readVerified(full,{maxBytes:MAX_FILE});
  if(content.length<4)throw Error();
  if(binary){
   const elf=content[0]===127&&content.subarray(1,4).toString('ascii')==='ELF',pe=content[0]===77&&content[1]===90,
    mach=[0xfeedface,0xfeedfacf,0xcefaedfe,0xcffaedfe,0xcafebabe,0xbebafeca].includes(content.readUInt32BE(0));
   if(process.platform==='win32'?!pe:process.platform==='darwin'?!mach:!elf)throw Error();
  }
  return {path:full,sha256:hash(content)};
 }catch{fail('MCP transport file identity is unavailable or changed. Review the exact direct executable and script.');}
}
function directoryIdentity(input){
 if(!absolute(input))fail('MCP transport requires an absolute reviewed directory.');
 try{const full=fs.realpathSync.native(input);if(!compare(path.resolve(input),full)||!fs.lstatSync(input).isDirectory())throw Error();return full;}
 catch{fail('MCP transport directory identity is unavailable or changed.');}
}
function reviewTransport(input){
 if(!exact(input,['command','args','cwd'])||!absolute(input.command))fail('Invalid credential-free MCP transport.');
 const node=argumentShape(input.command,input.args),executable=fileIdentity(input.command,{binary:true}),cwd=directoryIdentity(input.cwd);
 const script=node?fileIdentity(input.args[0]):null;
 return {schema:1,command:executable.path,commandSha256:executable.sha256,args:script?[script.path,...input.args.slice(1)]:input.args.slice(),cwd,...(script?{scriptSha256:script.sha256}:{})};
}
function verifyTransport(value){
 const expected=validateTransport(value),actual=reviewTransport({command:expected.command,args:expected.args,cwd:expected.cwd});
 if(JSON.stringify(expected)!==JSON.stringify(actual))fail('MCP transport identity changed. Review it again.');
 return actual;
}
function catalogOf(descriptors){
 if(!Array.isArray(descriptors)||descriptors.length>MAX_TOOLS||bytes(descriptors)>MAX_LINE)fail('MCP tool catalog exceeds its limits.');
 const tools=descriptors.map(raw=>{
  if(!object(raw)||typeof raw.name!=='string'||!NAME.test(raw.name)||!object(raw.inputSchema)||raw.inputSchema.type!=='object')fail('Invalid MCP tool catalog descriptor.');
  const descriptor=canonical(raw);return {name:descriptor.name,descriptorFingerprint:digest(descriptor),descriptor};
 }).sort((a,b)=>order(a.name,b.name));
 if(new Set(tools.map(row=>row.name)).size!==tools.length)fail('Invalid duplicate MCP tool catalog names.');
 return {catalogFingerprint:digest(tools.map(row=>row.descriptor)),tools};
}
function privateEnvironment(command){
 // No inherited auth, PATH wrappers, NODE_OPTIONS, project env or user HOME.
 const parent=fs.realpathSync.native(os.tmpdir()),home=fs.mkdtempSync(path.join(parent,'mv-scoped-mcp-'));
 const env={HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,TEMP:home,TMP:home,TMPDIR:home};
 if(process.platform==='win32'){
  for(const key of ['SystemRoot','WINDIR','SystemDrive'])if(process.env[key]&&absolute(process.env[key]))env[key]=process.env[key];
  env.PATH=[path.dirname(command),...(env.SystemRoot?[path.join(env.SystemRoot,'System32')]:[])].join(path.delimiter);
 }else env.PATH=path.dirname(command);
 const cleanup=()=>{
  // Never recursively remove a tree the upstream process could populate.
  try{if(path.dirname(home)===parent&&path.basename(home).startsWith('mv-scoped-mcp-'))fs.rmdirSync(home);}catch{}
 };
 return {env,cleanup};
}
function upstream(transport,{timeoutMs=8000}={}){
 const spec=verifyTransport(transport),{env,cleanup}=privateEnvironment(spec.command);
 let child;
 try{child=spawn(spec.command,spec.args,{cwd:spec.cwd,env,stdio:['pipe','pipe','ignore'],windowsHide:true,shell:false});}
 catch{cleanup();fail('Reviewed MCP transport could not start.');}
 let waiting=null,closed=false,exited=false,seq=0,total=0,buffer='',exitResolve;
 const exit=new Promise(resolve=>{exitResolve=resolve;});
 const limit=finiteTimeout(timeoutMs);
 const shutdown=()=>{
  if(closed)return;closed=true;
  if(waiting){const p=waiting;waiting=null;clearTimeout(p.timer);p.reject(Error('Reviewed MCP transport became unavailable or changed.'));}
  try{child.stdin.destroy();}catch{}
  try{child.kill();}catch{}
 };
 child.once('error',shutdown);child.once('close',()=>{exited=true;shutdown();cleanup();exitResolve();});child.stdin.on('error',shutdown);child.stdout.on('error',shutdown);
 child.stdout.setEncoding('utf8');
 child.stdout.on('data',chunk=>{
  if(closed)return;
  total+=Buffer.byteLength(chunk,'utf8');buffer+=chunk;if(total>MAX_TOTAL)return shutdown();
  for(let end;(end=buffer.indexOf('\n'))!==-1;){
   const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
   if(Buffer.byteLength(line,'utf8')>MAX_LINE)return shutdown();
   let msg;try{msg=JSON.parse(line);}catch{return shutdown();}
   // Never forward or ignore server-initiated requests, notifications
   // (including tools/list_changed), or unknown/duplicate responses.
   if(!object(msg)||msg.jsonrpc!=='2.0'||!waiting||msg.id!==waiting.id||Object.hasOwn(msg,'method')||
      Object.hasOwn(msg,'result')===Object.hasOwn(msg,'error'))return shutdown();
   const p=waiting;waiting=null;clearTimeout(p.timer);
   if(msg.error){p.reject(Error('Reviewed MCP server rejected a request.'));return shutdown();}
   p.resolve(msg.result);
  }
  if(Buffer.byteLength(buffer,'utf8')>MAX_LINE)shutdown();
 });
 const send=value=>{
  if(closed||bytes(value)>MAX_LINE)fail('Reviewed MCP transport is unavailable or its request exceeds limits.');
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
 };
 function call(method,params){
  if(closed||waiting||seq>=MAX_RPC)return Promise.reject(Error('Reviewed MCP transport is unavailable or exhausted.'));
  const id=++seq;
  return new Promise((resolve,reject)=>{
   waiting={id,resolve,reject,timer:setTimeout(()=>{
    const p=waiting;waiting=null;p?.reject(Error('Reviewed MCP catalog or tool request timed out.'));shutdown();
   },limit)};
   try{send({id,method,params});}catch{shutdown();}
  });
 }
 async function initialize(){
  const result=await call('initialize',{protocolVersion:PROTOCOL,capabilities:{},clientInfo:{name:'multivision-scoped-mcp',version:'1'}});
  if(!object(result)||!PROTOCOLS.has(result.protocolVersion)||!object(result.capabilities)||
     Object.keys(result.capabilities).some(key=>key!=='tools')||!object(result.capabilities.tools)||
     Object.keys(result.capabilities.tools).some(key=>key!=='listChanged')||
     Object.hasOwn(result.capabilities.tools,'listChanged')&&typeof result.capabilities.tools.listChanged!=='boolean'){
   shutdown();fail('Unsupported MCP protocol or resource/prompt capability. Review a tool-only server.');
  }
  send({method:'notifications/initialized'});
 }
 async function catalog(){
  const all=[],seen=new Set();let cursor;
  for(let n=0;n<MAX_PAGES;n++){
   const result=await call('tools/list',cursor?{cursor}:{});
   if(!object(result)||!Array.isArray(result.tools)||Object.keys(result).some(key=>!['tools','nextCursor','_meta'].includes(key)))fail('Invalid MCP tool catalog response.');
   all.push(...result.tools);
   if(all.length>MAX_TOOLS||bytes(all)>MAX_LINE)fail('MCP tool catalog exceeds its limits.');
   if(result.nextCursor==null)return catalogOf(all);
   cursor=result.nextCursor;if(typeof cursor!=='string'||!cursor||cursor.length>1024||seen.has(cursor))fail('Invalid MCP tool catalog cursor.');
   seen.add(cursor);
  }
  fail('MCP tool catalog page limit exceeded.');
 }
 async function close(){
  shutdown();if(exited)return;
  let timer;
  try{await Promise.race([exit,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('The reviewed MCP process exit is unverified.')),3000);})]);}
  finally{clearTimeout(timer);}
 }
 return {initialize,catalog,call,close,alive:()=>!closed};
}
async function inspectCatalog(transport,options={}){
 const client=upstream(transport,options);
 try{await client.initialize();return await client.catalog();}
 finally{await client.close();}
}
function assertCatalog(profile,catalog){
 if(catalog.catalogFingerprint!==profile.catalogFingerprint||profile.tools.some(row=>!catalog.tools.some(tool=>tool.name===row.name&&tool.descriptorFingerprint===row.descriptorFingerprint)))fail('The reviewed MCP catalog changed. Review it again.');
}
function toolResult(result){
 if(!object(result)||!Array.isArray(result.content)||result.content.some(item=>!object(item)||item.type!=='text'||typeof item.text!=='string')||
   Object.hasOwn(result,'structuredContent')&&!object(result.structuredContent)||
   Object.hasOwn(result,'isError')&&typeof result.isError!=='boolean'||
   Object.keys(result).some(key=>!['content','structuredContent','isError','_meta'].includes(key))||bytes(result)>MAX_LINE)
  fail('Selected MCP tool returned unsupported resource or content data.');
 return {content:result.content.map(({text})=>({type:'text',text})),...(Object.hasOwn(result,'isError')?{isError:result.isError}:{}),...(Object.hasOwn(result,'structuredContent')?{structuredContent:result.structuredContent}:{})};
}
const validId=id=>Number.isSafeInteger(id)||typeof id==='string'&&id.length<=128;
function catalogRequest(params){
 if(params===undefined)return true;
 if(!object(params)||Object.keys(params).some(key=>key!=='cursor'&&key!=='_meta')||Object.hasOwn(params,'cursor')&&params.cursor!==null)return false;
 if(!Object.hasOwn(params,'_meta'))return true;
 // Codex 0.180 sends this progress token on tools/list. It is never
 // forwarded upstream: the proxy exposes one bounded reviewed page only.
 const meta=params._meta;
 if(!object(meta)||Object.keys(meta).some(key=>key!=='progressToken'))return false;
 if(!Object.hasOwn(meta,'progressToken'))return true;
 const token=meta.progressToken;
 return Number.isSafeInteger(token)||typeof token==='string'&&token.length<=128&&!/[\x00-\x1f\x7f]/.test(token);
}
function createProxy(raw,options={}){
 const profile=validateProfile(raw);if(!profile.tools.length)fail('An empty scoped MCP tool selection disables the server.');
 let client=null,state='new',busy=false,tools=[];
 const close=async()=>{state='closed';await client?.close();};
 const answer=(id,result)=>({jsonrpc:'2.0',id,result});
 const error=(id,message,code=-32000)=>({jsonrpc:'2.0',id:validId(id)?id:null,error:{code,message}});
 async function handle(message){
  if(!object(message)||message.jsonrpc!=='2.0'||typeof message.method!=='string'||bytes(message)>MAX_LINE)return error(message?.id,'Invalid scoped MCP request.',-32600);
  const {id,method,params}=message;
  if(!Object.hasOwn(message,'id')){
   if(method==='notifications/initialized'&&state==='ready')state='active';else await close().catch(()=>{});return null;
  }
  if(!validId(id))return error(id,'Invalid scoped MCP request ID.',-32600);
  if(busy||state==='closed')return error(id,'Scoped MCP transport is unavailable or busy.');
  if(method==='ping')return answer(id,{});
  if(method==='initialize'){
   if(state!=='new'||!object(params)||!PROTOCOLS.has(params.protocolVersion))return error(id,'Unsupported scoped MCP initialization.',-32602);
   busy=true;
   try{
    client=upstream(profile.transport,options);await client.initialize();const current=await client.catalog();assertCatalog(profile,current);
    tools=current.tools.filter(row=>profile.tools.some(selected=>selected.name===row.name)).map(row=>row.descriptor);
    if(!client.alive())fail('Reviewed MCP transport changed.');
    state='ready';return answer(id,{protocolVersion:params.protocolVersion,capabilities:{tools:{listChanged:false}},serverInfo:{name:'multivision-scoped-mcp',version:'1'}});
   }catch{await close().catch(()=>{});return error(id,'Reviewed MCP transport or catalog unavailable or changed. Review it again.');}
   finally{busy=false;}
  }
  if(state!=='active'||!client?.alive())return error(id,'Scoped MCP transport has not been initialized or changed.');
  if(method==='tools/list'){
   if(!catalogRequest(params))return error(id,'Unsupported scoped MCP catalog request.',-32602);
   return answer(id,{tools:structuredClone(tools)});
  }
  if(method==='resources/list')return answer(id,{resources:[]});
  if(method==='resources/templates/list')return answer(id,{resourceTemplates:[]});
  if(method==='prompts/list')return answer(id,{prompts:[]});
  if(method!=='tools/call')return error(id,'This scoped MCP method is not enabled.',-32601);
  if(!object(params)||Object.keys(params).some(key=>!['name','arguments','_meta'].includes(key))||typeof params.name!=='string'||
     !profile.tools.some(tool=>tool.name===params.name)||Object.hasOwn(params,'arguments')&&!object(params.arguments))return error(id,'This exact MCP tool is not selected or its arguments are invalid.',-32602);
  busy=true;
  try{
   // Detect observable catalog change before a call, not semantic immutability.
   const current=await client.catalog();assertCatalog(profile,current);
   return answer(id,toolResult(await client.call('tools/call',{name:params.name,arguments:params.arguments||{}})));
  }catch{await close().catch(()=>{});return error(id,'Reviewed MCP call blocked or its result is uncertain. Do not retry automatically; review the server.');}
  finally{busy=false;}
 }
 return {handle,close};
}
module.exports={reviewTransport,validateProfile,inspectCatalog,createProxy};
if(require.main===module){
 // Exact nonsecret launch-local profile, never caller-supplied raw transport.
 let proxy;
 try{if(process.argv.length!==3||Buffer.byteLength(process.argv[2],'utf8')>MAX_PROFILE)throw Error();proxy=createProxy(JSON.parse(process.argv[2]));}
 catch{process.stderr.write('Invalid scoped MCP launch profile.\n');process.exitCode=1;}
 if(proxy){
  let buffer='',pending=0,closed=false,chain=Promise.resolve();
  const stop=()=>{if(closed)return;closed=true;proxy.close().catch(()=>{process.exitCode=1;});process.stdin.destroy();};
  process.stdin.setEncoding('utf8');process.stdin.on('error',stop);process.stdin.on('close',stop);process.stdout.on('error',stop);
  process.stdin.on('data',chunk=>{
   if(closed)return;buffer+=chunk;
   for(let end;(end=buffer.indexOf('\n'))!==-1;){
    const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
    if(Buffer.byteLength(line,'utf8')>MAX_LINE||pending>=16)return stop();
    let message;try{message=JSON.parse(line);}catch{return stop();}
    pending++;chain=chain.then(async()=>{if(closed)return;const result=await proxy.handle(message);if(result&&!closed)process.stdout.write(JSON.stringify(result)+'\n');}).catch(stop).finally(()=>pending--);
   }
   if(Buffer.byteLength(buffer,'utf8')>MAX_LINE)stop();
  });
  process.stdin.on('end',()=>{chain.finally(stop);});
 }
}