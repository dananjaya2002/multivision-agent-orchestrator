'use strict';
// No scheduling or fallback here: this checks exact native OpenCode 2.5
// messages from a separately authenticated, same-model managed group.
const crypto=require('node:crypto');
const {inspectV2Export,verifyV2NoToolTurn,verifyV2ReadTurn,verifyV2FileEdits}=require('../runtimes/opencode-v2-session.cjs');
const KEY='mvbatch',QAKEY='mvbatchqa',ADVANCE_NAME='advance_test_stage',ADVANCE=KEY+'_'+ADVANCE_NAME,CHECK=QAKEY+'_check';
const REQUESTS=Object.freeze({request:'Read','request-edit':'Edit','request-check':'Fixed check'});
const HASH=/^[a-f0-9]{64}$/,TOKEN=/^[a-f0-9]{24}$/,BATCH=/^[a-f0-9]{10}$/;
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const j=JSON.stringify;
const modelIs=(ref,model)=>ref?.providerID+'/'+ref?.id===model;
const scopeLine=/^Feature status: (?:ready|draft)$/;
function instruction(kind,batchId,assignmentId){
 if(!BATCH.test(batchId||'')||!TOKEN.test(assignmentId||''))throw Error('Invalid exact synthetic diagnostic binding.');
 if(Object.hasOwn(REQUESTS,kind))return REQUESTS[kind]+' phase. Call '+ADVANCE+' with {}. Make exactly one tool call. '+
   'After it returns, stop calling tools and answer only QUEUED. Run '+batchId+'.';
 if(kind==='read')return 'Read only probe.txt once using read. Reply only with the exact content on one line prefixed READ: . Do not run or edit anything. Check '+assignmentId+'.';
 if(kind==='edit')return 'Edit only probe.txt. Replace the word draft with ready and keep the newline. Use only read and edit; no shell, other files or tests. Reply exactly EDITED. Check '+assignmentId+'.';
 if(kind==='check')return 'Call '+CHECK+' once, no arguments. No shell, other tools or files. Report only CHECK: PASS or CHECK: FAIL from the actual result. Check '+assignmentId+'.';
 if(kind==='collect')return 'Collect report phase. Call '+ADVANCE+' with {}. Make exactly one tool call. '+
   'After it returns, copy the entire line verbatim, including the literal READ: prefix and every following word, '+
   'and nothing else. Do not paraphrase or call another tool. Run '+batchId+'.';
 throw Error('Invalid exact synthetic diagnostic turn.');
}
function session(raw,scope){
 if(!inspectV2Export(raw,scope.id,scope.cwd))return null;
 const data=JSON.parse(raw);
 return data.info.agent==='build'&&modelIs(data.info.model,scope.model)?data:null;
}
function prior(raw,scope){
 const data=session(raw,scope);
 return data?{count:data.messages.length,digest:sha(j(data.messages))}:null;
}
const readyToken=/^ROLE_READY_[a-f0-9]{12}$/;
function readinessInstruction(token){
 if(!readyToken.test(token||''))throw Error('Invalid private readiness binding.');
 return 'You are the managed coordinator for an owner-approved fixture check. Do not use any tools or inspect files '+
  'until given the bounded assignment. Do not launch agents or touch owner credentials. Reply with exactly '+token+' and nothing else.';
}
function verifyReadiness(raw,scope,{prompt,token,baseline,notBefore,deadline}){
 const data=session(raw,scope);
 if(!readyToken.test(token||'')||prompt!==readinessInstruction(token)||baseline?.count!==0||
    baseline.digest!==sha('[]')||data?.messages.length!==3||
    !Number.isSafeInteger(notBefore)||!Number.isSafeInteger(deadline)||
    data.messages[0].time?.created<notBefore)return null;
 const ack=verifyV2NoToolTurn(raw,scope.id,scope.cwd,{hash:sha(prompt),model:scope.model,agent:'build'});
 return ack?.text===token&&ack.completedAt<=deadline?{count:3,digest:sha(j(data.messages)),nativeIdle:ack.completedAt}:null;
}
function retainsReadiness(raw,scope,proof){
 const data=session(raw,scope);
 return proof?.count===3&&HASH.test(proof.digest||'')&&data?.messages.length>=3&&
  sha(j(data.messages.slice(0,3)))===proof.digest;
}
function exactTurn(raw,scope,{prompt,baseline,notBefore,deadline}){
 const data=session(raw,scope);
 if(!data||data.info.outcome!=='succeeded'||!Number.isSafeInteger(baseline?.count)||
    !HASH.test(baseline.digest||'')||data.messages.length!==baseline.count+4||
    sha(j(data.messages.slice(0,baseline.count)))!==baseline.digest)return null;
 const [user,callMsg,reply,idle]=data.messages.slice(baseline.count);
 if(user?.type!=='user'||![prompt,prompt+' '].includes(user.text?.replace(/\r\n/g,'\n'))||!Array.isArray(user.files)||user.files.length||
    callMsg.type!=='assistant'||callMsg.finish!=='tool-calls'||reply.type!=='assistant'||reply.finish!=='stop'||
    [callMsg,reply].some(m=>m.agent!=='build'||!modelIs(m.model,scope.model)||!Array.isArray(m.content)||m.content.length>32)||
    idle?.type!=='idle'||idle.outcome!=='succeeded'||data.info.time?.idle!==idle.time?.created||
    callMsg.content.some(p=>!['reasoning','text','tool'].includes(p?.type))||
    reply.content.some(p=>!['reasoning','text'].includes(p?.type)||p.type==='text'&&typeof p.text!=='string'))return null;
 const [call,...extras]=callMsg.content.filter(p=>p.type==='tool'),s=call?.state;
 if(extras.length||!call||typeof call.id!=='string'||!call.id||call.id.length>128||call.executed!==undefined&&call.executed!==false||
    s?.status!=='completed'||!s.input||Array.isArray(s.input)||typeof s.input!=='object'||
    s.content?.length!==1||s.content[0]?.type!=='text'||typeof s.content[0].text!=='string'||s.content[0].text.length>8192)return null;
 const times=[user.time?.created,callMsg.time?.created,call.time?.created,call.time?.ran,call.time?.completed,callMsg.time?.completed,
  reply.time?.created,reply.time?.completed,idle.time?.created];
 if(times.some((n,i)=>!Number.isSafeInteger(n)||n<notBefore||n>deadline||i>0&&n<times[i-1]))return null;
 return {s,call,user,callMsg,reply,idle,times,text:reply.content.filter(p=>p.type==='text').map(p=>p.text).join('\n').trim()};
}
// Distinguish native generation failures only within the exact new bound turn.
// These diagnostics never make an otherwise invalid receipt acceptable.
const generationCodes=Object.freeze(['native_duplicate_tool_calls','native_output_truncated']);
function generationFailure(raw,scope,{prompt,baseline,notBefore,deadline,phase}){
 const data=session(raw,scope),rows=data?.messages;
 if(!rows||!Number.isSafeInteger(baseline?.count)||baseline.count<0||!HASH.test(baseline.digest||'')||
    sha(j(rows.slice(0,baseline.count)))!==baseline.digest)return null;
 const [user,...turn]=rows.slice(baseline.count),target=Object.hasOwn(REQUESTS,phase)||phase==='collect'?ADVANCE:
  ({read:'read',edit:'edit',check:CHECK})[phase];
 if(!target||user?.type!=='user'||![prompt,prompt+' '].includes(user.text?.replace(/\r\n/g,'\n'))||
    !Array.isArray(user.files)||user.files.length||turn.some(row=>row.type==='user')||
    !Number.isSafeInteger(user.time?.created)||user.time.created<notBefore||user.time.created>deadline)return null;
 const assistants=turn.filter(row=>row.type==='assistant');
 if(!assistants.length||assistants.some(row=>row.agent!=='build'||!modelIs(row.model,scope.model)||
    !Array.isArray(row.content)||!Number.isSafeInteger(row.time?.created)||row.time.created<user.time.created||row.time.created>deadline))return null;
 const count=assistants.flatMap(row=>row.content).filter(part=>part?.type==='tool'&&part.name===target).length;
 return count>1?generationCodes[0]:assistants.some(row=>row.finish==='length')?generationCodes[1]:null;
}
function inspectIntent(raw,scope,expected){
 const x=exactTurn(raw,scope,expected),phase=expected.phase,rec=expected.sidecar;
 if(!x)return {reason:'native_turn_unverified'};
 if(!rec||rec.stage!==phase||rec.batchId!==expected.batchId||rec.assignmentId!==expected.assignmentId||rec.nativeId!==scope.id||rec.model!==scope.model||
    !TOKEN.test(rec.ticket||'')||!Number.isSafeInteger(rec.at)||rec.at<x.times[3]||rec.at>x.times[4])return {reason:'broker_receipt_unverified'};
 if(!(Object.hasOwn(REQUESTS,phase)||phase==='collect')||x.call.name!==ADVANCE||Object.keys(x.s.input).length)
  return {reason:'native_call_unverified'};
 const output=phase==='collect'?expected.worker?.report:'QUEUED '+rec.ticket;
 if(typeof output!=='string'||x.s.content[0].text!==output)return {reason:'native_tool_output_mismatch'};
 if(phase==='collect'&&(!HASH.test(expected.worker?.receiptHash||'')||rec.workerProof!==expected.worker.receiptHash||
    rec.reportHash!==sha(output)||x.times[0]<=expected.worker.exitedAt))return {reason:'worker_report_binding_unverified'};
 if(x.text!==(phase==='collect'?output:'QUEUED'))return {reason:'native_final_text_mismatch'};
 const proof={receiptHash:sha(j([scope.id,scope.model,expected.assignmentId,phase,rec,x.user.id,x.call.id,x.reply.id,x.times])),
  nativeIdle:x.times.at(-1)};
 return {reason:'verified',proof};
}
function intent(raw,scope,expected){return inspectIntent(raw,scope,expected).proof??null;}
function workerRead(raw,scope,expected){
 const {prompt,fileHash,feature,assignmentId}=expected;
 if(!scopeLine.test(feature||'')||!HASH.test(fileHash||'')||!TOKEN.test(assignmentId||''))return null;
 const x=exactTurn(raw,scope,expected);
 if(!x||x.call.name!=='read'||x.text!=='READ: '+feature||x.times[0]<=expected.requestIdle)return null;
 const ev=verifyV2ReadTurn(raw,scope.id,scope.cwd,{hash:sha(prompt),model:scope.model,agent:'build',readPath:'probe.txt',
  fileHash,notBefore:expected.notBefore});
 // Require the actual tool response to include the exact fixture line, not
 // just a convincing model summary. Allow native numbered content only.
 const output=x.s.content[0].text.split(/\r?\n/);
 if(!ev||!output.some(line=>line.trim()===feature||/^1[: |]+\s*/.test(line)&&line.replace(/^1[: |]+\s*/,'').trim()===feature))return null;
 return {report:x.text,receiptHash:sha(j([scope.id,scope.model,assignmentId,ev.evidence.receiptHash,sha(x.text),x.times])),
  nativeIdle:x.times.at(-1)};
}
function editor(raw,scope,expected){
 const {baseline,prompt,beforeHash,afterHash,assignmentId,notBefore,requestIdle,deadline}=expected;
 if(!HASH.test(beforeHash||'')||!HASH.test(afterHash||'')||beforeHash===afterHash||!TOKEN.test(assignmentId||''))return null;
 const data=session(raw,scope),rows=data?.messages;
 if(!rows||rows.length<baseline?.count+4||sha(j(rows.slice(0,baseline.count)))!==baseline.digest)return null;
 const started=rows[baseline.count]?.time?.created,finished=rows.at(-1)?.time?.created;
 if(!(started>requestIdle&&started>=notBefore&&finished<=deadline))return null;
 const calls=rows.slice(baseline.count+1,-2).flatMap(row=>Array.isArray(row.content)?row.content.filter(p=>p?.type==='tool'):[]);
 const edits=calls.filter(x=>x.name==='edit'),patch=edits[0]?.state?.input;
 const words=patch?.oldString==='draft'&&patch?.newString==='ready';
 const line=patch?.oldString==='Feature status: draft'&&patch?.newString==='Feature status: ready'||
  patch?.oldString==='Feature status: draft\n'&&patch?.newString==='Feature status: ready\n';
 if(edits.length!==1||calls.length>2||calls.some(x=>!['read','edit'].includes(x.name)||x.executed!==undefined&&x.executed!==false)||
    !(words||line)||patch.replaceAll===true)return null;
 const result=verifyV2FileEdits(raw,scope.id,scope.cwd,{hash:sha(prompt),model:scope.model,agent:'build',
  notBefore,editPaths:['probe.txt'],beforeHashes:{'probe.txt':beforeHash}});
 const proof=result?.evidence?.files?.[0];
 if(result?.text!=='EDITED'||!proof||result.evidence.files.length!==1||proof.path!=='probe.txt'||
    proof.beforeHash!==beforeHash||proof.afterHash!==afterHash)return null;
 return {receiptHash:sha(j([scope.id,scope.model,assignmentId,result.evidence.receiptHash,finished])),nativeIdle:finished};
}
function fixedQa(raw,scope,expected){
 const x=exactTurn(raw,scope,expected),r=expected.sidecar;
 if(!x||x.call.name!==CHECK||Object.keys(x.s.input).length||x.times[0]<=expected.requestIdle||
    r?.stage!=='check'||r.batchId!==expected.batchId||r.assignmentId!==expected.assignmentId||r.nativeId!==scope.id||r.model!==scope.model||
    !TOKEN.test(r.ticket||'')||!Number.isSafeInteger(r.at)||r.at<x.times[3]||r.at>x.times[4]||r.outcome!=='PASS'||
    r.probeHash!==expected.probeHash||r.checkHash!==expected.checkHash||
    x.s.content[0].text!=='MV_BATCH_CHECK '+r.ticket+' PASS'||x.text!=='CHECK: PASS')return null;
 return {receiptHash:sha(j([scope.id,scope.model,expected.assignmentId,r,x.user.id,x.call.id,x.reply.id,x.times])),nativeIdle:x.times.at(-1)};
}
function sameGroup(coordinator,reader){
 return coordinator?.group&&coordinator.group===reader?.group&&coordinator.endpoint&&coordinator.endpoint===reader.endpoint&&
  coordinator.model&&coordinator.model===reader.model&&coordinator.id!==reader.id&&coordinator.pane!==reader.pane&&
  coordinator.terminal!==reader.terminal&&coordinator.shellPid!==reader.shellPid;
}
function exitReceipt(scope,value,after){
 if(!value||value.nativeId!==scope.id||value.group!==scope.group||value.endpoint!==scope.endpoint||value.pane!==scope.pane||
    value.terminal!==scope.terminal||value.shellPid!==scope.shellPid||value.rosterAbsent!==true||value.foregroundShellOnly!==true||
    !Number.isSafeInteger(value.at)||value.at<after)return null;
 return {at:value.at,digest:sha(j([scope.id,scope.endpoint,scope.group,scope.pane,scope.terminal,scope.shellPid,value.at]))};
}
module.exports={KEY,QAKEY,ADVANCE,ADVANCE_NAME,REQUESTS,CHECK,BATCH,TOKEN,sha,instruction,prior,readinessInstruction,verifyReadiness,retainsReadiness,generationCodes,generationFailure,inspectIntent,intent,workerRead,editor,fixedQa,sameGroup,exitReceipt};
