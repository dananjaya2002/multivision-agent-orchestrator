'use strict';
// Recorded launch fences are not interchangeable with a PID observation.
// A caller must hold the state lock for any mutation; this module never mutates or launches.
const positive=value=>Number.isSafeInteger(value)&&value>0;
function shape(session){
 if(!session||typeof session!=='object'||Array.isArray(session))return 'unverified';
 const pid=session?.runnerPid,fence=session?.runnerLaunch;
 if(pid!=null&&pid!==-1&&!positive(pid))return 'unverified';
 if(fence==null)return pid==null?'idle':pid===-1?'legacy_reserved':'claimed';
 if(!fence||typeof fence!=='object'||Array.isArray(fence)||pid==null||typeof fence.id!=='string'||!/^[a-f0-9]{32}$/.test(fence.id)||
  !positive(fence.ownerPid)||typeof fence.createdAt!=='string'||!Number.isFinite(Date.parse(fence.createdAt)))return 'unverified';
 return pid===-1?'reserved':'spawned';
}
function inspect(session,runnerActive){
 const kind=shape(session);
 if(['idle','legacy_reserved','unverified'].includes(kind))return kind;
 const pid=kind==='reserved'?session.runnerLaunch.ownerPid:session.runnerPid;
 let active;try{active=runnerActive(pid);}catch{return 'unverified';}
 if(typeof active!=='boolean')return 'unverified';
 return kind==='claimed'?(active?'active':'dead'):(active?'fenced_live':'fenced_dead');
}
const idle=status=>status==='idle'||status==='dead';
function canClaim(session,launchId,pid,runnerActive){
 const kind=shape(session);
 if(kind==='unverified'||kind==='legacy_reserved')return false;
 if(launchId)return ['reserved','spawned'].includes(kind)&&session.runnerLaunch.id===launchId&&(session.runnerPid===-1||session.runnerPid===pid);
 if(kind==='reserved'||kind==='spawned')return false;
 return kind==='idle'||session.runnerPid===pid||inspect(session,runnerActive)==='dead';
}
module.exports={shape,inspect,idle,canClaim};
