'use strict';
// Evidence is supplied by the owned QA transcript, never by the CEO's summary.
// This verifies the report contract, not independent proof of command execution.
function parseQa(transcript,handoff){
 const lines=transcript.split(/\r?\n/).filter(x=>x.startsWith('HERDR_QA_RESULT:'));
 if(lines.length!==1)return null;
 try{
  const x=JSON.parse(lines[0].slice('HERDR_QA_RESULT:'.length));
  if(typeof x.passed!=='boolean'||!Array.isArray(x.commands)||!x.commands.length||
   !x.commands.every(v=>typeof v==='string'&&v.trim())||
   !Array.isArray(x.exitCodes)||x.exitCodes.length!==x.commands.length||
   !x.exitCodes.every(Number.isInteger))return null;
  return {...x,handoffFingerprint:handoff?.fingerprint};
 }catch{return null;}
}
function validQa(task){
 const q=task.qaEvidence;
 return !!q&&q.passed===true&&q.commands?.length>0&&
 q.exitCodes?.length===q.commands.length&&q.exitCodes.every(x=>x===0)&&
 !!task.engineerHandoff?.fingerprint&&q.handoffFingerprint===task.engineerHandoff.fingerprint;
}
module.exports={parseQa,validQa};
