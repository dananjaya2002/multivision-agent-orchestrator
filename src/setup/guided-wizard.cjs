'use strict';

const os=require('node:os');
const readline=require('node:readline');
const {spawn}=require('node:child_process');
const path=require('node:path');
const c=require('../common.cjs');
const {findExecutable}=require('./preflight.cjs');
const {codexExecutable}=require('../runtimes/codex-cli.cjs');
const {findOpenCode,parseOpenCodeVersion}=require('../runtimes/opencode-executable.cjs');
const {readStableRelease,installHerdr}=require('./herdr-install.cjs');
const {validVersion}=require('../runtimes/opencode.cjs');

const {managedHerdrExecutable}=require('./herdr-path.cjs');
const badge=[
 '  MM       MM  VV       VV',
 '  MMM     MMM  VV       VV',
 '  MM MM MM MM   VV     VV ',
 '  MM  MMM  MM    VV   VV  ',
 '  MM   M   MM     VV VV   ',
 '  MM       MM      VVV    ',
].join('\n');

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

async function inspect({find=findExecutable,codex=codexExecutable,openCode=findOpenCode,run=c.runCommand}={}){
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
  {id:'opencode',detected:!!openCodeBin,version:openCodeVersion,supported:validVersion(openCodeVersion)}
 ].map(provider=>({...provider,integration:integrationStatus(status,provider.id)}));
 return {herdr,agents,providers};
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
 let snapshot=await inspectRuntime();
 while(!snapshot.herdr){
  write('[Not installed] Herdr TUI runs the agent terminals. Install it here or finish setup later.');
  write('  1. Install Herdr TUI (download the verified stable Windows release)');
  write('  2. I installed Herdr; check again');
  write('  3. Open the official Herdr install guide');
  write('  0. Finish setup later (no changes)');
  const answer=await ask('Choose an option [0]: ');
  if(answer==null||answer===''||answer==='0'){
   write('Setup paused. Resume anytime with multivision init.');
   return null;
  }
  if(answer==='1'&&!snapshot.herdr){
   try{
    const release=await readRelease();
    write('Herdr TUI '+release.version+' for Windows x64. Source: official Herdr release on GitHub.');
    write('Installs for your Windows user and adds Herdr to your user PATH. No agents will start.');
    const approved=await ask('Download, verify, and install this release? [y/N] ');
    if(approved==null)return null;
    if(approved.toLowerCase()!=='y'){write('Skipped Herdr installation.');continue;}
    write('Downloading and checking the Herdr archive...');
    const installed=await installRelease(release);
    write('[OK] Installed Herdr TUI '+installed.version+'.');
    snapshot=await inspectRuntime();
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
 connectCodex=()=>require('./setup-lifecycle.cjs').run('setup',['connect','--apply'])}={}){
 if(args.length===1&&args[0]==='--help'){write(usage);return;}
 if(args.length===1&&args[0]==='--check'){
  const result=await inspectRuntime();
  write(JSON.stringify({herdr_detected:!!result.herdr,herdr_reachable:result.agents!==null,
   clis:result.providers},null,2));
  return;
 }
 if(args.length)throw new Error(usage);
 ask ||= ownerPrompt();
 write('\n'+badge+'\n\n  MultiVision | Setup\n');

 const snapshot=await prepareHerdr({inspectRuntime,ask,write,openGuide,readRelease,installRelease});
 if(!snapshot)return;
 write(snapshot.agents===null?'[OK] Herdr is installed. Its server was not started.':'[OK] Herdr server reachable.');
 const choices=snapshot.agents===null?[]:snapshot.providers.filter(p=>p.supported&&['not installed','outdated'].includes(p.integration));
 if(choices.length){
  write('Optional Herdr integrations:');
  choices.forEach((p,i)=>write('  '+(i+1)+'. '+cliNames[p.id]+' ('+p.integration+')'));
 }
 const selected=choices.length?select(await ask('Choose numbers, or Enter to skip: '),choices):[];
 const planned=choices.filter(p=>selected.includes(p.id));
 if(planned.length){
  write('Herdr will install or update its own integration for: '+planned.map(p=>cliNames[p.id]).join(', ')+'.');

  if((await ask('Apply those Herdr integration changes? [y/N] '))?.toLowerCase()!=='y'){
   write('Skipped Herdr integration changes.');
  }else for(const entry of planned){
   try{
    await applyHerdrIntegration(snapshot.herdr,entry,{inspectRuntime,run,lock,idle});
    write('[OK] '+cliNames[entry.id]+' connected to Herdr.');
   }catch{
    write('[!] Could not verify '+cliNames[entry.id]+'. Check Herdr integration status and rerun setup. Continuing with other choices.');
   }
  }
 }
 if(snapshot.providers.some(p=>p.id==='codex'&&p.detected)){
  const answer=await ask('Set up MultiVision MCP and session hooks in Codex? [y/N] ');
  if(answer?.toLowerCase()==='y'){
   try{
    const result=await connectCodex();
    write(require('./connect-output.cjs').formatResult(result));
   }catch(error){
    write('[!] Codex connection setup did not complete: '+error.message);
   }
  }
 }
 write('Run multivision to open the dashboard.');
}

async function applyHerdrIntegration(herdr,entry,{inspectRuntime=inspect,run=c.runCommand,
 lock=c.withStateLock,idle=()=>require('./setup-lifecycle.cjs').ensureIdle(),verifyOwner=()=>{}}={}){
 if(!['codex','opencode'].includes(entry.id)||!['outdated','not installed'].includes(entry.integration))
  throw new Error('This Herdr integration is not eligible for repair.');
 await lock(async()=>{
  verifyOwner();
  await idle();
  const current=await inspectRuntime(),provider=current.providers.find(p=>p.id===entry.id);
  if(!herdr||current.herdr!==herdr||current.agents!==0||!provider?.supported||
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

module.exports={guidedSetup,ownerPrompt,integrationStatus,inspect,select,applyHerdrIntegration};
