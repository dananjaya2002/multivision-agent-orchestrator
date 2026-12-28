'use strict';
const common=require('../src/common.cjs');
const recovery=require('../src/team-recovery.cjs');

const managedExitReason='Managed agent exit has not been verified';
const reviewReason=error=>String(error?.message||'The target could not be verified.').slice(0,220);
const records=session=>[session.ceo,...Object.values(session.workers||{})].filter(r=>r&&r.phase!=='exited');
function soleOwner(state,id){
 const matches=Object.values(state.sessions||{}).filter(session=>Object.hasOwn(session.ownedLayouts||{},id));
 return matches.length===1?matches[0]:null;
}

const workspaceScope=roles=>[...new Set(roles.map(r=>r.workspaceId))].sort();
function assertScopedTeamReview(state,owner,tag,ids){
 const sessions=Object.values(state.sessions||{}).filter(s=>s.tag===tag),s=sessions.length===1?sessions[0]:null;
 const roles=s?records(s):[];
 if(!s||s.ownerId!==owner||s.tag!==common.sessionTag(s.id)||!roles.length||
    JSON.stringify(workspaceScope(roles))!==JSON.stringify([...ids].sort())||
    roles.some(r=>soleOwner(state,r.workspaceId)!==s||s.ownedLayouts[r.workspaceId].ownerId!==s.id||
     s.ownedLayouts[r.workspaceId].workspaceId!==r.workspaceId||s.ownedLayouts[r.workspaceId].closedAt))
  throw Error('The team workspace scope changed. Refresh and review the selected workspaces again.');
}

// Advisory dependency metadata only. No authorization is carried forward.
// Team recovery remains the authority for a new explicit normal-stop/release review.
async function managedPrerequisites(plan,owner,ids,verify=()=>{},deps={readState:common.readState,reviewTeam:recovery.reviewOwnerTeam}){
 const state=deps.readState();verify(state);
 const selected=new Set(ids),seen=new Set(),out=[];
 for(const row of plan.blocked){
  if(row.reason!==managedExitReason)continue;
  const session=soleOwner(state,row.id),layout=session?.ownedLayouts[row.id];
  if(!session||session.ownerId!==owner||session.tag!==common.sessionTag(session.id)||
     !layout||layout.ownerId!==session.id||layout.workspaceId!==row.id||layout.closedAt||seen.has(session.id))continue;
  seen.add(session.id);
  const roles=records(session);
  if(!roles.length||!roles.some(r=>r.workspaceId===row.id)||
     roles.some(r=>!selected.has(r.workspaceId)||soleOwner(state,r.workspaceId)!==session||
      session.ownedLayouts[r.workspaceId].ownerId!==session.id||session.ownedLayouts[r.workspaceId].workspaceId!==r.workspaceId||
      session.ownedLayouts[r.workspaceId].closedAt))continue;
  try{
   // Verify normal idle team review first so an active or uncertain role is not
   // advertised as a routine stop. The subsequent popup gets its own fresh token.
   const p=await deps.reviewTeam(owner,session.tag,verify);
   if(!p||p.team!==session.tag||!['stop','release'].includes(p.action))continue;
   const targets=plan.blocked.filter(b=>b.reason===managedExitReason&&selected.has(b.id)&&
    soleOwner(state,b.id)===session).map(b=>b.id);
   out.push({id:row.id,targets,reason:p.action==='stop'?'Stop this team’s reviewed idle agents first. Workspaces and reports are retained.':'Release this team’s verified exited agents first.',
    review:{kind:'teams',ids:[session.tag],workspaceIds:workspaceScope(roles)}});
  }catch{/* Active, foreign, or uncertain team: keep the original blocked row. */}
 }
 return out;
}

// The default endpoint is the managed namespace. For explicit whole-session
// stop review, propose only owned teams proved safe by their independent
// managed recovery review. A named or unverifiable endpoint stays blocked.
async function managedSessionPrerequisites(name,owner,verify=()=>{},deps={readState:common.readState,reviewTeam:recovery.reviewOwnerTeam,listDefault:()=>require('./herdr-sessions.cjs').createSessionFinder().defaultWorkspaceRoster()}){
 if(name!=='default')return [];
 try{
  const roster=await deps.listDefault(),ids=roster.map(row=>row.id),state=deps.readState();
  verify(state);
  if(!Array.isArray(roster)||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(id)))return [];
  const blocked=ids.filter(id=>{const s=soleOwner(state,id);return s?.ownerId===owner&&records(s).some(r=>r.workspaceId===id);}).map(id=>({id,reason:managedExitReason}));
  const rows=await managedPrerequisites({blocked},owner,ids,verify,deps);
  return rows.map(row=>({...row,id:name,targets:[name],reason:row.reason+' ('+row.targets.length+' selected workspace(s).)'}));
 }catch{return [];}
}

// Never hand the close executor a plan which contains an agent exit. A new
// agent-only review is separately scoped, tokenized, applied and verified.
function partitionNativeClose(eligible,blocked=[]){
 const close=[],kept=[...blocked],prerequisites=[];
 for(const plan of eligible){
  const workspace=plan.kind==='native-workspace';
  const id=plan.name+(workspace?' / '+plan.target:'');
  if(plan.agents.length){
   const reason='Review a normal exit for '+plan.agents.length+' idle agent(s) first. Review the workspace or session again after verified exit.';
   kept.push({id,reason});
   prerequisites.push({id,targets:[id],reason,review:workspace?{kind:'native-workspace-agents',name:plan.name,target:plan.target}:{kind:'native-agents',name:plan.name}});
  }else close.push(plan);
 }
 return {eligible:close,blocked:kept,prerequisites};
}
module.exports={managedPrerequisites,managedSessionPrerequisites,assertScopedTeamReview,partitionNativeClose,reviewReason};
