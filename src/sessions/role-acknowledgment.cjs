'use strict';
const c=require('../common.cjs');
const {MAX_TRANSCRIPT_HEADER_BYTES}=require('./codex-transcript.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
function acknowledged(screen,token){
 if(!/^ROLE_READY_[a-f0-9]{12}$/.test(token))return false;
 // The echoed input is not acknowledgment: require an assistant response marker.
 return new RegExp(`(?:^|\\n)[ \\t]*[•●][ \\t]+${token.split('').join('[ \\t\\r\\n]*')}\\b`).test(screen);
}
function transcriptAcknowledgment(rec,token,live,home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
 if(!/^ROLE_READY_[a-f0-9]{12}$/.test(token)||!rec.cwd||!rec.initializationAttemptedAt)return null;
 const attempt=Date.parse(rec.initializationAttemptedAt);if(!Number.isFinite(attempt))return null;
 const localDay=d=>[d.getFullYear(),d.getMonth()+1,d.getDate()].map(v=>String(v).padStart(2,'0')).join('-');
 const days=new Set([new Date(attempt),new Date()].flatMap(d=>[d.toISOString().slice(0,10),localDay(d)]));
 const found=[];
 for(const day of days){
  const directory=path.join(home,'sessions',...day.split('-'));
  let files;try{files=fs.readdirSync(directory).filter(n=>n.endsWith('.jsonl')).map(n=>({file:path.join(directory,n),stat:fs.statSync(path.join(directory,n))})).filter(x=>x.stat.mtimeMs>=attempt-60000).sort((a,b)=>b.stat.mtimeMs-a.stat.mtimeMs).slice(0,12);}catch{continue;}
  for(const {file,stat} of files){
   let fd;
   try{
    fd=fs.openSync(file,'r');const head=Buffer.alloc(Math.min(MAX_TRANSCRIPT_HEADER_BYTES,stat.size));const length=fs.readSync(fd,head,0,head.length,0);
    const meta=JSON.parse(head.subarray(0,length).toString('utf8').split('\n')[0]);
    if(meta.type!=='session_meta'||typeof meta.payload?.cwd!=='string'||path.resolve(meta.payload.cwd).toLowerCase()!==path.resolve(rec.cwd).toLowerCase())continue;
    if(live?.agent_session?.kind==='id'&&live.agent_session.value!==meta.payload.id)continue;
    const tail=Buffer.alloc(Math.min(524288,stat.size));fs.readSync(fd,tail,0,tail.length,Math.max(0,stat.size-tail.length));
    for(const line of tail.toString('utf8').split('\n')){
     let row;try{row=JSON.parse(line);}catch{continue;}
     if(row.type!=='response_item'||row.payload?.role!=='assistant'||Date.parse(row.timestamp)<attempt-1000)continue;
     const text=(row.payload.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join('').trim();
     if(text===token){found.push(meta.payload.id);break;}
    }
   }catch{}finally{if(fd!==undefined)fs.closeSync(fd);}
  }
 }
 const ids=[...new Set(found)];return ids.length===1?ids[0]:null;
}
function bootstrapFailure(screen){
 if(/Error:\s*account\/read failed during TUI bootstrap:[\s\S]*workspace routing discovery timed out/i.test(screen))return 'Codex bootstrap failed: workspace routing discovery timed out; initialization was not acknowledged';
 return null;
}
async function ownedPaneOutput(rec,options={}){
 const all=(await c.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
 const pane=(await c.herdr(['pane','get',rec.paneId],{timeoutMs:3000})).result?.pane;
 if(!Array.isArray(all)||pane?.pane_id!==rec.paneId||pane?.workspace_id!==rec.workspaceId||
  pane.agent&&pane.agent!=='codex'||all.some(a=>(a.name===rec.name&&a.pane_id!==rec.paneId)||(a.pane_id===rec.paneId&&a.name&&a.name!==rec.name)))
  throw new Error('Cannot inspect a missing, moved or reassigned owned pane');
 return c.readHerdrPane(rec.paneId,options.visible?'visible':'recent-unwrapped',options.visible?120:220,{timeoutMs:options.visible?3000:10000});
}
async function waitForAcknowledgment(rec,token,options={}){
 const read=options.read||(()=>ownedPaneOutput(rec,{visible:true}));
 const transcript=options.transcript||((live)=>transcriptAcknowledgment(rec,token,live));
 const get=options.get||(()=>c.herdr(['agent','get',rec.name],{timeoutMs:3000}));
 const active=options.active||(()=>true),pause=options.pause||c.sleep;
 const exitVerified=options.exitVerified|| (async()=>{
  try{
   const all=(await c.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
   const pane=(await c.herdr(['pane','get',rec.paneId],{timeoutMs:3000})).result?.pane;
   const info=(await c.herdr(['pane','process-info','--pane',rec.paneId],{timeoutMs:3000})).result?.process_info;
   require('../lifecycle/worker-exit-proof.cjs').verifyShell(rec,all,pane,info);return true;
  }catch{return false;}
 });
 const deadline=Date.now()+(options.timeoutMs??180000);
 do{
  if(!active())throw new Error('Owner requested shutdown during role initialization');
  let output='',screenRead=false;try{output=await read();screenRead=true;}catch(e){if(/missing, moved or reassigned/.test(e.message))throw e;}
  const fatal=bootstrapFailure(output);
  let live;
  try{live=(await get()).result?.agent;}catch{}
  // A retained pane can contain old bootstrap errors in scrollback. Only call
  // this attempt failed after the named agent is gone and its shell is verified.
  if(fatal&&!live&&await exitVerified())throw new Error(fatal);
  if(live&&(live.name!==rec.name||live.pane_id!==rec.paneId||live.workspace_id!==rec.workspaceId))throw new Error('Role acknowledgment identity mismatch');
  if(live?.agent_status==='blocked')throw new Error('Role initialization is blocked; owner inspection required');
  if(c.interactiveBlocker(output))throw new Error('Role initialization has an interactive choice; owner inspection required');
  if(live?.interactive_ready===true&&['idle','done'].includes(live.agent_status)){
   const transcriptId=await transcript(live);
   if(acknowledged(output,token)||transcriptId){
    if(!screenRead){if(Date.now()>=deadline)break;await pause(500);continue;}
    // Close only the recognized informational warning viewer, never an approval
    // or question. No prompt is resent and no settings are accepted.
    if(/Warnings[\s\S]*keep & next/i.test(output)){
     if(options.dismissViewer)await options.dismissViewer();
     else await c.herdr(['agent','send-keys',rec.name,'esc'],{timeoutMs:3000});
     await pause(200);continue;
    }
    return {...live,acknowledgmentTranscriptId:transcriptId||null};
   }
  }
  if(Date.now()>=deadline)break;
  await pause(Math.min(1500,Math.max(1,deadline-Date.now())));
 }while(Date.now()<=deadline);
 throw new Error('Role acknowledgment remains unverified; prompt will not be resent');
}
module.exports={acknowledged,bootstrapFailure,ownedPaneOutput,waitForAcknowledgment,transcriptAcknowledgment};
