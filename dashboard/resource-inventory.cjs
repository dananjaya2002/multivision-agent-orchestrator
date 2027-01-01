'use strict';
const c=require('../src/common.cjs');
const {ownerWorkspaceRows,currentWorkspaceClaim}=require('../src/lifecycle/workspace-lifecycle.cjs');
const recovery=require('../src/team-recovery.cjs');
const workspacePattern=/^[A-Za-z0-9_-]{1,64}$/;
const panePattern=/^[A-Za-z0-9:_-]{1,64}$/;
const key=(...parts)=>JSON.stringify(parts);
const activeRecords=session=>[...Object.entries(session.workers||{}),['ceo',session.ceo]]
 .filter(([,record])=>record&&record.phase!=='exited');
const validOwner=(state,session,owner)=>session?.ownerId===owner&&typeof session.id==='string'&&
 state.sessions[session.id]===session&&session.tag===c.sessionTag(session.id);
const terminal=record=>record.allocationTerminalId||record.recoveryOwnership?.terminalId||record.terminalId;
const unique=values=>new Set(values).size===values.length;

function exactLayout(layout,observed){
 const saved=layout?.panes;
 return Array.isArray(saved)&&saved.length>0&&Array.isArray(observed)&&saved.length===observed.length&&
  unique(saved.map(p=>p.paneId))&&unique(saved.map(p=>p.terminalId))&&saved.every(p=>typeof p.paneId==='string'&&typeof p.terminalId==='string'&&p.terminalId&&
   observed.some(q=>q.pane===p.paneId&&q.terminal===p.terminalId));
}
function incompleteLayoutPins(layout,observed){
 const saved=layout?.panes;
 return Array.isArray(saved)&&saved.length>0&&Array.isArray(observed)&&saved.length===observed.length&&
  unique(saved.map(p=>p.paneId))&&unique(observed.map(p=>p.pane))&&unique(observed.map(p=>p.terminal))&&
  observed.every(p=>typeof p.terminal==='string'&&p.terminal)&&saved.some(p=>!p.terminalId)&&saved.some(p=>p.terminalId)&&
  saved.every(p=>typeof p.paneId==='string'&&observed.some(q=>q.pane===p.paneId&&(!p.terminalId||q.terminal===p.terminalId)));
}
function anchoredLayoutDrift(layout,observed){
 const saved=layout?.panes;
 return Array.isArray(saved)&&saved.length>0&&Array.isArray(observed)&&observed.length>0&&observed.length<=32&&
  unique(saved.map(p=>p.paneId))&&unique(observed.map(p=>p.pane))&&unique(observed.map(p=>p.terminal))&&
  observed.every(p=>typeof p.pane==='string'&&typeof p.terminal==='string'&&p.terminal)&&
  (saved.length!==observed.length||observed.some(q=>!saved.some(p=>p.paneId===q.pane)))&&
  saved.some(p=>p.terminalId&&observed.some(q=>q.pane===p.paneId&&q.terminal===p.terminalId));
}
// Retired layouts may retain pane IDs but have new terminal identities after
// a native restore. Offer only an individual review, never mark them managed.
function regeneratedTerminalPins(layout,observed){
 const saved=layout?.panes;
 return !!layout?.retiredAt&&Array.isArray(saved)&&saved.length>0&&
  Array.isArray(observed)&&observed.length===saved.length&&observed.length<=32&&
  unique(saved.map(p=>p.paneId))&&unique(observed.map(p=>p.pane))&&unique(observed.map(p=>p.terminal))&&
  observed.every(q=>typeof q.pane==='string'&&typeof q.terminal==='string'&&q.terminal)&&
  saved.every(p=>typeof p.paneId==='string'&&observed.some(q=>q.pane===p.paneId))&&
  saved.some(p=>p.terminalId&&observed.some(q=>q.pane===p.paneId&&q.terminal!==p.terminalId));
}
function collectClaims(state){
 const layouts=new Map(),byName=new Map(),byTerminal=new Map(),byPane=new Map(),byWorkspace=new Map();
 const index=(map,value,entry)=>{if(!map.has(value))map.set(value,[]);map.get(value).push(entry);};
 for(const session of Object.values(state.sessions||{})){
  for(const [id,layout] of Object.entries(session.ownedLayouts||{})){
   if(!workspacePattern.test(id))continue;
   if(!layouts.has(id))layouts.set(id,[]);
   layouts.get(id).push({session,layout});
  }
  for(const [role,record] of activeRecords(session)){
   const entry={session,role,record},name=record.name,term=terminal(record),pane=record.paneId,workspace=record.workspaceId;
   if(name)index(byName,name,entry);if(term)index(byTerminal,term,entry);if(pane)index(byPane,pane,entry);
   // Workspace matching previously used strict equality even for missing IDs.
   if(!Number.isNaN(workspace))index(byWorkspace,workspace,entry);
  }
 }
 return {layouts,byName,byTerminal,byPane,byWorkspace};
}
function publicAgent(agent,session,workspace,claims,state,owner,ambiguous,index){
 const {pane,runtime,status,process}=agent;
 // Native cleanup treats claimed agent names/terminals as managed even in
 // named sessions. A matching bare pane belongs only to the default namespace.
 // Request-local indices retain every claimant; matching multiple keys on one
 // record is one hit, but separate records must never collapse to one owner.
 const hits=new Set([...(claims.byName.get(agent.nativeName)||[]),...(claims.byTerminal.get(agent.terminal)||[]),
  ...(session.default?(claims.byPane.get(pane)||[]):[])]);
 const exact=hits.size===1&&hits.values().next().value,record=exact?.record;
 const owned=exact&&validOwner(state,exact.session,owner)&&workspace?.origin==='managed'&&session.managedDefault&&
   record.role===exact.role&&record.name===agent.nativeName&&record.name===require('../src/session-identity.cjs').agentName(exact.session,exact.role)&&
   record.workspaceId===workspace.id&&record.paneId===pane&&terminal(record)&&terminal(record)===agent.terminal;
 const origin=ambiguous||!workspace?'unverified':owned?'managed':hits.size||workspace.origin!=='native'?'unverified':'native';
 return {key:ambiguous||!workspace?key('agent',session.name,'unassigned',index):key('agent',session.name,pane),
  pane,runtime,status,process,origin,...(origin==='managed'?{team:exact.session.tag}:origin==='unverified'?{reason:'Agent identity or managed dependency is unverified.'}:{})};
}

function projectResourceInventory(state,owner,native,{now=c.ISO}={}){
 const checkedAt=now(),missing=[],review={workspaces:[],teams:[]},sessions=[],claims=collectClaims(state);
 const managed=new Map(ownerWorkspaceRows(state,owner,{limit:Infinity}).map(w=>[w.id,w]));
 const attachedWorkspaces=new Set(),attachedAgents=new Map();
 const nativeRows=Array.isArray(native?.sessions)?native.sessions:[];
 const defaultRows=nativeRows.filter(s=>s.default&&s.name==='default');
 const defaultVerified=native?.invalid===0&&defaultRows.length===1&&defaultRows[0].running&&
  defaultRows[0].managedDefault===true&&defaultRows[0].workspaceInspection==='verified';
 const liveDefaultIds=new Set(defaultVerified?defaultRows[0].workspaces.map(w=>w.id):[]);
 if(native?.unavailable)missing.push({reason:'Herdr session inventory unavailable. Refresh when Herdr is running.'});
 if(native?.invalid)missing.push({reason:'Some Herdr session identities could not be verified.'});
 for(const row of nativeRows){
  const session={key:key('session',row.name),name:row.name,running:row.running,default:row.default,
   inspection:row.inspection||(!row.running?'saved':'unavailable'),verifiedAt:row.verifiedAt||null,
   workspaceInspection:row.workspaceInspection||'skipped',agentInspection:row.agentInspection||'skipped',workspaces:[],unassignedAgents:[]};
  if(row.inspection==='unavailable')missing.push({session:row.name,reason:'Some current session resources could not be verified.'});
  const workspaceById=new Map();
  for(const w of row.workspaces||[]){
   const layoutClaims=row.default?(claims.layouts.get(w.id)||[]):[];
   const activeClaims=row.default?(claims.byWorkspace.get(w.id)||[]):[];
   const ownerRow=managed.get(w.id),claim=currentWorkspaceClaim(state,w.id,layoutClaims);
   const owned=defaultVerified&&row.managedDefault&&claim&&ownerRow&&validOwner(state,claim.session,owner)&&
    !claim.layout.closedAt&&claim.layout.ownerId===claim.session.id&&claim.layout.workspaceId===w.id&&
    exactLayout(claim.layout,w.paneIdentity)&&!activeClaims.some(x=>x.session!==claim.session);
   const origin=owned?'managed':layoutClaims.length||activeClaims.length?'unverified':'native';
   // Missing historical pins cannot authorize closing. Permit only a fresh individual
   // owner review through the existing historical-workspace verifier, never bulk.
   const savedReviewAvailable=origin==='unverified'&&defaultVerified&&row.managedDefault&&claim&&ownerRow?.previewAvailable===true&&
    validOwner(state,claim.session,owner)&&claim.session.status==='closed'&&!!claim.session.endRequestedAt&&
    !claim.layout.closedAt&&claim.layout.ownerId===claim.session.id&&claim.layout.workspaceId===w.id&&
    !activeClaims.length&&row.agentInspection==='verified'&&Array.isArray(row.agents)&&
    row.agents.every(a=>typeof a.workspaceId==='string'&&a.workspaceId!==w.id)&&
    (incompleteLayoutPins(claim.layout,w.paneIdentity)||anchoredLayoutDrift(claim.layout,w.paneIdentity)||regeneratedTerminalPins(claim.layout,w.paneIdentity));
   const workspace={key:key('workspace',row.name,w.id),id:w.id,label:w.label,paneCount:w.paneCount,origin,
    agentInspection:session.agentInspection,teams:[],agents:[],...(savedReviewAvailable?{savedReviewAvailable:true}:{}),
    ...(origin==='managed'?{managed:{...ownerRow,presence:'open'}}:origin==='unverified'?{reason:'Saved ownership differs from current panes. Review the workspace individually.'}:{})};
   if(origin==='managed')attachedWorkspaces.add(w.id);
   session.workspaces.push(workspace);
   if(!workspaceById.has(w.id))workspaceById.set(w.id,workspace);
  }
  const agents=row.agents||[],counts=new Map(),terminals=new Map();
  for(const a of agents){
   counts.set(a.pane,(counts.get(a.pane)||0)+1);
   if(a.terminal)terminals.set(a.terminal,(terminals.get(a.terminal)||0)+1);
  }
  for(const [index,agent] of agents.entries()){
   const validPane=typeof agent.pane==='string'&&panePattern.test(agent.pane)&&typeof agent.workspaceId==='string'&&
    workspacePattern.test(agent.workspaceId)&&agent.pane.startsWith(agent.workspaceId+':');
   const ambiguous=!validPane||counts.get(agent.pane)!==1||agent.terminal&&terminals.get(agent.terminal)!==1;
   const workspace=!ambiguous?workspaceById.get(agent.workspaceId):null;
   const item=publicAgent(agent,row,workspace,claims,state,owner,ambiguous,index);
   if(workspace){workspace.agents.push(item);if(item.origin==='managed')attachedAgents.set(key(item.team,item.pane),{workspace,item});}
   else session.unassignedAgents.push(item);
  }
  if(session.unassignedAgents.length)missing.push({session:row.name,reason:'Some agents have no verified current workspace identity.'});
  sessions.push(session);
 }
 let hiddenAbsent=0;
 // Historical records are shown separately; do not invent live nodes or
 // assign another session's same workspace ID to a retained managed record.
 for(const [id,layoutClaims] of claims.layouts){
  if(attachedWorkspaces.has(id))continue;
  const own=layoutClaims.filter(({session,layout})=>session.ownerId===owner&&!layout.closedAt);
  if(!own.length)continue;
  const present=defaultVerified&&liveDefaultIds.has(id),absent=defaultVerified&&!present;
  const original=managed.get(id),reason=absent?'No matching live workspace. Saved ownership and task records are retained.':
   !defaultVerified?'Current managed workspace inventory unavailable.':'Current pane identity or saved ownership is ambiguous.';
  if(absent)hiddenAbsent++;
  review.workspaces.push({...original||{id,project:own.length===1?own[0].session.projectKey||'Recorded workspace':'Recorded workspace',tasks:[]},
   presence:absent?'absent':'unverified',previewAvailable:!!(absent&&original?.previewAvailable),reason});
 }
 const teamGroups=new Map();
 for(const team of recovery.rows(state,owner)){if(!teamGroups.has(team.team))teamGroups.set(team.team,[]);teamGroups.get(team.team).push(team);}
 for(const [tag,teams] of teamGroups){
  const candidates=Object.values(state.sessions).filter(s=>s.tag===tag),team=teams[0];
  const selected=candidates.length===1&&teams.length===1&&validOwner(state,candidates[0],owner)?candidates[0]:null;
  const active=selected?activeRecords(selected):[];
  const bindings=active.map(([,record])=>attachedAgents.get(key(tag,record.paneId)));
  const target=bindings[0]?.workspace;
  // A team reservation may span resources; don't pick one arbitrarily.
  if(active.length&&target&&bindings.every(b=>b?.workspace===target)&&unique(active.map(([,r])=>r.paneId))){
   target.teams.push(team);
  }else review.teams.push({...team,pending:teams.some(t=>t.pending),reason:'Current team dependencies are not fully verified. Review this saved reservation separately.'});
 }
 if(review.workspaces.some(w=>w.presence==='unverified')||review.teams.length)missing.push({reason:'Some saved managed dependencies remain unverified.'});
 const partial=missing.length>0;
 return {checkedAt,verifiedAt:partial?null:checkedAt,partial,missing,sessions,review,hiddenAbsent};
}

// In-flight only. No saved/cache snapshot is ever used to authorize an action.
// Every later refresh builds a new read-only snapshot.
function createResourceInventoryReader({readState=c.readState,find=ids=>require('./herdr-sessions.cjs').createSessionFinder()
 .list({resourceInventory:true,managedWorkspaceIds:ids}),now=c.ISO}={}){
 const pending=new Map();
 return {refresh(owner,scope){
  if(typeof owner!=='string'||!owner||typeof scope!=='string'||!scope)throw Error('Owner inventory scope required.');
  const id=key(owner,scope);
  if(pending.has(id))return pending.get(id);
  const operation=Promise.resolve().then(async()=>{
   const state=readState(),claims=collectClaims(state);
   // Read the current native roster once. A failed inspection remains unknown.
   let native;
   try{native=await find([...claims.layouts.keys()]);}catch{native={unavailable:true,sessions:[],invalid:0};}
   return projectResourceInventory(state,owner,native,{now});
  }).finally(()=>{if(pending.get(id)===operation)pending.delete(id);});
  pending.set(id,operation);return operation;
 }};
}
module.exports={createResourceInventoryReader,projectResourceInventory};
