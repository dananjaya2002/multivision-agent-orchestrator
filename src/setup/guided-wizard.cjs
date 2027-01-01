'use strict';

const os=require('node:os');
const readline=require('node:readline');
const {spawn}=require('node:child_process');
const path=require('node:path');
const c=require('../common.cjs');
const {findExecutable}=require('../executable-discovery.cjs');
const {codexExecutable}=require('../runtimes/codex-cli.cjs');
const {findOpenCode,parseOpenCodeVersion}=require('../runtimes/opencode-executable.cjs');
const {readStableRelease,installHerdr}=require('./herdr-install.cjs');
const {validVersion}=require('../runtimes/opencode.cjs');

const {managedHerdrExecutable}=require('./herdr-path.cjs');
const {versionText}=require('./version.cjs');
const {assessNodeVersion,reviewNodeVersion}=require('./node-version-policy.cjs');
const pauseMessage='[Paused] Resume with multivision init.';
const cliNames={codex:'Codex CLI',opencode:'OpenCode CLI'};
const herdrGuide='https://herdr.dev/tui/docs/install/';
const usage='Usage: multivision init [--check]';
const integrationStatus=(output,id)=>{
 const row=String(output).split(/\r?\n/).find(line=>line.startsWith(id+': '));
 return row?.slice(id.length+2).match(/^(current|outdated|not installed)\b/)?.[1]||'unknown';
};

function ownerPrompt(input=process.stdin,output=process.stdout){
 if(process.platform!=='win32'||!input.isTTY||!output.isTTY||
  ['HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'].some(key=>process.env[key]))
  throw new Error('Run guided setup in a regular interactive Windows terminal outside Herdr.');
 return message=>new Promise(resolve=>{
  const rl=readline.createInterface({input,output});
  rl.once('SIGINT',()=>rl.close());
  rl.once('close',()=>resolve(null));
  rl.question(message,answer=>{resolve(answer.trim());rl.close();});
 });
}

const integrationEligible=provider=>provider?.supported===true||provider?.integrationSupported===true;
function canConfigureIntegrations(snapshot){
 return snapshot.agents===0||snapshot.agents===null&&snapshot.offlineIdle===true;
}

// A failed agent-list call is not proof that Herdr is stopped. Only accept a
// confirmed local stopped default endpoint and an entirely stopped session list.
function verifiedOffline(statusText,sessionsText,env){
 if(['HERDR_SESSION','HERDR_SOCKET_PATH','HERDR_CLIENT_SOCKET_PATH','HERDR_ENV','HERDR_PANE_ID','HERDR_TAB_ID','HERDR_WORKSPACE_ID'].some(key=>env[key]))return false;
 try{
  const status=JSON.parse(statusText),rows=JSON.parse(sessionsText).sessions;
  const local=p=>typeof p==='string'&&/^[A-Za-z]:[\\/]/.test(p)&&!/[\x00-\x1f]/.test(p);
  if(status?.status!=='not_running'||status.running!==false||!local(status.socket)||
     !Array.isArray(rows)||!rows.every(row=>row&&typeof row.name==='string'&&typeof row.default==='boolean'&&row.running===false&&local(row.socket_path)))return false;
  if(new Set(rows.map(row=>row.name.toLowerCase())).size!==rows.length)return false;
  const defaults=rows.filter(row=>row.default);
  return defaults.length===1&&defaults[0].name==='default'&&path.win32.normalize(defaults[0].socket_path).toLowerCase()===path.win32.normalize(status.socket).toLowerCase();
 }catch{return false;}
}

async function inspect({find=findExecutable,codex=codexExecutable,openCode=findOpenCode,run=c.runCommand,env=process.env}={}){
 const detected=find(['herdr.exe']);
 const herdr=detected||managedHerdrExecutable();
 const codexBin=codex(),openCodeBin=openCode()?.path;
 const checks={cwd:os.homedir(),timeoutMs:5000};
 const read=async (file,args)=>{
  if(!file)return null;
  try{return await run(file,args,checks);}catch{return null;}
 };
 const [status,roster,cv,ov]=await Promise.all([
  read(herdr,['integration','status']),read(herdr,['agent','list']),
  read(codexBin,['--version']),read(openCodeBin,['--version'])
 ]);
 let agents=null;
 try {
  const rows=c.decodeHerdrResponse(roster,['agent','list']).result?.agents;
  if(Array.isArray(rows))agents=rows.length;
 } catch {}
 const codexVersion=String(cv??'').trim().match(/^codex(?:-cli)? v?(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)$/)?.[1];
 const openCodeVersion=parseOpenCodeVersion(ov);
 const providers=[
  {id:'codex',detected:!!codexBin,version:codexVersion||null,supported:!!codexVersion},
  {id:'opencode',detected:!!openCodeBin,version:openCodeVersion,supported:validVersion(openCodeVersion),integrationSupported:validVersion(openCodeVersion)||openCodeVersion==='2.5.0'}
 ].map(provider=>({...provider,integration:integrationStatus(status,provider.id)}));
 let offlineIdle=false;
 if(herdr&&agents===null&&providers.some(p=>integrationEligible(p)&&['not installed','outdated'].includes(p.integration))){
  const [server,sessions]=await Promise.all([read(herdr,['status','server','--json']),read(herdr,['session','list','--json'])]);
  offlineIdle=verifiedOffline(server,sessions,env);
 }
 return {herdr,agents,providers,offlineIdle};
}

function openHerdrGuide(){
 return new Promise((resolve,reject)=>{
  const explorer=path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe');
  const child=spawn(explorer,[herdrGuide],{stdio:'ignore',detached:true});
  child.once('error',reject);
  child.once('spawn',()=>{child.unref();resolve();});
 });
}

async function prepareHerdr({inspectRuntime,ask,write,openGuide,readRelease,installRelease}){
 let snapshot=await inspectRuntime(),installedVersion;
 while(!snapshot.herdr){
  write('[Missing] Herdr runs your agent terminals.');
  write('  1. Install Herdr TUI for Windows');
  write('  2. Check again');
  write('  3. Open the official install guide');
  write('  0. Finish later (skip installation)');
  const answer=await ask('Choose an option [0]: ');
  if(answer==null||answer===''||answer==='0'){
   write(pauseMessage);
   return null;
  }
  if(answer==='1'&&!snapshot.herdr){
   try{
    const release=await readRelease();
    write('\n  Herdr TUI '+release.version+'  |  Windows x64  |  Official GitHub release');
    write('  The archive checksum will be verified (SHA-256).');
    write('  Installs for this user and updates your PATH. No agents will start.');
    const approved=await ask('Download, verify and install Herdr? [y/N] ');
    if(approved==null){write(pauseMessage);return null;}
    if(approved.toLowerCase()!=='y'){write('[Skipped] Herdr installation.');continue;}
    write('[Working] Downloading and verifying Herdr...');
    const installed=await installRelease(release);
    installedVersion=installed.version;
    snapshot=await inspectRuntime();
    if(!snapshot.herdr)write('[!] Installed Herdr '+installedVersion+', but detection failed. Check your PATH.');
   }catch(error){
    const help=/^An existing Herdr/.test(error.message)?' An existing Herdr install was left alone.':
     /checksum mismatch/.test(error.message)?' The archive failed its checksum check.':
     /requires Windows x64/.test(error.message)?' Automatic installation requires Windows x64.':'';
    write('[!] Could not complete the Herdr installation.'+help+' Choose the official guide or retry.');
   }
   continue;
  }
  if(answer==='3'){
   write('Official Herdr TUI Windows guide: '+herdrGuide);
   write('Use the Windows archive under Download manually to avoid changing PowerShell policy. Keep all extracted files together and add that folder to your user PATH.');
   try{await openGuide();}catch{write('Could not open the browser. Open the link above manually.');}
   write('After installing, choose Check again, or rerun multivision init from a fresh terminal.');
   continue;
  }
  if(answer==='2'){snapshot=await inspectRuntime();continue;}
  write('Choose one of the options shown above.');
 }
 const status=snapshot.agents===null?(snapshot.offlineIdle===true?'Server stopped.':'Server connection unverified.'):'Server reachable.';
 write('[OK] Herdr TUI'+(installedVersion?' '+installedVersion+' installed':' detected')+'. '+status);
 return snapshot;
}

function select(value,choices){
 if(value==null||value.trim()==='')return [];
 const indexes=value.split(',').map(x=>x.trim());
 if(indexes.some(x=>!/^[1-9]\d*$/.test(x)||Number(x)>choices.length))throw new Error('Choose only listed CLI numbers, separated by commas.');
 return [...new Set(indexes)].map(x=>choices[Number(x)-1].id);
}

async function guidedSetup(args,{inspectRuntime=inspect,run=c.runCommand,lock=c.withStateLock,
 idle=()=>require('./setup-lifecycle.cjs').ensureIdle(),ask,write=console.log,openGuide=openHerdrGuide,
 readRelease=readStableRelease,installRelease=installHerdr,
 nodeVersion=process.version,openNodeDownload,reviewApprovalDefault=false,
 inspectConnection=()=>require('./setup-lifecycle.cjs').inspectCodexConnection(),
 connectCodex=()=>require('./setup-lifecycle.cjs').run('setup',['connect','--apply'])}={}){
 if(args.length===1&&args[0]==='--help'){write(usage);return;}
 if(args.length===1&&args[0]==='--check'){
  const result=await inspectRuntime();
  write(JSON.stringify({herdr_detected:!!result.herdr,herdr_reachable:result.agents!==null,
   clis:result.providers,node_compatibility:assessNodeVersion(nodeVersion)},null,2));
  return;
 }
 if(args.length)throw new Error(usage);
 ask ||= ownerPrompt();
 write('MultiVision setup  |  v'+versionText()+'  |  Windows\n');
 if(!await reviewNodeVersion({version:nodeVersion,ask,write,openDownload:openNodeDownload}))return {completed:false};
 write('\n1. Agent terminals');

 const snapshot=await prepareHerdr({inspectRuntime,ask,write,openGuide,readRelease,installRelease});
 if(!snapshot)return {completed:false};
 let failed=false;
 const paused=()=>{write(pauseMessage);return {completed:false};};
 const eligible=snapshot.providers.filter(p=>integrationEligible(p)&&['not installed','outdated'].includes(p.integration));
 const choices=canConfigureIntegrations(snapshot)?eligible:[];
 if(eligible.length&&!choices.length)
  write('[!] Herdr integrations deferred: close active agents or start Herdr to verify its status, then run multivision init again.');
 if(choices.length){
  write('\nOptional Herdr integrations');
  choices.forEach((p,i)=>write('  '+(i+1)+'. '+cliNames[p.id]+' '+p.version+' ('+p.integration+')'));
 }
 const selection=choices.length?await ask('Select numbers separated by commas, or Enter to skip: '):'';
 if(selection==null)return paused();
 const selected=select(selection,choices);
 const planned=choices.filter(p=>selected.includes(p.id));
 if(planned.length){
  write('Herdr will install or update its own integration for: '+planned.map(p=>cliNames[p.id]).join(', ')+'.');
  write('  Close any running sessions of these CLI tools before applying. No agents will start.');

  const consent=await ask('Apply those Herdr integration changes? [y/N] ');
  if(consent==null)return paused();
  if(consent.toLowerCase()!=='y'){
   write('[Skipped] Herdr integrations.');
  }else for(const entry of planned){
   try{
    await applyHerdrIntegration(snapshot.herdr,entry,{inspectRuntime,run,lock,idle});
    write('[OK] '+cliNames[entry.id]+' connected to Herdr.');
   }catch{
    failed=true;
    write('[!] Could not verify '+cliNames[entry.id]+'. Check Herdr integration status and rerun setup. Continuing with other choices.');
   }
  }
 }
 const codex=snapshot.providers.find(p=>p.id==='codex'&&p.detected);
 if(codex){
  write('\n2. Codex connection'+(codex.version?'  |  Codex CLI '+codex.version:''));
  let current;
  try{current=await inspectConnection();}catch{ /* Unverified connections still need review. */ }
  if(current?.mcp==='owned'&&current.hooks==='owned'){
   write('[OK] MultiVision MCP and session hooks are current.');
  }else{
   const answer=await ask('Review MultiVision MCP and session hooks in Codex? [y/N] ');
   if(answer==null)return paused();
   if(answer.toLowerCase()==='y'){
    try{
     const result=await connectCodex();
     if(result?.cancelled){write('[Cancelled] Codex settings were unchanged.');return paused();}
     write(result.changed?'[OK] MultiVision is now registered in Codex.':'[OK] Codex connection is current.');
     if(result.changed)write('  Review new or updated hooks, then open a fresh Codex chat.');
    }catch(error){
     failed=true;
     write('[!] Codex connection setup did not complete: '+error.message);
    }
   }else write('[Skipped] Codex connection.');
  }
 }
 if(failed){write('Setup needs attention. Run multivision init to retry.');return {completed:false};}
 if(reviewApprovalDefault){
  write('\nAuto-review for new MultiVision tasks');
  write('  Recommended: allow routine, task-scoped coordination calls after you approve the task.');
  write('  Native file, shell, network and permission approvals remain runtime-managed and may require manual review; no new permission is granted.');
  for(;;){
   const choice=await ask('Enable scoped routine coordination? [Y/n] ');
   if(choice==null)return paused();
   const answer=choice.trim().toLowerCase();
   if(answer===''||answer==='y'||answer==='yes')return {completed:true,routineCoordination:true};
   if(answer==='n'||answer==='no')return {completed:true,routineCoordination:false};
   write('Choose yes or no.');
  }
 }
 return {completed:true};
}

async function applyHerdrIntegration(herdr,entry,{inspectRuntime=inspect,run=c.runCommand,
 lock=c.withStateLock,idle=()=>require('./setup-lifecycle.cjs').ensureIdle(),verifyOwner=()=>{}}={}){
 if(!['codex','opencode'].includes(entry.id)||!['outdated','not installed'].includes(entry.integration))
  throw new Error('This Herdr integration is not eligible for repair.');
 await lock(async()=>{
  verifyOwner();
  await idle();
  const current=await inspectRuntime(),provider=current.providers.find(p=>p.id===entry.id);
  if(!herdr||current.herdr!==herdr||!canConfigureIntegrations(current)||!integrationEligible(provider)||
     provider.version!==entry.version||provider.integration!==entry.integration)
   throw new Error('Detection changed or Herdr has open agents. Review setup again.');
  verifyOwner();
  await run(current.herdr,['integration','install',entry.id],{cwd:os.homedir(),timeoutMs:60000});
  const verification=await inspectRuntime();
  if(verification.herdr!==herdr||verification.providers.find(p=>p.id===entry.id)?.integration!=='current')
   throw new Error('Herdr did not report the integration as current.');
 });
 return {changed:true};
}

module.exports={guidedSetup,ownerPrompt,integrationStatus,inspect,select,applyHerdrIntegration,canConfigureIntegrations,integrationEligible};
