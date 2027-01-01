'use strict';
// Removal preparation is only a review/close adapter. Existing removal
// guards remain authoritative after each requested cooperative stop.
const {createHash}=require('node:crypto');
const {recordedSessions}=require('./integration-blockers.cjs');
const {normalizeInventory}=require('./package-process-inventory.cjs');
const {assertSessionId,sessionTag}=require('../session-identity.cjs');
const {reservesCheckout}=require('../tasks/task-reservations.cjs');
const {singleLine}=require('./preflight-output.cjs');
const settled=new Set(['completed','reported','failed','cancelled','incomplete','needs_review','needs_attention']);
const blockedWork=()=>Error('Finish or review active MultiVision work first. Run multivision setup blockers for details.');
const changed=()=>Error('MultiVision work or process inventory changed after review. Nothing further was requested; review it again.');
const unverified=()=>Error('MultiVision work or process inventory could not be verified. Close uncertain resources manually.');
const manual='Close unverified/older dashboards and MCP sessions manually in their original terminals; do not force-stop arbitrary process IDs. Review retained agents in their original Herdr session.';
const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

function assertCompatibilityIdle(state){
 if(!state||typeof state!=='object'||Array.isArray(state))throw unverified();
 const arrays=['dashboardCompatibilityBatches','dashboardDirectRoleTests','dashboardCapabilityChecks'];
 for(const key of arrays)if(state[key]!=null&&(!Array.isArray(state[key])||state[key].some(row=>!row||typeof row!=='object'||Array.isArray(row))))throw unverified();
 if(state.dashboardCompatibilityBatches?.some(r=>r.status!=='finished'||r.cleanup!=='verified')||
    state.dashboardDirectRoleTests?.some(r=>!r.finishedAt)||
    state.dashboardCapabilityChecks?.some(r=>!r.latest?.finishedAt))throw Error('Finish or review the retained compatibility checks before removing MultiVision.');
}

function createRemovalPreparation({root,owner,ownerId,readState,runnerActive,processInventory,control,
 reviewTeams,applyTeams,verifyEndpoint,verifyInstallation=()=>true,
 sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now,waitMs=12000}){
 const verifyOwner=()=>{
  if(ownerId()!==owner||verifyInstallation()!==true)throw changed();
 };
 function inspect(state){
  verifyOwner();
  const entries=recordedSessions(state,runnerActive);
  if(!entries||entries.some(({session:s})=>!Array.isArray(s.tasks)||
     s.tasks.some(t=>!settled.has(t.state)&&!['queued','starting','running','awaiting_report','awaiting_owner_approval'].includes(t.state))))throw unverified();
  assertCompatibilityIdle(state);
  // Do not disrupt other active work to uninstall the integration.
  if(entries.some(({reasons,session})=>reasons.some(reason=>reason!=='retained_agent'&&reason!=='ending_session')||
     reasons.includes('retained_agent')&&session.tasks.some(t=>t.resumePending===true||t.ceoStatus==='blocked'||
      t.ceoDispatchAttempt?.state==='pending'||reservesCheckout(t))))throw blockedWork();
  return entries;
 }
 async function processes(){
  return normalizeInventory(await processInventory(root)).sort((a,b)=>a.pid-b.pid);
 }
 async function snapshot(){
  const state=readState(),entries=inspect(state),rows=await processes();
  const revision=fingerprint([state,rows]);
  if(fingerprint([readState(),rows])!==revision)throw changed();
  return {entries,rows,revision};
 }
 function localTeam(tag,id,s){
  try{assertSessionId(id);}catch{return false;}
  return s.ownerId===owner&&s.id===id&&tag===sessionTag(id);
 }
 async function review(first){
  const tags=[],blockedTeams=[];
  for(const {id,session:s,reasons} of first.entries){
   if(!reasons.length)continue;
   if(!reasons.includes('retained_agent')||!localTeam(s.tag,id,s)||
      first.entries.filter(r=>r.session.tag===s.tag).length!==1){
    blockedTeams.push({reason:'A retained or ending session requires manual owner review.'});continue;
   }
   tags.push(s.tag);
  }
  let teams={eligible:[],blocked:[]};
  if(tags.length){
   try{
    // This probe never starts Herdr. Missing endpoints provide no exit proof.
    await verifyEndpoint();
    teams=await reviewTeams(owner,tags,state=>inspect(state));
   }catch{
    teams={eligible:[],blocked:tags.map(team=>({team,reason:'Running local team evidence could not be verified. Open its original session manually.'}))};
   }
  }
  let dashboards={eligible:[],blocked:[]};
  if(first.rows.length){
   try{dashboards=control.review(first.rows);}
   catch{dashboards={eligible:[],blocked:first.rows.map(({pid})=>({pid,reason:'Dashboard identity could not be verified.'}))};}
  }
  return {teams:teams.eligible,dashboards:dashboards.eligible,blockedTeams:[...blockedTeams,...teams.blocked],blockedProcesses:dashboards.blocked};
 }
 async function verifyDashboardExit(proof){
  const deadline=now()+waitMs;
  // Every read must succeed. A PID disappearing from the package list
  // while a process still holds that PID may be replacement or ambiguity.
  for(let attempt=0;attempt<32;attempt++){
   inspect(readState());
   const row=(await processes()).find(x=>x.pid===proof.pid),alive=runnerActive(proof.pid);
   if(typeof alive!=='boolean')throw unverified();
   if(!row){
    if(alive)throw Error('The reviewed dashboard PID still exists with an unverified identity. Close it manually.');
    return;
   }
   if(row.reason!=='package_path_match'||!alive)throw unverified();
   if(now()>=deadline)break;
   await sleep(Math.min(400,Math.max(0,deadline-now())));
  }
  throw Error('Dashboard closure was not verified. Close it manually; MultiVision was not removed.');
 }
 async function offer({ask,write}){
  const first=await snapshot(),plan=await review(first);
  if((await snapshot()).revision!==first.revision)throw changed();
  const eligible=plan.teams.length+plan.dashboards.length;
  if(!eligible&&!plan.blockedTeams.length&&!plan.blockedProcesses.length)return 'not_available';
  write('Removal preparation');
  for(const team of plan.teams)write('  Team '+singleLine(team.team)+': '+(team.action==='release'?'record verified exits':'request a normal managed stop'));
  for(const dashboard of plan.dashboards)write('  Dashboard PID '+dashboard.pid+' ('+singleLine(dashboard.mode)+'): request graceful closure');
  for(const team of plan.blockedTeams)write('  [!] '+(team.team?'Team '+singleLine(team.team)+': ':'')+singleLine(team.reason));
  for(const row of plan.blockedProcesses)write('  [!] PID '+row.pid+': unverified dashboard or MCP process; manual closure required.');
  if(plan.blockedTeams.length||plan.blockedProcesses.length)write('  '+manual);
  if(!eligible)return 'not_available';
  write('  This step preserves task history and project files; unsaved dashboard input may be lost. Native sessions and other processes are not force-stopped.');
  if(!/^y(es)?$/i.test(await ask('Close or reconcile only the verified resources above? [y/N] ')||''))return 'cancelled';
  if((await snapshot()).revision!==first.revision)throw changed();
  for(const team of plan.teams){
   inspect(readState());
   await verifyEndpoint();
   const result=await applyTeams(owner,[team],state=>inspect(state));
   if(result?.length!==1||result[0].team!==team.team||result[0].state!=='closed')
    throw Error('Team '+singleLine(team.team)+' closure was not verified. Review its original session; MultiVision was not removed.');
   write('  [OK] Team '+singleLine(team.team)+' exit verified.');
  }
  for(const dashboard of plan.dashboards){
   inspect(readState());
   const rows=await processes();
   inspect(readState());
   if(!rows.some(r=>r.pid===dashboard.pid&&r.reason==='package_path_match')||runnerActive(dashboard.pid)!==true)
    throw changed();
   if(control.request(dashboard,rows)!==true)throw Error('Dashboard close request could not be verified.');
   await verifyDashboardExit(dashboard);
   write('  [OK] Dashboard PID '+dashboard.pid+' exited.');
  }
  return 'attempted';
 }
 return {offer};
}
module.exports={createRemovalPreparation,assertCompatibilityIdle};

