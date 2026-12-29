'use strict';

// Release-pinned recommendation, not a live network lookup or minimum patch
// requirement. Review against the official latest-v24.x release at each release.
const MINIMUM_MAJOR=22;
const RECOMMENDED_MAJOR=24;
const RECOMMENDED_VERSION='24.24.0';
const NODE22_RELEASE='22.24.0';
const NODE_DOWNLOAD='https://nodejs.org/download/release/latest-v24.x/';
const NODE_GUIDE='https://nodejs.org/en/download';

function assessNodeVersion(version=process.version){
 const match=typeof version==='string'&&/^v?(\d+)\.(\d+)\.(\d+)([-+][0-9A-Za-z.+-]+)?$/.exec(version);
 const [major,minor,patch]=match?match.slice(1,4).map(Number):[];
 const info=(status,canContinue,offerUpdate,message)=>({
  status,can_continue:canContinue,offer_update:offerUpdate,minimum_major:MINIMUM_MAJOR,
  recommended_version:RECOMMENDED_VERSION,message
 });
 if(!match||![major,minor,patch].every(Number.isSafeInteger))
  return info('required',false,true,'Node.js version could not be verified. MultiVision requires Node.js 22 or later.');
 if(major<MINIMUM_MAJOR)
  return info('required',false,true,'MultiVision requires Node.js 22 or later. Update before using setup or the dashboard.');
 if(match[4]?.startsWith('-')||![22,24].includes(major))
  return info('unverified',true,major<RECOMMENDED_MAJOR,'This Node.js release is not verified by MultiVision. Node.js 24 LTS is recommended.');
 if(major===22){
  const [,latestMinor,latestPatch]=NODE22_RELEASE.split('.').map(Number);
  const outdated=minor<latestMinor||minor===latestMinor&&patch<latestPatch;
  return info('recommended',true,true,'Node.js 22 is supported. '+(outdated?'This version is older than v'+NODE22_RELEASE+'. ':'')+'Node.js 24 LTS is recommended for new installations.');
 }
 const [,recommendedMinor,recommendedPatch]=RECOMMENDED_VERSION.split('.').map(Number);
 if(minor<recommendedMinor||minor===recommendedMinor&&patch<recommendedPatch)
  return info('recommended',true,true,'A newer Node.js 24 LTS release is available (at least v'+RECOMMENDED_VERSION+'). Updating is optional.');
 return info('supported',true,false,'Node.js 24 LTS is supported.');
}

// Never replace the running Node executable, change PATH, elevate privileges,
// or assume an existing install is managed by MSI rather than a version manager.
function openNodeDownload({platform=process.platform,spawn=require('node:child_process').spawn,env=process.env}={}){
 const path=require('node:path');
 const command=platform==='win32'?path.join(env.SystemRoot||'C:\\Windows','explorer.exe'):
  platform==='darwin'?'open':platform==='linux'?'xdg-open':null;
 if(!command)return Promise.reject(new Error('No browser opener on this platform'));
 return new Promise((resolve,reject)=>{
  const child=spawn(command,[NODE_DOWNLOAD],{stdio:'ignore',detached:true});
  child.once('error',reject);
  child.once('spawn',()=>{child.unref();resolve();});
 });
}

function ownerUpdatePrompt(input=process.stdin,output=process.stdout){
 return message=>new Promise(resolve=>{
  const rl=require('node:readline').createInterface({input,output});
  rl.once('SIGINT',()=>rl.close());
  rl.once('close',()=>resolve(null));
  rl.question(message,answer=>{resolve(answer);rl.close();});
 });
}

async function reviewNodeVersion({version=process.version,ask,write=console.log,openDownload=openNodeDownload,platform=process.platform}={}){
 const policy=assessNodeVersion(version);
 write((policy.status==='supported'?'[OK] ':'[!] ')+'Node.js '+version+'. '+policy.message);
 if(policy.status==='supported')return true;
 if(policy.offer_update){
  const answer=ask?await ask('Update Node.js? [y/N] '):null;
  if(typeof answer==='string'&&/^y(?:es)?$/i.test(answer.trim())){
   write('Finish active MultiVision tasks before changing Node.js. Older saved project bindings may need a fresh directory review after updating.');
   write('Official Node.js 24 LTS download: '+NODE_DOWNLOAD);
   write(platform==='win32'
    ?'Choose the Windows MSI matching your architecture if using the standard installation. If Node is managed by nvm, winget, or another manager, upgrade through that manager instead.'
    :'Use your existing Node.js version manager or the official installation instructions: '+NODE_GUIDE);
   try{await openDownload();}catch{write('Could not open the browser. Open the official link above manually.');}
   write('[Paused] Complete the update, open a fresh terminal, check node --version, then run multivision init. No MultiVision setup changes were applied.');
   return false;
  }
  if(ask&&answer==null){write('[Paused] Resume with multivision init.');return false;}
  if(policy.can_continue){
   write('[Skipped] Node.js update. Continuing setup.');
   return true;
  }
  write('[Paused] Update Node.js before continuing. Official download: '+NODE_DOWNLOAD);
  return false;
 }
 return policy.can_continue;
}
module.exports={assessNodeVersion,reviewNodeVersion,openNodeDownload,ownerUpdatePrompt,MINIMUM_MAJOR,RECOMMENDED_MAJOR,RECOMMENDED_VERSION,NODE_DOWNLOAD};
