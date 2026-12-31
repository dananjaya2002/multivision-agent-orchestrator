'use strict';
const c=()=>require('../common.cjs'),adapters=require('../agent-adapters.cjs'),projects=require('../project-directory.cjs');
function assertIdentity(r,a){
 if(!r||!a||![r.name,r.paneId,r.workspaceId].every(x=>typeof x==='string'&&x.length>0)||a.name!==r.name||a.pane_id!==r.paneId||a.workspace_id!==r.workspaceId)throw new Error('Live Herdr agent identity differs from stored owner record');
 adapters.assertLive(r,a);
 const checkout=r.checkoutIdentity||r.projectIdentity;
 if(checkout){projects.assertDirectory(checkout,r.cwd);if(a.cwd!=null)projects.assertDirectory(checkout,a.cwd);}
 return a;
}
function fromRoster(r,all,{allowAbsent=false}={}){
 if(!r||!Array.isArray(all)||r.phase==='exited')throw new Error('Owned agent identity unavailable');
 const hits=all.filter(a=>a&&(a.name===r.name||a.pane_id===r.paneId));
 if(!hits.length&&allowAbsent)return null;
 if(hits.length!==1)throw new Error('Owned agent is missing or ambiguous in Herdr');
 return assertIdentity(r,hits[0]);
}
async function observe(r){return fromRoster(r,(await c().herdr(['agent','list'],{timeoutMs:5000})).result?.agents);}
function sameObservation(a,b){
 const id=x=>x.agent_session?.kind==='id'?x.agent_session.value:null;
 if((a.terminal_id||b.terminal_id)&&a.terminal_id!==b.terminal_id||(id(a)||id(b))&&id(a)!==id(b))throw new Error('Owned agent native identity changed during report capture');
}
async function read(r,source,lines,options){const a=await observe(r),output=await adapters.forRecord(r).getReport(r,source,lines,options),b=await observe(r);sameObservation(a,b);return output;}
module.exports={assertIdentity,fromRoster,observe,read,sameObservation};
