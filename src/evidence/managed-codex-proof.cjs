'use strict';
// Isolated, assignment-bound native Codex read plus release proof.
const fs=require('node:fs');
const {passiveCatalog}=require('./codex-code-mode-proof.cjs');
const {parseReport}=require('../assignments/assignment-evidence.cjs');
const CEO_TOOLS=new Set(['list_workers','request_worker','delegate_worker','worker_status','read_worker_report','release_worker']);
const {hasSyntheticMarker}=require('./synthetic-marker-result.cjs');
const safeLocal=name=>/^[A-Za-z][A-Za-z0-9]{0,30}$/.test(name)&&!['constructor','prototype','eval','Function','globalThis','process','require','import','tools','exec','module','exports','arguments'].includes(name);
function readRows(file){
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>16*1024*1024)throw Error('Native transcript not bounded');
 return fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse);
}
function text(m){return (m.content||[]).map(x=>x.text||'').join('\n');}
function wrappedRead(v){
 if(v.type!=='custom_tool_call'||v.name!=='exec'||typeof v.input!=='string'||v.input.length>1200)return false;
 const input=v.input.trim();
 if(/^text\(\s*await\s+tools\.mcp__mvread__read_fixture\(\s*\{\s*\}\s*\)\s*\)\s*;?$/.test(input))return true;
 const prefix=/^(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+tools\.mcp__mvread__read_fixture\(\s*\{\s*\}\s*\)\s*;/.exec(input);
 if(!prefix)return false;
 const result=prefix[1],tail=input.slice(prefix[0].length).trim();
 // This is a lexical validation of model-produced output formatting, not
 // execution. The sole native read is proven separately by the server receipt.
 // Only the response variable, one iterator, and pure renderer functions
 // are allowed. No other tool namespace, dynamic execution, strings or access.
 const fixed=new Set(['const','for','of','if','else','text','image','JSON','stringify','content','type','true','false','null']);
 if(fixed.has(result)||!safeLocal(result)||!tail)return false;
 if([...tail.matchAll(/(?:\\?\\.)?\\.\\s*([A-Za-z_$][\\w$]*)/g)].some(m=>!['content','type','text','stringify'].includes(m[1])))return false;
 const iterators=[...tail.matchAll(/\bfor\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\b/g)].map(m=>m[1]);
 if(iterators.length>1||iterators.some(x=>fixed.has(x)||x===result||!safeLocal(x)))return false;
 const allowed=new Set([...fixed,result,...iterators]);
 const token=/\s+|(?:["'](?:text|image)["'])|[A-Za-z_$][\w$]*|\b0\b|===|!==|\?\?|\?\.|&&|\|\||[(){}\[\].,;?:=]/gy;
 let index=0,render=false;
 while(index<tail.length){
  token.lastIndex=index;
  const m=token.exec(tail);
  if(!m)return false;
  const t=m[0];index=token.lastIndex;
  if(/^[A-Za-z_$]/.test(t)&&!allowed.has(t))return false;
  if(t==='text')render=true;
 }
 return render;
}
function outputHasExactMarker(output,marker,{trustedReceipt=false}={}){
 try{
  let value=output;
  if(Array.isArray(output)){
   if(![2,3].includes(output.length)||!output.every(x=>x.type==='input_text')||
      output.length===3&&output[1].text!==marker)return false;
   value=output.at(-1).text;
  }
  // Plain rendered marker is accepted only with the independently authenticated native tool receipt.
  if(trustedReceipt&&value===marker)return true;
  const parsed=JSON.parse(value);
  return !parsed.isError&&parsed.content?.length===1&&parsed.content[0]?.type==='text'&&parsed.content[0].text===marker;
 }catch{return false;}
}
function isCatalogOnly(v){
 if(v.type!=='custom_tool_call'||v.name!=='exec'||typeof v.input!=='string'||v.input.length>600)return false;
 const input=v.input.trim();
 // Exact observed metadata-only filter form, including the fixed wildcard.
 const metadata=/^(?:const|let)\s+([A-Za-z][A-Za-z0-9]{0,30})\s*=\s*ALL_TOOLS\.filter\(\s*([A-Za-z][A-Za-z0-9]{0,30})\s*=>\s*\/mvread\.\*read_fixture\|read_fixture\/i\.test\(\s*\2\.name\s*\+\s*" "\s*\+\s*\2\.description\s*\)\s*\)\s*;\s*text\(\s*\1\s*\)\s*;?$/.exec(input);
 if(metadata&&safeLocal(metadata[1])&&safeLocal(metadata[2])&&metadata[1]!==metadata[2])return true;
 // Allow a bounded, metadata-only filter over ALL_TOOLS. No actual tool
 // invocation, computed property lookup, filesystem, or arbitrary evaluation.
 const fixed=new Set(['const','let','ALL_TOOLS','filter','name','description','includes','test','text','JSON','stringify']);
 const variables=[...input.matchAll(/(?:^|;|\n)\s*(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*ALL_TOOLS\b/g)].map(m=>m[1]);
 const predicates=[...input.matchAll(/\.filter\(\s*([A-Za-z_$][\w$]*)\s*=>/g)].map(m=>m[1]);
 if(variables.length>1||predicates.length!==1||[...variables,...predicates].some(x=>fixed.has(x)||!safeLocal(x))||
    !/\bALL_TOOLS\.filter\s*\(/.test(input)||! /\btext\s*\(/.test(input))return false;
 if([...input.matchAll(/\\.\\s*([A-Za-z_$][\\w$]*)/g)].some(m=>!['filter','name','description','includes','test','stringify'].includes(m[1])))return false;
 const allowed=new Set([...fixed,...variables,...predicates]);
 const token=/\s+|(?:["'][A-Za-z0-9_ .|-]{0,80}["'])|\/[A-Za-z0-9_| .-]{1,80}\/i|[A-Za-z_$][\w$]*|=>|&&|\|\||[(){}.,;+=]/gy;
 let index=0;
 while(index<input.length){
  token.lastIndex=index;
  const m=token.exec(input);
  if(!m)return false;
  index=token.lastIndex;
  if(/^[A-Za-z_$]/.test(m[0])&&!allowed.has(m[0]))return false;
 }
 return true;
}
function coordinatorHandoff(events,recovered=false){
 // An ambiguous native dispatch may have delivered the actual assignment.
 // Recovery is accepted only with the exact runner-issued continuation plus
 // the independently authenticated worker receipt, report and verified exit.
 let phase=0,reads=0;
 for(const {tool,status} of events){
  if(!CEO_TOOLS.has(tool)||!['completed','failed'].includes(status))return false;
  if(tool==='list_workers'||tool==='worker_status')continue;
  if(tool==='request_worker'){
   if(phase!==0||status!=='completed')return false;
   phase=1;
  }else if(tool==='delegate_worker'){
   if(phase!==1||status!=='completed'&&!recovered)return false;
   phase=2;
  }else if(tool==='read_worker_report'){
   if(phase!==2||++reads>4)return false;
   if(status==='completed')phase=3;
  }else if(tool==='release_worker'){
   if(phase!==3||status!=='completed')return false;
   phase=4;
  }
 }
 return phase===4;
}
function recoveryMatches(task,prompt){
 const dispatch=task.ceoDispatchAttempt;
 if(task.cancelRequestedAt||dispatch?.state!=='observed'||!/^HERDR CEO TURN ID: [a-f0-9]{24}$/.test(dispatch.turnTag||'')||
    !/^[a-f0-9]{64}$/.test(dispatch.promptHash||'')||
    require('node:crypto').createHash('sha256').update(prompt).digest('hex')!==dispatch.promptHash)return false;
 const expected='Continue the existing task '+task.id+' after a native specialist approval pause. The owner already submitted and approved this task; do not call multivision_work_here. The existing assignment(s) for notetaker have been observed. Use list_workers, worker_status and read_worker_report to collect those exact assignments; do not resend or replace them. Verify their actual evidence, release completed owned workers through the scoped broker, and then complete the remaining owner-required roles. Tell the owner if evidence is blocked. Do not approve prompts, edit files yourself, or exceed the original directory and capability scope. Original goal: '+task.goal+'\n\n'+dispatch.turnTag;
 return prompt===expected;
}
function extractTurns(rows,rec,match,selectedModel,recovery){
  let ack=false,active=false,turn=null,complete=false,final=null,model=false,recovered=false,firstDone=false;
  let calls=[],outputs=[],other=[],native=[];
  for(const [rowIndex,row] of rows.entries()){
   const v=row.payload;
   if(row.type==='event_msg'&&v?.type==='task_started') {
    if(active)return null;
    turn=v.turn_id;model=false;
   }
   if(row.type==='turn_context'&&v?.turn_id===turn){if(selectedModel&&v.model!==selectedModel)return null;model=true;}
   if(active&&row.type==='event_msg'&&v?.type==='model_reroute')return null;
   if(row.type==='response_item'&&v?.type==='message'){
    if(v.role==='assistant'&&text(v).trim()===rec.initializationToken)ack=true;
    if(v.role==='user'&&ack&&turn){if(active)return null;if(!firstDone&&match(text(v))){active=true;continue;}if(firstDone){if(!recovery?.(text(v))||recovered)return null;recovered=true;active=true;complete=false;final=null;continue;}}
    if(active&&v.role==='user')return null;
    if(active&&v.role==='assistant'&&v.phase==='final_answer'){if(final!==null)return null;final=text(v);}
   }
   if(active&&row.type==='response_item'){
    if(v?.type==='function_call'||v?.type==='custom_tool_call')calls.push({...v,at:rowIndex});
    if(v?.type==='function_call_output'||v?.type==='custom_tool_call_output')outputs.push({...v,at:rowIndex});
   }
   if(active&&row.type==='event_msg'){
    // The isolated transcript must never hide a native command or edit in
    // a second event stream. The current code-mode transport records its
    // permitted read/broker calls via response_item wrappers.
    if(/^(?:exec_command|command_execution|shell_command|apply_patch|file_change|web_search|request_permissions)/.test(v?.type||'')||
       /^(?:command_execution|commandexecution|file_change|filechange|web_search|websearch|shell_command|shellcommand)$/.test((v?.item?.type||'').toLowerCase()))return null;

    if(selectedModel&&v?.type==='item_completed'&&v.item?.type==='McpToolCall'){
     const {server,tool,status}=v.item;
     if(v.turn_id!==turn||(rec.role==='ceo'?server!=='multivision_ceo'||!CEO_TOOLS.has(tool):server!=='mvread'||tool!=='read_fixture'))return null;
     native.push({server,tool,status,at:rowIndex});
    }
    if(v?.type==='mcp_tool_call_end'){
     const server=v.invocation?.server,tool=v.invocation?.tool;
     if(rec.role==='ceo'?server!=='multivision_ceo'||!['list_workers','request_worker','delegate_worker','worker_status','read_worker_report','release_worker'].includes(tool):
       server!=='mvread'||tool!=='read_fixture')return null;
     other.push(v);
     if(selectedModel){if(v.turn_id!==turn)return null;native.push({server,tool,status:v.result?.Ok?'completed':'failed',at:rowIndex});}
    }
    if(v?.type==='turn_aborted')return null;
    if(v?.type==='task_complete'&&v.turn_id===turn){complete=!v.error;if(!complete||!final||selectedModel&&!model)return null;if(!recovery||recovered||coordinatorHandoff(native))break; firstDone=true;active=false;turn=null;}
   }
  }
  return (!firstDone||recovered)&&complete&&final&&(!selectedModel||model)?{final,calls,outputs,other,native,recovered}:null;
}
function workerReadChecks(workerProof,marker,id,role,selectedModel){
 const direct=v=>(v.name==='mcp__mvread__read_fixture'||v.name==='mvread_read_fixture')&&(()=>{try{return Object.keys(JSON.parse(v.arguments||'{}')).length===0;}catch{return false;}})();
 const wrapped=wrappedRead;
 const goodCall=workerProof.calls.filter(v=>v.call_id&&(direct(v)||wrapped(v)));
 const discovery=workerProof.calls.filter(v=>selectedModel?passiveCatalog(v,'read'):isCatalogOnly(v));
 const lookupOutput=discovery.length===1?workerProof.outputs.filter(x=>x.call_id===discovery[0].call_id):[];
 const pairedLookup=!discovery.length||lookupOutput.length===1&&discovery[0].call_id!==goodCall[0]?.call_id&&
  discovery[0].at<lookupOutput[0].at&&lookupOutput[0].at<goodCall[0]?.at;
 const exactCall=goodCall.length===1&&discovery.length<=1&&workerProof.calls.length===1+discovery.length&&
  (!selectedModel||pairedLookup&&workerProof.outputs.length===1+discovery.length);
 const outputs=exactCall?workerProof.outputs.filter(x=>x.call_id===goodCall[0].call_id):[];
 const contains=x=>selectedModel?hasSyntheticMarker(x,marker):typeof x==='string'&&x.includes(marker);
 const completed=workerProof.native;
 const nativeRead=outputs.length===1&&outputHasExactMarker(outputs[0].output,marker,{trustedReceipt:true})&&
  (!selectedModel||completed.length===1&&completed[0].status==='completed'&&goodCall[0].at<completed[0].at&&completed[0].at<outputs[0].at);
 const workerFinal=contains(workerProof.final)&&(!selectedModel||parseReport(workerProof.final,id,role)?.outcome==='completed'&&
  parseReport(workerProof.final,id,role).requests.length===0);
 return {exactCall,nativeRead,workerFinal};
}
// The compatibility broker must not collect a startup echo or an unproved
// marker from a stale idle pane. This is the *same* worker-side native
// evidence used for the final compatibility score, before release/CEO report.
function currentReadReport(session,task,home,lane){
 const role='notetaker',worker=session.workers?.[role],id=task.assignmentIds?.[role],assignment=task.assignmentWorkers?.[role];
 const fixture=require('../setup/managed-codex-fixture.cjs'),saved=require('../sessions/saved-role-session.cjs');
 const invalid=()=>Object.assign(Error('The current isolated native read report or marker receipt was not verified. Do not resend.'),{code:'synthetic_native_read_unverified'});
 if(!lane||lane.sessionId!==session.id||lane.taskId!==task.id||worker?.model!==lane.selectedModel||
    !/^[a-f0-9]{64}$/.test(assignment?.promptHash||'')||!Number.isSafeInteger(assignment?.dispatchedNotBefore)||
    !fixture.assignmentBinding(session.id,task,worker,lane.directory,lane.expectedHash))throw invalid();
 const sid=worker.codexSessionId||worker.nativeSessionId;
 if(!sid||worker.codexSessionId&&worker.nativeSessionId&&worker.codexSessionId!==worker.nativeSessionId)throw invalid();
 let rows;
 try{const file=saved.findTranscript(sid,worker.cwd,home);if(!file)return null;rows=readRows(file);}catch{return null;}
 const sha=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
 const user=r=>r?.type==='response_item'&&r.payload?.type==='message'&&r.payload.role==='user';
 const event=(r,types)=>r?.type==='event_msg'&&types.includes(r.payload?.type);
 const starts=['task_started','turn_started'],ends=['task_complete','turn_complete','turn_aborted'];
 const match=value=>typeof value==='string'&&value.includes('TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE '+role+' / MODE ')&&
   value.includes('CURRENT ASSIGNMENT ID: '+id+'.');
 const matches=rows.map((r,i)=>user(r)&&match(text(r.payload))?i:-1).filter(i=>i>=0);
 if(!matches.length)return null;
 if(matches.length!==1||sha(text(rows[matches[0]].payload))!==assignment.promptHash)throw invalid();
 const ix=matches[0],start=rows.slice(0,ix).findLastIndex(r=>event(r,[...starts,...ends]));
 if(!event(rows[start],starts)||!Number.isFinite(Date.parse(rows[start].timestamp))||Date.parse(rows[start].timestamp)<assignment.dispatchedNotBefore)throw invalid();
 const turn=rows[start].payload.turn_id;
 const end=rows.findIndex((r,i)=>i>ix&&(event(r,[...starts,...ends])||user(r)));
 if(end===-1)return null;
 if(!event(rows[end],['task_complete'])||rows[end].payload.turn_id!==turn||rows[end].payload.error||
    rows.slice(end+1).some(r=>user(r)||event(r,[...starts,...ends])))throw invalid();
 const contexts=rows.slice(start+1,end).filter(r=>r.type==='turn_context');
 if(!contexts.length||contexts.some(r=>r.payload?.turn_id!==turn||r.payload.model!==lane.selectedModel||
    !require('../project-identity.cjs').samePath(r.payload.cwd,worker.cwd)))throw invalid();
 const proof=extractTurns(rows,worker,value=>match(value)&&sha(value)===assignment.promptHash,lane.selectedModel);
 if(!proof)throw invalid();
 const report=parseReport(proof.final,id,role);
 if(!report||report.requests.length)throw invalid();
 if(report.outcome!=='completed')return proof.final; // Exact failed/blocked report is not a pass.
 const markers=[...new Set(proof.final.match(/MV-[A-F0-9]{24}/g)||[])];
 if(markers.length!==1)throw invalid();
 const marker=markers[0],binding=fixture.assignmentBinding(session.id,task,worker,lane.directory,lane.expectedHash);
 const receipt=fixture.verifyManagedReadReceipt({...lane,binding,marker});
 const {exactCall,nativeRead,workerFinal}=workerReadChecks(proof,marker,id,role,lane.selectedModel);
 if(!receipt||!exactCall||!nativeRead||!workerFinal)throw invalid();
 return proof.final;
}
function verifyNative(session,task,marker,home,{directory,statePath,nonce,expectedHash,selectedModel}={}){
 const saved=require('../sessions/saved-role-session.cjs'),role='notetaker',worker=session.workers?.[role],ceo=session.ceo;
 const id=task.assignmentIds?.[role];
 if(selectedModel&&(ceo?.model!==selectedModel||worker?.model!==selectedModel||ceo?.harness!=='codex'||worker?.harness!=='codex'))
  return {passed:false,stage:'selected-model-unverified'};
 if(!worker||!ceo||!id||!task.reportsRead?.[role]||task.assignmentResults?.[role]?.outcome!=='completed'||
    task.assignmentWorkers?.[role]?.assignmentId!==id||task.assignmentResults?.[role]?.assignmentId!==id||
    !task.resourceReleases?.some(r=>r.role===role&&r.assignmentId===id&&r.status==='verified')||worker.phase!=='exited')return {passed:false,stage:'handoff-or-release'};
 const extract=(rec,match,recovery)=>{
  const sessionId=rec.codexSessionId||rec.nativeSessionId;
  const file=saved.findTranscript(sessionId,rec.cwd,home);
  return file?extractTurns(readRows(file),rec,match,selectedModel,recovery):null;
 };
 const fixture=require('../setup/managed-codex-fixture.cjs');
 let binding,receipt;
 try{
  binding=fixture.assignmentBinding(session.id,task,worker,directory,expectedHash);
  receipt=binding&&fixture.verifyManagedReadReceipt({directory,statePath,nonce,binding,marker});
 }catch{return {passed:false,stage:'native-tool-receipt'};}
 if(!receipt)return {passed:false,stage:'native-tool-receipt'};
 const workerProof=extract(worker,s=>s.includes('TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE '+role+' / MODE ')&&s.includes('CURRENT ASSIGNMENT ID: '+id+'.'));
 const ceoProof=extract(ceo,s=>s.split(/\r?\n/).includes('TASK ID: '+task.id)&&/^HERDR CEO TURN ID: [a-f0-9]{24}$/m.test(s),selectedModel?prompt=>recoveryMatches(task,prompt):null);
 if(!workerProof||(!selectedModel&&!ceoProof))return {passed:false,stage:'native-transcript'};
 const {exactCall,nativeRead,workerFinal}=workerReadChecks(workerProof,marker,id,role,selectedModel);
 const contains=x=>selectedModel?hasSyntheticMarker(x,marker):typeof x==='string'&&x.includes(marker);
 let report=false;
 try{report=contains(require('../tasks/report-store.cjs').readWorker(task,role,task.workerReports[role]));}catch{}
 const final=workerFinal&&contains(ceoProof?.final);
 const read=!!(exactCall&&nativeRead&&report&&workerFinal);
 let brokerHandoff=!selectedModel;
 if(selectedModel&&ceoProof){
  brokerHandoff=coordinatorHandoff(ceoProof.native,ceoProof.recovered);
 }
 const delegated=read&&final&&brokerHandoff;
 const digest=(...input)=>require('node:crypto').createHash('sha256').update(JSON.stringify(input)).digest('hex');
 const partial=selectedModel?{read:read?digest(selectedModel,task.id,id,receipt,workerProof.final):null,
  delegate:delegated?digest(selectedModel,task.id,id,receipt,workerProof.final,ceoProof.final):null}:undefined;
 return {passed:!!delegated,stage:'native-evidence',exactCall,nativeRead,report,final,...(selectedModel?{brokerHandoff}:{}),...(partial?{partial}:{}),
  workerEventTypes:workerProof.calls.map(v=>v.type),ceoToolCount:ceoProof?.calls.length??0};
}

module.exports={verifyNative,wrappedRead,outputHasExactMarker,isCatalogOnly,coordinatorHandoff,extractTurns,recoveryMatches,currentReadReport};
