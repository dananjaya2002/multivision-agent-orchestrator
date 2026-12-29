'use strict';

const codex=require('../../src/setup/setup-lifecycle.cjs');
const herdr=require('../../src/setup/guided-wizard.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');

// A browser may review an explicit directory in the owner's home, never a
// share, drive root, filesystem alias, or a directory supplied by an agent.
function localFolder(folder,home=os.homedir()){
 const invalid=()=>new Error('Choose an existing local folder inside your user folder, without links.');
 if(typeof folder!=='string'||folder.length>260||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(folder)||
    !path.isAbsolute(folder)||process.platform==='win32'&&(!/^[A-Za-z]:[\\/]/.test(folder)||/[:*?"<>|]/.test(folder.slice(2))))
  throw invalid();
 const relative=path.relative(home,folder);
 if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))
  throw invalid();
 let directory;
 try{
  directory=fs.realpathSync.native(home);
  if(process.platform==='win32'&&!/^[A-Za-z]:[\\/]/.test(directory))throw invalid();
  for(const item of relative.split(path.sep)){
   if(process.platform==='win32'&&(/[. ]$/.test(item)||/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(item)))throw invalid();
   directory=path.join(directory,item);
   const info=fs.lstatSync(directory);
   if(!info.isDirectory()||info.isSymbolicLink())throw invalid();
  }
 }catch{throw invalid();}
 return directory;
}

async function preview(action,selection){
 if(action==='register-local-project'){
  const folder=localFolder(selection.folder);
  const {view,revision}=codex.previewFolderRegistration(selection.key,folder);
  return {proof:{action,revision,key:selection.key,folder:selection.folder},
   steps:view.needed?[{name:view.key,action:'register folder'}]:[]};
 }
 if(['multivision-codex','disconnect-multivision-codex'].includes(action)){
  const {summary,revision}=await (action==='multivision-codex'
   ?codex.previewCodexConnection():codex.previewCodexDisconnection());
  const steps=summary.files.filter(row=>row.action!=='none').map(row=>({
   name:require('node:path').basename(row.file),action:row.action
  }));
  return {proof:{action,revision},steps};
 }
 if(!['herdr-codex','herdr-opencode'].includes(action))throw new Error('Unknown connection action.');
 const id=action.slice(6);
 const snapshot=await herdr.inspect();
 const entry=snapshot.providers.find(p=>p.id===id);
 if(!snapshot.herdr||!herdr.integrationEligible(entry)||!['outdated','not installed','current'].includes(entry.integration))
  throw new Error('Cannot verify a supported CLI and its Herdr integration. Check the setup wizard.');
 if(entry.integration==='current')return {steps:[]};
 if(!herdr.canConfigureIntegrations(snapshot))throw new Error('Close active Herdr agents or verify that Herdr sessions are stopped before connecting a CLI.');
 return {proof:{action,herdr:snapshot.herdr,entry},
  steps:[{name:id==='codex'?'Herdr hooks for Codex':'Herdr plugin for OpenCode',
   action:entry.integration==='outdated'?'update':'install'}]};
}

async function apply(proof,verifyOwner){
 if(proof.action==='register-local-project'){
  const folder=localFolder(proof.folder);
  const verify=()=>{
   verifyOwner();
   if(localFolder(proof.folder)!==folder)throw new Error('Folder or organization settings changed after review. Preview again.');
  };
  const result=await codex.applyFolderRegistration(proof.key,folder,proof.revision,verify);
  return {changed:result.registered===true};
 }
 if(proof.action==='disconnect-multivision-codex'){
  const result=await codex.applyCodexDisconnection(proof.revision,verifyOwner);
  return {changed:result.changed};
 }
 if(proof.action==='multivision-codex'){
  const result=await codex.applyCodexConnection(proof.revision,verifyOwner);
  return {changed:result.changed};
 }
 return herdr.applyHerdrIntegration(proof.herdr,proof.entry,{verifyOwner});
}

module.exports={preview,apply,localFolder};
