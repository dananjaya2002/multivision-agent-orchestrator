'use strict';

// This private stdio server serves one zero-argument synthetic check.
// The adapter, never the model, supplies the fixture path and expected hashes.
const readline=require('node:readline');
const {approvedFile}=require('./opencode-v2-session.cjs');
const HASH=/^[a-f0-9]{64}$/, NONCE=/^[a-f0-9]{32}$/;
const SERVER='mvqa', TOOL='check', NATIVE_TOOL=SERVER+'_'+TOOL;

function createQaTool({cwd,file,fileHash,expectedHash,nonce}={}){
 if(!HASH.test(fileHash||'')||!HASH.test(expectedHash||'')||!NONCE.test(nonce||'')||
    approvedFile(cwd,file)?.hash!==fileHash)throw new Error('Invalid or stale fixed QA fixture');
 return request=>{
  if(request?.jsonrpc!=='2.0'||!Object.hasOwn(request,'id'))return null;
  const reply=value=>({jsonrpc:'2.0',id:request.id,...value});
  switch(request.method){
   case 'initialize':
    return reply({result:{protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(request.params?.protocolVersion)
      ?request.params.protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:SERVER,version:'1.0.0'}}});
   case 'ping':
    return reply({result:{}});
   case 'tools/list':
    return reply({result:{tools:[{name:TOOL,description:'Run the single fixed check on the bound synthetic fixture.',
     inputSchema:{type:'object',properties:{},additionalProperties:false}}]}});
   case 'tools/call': {
    const args=request.params?.arguments;
    if(request.params?.name!==TOOL||
       args!==undefined&&(!args||Array.isArray(args)||typeof args!=='object'||Object.keys(args).length))
     return reply({error:{code:-32602,message:'The fixed check does not accept arguments.'}});
    const current=approvedFile(cwd,file);
    const status=current?.hash!==fileHash?'STALE':current.hash===expectedHash?'PASS':'FAIL';
    return reply({result:{content:[{type:'text',text:qaToolOutput(nonce,status)}]}});
   }
   default:return reply({error:{code:-32601,message:'Method not available.'}});
  }
 };
}
function qaToolOutput(nonce,status){return 'MV_QA_CHECK '+nonce+' '+status;}
function serve(args){
 let handle;
 try{handle=createQaTool(Object.fromEntries(['cwd','file','fileHash','expectedHash','nonce'].map((name,i)=>[name,args[i]])));}
 catch{process.exitCode=2;return;}
 const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
 const timer=setTimeout(()=>{lines.close();process.stdin.destroy();},115000);
 timer.unref();
 lines.on('close',()=>clearTimeout(timer));
 lines.on('line',line=>{
  if(line.length>16384){lines.close();process.stdin.destroy();return;}
  try{
   const reply=handle(JSON.parse(line));
   if(reply)process.stdout.write(JSON.stringify(reply)+'\n');
  }catch{} // Never log raw transport input.
 });
}
if(require.main===module)serve(process.argv.slice(2));
module.exports={SERVER,TOOL,NATIVE_TOOL,createQaTool,qaToolOutput};
