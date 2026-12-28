'use strict';

const {createHash,randomBytes}=require('node:crypto');
const {validManagedModel}=require('./opencode-model.cjs');
const {approvedFile,inspectV2Export,v2ExportArgs}=require('./opencode-v2-session.cjs');
const {SERVER,NATIVE_TOOL,qaToolOutput}=require('./opencode-v2-qa-tool.cjs');
const ID=/^ses_[A-Za-z0-9_-]{6,128}$/, HASH=/^[a-f0-9]{64}$/, NONCE=/^[a-f0-9]{32}$/;
const hash=value=>createHash('sha256').update(value).digest('hex');

function approvedDirectQa({cwd,file,model,expectedHash,fileHash}={}){
 if(typeof cwd!=='string'||!validManagedModel(model)||!HASH.test(expectedHash||'')||
    fileHash!==undefined&&!HASH.test(fileHash||''))return null;
 const approved=approvedFile(cwd,file);
 return approved&&(fileHash===undefined||fileHash===approved.hash)?approved:null;
}

function qaProfile({cwd,file,fileHash,expectedHash,nonce}){
 return {permissions:[{action:'*',resource:'*',effect:'deny'},{action:NATIVE_TOOL,resource:'*',effect:'allow'}],
  mcp:{servers:{[SERVER]:{type:'local',codemode:false,protocol:'legacy',cwd,
   command:[process.execPath,require.resolve('./opencode-v2-qa-tool.cjs'),cwd,file,fileHash,expectedHash,nonce]}}}};
}

function matchesModel(ref,model){return ref?.providerID+'/'+ref?.id===model;}
function verifyQa(raw,{id,cwd,model,nonce,agent,prompt,notBefore}){
 if(!inspectV2Export(raw,id,cwd))return null;
 const data=JSON.parse(raw);
 if(data.info?.agent!==agent||!matchesModel(data.info.model,model)||data.info.outcome!=='succeeded'||
    data.messages.length!==4)return null;
 const [user,turn,final,idle]=data.messages;
 if(user.type!=='user'||user.text!==prompt||!Array.isArray(user.files)||user.files.length||
    turn.type!=='assistant'||turn.agent!==agent||!matchesModel(turn.model,model)||turn.finish!=='tool-calls'||
    final.type!=='assistant'||final.agent!==agent||!matchesModel(final.model,model)||final.finish!=='stop'||
    idle.type!=='idle'||idle.outcome!=='succeeded'||data.info.time?.idle!==idle.time?.created||
    !Array.isArray(turn.content)||!Array.isArray(final.content)||turn.content.length>64||final.content.length>64||
    turn.content.some(p=>!['text','reasoning','tool'].includes(p?.type))||
    final.content.some(p=>!['text','reasoning'].includes(p?.type)||p.type==='text'&&typeof p.text!=='string'))return null;
 const calls=turn.content.filter(p=>p.type==='tool'),call=calls[0],state=call?.state;
 if(calls.length!==1||call.name!==NATIVE_TOOL||typeof call.id!=='string'||!call.id||call.id.length>512||
    state?.status!=='completed'||!state.input||Array.isArray(state.input)||typeof state.input!=='object'||
    Object.keys(state.input).length||!Array.isArray(state.content)||state.content.length!==1||
    (state.content[0]?.type!=='text'||typeof state.content[0].text!=='string'))return null;
 const times=[user.time?.created,turn.time?.created,call.time?.created,call.time?.ran,call.time?.completed,
  turn.time?.completed,final.time?.created,final.time?.completed,idle.time?.created];
 if(times.some((n,i)=>!Number.isSafeInteger(n)||n<notBefore||i>0&&n<times[i-1]))return null;
 const observed=['PASS','FAIL','STALE'].find(status=>state.content[0].text.trim()===qaToolOutput(nonce,status));
 const report=final.content.filter(p=>p.type==='text').map(p=>p.text).join(' ');
 if(!observed||!report.trim()||report.length>25000||
    !new RegExp('\\b'+observed+'\\b').test(report)||
    ['PASS','FAIL','STALE'].some(other=>other!==observed&&new RegExp('\\b'+other+'\\b').test(report)))return null;
 return {observed,receiptHash:hash(JSON.stringify([id,model,hash(prompt),user.id,call.id,final.id,nonce,observed,times]))};
}

async function runPreparedDirectQa({cwd,file,model,expectedHash,fileHash,id,nonce,agent,run}){
 if(!ID.test(id||'')||!NONCE.test(nonce||'')||!HASH.test(fileHash||'')||agent!=='build'||
    typeof run!=='function'||!approvedDirectQa({cwd,file,model,expectedHash,fileHash}))
  return {result:null,reason:'The bound synthetic QA fixture or private session could not be reverified.'};
 const prompt='Run '+NATIVE_TOOL+' exactly once with no arguments. Use no other tools, shell commands, files or tests. '+
  'Report only the actual observed check status word (PASS, FAIL, or STALE). Do not report a status until the tool runs. '+
  'Probe: '+randomBytes(8).toString('hex');
 const notBefore=Date.now();
 let raw;
 try{
  await run(['--standalone','run','--session',id,'--model',model,'--agent',agent,'--',prompt],90000);
  raw=await run(v2ExportArgs(id),10000);
 }catch(error){
  return {result:null,reason:error?.category==='operation timed out'
   ?'The private OpenCode QA command timed out; native completion was not verified.'
   :'The private OpenCode QA command or its session export did not finish successfully.'};
 }
 if(approvedFile(cwd,file)?.hash!==fileHash)return {result:'failed',reason:'The synthetic QA fixture changed during the check.'};
 const receipt=verifyQa(raw,{id,cwd,model,nonce,agent,prompt,notBefore});
 if(!receipt||receipt.observed==='STALE')
  return {result:'failed',reason:'The completed private session did not corroborate the exact fixed QA check.'};
 if(receipt.observed!==(fileHash===expectedHash?'PASS':'FAIL'))
  return {result:'failed',reason:'The recorded QA outcome did not match the fixed fixture expectation.'};
 return receipt.observed==='PASS'
  ?{result:'passed',reason:'OpenCode ran the exact fixed QA tool once, returned the real passing result, and exited.',
   receiptHash:receipt.receiptHash}
  :{result:'failed',reason:'OpenCode ran the exact fixed QA tool once and the synthetic check failed.',
   receiptHash:receipt.receiptHash};
}

module.exports={approvedDirectQa,qaProfile,runPreparedDirectQa};
