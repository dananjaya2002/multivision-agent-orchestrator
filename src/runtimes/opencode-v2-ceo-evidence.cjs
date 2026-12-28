'use strict';

// Native evidence for a bounded OpenCode CEO delegation. This verifier does
// not authorize tools, enroll a role, launch a process, or mark a task verified.
const {createHash}=require('node:crypto');
const {inspectV2Export}=require('./opencode-v2-session.cjs');
const {validProbeMarker,containsMarker}=require('./opencode-v2-ceo-probe.cjs');

const HASH=/^[a-f0-9]{64}$/, TASK=/^[a-f0-9]{10}$/, ID=/^[a-f0-9]{24}$/, ROLE=/^[a-z][a-z0-9_-]{0,23}$/;
const toolPrefix='multivision_ceo_';
const phase=['list_workers','request_worker','delegate_worker','read_worker_report'];
const digest=value=>createHash('sha256').update(value).digest('hex');
const promptDigest=text=>digest(text.replace(/\r\n/g,'\n'));
const hasPrompt=(text,hash)=>typeof text==='string'&&(promptDigest(text)===hash||
 text.endsWith(' ')&&!/\s$/.test(text.slice(0,-1))&&promptDigest(text.slice(0,-1))===hash);
const matchModel=(ref,expected)=>typeof ref?.providerID==='string'&&typeof ref.id==='string'&&ref.providerID+'/'+ref.id===expected;
const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const textPart=part=>part?.type==='text'&&typeof part.text==='string';
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};

function verifyCeoDelegationTurn(raw,{id,cwd,model,agent='build',hash,taskId,role,assignmentId,workerReportHash,probeMarker,notBefore}={}){
 if(probeMarker!==undefined&&!validProbeMarker(probeMarker))return null;
 if(!HASH.test(hash||'')||!HASH.test(workerReportHash||'')||!TASK.test(taskId||'')||
    !ID.test(assignmentId||'')||!ROLE.test(role||'')||role==='ceo'||typeof model!=='string'||
    !Number.isSafeInteger(notBefore)||notBefore<0||!inspectV2Export(raw,id,cwd))return null;
 const data=JSON.parse(raw);
 if(data.info?.agent!==agent||!matchModel(data.info.model,model)||data.info.outcome!=='succeeded')return null;
 const matches=data.messages.flatMap((row,index)=>row.type==='user'&&hasPrompt(row.text,hash)?[index]:[]);
 if(matches.length!==1)return null;
 const [user,...turn]=data.messages.slice(matches[0]),idle=turn.pop(),final=turn.pop();
 if(!Array.isArray(user.files)||user.files.length||turn.length<1||turn.length>12||
    idle?.type!=='idle'||idle.outcome!=='succeeded'||data.info.time?.idle!==idle.time?.created||
    final?.type!=='assistant'||final.finish!=='stop'||final.agent!==agent||!matchModel(final.model,model)||
    !Array.isArray(final.content)||final.content.length>64||final.content.some(p=>!textPart(p)&&p?.type!=='reasoning'))return null;
 let next=0,last=user.time?.created,delegateReport=null,statusCalls=0;
 const seen=new Set(),receipt=[];
 const inOrder=values=>values.every((n,i)=>Number.isSafeInteger(n)&&n>=notBefore&&(!i||n>=values[i-1]));
 for(const row of turn){
  if(row.type!=='assistant'||row.finish!=='tool-calls'||row.agent!==agent||!matchModel(row.model,model)||
     !Array.isArray(row.content)||row.content.length>64||
     row.content.some(p=>!textPart(p)&&!['reasoning','tool'].includes(p?.type)))return null;
  const calls=row.content.filter(p=>p.type==='tool');
  // Coordination is sequential. Never infer partial success from a parallel
  // or batched broker call whose read/delegate ordering cannot be proven.
  if(calls.length!==1)return null;
  const call=calls[0],state=call.state,input=state?.input;
  const times=[last,row.time?.created,call.time?.created,call.time?.ran,call.time?.completed,row.time?.completed];
  if(!inOrder(times)||!call.name?.startsWith(toolPrefix)||typeof call.id!=='string'||!call.id||
     call.id.length>512||seen.has(call.id)||state?.status!=='completed'||!object(input)||
     !Array.isArray(state.content)||state.content.length!==1||!textPart(state.content[0]))return null;
  const name=call.name.slice(toolPrefix.length),output=state.content[0].text,keys=Object.keys(input).sort().join(',');
  if(name==='worker_status'){
   if(next<2||next>3||keys!=='role'||input.role!==role||++statusCalls>6||parse(output)?.role!==role)return null;
  }else{
   if(name!==phase[next++])return null;
   if(name==='list_workers'&&(keys||parse(output)?.task_id!==taskId))return null;
   if(name==='request_worker'&&(keys!=='detail,role'||input.role!==role||typeof input.detail!=='string'||parse(output)?.role!==role))return null;
   if(name==='delegate_worker'){
    delegateReport=parse(output);
    if(keys!=='detail,role'||input.role!==role||typeof input.detail!=='string'||
       !object(delegateReport)||delegateReport.role!==role||delegateReport.assignment_id!==assignmentId||probeMarker&&!input.detail.includes(probeMarker))return null;
   }
   if(name==='read_worker_report'&&(keys!=='role'||input.role!==role||digest(output)!==workerReportHash||
      probeMarker&&!containsMarker(output,probeMarker)))return null;
  }
  seen.add(call.id);
  receipt.push([row.id,call.id,name,...times.slice(2)]);
  last=row.time.completed;
 }
 if(next!==phase.length||!delegateReport||!inOrder([last,final.time?.created,final.time?.completed,idle.time?.created]))return null;
 const text=final.content.filter(textPart).map(p=>p.text).join('\n').trim();
 if(!text||text.length>25000||probeMarker&&!containsMarker(text,probeMarker))return null;
 return {text,evidence:{taskId,role,assignmentId,workerReportHash,
  receiptHash:digest(JSON.stringify([id,model,hash,user.id,taskId,assignmentId,workerReportHash,receipt,final.id,idle.time.created]))}};
}
module.exports={verifyCeoDelegationTurn};
