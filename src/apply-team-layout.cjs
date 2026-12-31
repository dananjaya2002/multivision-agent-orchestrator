'use strict';
const c=require('./common.cjs');
const {ACTIVE_TASKS}=require('./tasks/task-reservations.cjs');
const {labelAgent}=require('./layout/team-presentation.cjs');

function verifyTeam(s,all){
 if(!Array.isArray(all))throw new Error('Roster unavailable');
 if(s.tag!==c.sessionTag(s.id)||s.status!=='active'||s.endRequestedAt)throw new Error('Owner session is not active');
 if((s.tasks||[]).some(t=>ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval'))throw new Error('Owner has pending work; layout unchanged');

 const records=[s.ceo,...Object.values(s.workers||{})].filter(r=>r&&r.phase!=='exited');
 if(!s.ceo||!records.includes(s.ceo))throw new Error('No owned CEO');
 return records.map(rec=>{
  const hits=all.filter(a=>a.name===rec.name||a.pane_id===rec.paneId),live=hits[0];
  if(rec.name!==require('./session-identity.cjs').agentName(s,rec.role)||rec.phase!=='ready'||!rec.initialized||
   hits.length!==1||live.name!==rec.name||live.pane_id!==rec.paneId||live.workspace_id!==rec.workspaceId||
   live.workspace_id!==s.ceo.workspaceId||!live.tab_id||!live.terminal_id||live.agent!=='codex'||
   !['idle','done'].includes(live.agent_status)||live.interactive_ready!==true)
   throw new Error('Every owned agent must be uniquely identified, initialized and idle/done before changing layout');
  return {rec,live};
 });
}
async function apply(tag){
 if(!/^[a-f0-9]{10}$/.test(tag||''))throw new Error('Expected exact owner session tag');
 return c.withState(async state=>{
  const owners=Object.values(state.sessions).filter(s=>s.tag===tag);
  if(owners.length!==1)throw new Error('Missing or ambiguous owner session');
  const s=owners[0];
  const roster=async()=>(await c.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
  let team=verifyTeam(s,await roster());
  const before=new Map(team.map(x=>[x.rec.role,{terminal:x.live.terminal_id,pane:x.live.pane_id}]));
  const ceo=team.find(x=>x.rec.role==='ceo'),workers=team.filter(x=>x.rec.role!=='ceo');
  if(new Set(workers.map(x=>x.live.tab_id)).size>1)throw new Error('Specialists occupy multiple tabs; inspect layout manually');
  if(workers.some(x=>x.live.tab_id===ceo.live.tab_id)){
   const moved=(await c.herdr(['pane','move',ceo.rec.paneId,'--new-tab','--workspace',ceo.rec.workspaceId,'--label','CEO','--no-focus'])).result?.move_result?.pane;
   if(!moved||moved.pane_id!==ceo.rec.paneId||moved.workspace_id!==ceo.rec.workspaceId)
    throw new Error('Move response did not preserve owned pane identity. Inspect layout before any retry.');
  }
  team=verifyTeam(s,await roster());
  for(const x of team){
   const old=before.get(x.rec.role);
   if(x.live.terminal_id!==old.terminal||x.live.pane_id!==old.pane)throw new Error('Agent terminal changed during layout update; inspect manually');
  }
  const currentCeo=team.find(x=>x.rec.role==='ceo');
  const currentWorkers=team.filter(x=>x.rec.role!=='ceo');
  if(currentWorkers.some(x=>x.live.tab_id===currentCeo.live.tab_id))throw new Error('CEO tab is not separate; inspect layout');
  await c.herdr(['tab','rename',currentCeo.live.tab_id,'CEO']);
  if(currentWorkers.length)await c.herdr(['tab','rename',currentWorkers[0].live.tab_id,'Specialists']);
  for(const {rec} of team)await labelAgent(rec,s.projectKey);
  // Check identity again before updating the registry; never rename internal agents.
  const final=verifyTeam(s,await roster());
  for(const {rec,live} of final){
   const previous=team.find(x=>x.rec.role===rec.role).live;
   if(live.tab_id!==previous.tab_id||live.terminal_id!==previous.terminal_id)throw new Error('Layout changed concurrently; inspect manually');
   rec.tabId=live.tab_id;
  }
  s.ceo.layoutVersion='ceo-tab-v1';
  if(currentWorkers.length)s.specialistTab={tabId:currentWorkers[0].live.tab_id,paneId:currentWorkers[0].rec.paneId,workspaceId:s.ceo.workspaceId};
  return {session_tag:tag,workspace_id:s.ceo.workspaceId,agents:final.map(({rec,live})=>({role:rec.role,pane_id:rec.paneId,tab_id:live.tab_id})),processes_restarted:false,
   note:'Running processes retain launch-time HERDR_TAB_ID; use live Herdr tab IDs after this move.'};
 });
}
if(require.main===module)apply(process.argv[2]).then(r=>console.log(JSON.stringify(r,null,2)))
 .catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={apply,verifyTeam};
