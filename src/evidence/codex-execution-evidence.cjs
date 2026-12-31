'use strict';
// First harness adapter: native Codex JSONL execution-end events, not text
// printed by the agent or its subprocess. Unsupported/missing logs fail closed.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{fileURLToPath}=require('node:url');
const saved=require('../sessions/codex-transcript.cjs'),assignments=require('../assignments/assignment-evidence.cjs');
const MAX_BYTES=16*1024*1024,MAX_FILES=10000;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const text=m=>(m.content||[]).map(x=>x.text||'').join('\n');
const unavailable=status=>({status,commands:[]});
const event=(r,type)=>r?.type==='event_msg'&&r.payload?.type===type;
const message=(r,role)=>r?.type==='response_item'&&r.payload?.type==='message'&&r.payload.role===role;
function canonical(p){
 try{if(typeof p!=='string'||!p)return null;const v=fs.realpathSync(p.startsWith('file:')?fileURLToPath(p):p);return process.platform==='win32'?v.toLowerCase():v;}catch{return null;}
}
function inside(root,p){if(!root||!p)return false;const rel=path.relative(root,p);return !rel||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));}
function argvMatches(argv,command){
 if(!Array.isArray(argv)||!argv.length||!argv.every(x=>typeof x==='string'))return false;
 // Permit exact simple argv, or an explicitly recognized shell script wrapper.
 if(argv.every(x=>/^[a-zA-Z0-9_./:\\-]+$/.test(x))&&argv.join(' ')===command)return true;
 if(argv.length<3||argv.at(-1)!==command)return false;
 const shell=argv[0].split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/,'');
 const args=argv.slice(1,-1).map(x=>x.toLowerCase());
 if(['bash','sh','zsh'].includes(shell))return args.length===1&&['-c','-lc','-cl'].includes(args[0]);
 if(['powershell','pwsh'].includes(shell))return args.at(-1)==='-command'&&args.slice(0,-1).every(x=>['-nologo','-noprofile','-noninteractive','-nop'].includes(x));
 if(shell==='cmd')return args.at(-1)==='/c'&&args.slice(0,-1).every(x=>['/d','/s','/q'].includes(x));
 return false;
}
// Code-mode executions have their own native command item IDs, not the outer tool call ID.
// Recover only an exact, recognized native argv representation; never evaluate the JS input.
function nativeCommand(argv){
 if(!Array.isArray(argv)||!argv.length||!argv.every(x=>typeof x==='string'))return null;
 const last=argv.at(-1);
 if(argv.length>=3&&argvMatches(argv,last))return last;
 const simple=argv.join(' ');return argvMatches(argv,simple)?simple:null;
}
function completion(r){
 if(event(r,'exec_command_end'))return {...r.payload,format:'legacy'};
 if(event(r,'item_completed')&&['CommandExecution','command_execution'].includes(r.payload.item?.type)){
  const i=r.payload.item;return {...i,call_id:i.id,turn_id:r.payload.turn_id,format:'item'};
 }
 return null;
}
function extract(rows,record,task,report){
 const meta=rows[0],sid=record.codexSessionId||record.initializationTranscriptId;
 if(!UUID.test(sid||'')||meta?.type!=='session_meta'||meta.payload?.id!==sid||canonical(meta.payload?.cwd)!==canonical(record.cwd)||!record.initializationToken||!canonical(record.cwd))return unavailable('identity_unverified');
 const checkRole=require('../tasks/task-scope.cjs').checkRole(task);const prefix='TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE '+checkRole+' / MODE ';
 const idLine='CURRENT ASSIGNMENT ID: '+report.assignmentId+'.';
 const hits=rows.map((r,i)=>message(r,'user')&&text(r.payload).startsWith(prefix)&&text(r.payload).includes(idLine)?i:-1).filter(i=>i>=0);
 if(hits.length!==1)return unavailable('assignment_unverified');
 const start=hits[0];
 if(!rows.slice(0,start).some(r=>message(r,'assistant')&&text(r.payload).trim()===record.initializationToken))return unavailable('identity_unverified');
 const turn=rows.slice(0,start).findLast(r=>event(r,'task_started')||event(r,'turn_started')||event(r,'task_complete')||event(r,'turn_complete'));
 if(!turn||!(event(turn,'task_started')||event(turn,'turn_started'))||typeof turn.payload.turn_id!=='string'||!turn.payload.turn_id)return unavailable('turn_unverified');
 const turnId=turn.payload.turn_id;
 const end=rows.findIndex((r,i)=>i>start&&(message(r,'user')||event(r,'task_started')||event(r,'turn_started')||event(r,'task_complete')||event(r,'turn_complete')));
 if(end<0||!(event(rows[end],'task_complete')||event(rows[end],'turn_complete'))||rows[end].payload.turn_id!==turnId)return unavailable('turn_unverified');
 const segment=rows.slice(start+1,end);
 const finals=segment.map((r,i)=>message(r,'assistant')&&r.payload.phase==='final_answer'?i:-1).filter(i=>i>=0);
 if(finals.length!==1)return unavailable('final_unverified');
 const plain=text(segment[finals[0]].payload),tool=require('../assignments/report-tool.cjs');
 const native=record.reportTool===true&&segment.some(r=>event(r,'item_completed')&&r.payload.item?.server===tool.NAME&&r.payload.item?.tool===tool.TOOL);
 const final=native?(!plain.includes('HERDR_ASSIGNMENT_RESULT')?tool.codexResult(segment,{sid,turnId,id:report.assignmentId,role:checkRole,isCheck:true,allowReviewOnly:require('../tasks/task-scope.cjs').coordinatorReports(task)})?.report:null):assignments.parseReport(plain,report.assignmentId,checkRole,true);
 if(!final||JSON.stringify(final)!==JSON.stringify(report))return unavailable('final_mismatch');
 const root=canonical(record.cwd),calls=new Map(),completed=new Map(),commands=[],customIds=new Set(),nativeIds=new Set();
 let custom=null;
 for(const r of segment.slice(0,finals[0])){
  const p=r.payload;
  // Codex code mode brackets real native command execution items with one
  // custom exec call and its matching output. Bind each item to the exact
  // owned thread/turn and directory; the item's argv and exit status are
  // authoritative, not the model's JavaScript or printed EXIT_CODE.
  if(r.type==='response_item'&&p?.type==='custom_tool_call'&&p.name==='exec'){
   if(custom||typeof p.call_id!=='string'||!p.call_id||customIds.has(p.call_id)||p.status!=='completed'||typeof p.input!=='string'||!p.input.trim())return unavailable('ambiguous_events');
   customIds.add(p.call_id);custom={id:p.call_id,commands:[]};continue;
  }
  if(r.type==='response_item'&&p?.type==='custom_tool_call_output'&&custom){
   if(p.call_id!==custom.id)return unavailable('ambiguous_events');
   commands.push(...custom.commands);custom=null;continue;
  }
  if(custom&&r.type==='response_item'&&['function_call','custom_tool_call'].includes(p?.type))return unavailable('ambiguous_events');
  if(custom&&event(r,'item_completed')&&['CommandExecution','command_execution'].includes(p.item?.type)){
   const i=p.item,cmd=nativeCommand(i.command);
   if(p.thread_id!==sid||p.turn_id!==turnId||i.source!=='unified_exec_startup'||typeof i.id!=='string'||!i.id||nativeIds.has(i.id)||completed.has(i.id)||!Number.isSafeInteger(p.started_at_ms)||!Number.isSafeInteger(p.completed_at_ms)||p.completed_at_ms<p.started_at_ms||!Number.isInteger(i.exit_code)||!['completed','failed'].includes(i.status)||(i.status==='completed')!==(i.exit_code===0)||!cmd||!inside(root,canonical(i.cwd)))return unavailable('unsupported_events');
   if(i.exit_code<0)return unavailable('command_not_executed');
   nativeIds.add(i.id);custom.commands.push({id:i.id,command:cmd,exitCode:i.exit_code});continue;
  }
  if(r.type==='response_item'&&p?.type==='function_call'&&['shell_command','exec_command','functions.shell_command','functions.exec_command'].includes(p.name)){
   if(typeof p.call_id!=='string'||!p.call_id||calls.has(p.call_id))return unavailable('ambiguous_events');
   let a;try{a=JSON.parse(p.arguments);}catch{return unavailable('unsupported_events');}
   const command=a?.command??a?.cmd;
   if(typeof command!=='string'||!command.trim()||command.length>10000)return unavailable('unsupported_events');
   calls.set(p.call_id,{command,cwd:a.workdir??a.cwd??null});
  }
  const done=completion(r);
  if(!done||!calls.has(done.call_id))continue;
  const call=calls.get(done.call_id),shape=JSON.stringify([done.turn_id,done.command,done.cwd,done.source,done.status,done.exit_code]);
  if(nativeIds.has(done.call_id))return unavailable('ambiguous_events');
  const prior=completed.get(done.call_id);
  if(prior){
   // Some releases persist both the typed item and its legacy mirror.
   // Only identical mirrors count as one execution; conflicting/duplicate
   // events are ambiguous.
   if(prior.shape!==shape||prior.formats.has(done.format))return unavailable('ambiguous_events');
   prior.formats.add(done.format);continue;
  }
  completed.set(done.call_id,{shape,formats:new Set([done.format])});
  if(done.turn_id!==turnId||done.source!=='agent'||!['completed','failed'].includes(done.status)||!Number.isInteger(done.exit_code)||(done.status==='completed')!==(done.exit_code===0))continue;
  const cwd=canonical(done.cwd);
  if(!inside(root,cwd)||call.cwd!==null&&(typeof call.cwd!=='string'||canonical(path.isAbsolute(call.cwd)||call.cwd.startsWith('file:')?call.cwd:path.resolve(record.cwd,call.cwd))!==cwd))continue;
  if(!argvMatches(done.command,call.command))continue;
  if(done.exit_code<0)return unavailable('command_not_executed');
  commands.push({id:done.call_id,command:call.command,exitCode:done.exit_code});
 }
 if(custom)return unavailable('ambiguous_events');
 return {status:'observed',commands};
}
function observe(record,task,report,home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
 const id=record.codexSessionId||record.initializationTranscriptId;
 if(!UUID.test(id||'')||!record.initializationToken||!record.cwd)return unavailable('identity_unverified');
 try{
  const root=fs.realpathSync(path.join(home,'sessions')),files=fs.readdirSync(root,{recursive:true});
  if(files.length>MAX_FILES)return unavailable('log_limit');
  const matches=files.filter(x=>typeof x==='string'&&x.endsWith('-'+id+'.jsonl'));
  if(matches.length!==1||!saved.verifyTranscript(id,record.cwd,home))return unavailable('identity_unverified');
  const file=path.join(root,matches[0]),real=fs.realpathSync(file),stat=fs.lstatSync(file);
  if(!real.startsWith(root+path.sep)||!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_BYTES)return unavailable('log_limit');
  const bytes=fs.readFileSync(file);
  if(bytes.length>MAX_BYTES)return unavailable('log_limit');
  const rows=bytes.toString('utf8').split(/\r?\n/).filter(x=>x.trim()).map(x=>JSON.parse(x));
  const result=extract(rows,record,task,report);
  return {...result,sourceSha256:sha(bytes)};
 }catch{return unavailable('log_unavailable');}
}
module.exports={observe,extract};
