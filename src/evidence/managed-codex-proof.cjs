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
function verifyNative(session,task,marker,home,{directory,statePath,nonce,expectedHash,selectedModel}={}){
 const saved=require('../sessions/saved-role-session.cjs'),role='notetaker',worker=session.workers?.[role],ceo=session.ceo;
 const id=task.assignmentIds?.[role];
 if(selectedModel&&(ceo?.model!==selectedModel||worker?.model!==selectedModel||ceo?.harness!=='codex'||worker?.harness!=='codex'))
  return {passed:false,stage:'selected-model-unverified'};
 if(!worker||!ceo||!id||!task.reportsRead?.[role]||task.assignmentResults?.[role]?.outcome!=='completed'||
    task.assignmentWorkers?.[role]?.assignmentId!==id||task.assignmentResults?.[role]?.assignmentId!==id||
    !task.resourceReleases?.some(r=>r.role===role&&r.assignmentId===id&&r.status==='verified')||worker.phase!=='exited')return {passed:false,stage:'handoff-or-release'};
 const extract=(rec,match)=>{
  const sessionId=rec.codexSessionId||rec.nativeSessionId;
  const file=saved.findTranscript(sessionId,rec.cwd,home);
  if(!file)return null;
  const rows=readRows(file);
  let ack=false,active=false,turn=null,complete=false,final=null,model=false;
  let calls=[],outputs=[],other=[],native=[];
  for(const [rowIndex,row] of rows.entries()){
   const v=row.payload;
   if(row.type==='event_msg'&&v?.type==='task_started') {
    if(active)break;
    turn=v.turn_id;model=false;
   }
   if(row.type==='turn_context'&&v?.turn_id===turn){if(selectedModel&&v.model!==selectedModel)return null;model=true;}
   if(active&&row.type==='event_msg'&&v?.type==='model_reroute')return null;
   if(row.type==='response_item'&&v?.type==='message'){
    if(v.role==='assistant'&&text(v).trim()===rec.initializationToken)ack=true;
    if(v.role==='user'&&ack&&match(text(v))&&turn){if(active)return null;active=true;continue;}
    if(active&&v.role==='user')break;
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
    if(v?.type==='task_complete'&&v.turn_id===turn){complete=!v.error;break;}
   }
  }
  return complete&&final&&(!selectedModel||model)?{final,calls,outputs,other,native}:null;
 };
 const fixture=require('../setup/managed-codex-fixture.cjs');
 let binding,receipt;
 try{
  binding=fixture.assignmentBinding(session.id,task,worker,directory,expectedHash);
  receipt=binding&&fixture.verifyManagedReadReceipt({directory,statePath,nonce,binding,marker});
 }catch{return {passed:false,stage:'native-tool-receipt'};}
 if(!receipt)return {passed:false,stage:'native-tool-receipt'};
 const workerProof=extract(worker,s=>s.includes('TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE '+role+' / MODE ')&&s.includes('CURRENT ASSIGNMENT ID: '+id+'.'));
 const ceoProof=extract(ceo,s=>s.includes('TASK ID: '+task.id)&&s.includes('HERDR CEO TURN ID: '));
 if(!workerProof||(!selectedModel&&!ceoProof))return {passed:false,stage:'native-transcript'};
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
 let report=false;
 try{report=contains(require('../tasks/report-store.cjs').readWorker(task,role,task.workerReports[role]));}catch{}
 const final=workerFinal&&contains(ceoProof?.final);
 const read=!!(exactCall&&nativeRead&&report&&workerFinal);
 let brokerHandoff=!selectedModel;
 if(selectedModel&&ceoProof){
  const seq=['request_worker','delegate_worker','read_worker_report','release_worker'];let n=0;
  for(const row of ceoProof.native)if(row.status==='completed'&&row.tool===seq[n])n++;
  brokerHandoff=n===seq.length;
 }
 const delegated=read&&final&&brokerHandoff;
 const digest=(...input)=>require('node:crypto').createHash('sha256').update(JSON.stringify(input)).digest('hex');
 const partial=selectedModel?{read:read?digest(selectedModel,task.id,id,receipt,workerProof.final):null,
  delegate:delegated?digest(selectedModel,task.id,id,receipt,workerProof.final,ceoProof.final):null}:undefined;
 return {passed:!!delegated,stage:'native-evidence',exactCall,nativeRead,report,final,...(selectedModel?{brokerHandoff}:{}),...(partial?{partial}:{}),
  workerEventTypes:workerProof.calls.map(v=>v.type),ceoToolCount:ceoProof?.calls.length??0};
}

module.exports={verifyNative,wrappedRead,outputHasExactMarker,isCatalogOnly};
