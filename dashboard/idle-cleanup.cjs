'use strict';
const DEFAULT_INTERVAL=60000;
// Use a completion-relative timeout so a slow native exit never overlaps the next tick.
function createPeriodicCleanup({enabled,run,latest,idleMinutes,mayRun=()=>true,now=Date.now,schedule=setTimeout,cancel=clearTimeout,interval=DEFAULT_INTERVAL,initialDelay=15000}){
 let timer=null,running=false,closed=false,started=false,nextAt=null,last=null;
 function arm(delay){if(closed)return;nextAt=now()+delay;timer=schedule(tick,delay);timer?.unref?.();}
 async function tick(){timer=null;nextAt=null;if(closed||running)return;
  try{
   if(!enabled()||!mayRun())return;
   const prior=latest(),at=Date.parse(prior?.timestamp||'');
   if(prior?.source==='dashboard_periodic'&&Number.isFinite(at)&&now()-at<interval-1000)return;
   running=true;last=await run();
  }catch{last={timestamp:new Date(now()).toISOString(),outcome:'unexpected_failure',workers_retired:0,pending_cleanup:0};}
  finally{running=false;arm(interval);}
 }
 function status(){let result=last;try{const saved=latest();if(saved?.timestamp&&(!result?.timestamp||Date.parse(saved.timestamp)>=Date.parse(result.timestamp)))result=saved;}catch{}
  const states=new Set(['no_work','completed','deferred','partial_failure','already_running','unexpected_failure']);
  const num=x=>Number.isInteger(x)&&x>=0?x:0;
  let minutes=null;try{minutes=idleMinutes();}catch{}
  return {enabled:started&&!closed&&enabled(),intervalSeconds:interval/1000,idleMinutes:Number.isFinite(minutes)?minutes:null,running,nextAt:nextAt===null?null:new Date(nextAt).toISOString(),last:result?.timestamp&&Number.isFinite(Date.parse(result.timestamp))?{timestamp:result.timestamp,outcome:states.has(result.outcome)?result.outcome:'unknown',released:num(result.workers_retired),pending:num(result.pending_cleanup),herdr:['reachable','unavailable','not_checked'].includes(result.herdr)?result.herdr:null}:null};
 }
 return {start(){if(started||closed)return;started=true;arm(initialDelay);},stop(){closed=true;if(timer!==null)cancel(timer);timer=null;nextAt=null;},status};
}
module.exports={createPeriodicCleanup};
