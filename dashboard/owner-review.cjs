'use strict';
const common=require('../src/common.cjs');
const {managedPrerequisites,managedSessionPrerequisites,assertScopedTeamReview,partitionNativeClose,reviewReason}=require('./cleanup-prerequisites.cjs');
const ui=require('./configuration.cjs'),work=require('../src/lifecycle/workspace-lifecycle.cjs'),recovery=require('../src/team-recovery.cjs'),history=require('../src/tasks/task-history.cjs');

// Build a preview only. The owner-bound token and apply paths stay in the server.
async function previewOwnerAction({body,owner,ownerCanOpenHerdr,verify}) {
  const kind=body?.kind;
  if(!['tasks','restore','teams','workspaces','session','empty-session','native-agent','native-agents','native-workspace-agents','native-workspace','native-workspaces','native-session'].includes(kind))return {error:'Choose a current owner action.',status:400};
  if(!['tasks','restore'].includes(kind)&&!ownerCanOpenHerdr)return {error:'Herdr management requires Windows.',status:403};
  let plan,view;
  if(kind==='tasks'){
    if(!(ui.fields(body,['kind','ids'])||ui.fields(body,['kind','all'])))return {error:'Choose finished tasks.',status:400};
    plan=history.ownerArchivePlan(common.readState(),owner,body.all===true?{all:true}:{ids:body.ids});
    view={eligible:plan.records,blocked:plan.blocked};
  }else if(kind==='restore'){
    if(!ui.fields(body,['kind','id']))return {error:'Choose an archived task.',status:400};
    const {task}=history.locate(body.id,owner,common.readState());
    if(!task.dashboardArchivedAt)throw new Error('Task is not archived.');
    plan={id:task.id,archivedAt:task.dashboardArchivedAt};
    view={eligible:[{id:task.id,project:task.projectKey,state:task.state}],blocked:[]};
  }else if(kind==='workspaces'){
    if(!ui.fields(body,['kind','ids']))return {error:'Choose current listed workspaces.',status:400};
    plan=await work.previewBulkClose(owner,body.ids);
    view={eligible:plan.eligible.map(p=>p.workspace),blocked:plan.blocked,prerequisites:await managedPrerequisites(plan,owner,body.ids,verify)};
  }else if(kind==='teams'){
    const scoped=ui.fields(body,['kind','ids','workspaceIds']);
    if(!scoped&&!ui.fields(body,['kind','ids']))return {error:'Choose current listed teams.',status:400};
    if(scoped&&(!Array.isArray(body.ids)||body.ids.length!==1||typeof body.ids[0]!=='string'||!/^[a-f0-9]{10}$/.test(body.ids[0])||
       !Array.isArray(body.workspaceIds)||!body.workspaceIds.length||body.workspaceIds.length>30||
       new Set(body.workspaceIds).size!==body.workspaceIds.length||body.workspaceIds.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(id))))
      return {error:'Choose the exact reviewed team workspace scope.',status:400};
    const scopedVerify=state=>{verify(state);if(scoped)assertScopedTeamReview(state,owner,body.ids[0],body.workspaceIds);};
    // A dependency-scoped review must not widen if the team gains another
    // workspace between the initial close preview and the stop popup.
    if(scoped){
      try{scopedVerify(common.readState());}
      catch(error){return {kind,plan:{eligible:[],blocked:[]},view:{eligible:[],blocked:[{id:body.ids[0],reason:reviewReason(error)}]}};}
    }
    plan=await recovery.reviewAllTeams(owner,body.ids,scopedVerify);
    view={eligible:plan.eligible.map(p=>({id:p.team,action:p.action,...(scoped?{workspaceIds:body.workspaceIds}: {})})),blocked:plan.blocked};
  }else if(kind==='native-workspaces'){
    if(!ui.fields(body,['kind','targets']))return {error:'Choose listed native workspaces.',status:400};
    const inspected=await require('./native-cleanup.cjs').createNativeCleanup().reviewWorkspaces(body.targets,common.readState());
    plan=partitionNativeClose(inspected.eligible,inspected.blocked);
    view={eligible:plan.eligible.map(p=>({id:p.name+' / '+p.target,action:'Close verified idle workspace; terminal history may be lost'})),blocked:plan.blocked,prerequisites:plan.prerequisites};
  }else if(kind.startsWith('native-')){
    const targeted=['native-agent','native-workspace','native-workspace-agents'].includes(kind);
    if(!ui.fields(body,targeted?['kind','name','target']:['kind','name'])||
       typeof body.name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(body.name)||
       targeted&&(typeof body.target!=='string'||!(kind==='native-agent'?/^[A-Za-z0-9:_-]{1,64}$/:/^[A-Za-z0-9_-]{1,64}$/).test(body.target)))
      return {error:'Choose a listed native session and target.',status:400};
    const id=body.name+(targeted?' / '+body.target:'');
    try{
      plan=await require('./native-cleanup.cjs').createNativeCleanup().review(kind,body.name,body.target,common.readState());
      if(['native-workspace','native-session'].includes(kind)){
        const staged=partitionNativeClose([plan]);
        if(!staged.eligible.length){plan=null;view={eligible:[],blocked:staged.blocked,prerequisites:staged.prerequisites};}
        else view={eligible:[{id,action:kind==='native-workspace'?'Close the exact idle workspace; terminal history may be lost':'Stop the exact idle session; saved layout retained, unsaved terminal history may be lost'}],blocked:[],prerequisites:[]};
      }else{
        view={eligible:plan.agents.map(a=>({id:plan.name+' / '+a.id,action:'Normally exit '+a.runtime+' and verify its original shell. Workspace retained.'})),blocked:[]};
      }
    }catch(error){
      const prerequisites=kind==='native-session'&&/belongs to a managed team/.test(error.message||'')?await managedSessionPrerequisites(body.name,owner,verify):[];
      plan=null;view={eligible:[],blocked:[{id,reason:reviewReason(error)}],prerequisites};
    }
  }else{
    if(!ui.fields(body,['kind','name'])||typeof body.name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(body.name))return {error:'Choose a current session.',status:400};
    try{
      plan=await require('./herdr-sessions.cjs').createSessionFinder().review(body.name,common.readState());
      if(kind==='empty-session'&&plan.workspaceCount!==0)throw Error('Other workspaces remain in this session. Leave it running or review it separately.');
      view={eligible:[{id:plan.name,action:plan.workspaceCount?('Stop '+plan.idlePanes.filter(p=>p[5]!==null).length+' verified idle shell(s) and retain '+plan.idlePanes.filter(p=>p[5]===null).length+' restored placeholder(s); retain '+plan.workspaceCount+' saved workspace layout(s). Live shell processes end; unsaved terminal history may be lost.'):'Stop empty idle endpoint; saved session retained.'}],blocked:[]};
    }catch(error){
      const prerequisites=kind==='session'&&/registered agent/.test(error.message||'')?await managedSessionPrerequisites(body.name,owner,verify):[];
      plan=null;view={eligible:[],blocked:[{id:body.name,reason:reviewReason(error)}],prerequisites};
    }
  }
  return {kind,plan,view};
}
module.exports={previewOwnerAction};
