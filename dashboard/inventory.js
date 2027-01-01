'use strict';

function mountInventory({get, read, run, canShowHerdr, settingsPost, uiButton, iconManagementButton, reviewManagement, confirmReview, notify}) {
  let workspaceIds=[],nativeWorkspaceTargets=[],teamIds=[];
  const teamRecoveryDetails=new Map();

  const teamLabels=new Map(),workspaceLabels=new Map(),verifiedSessions=new Map();
  function displayLabel(value){
    const text=String(value||'').split(/[\\/]/).filter(Boolean).pop()?.trim();
    if(!text||/^(?:[a-f0-9-]{8,}|w[0-9]+)$/i.test(text))return '';
    return text.length>70?text.slice(0,67)+'...':text;
  }

  function reportOutcome(kind,result,blocked=[],label='',refreshed=true,bulk=false){
    const rows=result?.results||(result?.state?[result]:[]);
    const noun=kind==='native-workspace-agents'?'agent':kind.includes('workspace')?'workspace':kind==='teams'?'team':kind.includes('session')?'session':'agent';
    const verb={workspace:'closed',team:'released',session:'stopped',agent:'exited'}[noun];
    const done=[],pending=[],issues=[...blocked],absent=[];
    for(const row of rows){
      if(row.alreadyAbsent)absent.push(row);
      else if(noun==='team'&&['awaiting-exit','stop requested'].includes(row.state))pending.push(row);
      else if(row.state===verb||noun==='team'&&row.state==='closed')done.push(row);
      else if(row.state!=='exited'||noun==='agent')issues.push(row);
    }
    const count=(n,word)=>n+' '+word+(n===1?'':'s');
    const title=noun[0].toUpperCase()+noun.slice(1);
    const details=[];
    if(!bulk&&label)details.push(label);
    if(pending.length)details.push(count(pending.length,'stop')+' requested. Verify exit before closing workspaces.');
    if(absent.length)details.push(absent.length+' already absent.');
    if(issues.length)details.push(issues.length+' kept for review.');
    if(!refreshed)details.push('Refresh the list to verify its current state.');
    const summary=done.length?(bulk?count(done.length,noun):title)+' '+verb:
      pending.length?'Waiting for team exit':!result?'No eligible '+noun+'s':
      issues.length?(bulk?'No '+noun+'s '+verb:title+' not '+verb):
      absent.length?'Workspace already absent':'No changes confirmed';
    const tone=!refreshed||issues.length>blocked.length?'error':pending.length||issues.length||!done.length?'info':'success';
    notify(summary,tone,details.join(' '));
    return [...issues,...pending];
  }

  function outcomeDetails(id,items){
    const panel=get(id);
    if(!panel?.querySelector)return;
    renderTargetDetails(panel,items.map(row=>[row.id||row.team||row.name,row.reason||row.state||'Review required'].filter(Boolean).join(': ')));
  }

  function availability(button,reason) {
    button.disabled=!!reason;
    button.title=reason||button.getAttribute('aria-label')||button.textContent.trim();
    if(reason)button.setAttribute('aria-description',reason);
    else button.removeAttribute('aria-description');
  }

  // Stop reviews are separate grants. Never reuse the original close token after a stop.
  async function reviewClosure(input,question,onBlocked){
    const attempted=new Set();
    const session=['session','native-session'].includes(input.kind);
    const original=verifiedSessions.get(input.name);
    const destination=session?'session':'workspace';
    const outcomeId=session?'session-outcomes':'workspace-outcomes';
    const impacts=original?.workspaces.map(w=>w.label&&w.label!==w.id?w.label+' ('+w.id+')':w.id);
    if(session&&impacts?.length)question+='\n\nAffected workspaces: '+impacts.join(', ');
    return reviewManagement(input,question,onBlocked,async plan=>{
      const key=step=>step.review?.kind==='teams'?'team:'+step.review.ids?.[0]:JSON.stringify(step.review);
      const step=plan.prerequisites.find(item=>!attempted.has(key(item)));
      if(!step||attempted.size>=32)return 'eligible';
      const stop=step.review,targets=step.targets;
      const managed=stop?.kind==='teams'&&Array.isArray(stop.ids)&&stop.ids.length===1&&
        Array.isArray(stop.workspaceIds)&&stop.workspaceIds.length>0&&new Set(stop.workspaceIds).size===stop.workspaceIds.length;
      const verified=verifiedSessions.get(input.name);
      let valid=false;
      if(Array.isArray(targets)&&targets.includes(step.id)){
        if(session){
          valid=targets.length===1&&step.id===input.name&&verified&&
            (managed?input.name==='default'&&verified.default===true&&original?.default===true&&
             stop.workspaceIds.every(id=>[original,verified].every(item=>item.workspaces.some(w=>w.id===id))):stop?.kind==='native-agents'&&stop.name===input.name);
        }else if(input.kind==='workspaces'){
          valid=managed&&targets.every(id=>input.ids.includes(id))&&
            stop.workspaceIds.every(id=>targets.includes(id)&&input.ids.includes(id));
        }else if(stop?.kind==='native-workspace-agents'){
          valid=targets.length===1&&step.id===stop.name+' / '+stop.target&&
            (input.targets||[input]).some(t=>t.name===stop.name&&t.target===stop.target);
        }
      }
      if(!valid){
        await confirmReview('Refresh the list to verify the selected agents.',[],{title:'Scope not verified',notice:true,accept:'Done'});
        return false;
      }
      const scope=(managed?stop.workspaceIds:targets).map(id=>managed&&workspaceLabels.get(id)?workspaceLabels.get(id)+' ('+id+')':id).join(', ');
      const choice=await confirmReview([
        (session&&managed?'Session '+input.name+' / ':'')+scope+'\n'+step.reason,
        'Review a normal stop for eligible agents first. The '+destination+' stays open until you confirm separately.'
      ].join('\n\n'),(plan.blocked||[]).map(row=>row.id+': '+row.reason),
        {title:'Agents need to exit first',accept:'Review agents',allowEligible:!!plan.review&&!!plan.eligible?.length});
      if(choice!==true)return choice;
      attempted.add(key(step));
      let offered=false,kept=[];
      const result=await reviewManagement(stop,'Request a normal stop only for the agents below? Check for unsent input. The '+destination+' stays open.',
        (blocked,available)=>{kept=blocked;offered=available;});
      if(!result){
        if(!offered){
          outcomeDetails(outcomeId,kept);
          notify('No agents stopped','info','Refresh to review current availability.');
        }
        return false;
      }
      const rows=result.results||[result];
      const pending=managed&&rows.some(row=>['awaiting-exit','stop requested'].includes(row.state));
      if(pending){
        outcomeDetails(outcomeId,rows);
        if(!await confirmReview('A normal stop was requested. The '+destination+' stays open until the agents exit. Check again when they finish.',[],
          {title:'Waiting for agents to exit',cancel:'Done',accept:'Refresh and review'}))return false;
      }
      const complete=await refreshAfterAction();
      // Refresh replaces individual action buttons. Keep the next dialog's return focus in this section.
      if(document.activeElement===document.body)refreshButton.focus();
      // A different session can be offline. Verify the selected scope independently.
      const current=verifiedSessions.get(input.name);
      const refreshed=complete&&(session?current&&current.default===original?.default&&
        current.workspaces.length===original.workspaces.length&&
        original.workspaces.every(w=>current.workspaces.some(next=>next.id===w.id)):
        managed?input.ids.every(id=>workspaceIds.includes(id)):
        (input.targets||[input]).every(t=>nativeWorkspaceTargets.some(w=>w.name===t.name&&w.target===t.target)));
      if(!refreshed){
        await confirmReview('Refresh the list and check the current agents before continuing.',[],
          {title:'Target not verified',notice:true,accept:'Done'});
        return false;
      }
      if(pending)return 'refresh';
      const issues=reportOutcome(stop.kind,result,kept,'',true,true);
      if(issues.length||!rows.length||!rows.every(row=>managed?['closed','released'].includes(row.state):row.state==='exited')){
        outcomeDetails(outcomeId,issues);
        await confirmReview('The '+destination+' stays open. Check agent status before reviewing again.',
          issues.map(row=>row.reason||row.state),{title:'Exit not verified',notice:true,accept:'Done'});
        return false;
      }
      return 'refresh';
    });
  }

  async function offerEmptySession(input,result){
    const closed=(result.results||[result]).filter(row=>row.state==='closed'&&!row.alreadyAbsent);
    if(!closed.length)return;
    const names=input.kind==='workspaces'?['default']:input.targets?
      input.targets.filter(t=>closed.some(row=>row.id===t.name+' / '+t.target)).map(t=>t.name):[input.name];
    const roster=[...verifiedSessions.values()];
    for(const name of new Set(names)){
      const matches=roster?.filter(session=>session.name===name);
      if(matches?.length!==1)continue;
      const session=matches[0];
      if(session.inspection!=='verified'||!Array.isArray(session.workspaces)||session.workspaces.length||
         input.kind==='workspaces'&&session.default!==true)continue;
      const inputStop={kind:'empty-session',name};
      try{
        if(session.unassignedAgents.length)continue;
        if(!await confirmReview('No workspaces or agents remain in '+name+'. You can leave this session running.',[],
          {title:'Review empty session?',accept:'Review session stop'}))return;
        const stopped=await reviewManagement(inputStop,'Stop this empty Herdr session? Its saved layout is retained.',
          blocked=>outcomeDetails('session-outcomes',blocked));
        if(stopped)reportOutcome('session',stopped,[],displayLabel(name),await refreshAfterAction());
      }catch(error){get('workspaces-status').textContent=error.message;notify('Session stop unverified','error',error.message);}
    }
  }

  async function reviewWorkspaces(input,question) {
    const status=get('workspaces-status'),details=get('workspace-outcomes');
    renderTargetDetails(details,[]);
    const label=input.ids?.length===1?workspaceLabels.get(input.ids[0]):'';
    let kept=[],hasReview=false;
    try {
      const result=await reviewClosure(input,question,(blocked,available)=>{kept=blocked;hasReview=available;});
      if(!result&&hasReview)return false;
      const refreshed=!result||await refreshAfterAction();
      const issues=reportOutcome(input.kind,result,kept,label,refreshed,!!input.targets||input.ids?.length>1);
      outcomeDetails('workspace-outcomes',issues);
      if(result&&refreshed)await offerEmptySession(input,result);
      return {issues,refreshed};
    }catch(error){status.textContent=error.message;notify('Workspace close failed','error','Review the workspace details.');}
  }

  function performWorkspaceClose(ids){
    return reviewWorkspaces({kind:'workspaces',ids},
      'Close only these verified workspaces? Task records, reports and files are kept.');
  }

  async function performTeamClose(ids){
   const status=get('team-recovery-status'),label=ids.length===1?teamLabels.get(ids[0]):'';
   outcomeDetails('team-outcomes',[]);
   try{
    let blocked=[],hasReview=false;
    const showBlocked=(items,reviewAvailable=hasReview)=>{
     blocked=items;hasReview=reviewAvailable;
     for(const item of items){
      const detail=teamRecoveryDetails.get(item.team||item.id);
      if(detail){detail.hidden=false;detail.textContent=item.state==='awaiting-exit'?'Waiting for verified exit.':'Blocked: '+(item.reason||'This team cannot be closed.');}
     }
     if(items.length===1)teamRecoveryDetails.get(items[0].team||items[0].id)?.focus();
    };
    const result=await reviewManagement({kind:'teams',ids},'Release exited teams or request a normal stop for the reviewed idle agents? Existing reports, panes and files are retained until verified separately.',showBlocked);
    if(!result&&hasReview)return;
    const refreshed=!result||await refreshAfterAction();
    const issues=reportOutcome('teams',result,blocked,label,refreshed,ids.length>1);
    const visible=issues.filter(item=>teamRecoveryDetails.has(item.team||item.id));
    showBlocked(visible.map(item=>({...item,reason:item.reason||'Verify the agent exit before closing this workspace.'})));
    outcomeDetails('team-outcomes',issues.filter(item=>!visible.includes(item)));
   }catch(error){status.textContent=error.message;notify('Team release failed','error','Review the team details.');}
  }

  // View requests are pinned to a named endpoint on the server.

  function nativeViewButton(name,status){
   const view=uiButton('View session',()=>run(async()=>{
    try{
     const result=await settingsPost('/api/herdr-session-view',{name});
     if(result.action==='focused')notify('Session opened','success',displayLabel(name));
     else if(result.action==='opening')notify('Opening session','info',displayLabel(name));
     else status.textContent='Could not identify its terminal. Refresh sessions and inspect the existing client before retrying.';
    }catch(error){status.textContent=error.message+' Refresh sessions before trying again.';}
   }));
   view.setAttribute('aria-label','View Herdr session '+name);return view;
  }

  function inventoryRow(list, origin, title, context, ...controls) {
    const row=document.createElement('li');
    const label=document.createElement('div');
    const badge=document.createElement('small');
    const name=document.createElement('strong');
    const meta=document.createElement('div');
    const actions=document.createElement('div');
    row.className='inventory-row';
    label.className='inventory-label';
    badge.className='inventory-origin';
    badge.textContent=origin;
    name.textContent=title;
    meta.className='muted';
    meta.textContent=context;
    actions.className='native-session-actions';
    actions.append(...controls);
    label.append(name,badge,meta);
    row.append(label,actions);
    list.append(row);
    return label;
  }

  function canReviewAgent(agent){
   return agent.pane&&agent.pane!=='unknown'&&['idle','done'].includes(agent.status)&&agent.process==='foreground process active';
  }

  function nativeCleanupButton(label,kind,name,target,status,title=name){return iconManagementButton(label,'close',()=>run(async()=>{
   try{
    const input={kind,name};if(target)input.target=target;
    const question=kind==='native-workspace'?'Close this verified workspace? Unsaved terminal history may be lost.':
     ['session','native-session'].includes(kind)?'Stop this verified idle session? Saved layout is retained. Unsaved terminal history may be lost.':'Request a normal exit for these idle native agents?';
    const outcomeId=kind==='native-workspace'?'workspace-outcomes':kind==='native-agent'||kind==='native-agents'?'team-outcomes':'session-outcomes';
    const result=await reviewClosure(input,question+' Check for unsent input.',(blocked,available)=>{
      if(!available&&blocked.length)outcomeDetails(outcomeId,blocked);
    });
    if(result){
     const refreshed=await refreshAfterAction();
     const issues=reportOutcome(kind,result,[],displayLabel(title),refreshed,kind==='native-agents');
     if(kind==='native-workspace'&&refreshed)await offerEmptySession(input,result);
     outcomeDetails(outcomeId,issues);
    }
   }catch(error){status.textContent=error.message;notify('Cleanup not confirmed','error','Review the details before retrying.');}
  }));}

  const bulk=get('bulk-review');
  const managedButton=get('close-all-workspaces'),nativeButton=get('close-all-native-workspaces');
  bulk.addEventListener('click',()=>run(async()=>{
    if(pending)await pending;
    if(!lastRender||bulk.disabled)return;
    const ids=[...workspaceIds],targets=[...nativeWorkspaceTargets];
    managedButton.checked=!managedButton.disabled;
    nativeButton.checked=false;
    const accepted=await confirmReview('Review each group separately. Active or unverified workspaces stay open.',[],
      {scope:true,title:'Bulk close workspaces',accept:'Review selection'});
    if(!accepted)return;
    const managed=managedButton.checked,native=nativeButton.checked;
    const first=managed?await performWorkspaceClose(ids):null;
    if(managed&&!first)return;
    if(native){
      if(!targets.every(t=>nativeWorkspaceTargets.some(w=>w.name===t.name&&w.target===t.target))){
        await confirmReview('Refresh and choose the current native workspaces again.',[],{title:'Workspace list changed',notice:true,accept:'Done'});
        return;
      }
      const second=await reviewWorkspaces({kind:'native-workspaces',targets},
        'Close eligible native workspaces? Check for unsent input. Unsaved terminal history may be lost.');
      if(first?.issues?.length)outcomeDetails('workspace-outcomes',[...first.issues,...(second?.issues||[])]);
    }
    if(!bulk.disabled)bulk.focus();else refreshButton.focus();
  }));
  get('close-all-teams')?.addEventListener('click',()=>run(()=>performTeamClose(teamIds)));

  const panel=get('resource-panel'),tree=get('resource-tree'),refreshButton=get('refresh-team-recovery');
  const state=get('resource-state'),time=get('resource-time'),status=get('workspaces-status');
  const count=(n,label)=>n+' '+label+(n===1?'':'s');
  const agentSafe=a=>a.origin==='native'&&!a.reason&&canReviewAgent(a);
  function node(tag,text,style){
    const el=document.createElement(tag);
    if(text)el.textContent=text;
    if(style)el.className=style;
    return el;
  }

  function branch(key,type,title,meta,origin,open){
    const item=node('details','','resource-'+type);
    item.dataset.key=key;
    item.open=open;
    const summary=node('summary'),copy=node('span','','resource-copy');
    copy.append(node('small',type,'resource-kind'),node('strong',title));
    if(origin)copy.append(node('small',origin,'resource-origin'));
    if(meta)copy.append(node('span',meta,'resource-caption'));
    summary.append(copy);item.append(summary);
    return item;
  }

  function actions(parent,description,...buttons){
    const bar=node('div','','resource-actions');
    const copy=parent.querySelector('.resource-copy');
    bar.setAttribute('role','group');
    bar.setAttribute('aria-label',copy.querySelector('strong').textContent+' actions');
    if(description)bar.append(node('span',description,'muted'));
    bar.append(...buttons);
    for(const button of bar.querySelectorAll('button.management-icon-button'))button.setAttribute('aria-haspopup','dialog');
    parent.append(bar);
  }

  function renderAgent(parent,agent,session,verified){
    const team=teamLabels.get(agent.team);
    const item=branch(agent.key,'agent',agent.runtime||'Agent',
      [team,agent.status||'Unknown'].filter(Boolean).join(' / '),agent.origin,false);
    const buttons=[];
    if(verified&&agentSafe(agent))buttons.push(nativeCleanupButton('Stop agent','native-agent',session.name,agent.pane,status));
    if(buttons.length)buttons[0].dataset.action='stop-agent';
    actions(item,[agent.pane,agent.process,agent.reason].filter(Boolean).join(' / '),...buttons);
    parent.append(item);
  }

  function renderWorkspace(parent,w,session,verified,teams){
    const managed=w.origin==='managed'&&session.default===true&&session.name==='default'&&w.managed?.id===w.id;
    const agentsKnown=verified&&w.agentInspection==='verified'&&Array.isArray(w.agents);
    const agents=Array.isArray(w.agents)?w.agents:[];
    const title=displayLabel(w.managed?.project)||displayLabel(w.label)||'Workspace '+(session.workspaces.indexOf(w)+1);
    const meta=[w.paneCount==null?'':count(w.paneCount,'pane'),agentsKnown?count(agents.length,'agent'):'Agents unverified'].filter(Boolean).join(' / ');
    const item=branch(w.key,'workspace',title,meta,w.origin,false);
    const reason=w.reason||w.managed?.reason;
    const allowed=agentsKnown&&agents.every(a=>a.origin!=='unverified'&&canReviewAgent(a))&&
      (managed?(w.managed.previewAvailable||reason==='Managed agent exit has not been verified'):
      w.origin==='native'&&!reason&&agents.every(agentSafe));
    const saved=agentsKnown&&!agents.length&&session.default===true&&session.name==='default'&&
      w.origin==='unverified'&&w.savedReviewAvailable===true&&typeof w.id==='string'&&!!w.id;
    const button=saved?iconManagementButton('Review saved workspace','close',()=>run(()=>performWorkspaceClose([w.id]))):
      managed?iconManagementButton('Close workspace','close',()=>run(()=>performWorkspaceClose([w.id]))):
      nativeCleanupButton('Close workspace','native-workspace',session.name,w.id,status,title);
    button.dataset.action=saved?'review-saved':managed?'close-managed':'close-native';
    if(saved)workspaceLabels.set(w.id,title);
    else if(!allowed)availability(button,reason||'Active or unverified workspace');
    else if(managed){workspaceIds.push(w.id);workspaceLabels.set(w.id,title);}
    else nativeWorkspaceTargets.push({name:session.name,target:w.id});
    for(const team of w.teams||[]){
      teams.set(team.team,allowed?team:{...team,reason:team.reason||'Review the workspace and agent status first.'});
      teamLabels.set(team.team,displayLabel(team.folder));
    }
    const identity=node('details','','resource-identity');
    identity.dataset.key='identity:'+w.key;
    identity.append(node('summary','Workspace ID'),node('code',session.name+' / '+w.id));
    if(!allowed||reason)item.querySelector('.resource-copy').append(
      node('small',saved?'Review required':allowed?'Check agents':'Protected','resource-flag'));
    actions(item,reason||(!allowed&&!saved?button.title:saved?'Review saved ownership before closing.':allowed?'Available to review; closing requires confirmation.':''),identity,button);
    for(const agent of agents)renderAgent(item,agent,session,agentsKnown);
    parent.append(item);
  }

  function renderSession(session,teams,open){
    const spaces=Array.isArray(session.workspaces)?session.workspaces:[];
    const known=session.workspaceInspection==='verified'&&Array.isArray(session.workspaces);
    const verified=known&&session.inspection==='verified'&&session.agentInspection==='verified'&&
      Array.isArray(session.unassignedAgents)&&!session.unassignedAgents.length&&
      spaces.every(w=>w.agentInspection==='verified'&&Array.isArray(w.agents));
    const agents=spaces.flatMap(w=>w.agents||[]);
    const caption=[known?count(spaces.length,'workspace'):'Workspaces unverified',
      verified?count(agents.length,'agent'):'Agents unverified'].join(' / ');
    const item=branch(session.key,'session',session.default?'Default':session.name,caption,'',open);
    const view=nativeViewButton(session.name,status);
    const stop=nativeCleanupButton('Stop session',agents.length?'native-session':'session',session.name,null,status);
    view.dataset.action='view-session';
    stop.dataset.action='stop-session';
    if(!verified){
      availability(view,'Session unverified');availability(stop,'Session unverified');
    }else{
      verifiedSessions.set(session.name,session);
      const unverified=spaces.find(w=>w.origin==='unverified');
      if(unverified)availability(stop,unverified.reason||unverified.managed?.reason||'Workspace ownership is unverified.');
      else if(agents.some(a=>a.origin==='unverified'||!canReviewAgent(a)))
        availability(stop,'Active or unverified agents must stay open.');
    }
    if(stop.disabled)item.querySelector('.resource-copy').append(
      node('small',verified?'Protected':'Unverified','resource-flag'));
    const buttons=[view];
    if(verified&&agents.length>1&&agents.every(agentSafe)){
      const options=node('details','','resource-stops');
      options.dataset.key='stops:'+session.key;
      const stopAll=nativeCleanupButton('Stop all agents','native-agents',session.name,null,status);
      stopAll.dataset.action='stop-all-agents';
      options.append(node('summary','Stop options'),stop,stopAll);
      buttons.push(options);
    }else buttons.push(stop);
    actions(item,verified?(stop.disabled?stop.title:'Available to review; stopping requires confirmation.'):'Inventory is incomplete or unverified. Refresh to check this session before taking action.',...buttons);
    for(const w of spaces)renderWorkspace(item,w,session,verified,teams);
    tree.append(item);
  }

  function renderTeams(teams){
    const list=get('team-recovery-list');
    list.replaceChildren();teamRecoveryDetails.clear();
    teamIds=[];
    for(const item of teams.values()){
      const button=iconManagementButton('Review team','close',()=>run(()=>performTeamClose([item.team])));
      button.dataset.action='review-team';
      button.disabled=!!(item.pending||item.reason);
      if(!button.disabled)teamIds.push(item.team);
      const title=displayLabel(item.folder)||'Managed team';
      teamLabels.set(item.team,title);
      const label=inventoryRow(list,'Managed team',title,'',button);
      label.parentElement?.setAttribute('data-key','reservation:'+item.team);
      const identity=node('details');identity.dataset.key='team:'+item.team;
      identity.append(node('summary','Team ID'),node('code',item.team));
      const detail=node('span','','team-recovery-detail');
      detail.tabIndex=-1;
      detail.hidden=!button.disabled;
      if(button.disabled)detail.textContent='Blocked: '+(item.reason||'Pending work or approval keeps this folder reserved.');
      teamRecoveryDetails.set(item.team,detail);
      label.append(identity,detail);
    }
    get('close-all-teams').disabled=!teamIds.length;
    get('resource-teams').hidden=!teams.size;
  }

  function renderSnapshot(data){
    const focus=document.activeElement;
    const resourceSelector='.resource-session,.resource-workspace,.resource-agent,li[data-key]';
    const focused=focus?.closest?.(resourceSelector);
    const action=focus?.dataset?.action;
    const disclosure=focus?.matches?.('summary')?focus.closest('[data-key]')?.dataset.key:null;
    const expanded=new Map([...panel.querySelectorAll('details[data-key]')].map(d=>[d.dataset.key,d.open]));
    workspaceIds=[];nativeWorkspaceTargets=[];workspaceLabels.clear();verifiedSessions.clear();teamLabels.clear();
    tree.replaceChildren();
    const teams=new Map(),unresolved=data.missing.map(row=>[row.session,row.reason].filter(Boolean).join(': '));
    let live=0;
    for(const session of data.sessions){
      if(session.inspection==='saved')continue;
      if(!session.running){unresolved.push(session.name+' / Session unverified');continue;}
      renderSession(session,teams,live++===0);
      for(const agent of session.unassignedAgents||[])unresolved.push([session.name,agent.runtime,agent.reason||'Workspace unverified'].join(' / '));
    }
    for(const w of data.review.workspaces){
      if(w.presence==='absent')continue;
      unresolved.push([displayLabel(w.project)||'Managed workspace',w.reason||w.presence].join(' / '));
    }
    for(const team of data.review.teams)teams.set(team.team,team);
    if(!live)tree.append(node('p',data.partial?'Live sessions could not be verified.':'No running sessions.','muted'));
    const box=get('resource-unresolved');
    box.hidden=!unresolved.length;
    box.querySelector('summary').textContent='Needs review ('+unresolved.length+')';
    box.querySelector('ul').replaceChildren(...unresolved.map(text=>node('li',text)));
    renderTeams(teams);
    const rows=new Map();
    for(const d of panel.querySelectorAll('[data-key]')){
      rows.set(d.dataset.key,d);
      if(expanded.has(d.dataset.key))d.open=expanded.get(d.dataset.key);
    }
    if(focused&&!focus.isConnected){
      const row=rows.get(focused.dataset.key);
      const target=action&&row?[...row.querySelectorAll('button[data-action]:enabled')].find(
        button=>button.dataset.action===action&&button.closest(resourceSelector)===row
      ):rows.get(disclosure)?.querySelector(':scope > summary');
      const fallback=row?.querySelector(':scope > summary');
      const next=[target,fallback,refreshButton].find(el=>el?.getClientRects().length);
      next?.focus({preventScroll:true});
    }
    const nativeLimit=nativeWorkspaceTargets.length>30;
    availability(managedButton,workspaceIds.length?'':'No eligible managed workspaces');
    availability(nativeButton,nativeLimit?'Review more than 30 individually':nativeWorkspaceTargets.length?'':'No eligible native workspaces');
    bulk.disabled=managedButton.disabled&&nativeButton.disabled;
    get('managed-count').textContent=managedButton.disabled?managedButton.title:count(workspaceIds.length,'workspace')+' to review';
    get('native-count').textContent=nativeButton.disabled?nativeButton.title:count(nativeWorkspaceTargets.length,'workspace')+' to review';
  }
  let active=false,pending,controller,timer,expiry,lastVerified,version=0,lastRender,failures=0;
  const visible=()=>canShowHerdr()&&!document.hidden&&!panel.hidden&&!get('configuration').hidden;
  function invalidate(message){
    lastRender=null;verifiedSessions.clear();workspaceIds=[];nativeWorkspaceTargets=[];teamIds=[];
    state.textContent=message;state.dataset.tone='warning';
    for(const button of panel.querySelectorAll('button'))if(button!==refreshButton)button.disabled=true;
  }
  function schedule(){
    clearTimeout(timer);
    if(active)timer=setTimeout(()=>{
      if(!visible())return syncVisibility();
      if(busy||document.querySelector('dialog[open]'))return schedule();
      void refreshInventory();
    },Math.min(60000,15000*2**failures));
  }
  async function refreshAfterAction(){
    // A read started before apply cannot verify its result.
    if(pending)await pending;
    return refreshInventory();
  }
  function refreshInventory(){
    if(!visible())return Promise.resolve(false);
    if(pending)return pending;
    const request=++version,abort=new AbortController();
    controller=abort;
    const timeout=setTimeout(()=>abort.abort(),20000);
    clearTimeout(timer);
    refreshButton.setAttribute('aria-busy','true');
    if(!lastRender)state.textContent='Checking resources...';
    pending=(async()=>{
      try{
        const data=await read('/api/resource-inventory',{signal:abort.signal,cache:'no-store'});
        if(request!==version||!visible())return false;
        if(abort.signal.aborted||!Array.isArray(data?.sessions)||!Array.isArray(data.missing)||
          !Array.isArray(data.review?.teams)||!Array.isArray(data.review.workspaces)||
          !Number.isFinite(Date.parse(data.checkedAt))||typeof data.partial!=='boolean'||
          (!data.partial&&!Number.isFinite(Date.parse(data.verifiedAt))))throw Error('Invalid inventory response.');
        const content=JSON.stringify(data,(key,value)=>key==='verifiedAt'||key==='checkedAt'?undefined:value);
        if(content!==lastRender)renderSnapshot(data);
        lastRender=content;
        if(!data.partial)lastVerified=new Date(data.verifiedAt);
        state.textContent=data.partial?'Partial inventory. Unverified resources are protected.':'Live';
        state.dataset.tone=data.partial?'warning':'ready';
        time.textContent=lastVerified?'Last verified '+lastVerified.toLocaleTimeString():'No complete verification yet';
        failures=0;
        clearTimeout(expiry);expiry=setTimeout(()=>invalidate('Stale inventory. Refresh to verify.'),45000);
        return true;
      }catch(error){
        if(request!==version)return false;
        failures=Math.min(2,failures+1);
        invalidate('Inventory unavailable. '+(lastVerified?'Showing previous results. ':'')+(abort.signal.aborted?'Request timed out.':error.message));
        return false;
      }finally{
        clearTimeout(timeout);
        if(request===version){
          pending=null;refreshButton.removeAttribute('aria-busy');schedule();
        }
      }
    })();
    return pending;
  }
  function syncVisibility(){
    const show=visible();
    if(active===show)return;
    active=show;
    if(show){void refreshInventory();return;}
    version++;controller?.abort();pending=null;
    clearTimeout(timer);clearTimeout(expiry);
    refreshButton.removeAttribute('aria-busy');
    invalidate('Refresh to verify current resources.');
  }
  refreshButton.addEventListener('click',()=>{if(!busy)void refreshInventory();});
  document.addEventListener('visibilitychange',syncVisibility);
  syncVisibility();
  return {performTeamClose,refreshInventory,syncVisibility};
}

resourceInventory=mountInventory({get, read, run, canShowHerdr, settingsPost, uiButton, iconManagementButton, reviewManagement, confirmReview, notify});
