'use strict';
const {runCommand}=require('../process-command.cjs');
async function herdr(args,opt={}) {
 const mock=process.env.HSO_MOCK_HERDR;
 const raw = mock ? await runCommand(process.execPath,[mock,...args],opt) : await runCommand(process.env.HSO_HERDR_BIN||'herdr',args,opt);
 if(opt.allowV2Action===true&&!raw.trim()&&(
  args[0]==='pane'&&args[1]==='run'||
  args[0]==='agent'&&args[1]==='send-keys'&&args[3]==='ctrl+d'||
  args[0]==='agent'&&args[1]==='start'&&args.includes('--standalone')&&args.includes('--session')))
  return {result:{type:'v2_input_acknowledged'}};
 return decodeHerdrResponse(raw,args,opt.allowEmpty===true);
}
function decodeHerdrResponse(raw,args,allowEmpty=false){
 // Display-only CLI commands may acknowledge success with exit code 0 and no
 // stdout. Never accept empty identity, topology, startup or prompt responses.
 if(allowEmpty&&!raw.trim()&&args[0]==='pane'&&['rename','report-metadata'].includes(args[1]))
  return {result:{type:'display_update_accepted'}};
 try{return JSON.parse(raw);}catch{throw new Error(`Herdr ${args.slice(0,2).join(' ')} did not return JSON: `+raw.slice(0,200));}
}
async function readHerdrAgent(name,source='recent-unwrapped',lines=150,options={}) {
  const args=['agent','read',name,'--source',source,'--lines',String(lines)];
  const mock=process.env.HSO_MOCK_HERDR;
  return mock ? runCommand(process.execPath,[mock,...args],options) : runCommand(process.env.HSO_HERDR_BIN||'herdr',args,options);
}
async function readHerdrPane(paneId,source='recent-unwrapped',lines=150,options={}){
 const args=['pane','read',paneId,'--source',source,'--lines',String(lines)];
 const mock=process.env.HSO_MOCK_HERDR;
 return mock?runCommand(process.execPath,[mock,...args],options):runCommand(process.env.HSO_HERDR_BIN||'herdr',args,options);
}
function interactiveBlocker(screen){
 const text=String(screen||'').replace(/\s+/g,' ');
 if(/Approaching rate limits|Switch to gpt-|Keep current model|use existing model|choose a model|select a model/i.test(text))return 'model_choice';
 if(/would you like to run the following command|permission request|allow command\?|Do you trust the contents|Trust this folder\?/i.test(text))return 'approval_or_trust';
 return null;
}
module.exports={herdr,decodeHerdrResponse,readHerdrAgent,readHerdrPane,interactiveBlocker};
