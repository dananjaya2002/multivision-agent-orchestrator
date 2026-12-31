'use strict';
// A task can be durably accepted before derived artifacts and runner launch.
// Only an exact ready attempt (or a legacy task without the marker) may start.
const {createHash}=require('node:crypto');
const reasons=new Set(['report_preparation_failed','runner_launch_failed','preparation_interrupted','recovery_review_failed']);
const fingerprint=config=>createHash('sha256').update(JSON.stringify(config)).digest('hex');
function valid(record){return !!record&&/^[a-f0-9]{24}$/.test(record.id||'')&&Number.isInteger(record.ownerPid)&&record.ownerPid>0&&['preparing','ready','blocked'].includes(record.phase)&&Number.isFinite(Date.parse(record.at||''))&&/^[a-f0-9]{64}$/.test(record.configFingerprint||'')&&(record.phase==='blocked'?reasons.has(record.reason):record.reason===undefined);}
function begin(id,ownerPid,at,configFingerprint){const marker={id,ownerPid,phase:'preparing',at,configFingerprint};if(!valid(marker))throw Error('Invalid task admission attempt');return marker;}
function same(task,id,phase){return task?.state==='queued'&&valid(task.admission)&&task.admission.id===id&&(!phase||task.admission.phase===phase);}
function runnable(task){return task.state==='queued'&&(!Object.hasOwn(task,'admission')||valid(task.admission)&&task.admission.phase==='ready');}
function blocked(task){return task.state==='queued'&&Object.hasOwn(task,'admission')&&(!valid(task.admission)||task.admission.phase==='blocked');}
function view(task){
 if(task.state!=='queued'||!Object.hasOwn(task,'admission'))return {};
 const a=task.admission;
 if(!valid(a))return {launch_status:'blocked',launch_reason:'invalid_admission'};
 if(a.phase==='blocked')return {launch_status:'blocked',launch_reason:a.reason};
 return a.phase==='preparing'?{launch_status:'preparing'}:{};
}
function ready(task,id){if(!same(task,id,'preparing')||task.cancelRequestedAt)return false;task.admission.phase='ready';task.error=null;return true;}
function block(task,id,reason){if(!same(task,id)||task.cancelRequestedAt||!reasons.has(reason))return false;task.admission.phase='blocked';task.admission.reason=reason;task.error='Task accepted but startup is blocked. Inspect and resume or cancel the saved task; do not submit again.';return true;}
module.exports={begin,same,runnable,blocked,view,ready,block,valid,fingerprint};
