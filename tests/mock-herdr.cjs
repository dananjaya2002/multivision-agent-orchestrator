#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const stFile=process.env.HSO_MOCK_HERDR_STATE;
if(!stFile){console.error('HSO_MOCK_HERDR_STATE missing');process.exit(1);}
function read(){try{return JSON.parse(fs.readFileSync(stFile,'utf8'));}catch{return {count:0,workspaces:[],panes:[],agents:[],calls:[]};}}
function save(x){fs.mkdirSync(path.dirname(stFile),{recursive:true});fs.writeFileSync(stFile,JSON.stringify(x,null,2));}
const s=read(), args=process.argv.slice(2),[entity,op]=args;
function flag(name){const i=args.indexOf(name);return i>=0?args[i+1]:null;}
function reply(result){s.count++;s.calls.push(args);save(s);console.log(JSON.stringify({id:'mock',result}));}
function replyText(value){s.count++;s.calls.push(args);save(s);process.stdout.write(value);}
function fail(message){console.error(JSON.stringify({id:'mock',error:{code:'mock_error',message}}));process.exit(1);}
let result;
if(entity==='status'&&op==='server'&&args.includes('--json')){
 const socket=path.join(path.dirname(stFile),'mock.sock');
 const running=s.fixtureEndpointReady===true;
 const compatible=!process.env.HERDR_SOCKET_PATH||process.env.HERDR_SOCKET_PATH===socket;
 replyText(JSON.stringify({status:running?'running':'stopped',running,compatible,endpoint_compatible:compatible,socket}));
}
else if(entity==='agent' && op==='list')reply({agents:s.agents,type:'agent_list'});
else if(entity==='workspace' && op==='list')reply({workspaces:s.workspaces,type:'workspace_list'});
else if(entity==='workspace' && op==='create'){
 const workspace_id=`w${(s.nextWorkspaceId=(s.nextWorkspaceId||0)+1)}`,pane_id=workspace_id+':p1';
 const tab_id=workspace_id+':t1';s.tabs=s.tabs||[];s.tabs.push({tab_id,workspace_id});
 const ws={workspace_id,label:flag('--label'),cwd:flag('--cwd')};
 const root={pane_id,workspace_id,tab_id,terminal_id:`terminal-${pane_id}`,cwd:flag('--cwd')};
 s.workspaces.push(ws);s.panes.push(root);
 reply({workspace:ws,tab:{tab_id},root_pane:root,type:'workspace_created'});
}else if(entity==='tab'&&op==='create'){
 const workspace_id=flag('--workspace');if(!s.workspaces.some(w=>w.workspace_id===workspace_id))fail('workspace missing');
 s.tabs=s.tabs||[];
 const tab={tab_id:workspace_id+':t'+(s.tabs.filter(t=>t.workspace_id===workspace_id).length+1),workspace_id,label:flag('--label')};
 const pane={pane_id:workspace_id+':p'+((s.nextPaneId=(s.nextPaneId||1)+1)),workspace_id,tab_id:tab.tab_id,cwd:flag('--cwd')};
 s.tabs.push(tab);s.panes.push(pane);reply({tab,root_pane:pane,type:'tab_created'});
}else if(entity==='tab'&&op==='rename'){
 const tab=(s.tabs||[]).find(t=>t.tab_id===args[2]);if(!tab)fail('tab missing');tab.label=args[3];reply({tab});
}else if(entity==='pane'&&['rename','report-metadata'].includes(op)){
 const pane=s.panes.find(p=>p.pane_id===args[2]);if(!pane)fail('pane missing');
 const a=s.agents.find(a=>a.pane_id===pane.pane_id);
 if(op==='rename')pane.label=args[3];else if(a){a.display_agent=flag('--display-agent');a.title=flag('--title');}
 replyText(''); // Real display-only CLI mutations can be silent on success.
}else if(entity==='workspace'&&op==='close'){
 const id=args[2];if(s.agents.some(a=>a.workspace_id===id))fail('workspace has live agents');
 s.workspaces=s.workspaces.filter(w=>w.workspace_id!==id);s.panes=s.panes.filter(p=>p.workspace_id!==id);reply({type:'ok'});
}else if(entity==='pane'&&op==='list'){
 const id=flag('--workspace');reply({panes:s.panes.filter(p=>!id||p.workspace_id===id)});
}else if(entity==='pane'&&op==='split'){
 const target=s.panes.find(p=>p.pane_id===flag('--pane'));if(!target)fail('split target missing');
 const pane={pane_id:target.workspace_id+':p'+((s.nextPaneId=(s.nextPaneId||1)+1)),workspace_id:target.workspace_id,tab_id:target.tab_id,cwd:flag('--cwd')};
 s.panes.push(pane);reply({pane,type:'pane_split'});
}else if(entity==='pane'&&op==='get'){
 const p=s.panes.find(p=>p.pane_id===args[2]);if(!p)fail('pane missing');reply({pane:p});
}else if(entity==='pane'&&op==='read'){
 const p=s.panes.find(p=>p.pane_id===args[2]);if(!p)fail('pane missing');
 const a=s.agents.find(a=>a.pane_id===p.pane_id);replyText(a?s[a.name+'_output']||'':p.output||'PowerShell');
}else if(entity==='pane'&&op==='process-info'){
 const p=s.panes.find(p=>p.pane_id===flag('--pane'));if(!p)fail('pane missing');
 if((s.failProcessInfoPanes||[]).includes(p.pane_id))fail('simulated unavailable process information');
 reply({process_info:{pane_id:p.pane_id,shell_pid:42,foreground_process_group_id:42,foreground_processes:[{pid:42,name:'powershell.exe'}]}});
}else if(entity==='agent'&&op==='start'){
 const name=args[2],paneId=flag('--pane'),pane=s.panes.find(p=>p.pane_id===paneId);
 if(!pane||s.agents.some(a=>a.name===name))fail('agent start conflicts');
 const kind=flag('--kind')||'codex';
 const a={name,agent:kind,pane_id:paneId,workspace_id:pane.workspace_id,tab_id:pane.tab_id,terminal_id:pane.terminal_id||`terminal-${paneId}`,agent_status:'idle',interactive_ready:true,cwd:pane.cwd||s.workspaces.find(w=>w.workspace_id===pane.workspace_id).cwd};
 if(kind==='opencode')a.agent_session={kind:'id',value:'ses_fixture_'+paneId.replace(/[^A-Za-z0-9_-]/g,'_')};
 const resumeIndex=args.indexOf('resume');if(resumeIndex>=0)a.agent_session={kind:'id',value:args[resumeIndex+1]};
 s.agents.push(a);s[name+'_output']=kind==='opencode'?'OpenCode initialized.':'Codex initialized.';
 reply({agent:a,type:'agent_started'});
}else if(entity==='agent'&&op==='prompt'){
 const name=args[2],msg=args[3],a=s.agents.find(a=>a.name===name);
 if(!a)fail('agent not found');
 if(msg==='/exit'){
   s.agents=s.agents.filter(x=>x.name!==name);reply({type:'agent_prompted',agent:{...a,agent_status:'done'}});
 }else{
   s[name+'_output']=a.agent==='opencode'?'OpenCode mock visible assistant response.':(s[name+'_output']||'')+'\nTASK: '+msg.slice(0,9000)+'\nCompleted read-only review in mock; no files changed.';
   const token=msg.match(/ROLE_READY_[a-f0-9]{12}/)?.[0];if(token)s[name+'_output']+='\n• '+token+'\n';
   a.agent_status='done';reply({type:'agent_prompted',agent:a});
 }
}else if(entity==='agent'&&op==='read'){
 const name=args[2],a=s.agents.find(a=>a.name===name);if(!a)fail('agent not found');
 replyText(s[name+'_output']||'');
}else if(entity==='agent'&&op==='get'){
 const name=args[2],a=s.agents.find(a=>a.name===name);if(!a)fail('agent not found');reply({type:'agent_get',agent:a});
}else fail('unknown command '+args.join(' '));
