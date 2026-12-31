'use strict';
// Shared construction of a reviewed synthetic one-file Edit receipt.
const crypto=require('node:crypto');
const identity=require('../project-directory.cjs');
const {validFingerprint}=require('../runtimes/runtime-binding.cjs');
const {eligibleEngineer}=require('../runtimes/opencode-v2-eligibility.cjs');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const role='engineer',file='probe.txt';
const WAIT=10*60*1000;
function target({cfg,runtime,model,fingerprint}={}){
 if(runtime!=='opencode'||!validFingerprint(fingerprint)||cfg?.useModelOverrides!==true||
    !eligibleEngineer(cfg))return null;
 const eng=cfg.agents.find(a=>a.role===role),ceo=cfg.agents.find(a=>a.role==='ceo');
 if(eng?.model!==model||ceo?.harness!=='codex'||!ceo.model||ceo.ceoBrokerMcp!==true||
    ceo.appsEnabled!==false||ceo.mcpSelectionOnly!==true||Object.values(ceo.mcpServers||{}).some(Boolean))return null;
 return {runtime,model,fingerprint,ceoModel:ceo.model,
  settings:sha(JSON.stringify([ceo,eng,cfg.useModelOverrides]))};
}
const matchesTarget=(a,b)=>!!a&&!!b&&['runtime','model','fingerprint','ceoModel','settings'].every(k=>a[k]===b[k]);
function prepare(ownerId,ws,selected,now=Date.now(),ids=identity){
 if(!ws?.approved||ws.state!=='ready'||ws.mode!=='fixture'||ws.fixtureFile!==file||!selected)return null;
 const nonce=crypto.randomBytes(12).toString('hex');
 const goal='MultiVision managed edit check '+nonce+': Change only probe.txt from "'+ws.baseline+'" to "'+ws.expectedEdit+
  '". Preserve the final newline. Do not edit the check script, create files, or run any commands or tests. The coordinator must collect the Engineer report and verify that this exact worker exited.';
 return Object.freeze({ownerId,workspace:ids.directory(ws.workspacePath),selected,goal,
  before:sha(ws.baseline+'\n'),after:sha(ws.expectedEdit+'\n'),issued:now,deadline:now+WAIT});
}
function prompt(plan){
 return 'Hand this task to MultiVision, not a direct Codex edit. Call multivision_edit_here with existing_files exactly ["probe.txt"] and the goal below verbatim. Use only the current chat’s native authorization flow; do not ask for or expose session credentials. If the approval does not name the dedicated test folder, stop.\n\n'+plan.goal;
}
module.exports={target,matchesTarget,prepare,prompt};
