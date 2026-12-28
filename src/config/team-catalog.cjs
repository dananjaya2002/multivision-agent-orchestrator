'use strict';
const {createHash}=require('node:crypto');
const {identity,resolve}=require('./permission-profiles.cjs');
const labels=Object.freeze({read:'Read and report',edit:'Edit approved files',test:'Run approved checks',delegate:'Delegate and collect'});
const runtimes=new Set(['codex','opencode']);
const idPattern=/^[a-f0-9]{16}$/;
const rolePattern=/^[a-z][a-z0-9_-]{0,23}$/;
const modelPattern=/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/;
const boundedName=v=>typeof v==='string'&&v.trim()===v&&/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,59}$/u.test(v);
const boundedInstructions=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=1600&&!/[\u0000-\u0008\u000a-\u000c\u000e-\u001f\u007f]/.test(v.replaceAll('\n',''));
const exact=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...fields].sort().join(',');
const validId=v=>typeof v==='string'&&idPattern.test(v);
const known=value=>typeof value==='string'&&Object.hasOwn(labels,value);
const failure=(message,status=400)=>Object.assign(new Error(message),{status});
const revision=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const DEFAULT_TEAM_ID=revision('multivision:default-team:v1').slice(0,16);
const {rosterId}=require('./agent-identity.cjs');
const uniqueList=(list,min,max,valid)=>Array.isArray(list)&&list.length>=min&&list.length<=max&&list.every(valid)&&new Set(list).size===list.length;
const nameUnique=(rows,name,id)=>!rows.some(row=>row.id!==id&&row.name.toLocaleLowerCase()===name.toLocaleLowerCase());

function normalizeInput(row,fields){
 return exact(row,fields)&&Object.hasOwn(row,'name')&&boundedName(row.name);
}
function agentShape(row){
 if(!normalizeInput(row,['id','name','instructions','runtime','model','requiredCapabilities','legacyRole'])||
    !validId(row.id)||!boundedInstructions(row.instructions)||!runtimes.has(row.runtime)||
    typeof row.model!=='string'||!modelPattern.test(row.model)||
    !uniqueList(row.requiredCapabilities,1,4,known)||
    row.legacyRole!==null&&(typeof row.legacyRole!=='string'||!rolePattern.test(row.legacyRole)))return null;
 return {id:row.id,name:row.name,instructions:row.instructions,runtime:row.runtime,model:row.model,
  requiredCapabilities:Object.keys(labels).filter(capability=>row.requiredCapabilities.includes(capability)),legacyRole:row.legacyRole};
}
function teamShape(row){
 if(!normalizeInput(row,['id','name','mode','agents','coordinator'])||!validId(row.id)||
    !['solo','delegating'].includes(row.mode)||!uniqueList(row.agents,1,24,validId)||
    (row.mode==='solo'?row.agents.length!==1||row.coordinator!==null:row.agents.length<2||!row.agents.includes(row.coordinator)))return null;
 return {id:row.id,name:row.name,mode:row.mode,agents:[...row.agents],coordinator:row.coordinator};
}
function snapshot(state,owner){
 const raw=state.dashboardAgentPlans?.[owner];
 const agents=Array.isArray(raw?.agents)?raw.agents.map(agentShape).filter(Boolean).slice(0,24):[];
 const teams=Array.isArray(raw?.teams)?raw.teams.map(teamShape).filter(Boolean).slice(0,24):[];
 return {agents,teams,defaultTeamEnabled:raw?.defaultTeamEnabled!==false};
}
function roster(cfg){
 return (cfg?.agents||[]).filter(a=>typeof a?.role==='string'&&rolePattern.test(a.role)&&runtimes.has(a.harness||'codex')&&typeof a.model==='string')
  .map(a=>({role:a.role,runtime:a.harness||'codex',model:a.model}));
}
function rosterAgents(cfg){
 return roster(cfg).map(row=>{
  const a=cfg.agents.find(x=>x.role===row.role),p=require('./permission-profiles.cjs');
  const caps=typeof p.capabilitiesFor==='function'?p.capabilitiesFor(a):[({ceo:'delegate',engineer:'edit',qa:'test','note-taker':'read','backend-engineer':'edit','ui-ux-engineer':'edit'})[resolve(a)]];
  const name=a.displayName||a.name||({ceo:'CEO',cto:'CTO',qa:'QA',notetaker:'Note-taker'})[row.role]||row.role.replace(/[-_]/g,' ').replace(/^./,c=>c.toUpperCase());
  return {id:rosterId(row.role),...(a.directoryOnly===true?{directoryOnly:true}:{}),...(a.soloEnabled===true?{soloEnabled:true}:{}),name,instructions:'Use the existing agent instructions and reviewed permissions.',runtime:row.runtime,model:row.model,requiredCapabilities:caps.filter(known),legacyRole:row.role,builtIn:true};
 });
}
function combined(current,cfg){
 const built=rosterAgents(cfg),ids=new Set(built.map(a=>a.id));
 return [...built,...current.agents.filter(a=>!ids.has(a.id))];
}
function currentRevision(current,cfg){
 return revision({current,roster:rosterAgents(cfg),profiles:(cfg?.agents||[]).map(a=>[a.role,identity(a),a.guidance||'']),routine:require('./capability-approvals.cjs').plan(cfg)});
}
module.exports={labels,exact,validId,failure,nameUnique,agentShape,teamShape,snapshot,roster,rosterAgents,combined,currentRevision,rosterId,DEFAULT_TEAM_ID};
