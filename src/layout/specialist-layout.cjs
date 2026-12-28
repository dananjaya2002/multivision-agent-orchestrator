'use strict';
const c=require('../common.cjs');
// Count all terminals, including retired shells, so replacements cannot crowd a tab.
async function allocate(sid,cwd){
 return c.withState(async st=>{
  const s=st.sessions[sid];
  if(!s||s.tag!==c.sessionTag(sid)||s.endRequestedAt||s.ceo?.phase!=='ready')throw new Error('CEO must be ready in the owned workspace');
  const workspaceId=s.ceo.workspaceId;
  const tabs=(s.specialistTabs||[s.specialistTab].filter(Boolean)).filter(t=>t.workspaceId===workspaceId);
  const panes=(await c.herdr(['pane','list','--workspace',workspaceId],{timeoutMs:5000})).result?.panes;
  if(!Array.isArray(panes))throw new Error('Cannot verify specialist tab occupancy');
  for(const [index,tab] of tabs.entries()){
   if(tab.tabId===s.ceo.tabId)throw new Error('Specialist tab overlaps the CEO tab');
   tab.number=tab.number||index+1;
   const members=panes.filter(p=>p.workspace_id===workspaceId&&p.tab_id===tab.tabId);
   if(members.length!==1)continue;
   const result=(await c.herdr(['pane','split','--pane',members[0].pane_id,'--direction','down','--cwd',cwd,'--no-focus'])).result?.pane;
   if(!result?.pane_id||result.workspace_id!==workspaceId||result.tab_id!==tab.tabId)throw new Error('Split did not preserve the specialist workspace/tab');
   s.specialistTabs=tabs;s.specialistTab=tabs[0];
   return {workspaceId,paneId:result.pane_id,tabId:result.tab_id,rootPane:result};
  }
  const number=tabs.length?Math.max(...tabs.map((t,i)=>t.number||i+1))+1:1;
  const label=number===1?'Specialists':`Specialists ${number}`;
  const made=(await c.herdr(['tab','create','--workspace',workspaceId,'--cwd',cwd,'--label',label,'--no-focus'])).result;
  const tabId=made?.tab?.tab_id,paneId=made?.root_pane?.pane_id;
  if(!tabId||!paneId||(made.tab.workspace_id&&made.tab.workspace_id!==workspaceId)||(made.root_pane.workspace_id&&made.root_pane.workspace_id!==workspaceId))throw new Error('New specialist tab identity is unverified');
  const tab={tabId,paneId,workspaceId,number};tabs.push(tab);
  s.specialistTabs=tabs;s.specialistTab=tabs[0];
  return {workspaceId,paneId,tabId,rootPane:made.root_pane};
 });
}
module.exports={allocate};
