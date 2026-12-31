'use strict';
// Keep the compatibility profile and credential until the exact registered runner has a verified idle reservation.
const reservation=require('../recovery/runner-reservation.cjs');
function observed(common,sessionId){
 try{
  const s=common.readState()?.sessions?.[sessionId];
  if(!s||s.id!==sessionId||s.tag!==common.sessionTag(sessionId)||s.ownerId!==common.localOwnerId()||!Object.hasOwn(s,'runnerPid')||s.runnerPid===undefined||
   !reservation.idle(reservation.inspect(s,common.runnerActive)))return null;
  return {pid:s.runnerPid,owner:s.ownerId,tag:s.tag};
 }catch{return null;}
}
function verified(common,sessionId){
 const before=observed(common,sessionId);if(!before)return false;
 const after=observed(common,sessionId);
 return !!after&&before.pid===after.pid&&before.owner===after.owner&&before.tag===after.tag;
}
async function wait(common,sessionId,{timeoutMs,intervalMs,sleep,now=Date.now}){
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||!Number.isSafeInteger(intervalMs)||intervalMs<=0||typeof sleep!=='function')throw Error('Invalid isolated runner exit budget');
 const until=now()+timeoutMs;
 while(now()<until&&!verified(common,sessionId))await sleep(intervalMs);
 return verified(common,sessionId);
}
module.exports={verified,wait};
