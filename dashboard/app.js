'use strict';
const get = id => document.getElementById(id);
let appearanceSnapshot=null;
function bindTheme() {
  if(typeof document==='undefined'||typeof matchMedia!=='function')return;
  const button=get('theme-toggle');
  if(!button)return;
  const system=matchMedia('(prefers-color-scheme: dark)');
  let choice='system';
  function render(){
    const dark=choice==='dark'||(choice==='system'&&system.matches);
    document.documentElement.dataset.scheme=dark?'dark':'light';
    button.setAttribute('aria-pressed',String(dark));
    button.title=dark?'Switch to light mode':'Switch to dark mode';
  }
  function apply(value){
    choice=value||'system';
    get('dashboard-color-scheme').value=choice;
    render();
  }
  system.addEventListener('change',render);
  button.addEventListener('click',()=>{
    const colorScheme=document.documentElement.dataset.scheme==='dark'?'light':'dark';
    if(settings?.canUseAppearance){void saveAppearance({colorScheme});return;}
    if(!settings?.canUseSettings)return apply(colorScheme);
    run(async()=>{
      if(!dashboardPrefs)throw Error('Refresh Settings before changing the color scheme.');
      // Preserve unsaved notification and contrast edits.
      dashboardPrefs=await settingsPost('/api/dashboard-preferences',{revision:dashboardPrefs.revision,colorScheme});
      apply(dashboardPrefs.colorScheme);
    });
  });
  render();
  return apply;
}
const applyScheme=bindTheme();

function renderTargetDetails(container,lines) {
  container.hidden=!lines.length;
  container.open=false;
  container.querySelector('ul').replaceChildren(...lines.map(line=>{
    const item=document.createElement('li');
    item.textContent=line;
    return item;
  }));
}

// A concurrent request is declined rather than reusing another action's review.
let confirmationPending = false;
function confirmReview(message,details=[],review) {
  if (confirmationPending) return Promise.resolve(false);
  confirmationPending = true;
  const dialog=get('shared-confirmation'), previous=document.activeElement;
  get('shared-confirmation-title').textContent=review?.title||'Review and confirm';
  dialog.classList.toggle('destructive',!!review?.destructive);
  get('shared-confirmation-accept').textContent=review?.destructive||review?.accept|| (review?'Apply changes':'Confirm');
  const scope=get('workspace-scope'),alternative=get('review-eligible');
  scope.hidden=!review?.scope;
  const resetScope=get('reset-scope');
  resetScope.hidden=!review?.resetGroups;
  resetScope.replaceChildren();
  if(review?.resetGroups){
    const legend=document.createElement('legend');legend.textContent='Choose what to reset';resetScope.append(legend);
    for(const group of review.resetGroups){
      const label=document.createElement('label'),checkbox=document.createElement('input'),text=document.createElement('span'),description=document.createElement('small');
      checkbox.type='checkbox';checkbox.value=group.id;checkbox.checked=true;
      text.textContent=group.label;description.textContent=group.items.join(' · ');text.append(description);
      label.append(checkbox,text);resetScope.append(label);
    }
  }
  alternative.hidden=!review?.allowEligible;
  const body=get('shared-confirmation-message');
  body.textContent=message;
  if(review?.warning){
    const warning=document.createElement('p');
    warning.textContent=review.warning;
    body.prepend(warning);
  }
  if(review?.categories){
    const list=document.createElement('ul');
    for(const category of review.categories){
      const item=document.createElement('li');
      item.textContent=category;
      list.append(item);
    }
    body.append(list);
  }
  if(review?.rows){
    const table=document.createElement('table');
    table.className='agent-changes';
    for(const [index,values] of [['Setting','Before','After'],...review.rows].entries()){
      const row=table.insertRow();
      for(const [column,value] of values.entries()){
        const cell=document.createElement(index&&column?'td':'th');
        if(!index||!column)cell.scope=index?'row':'col';
        cell.textContent=value;
        row.append(cell);
      }
    }
    body.prepend(table);
  }
  renderTargetDetails(get('review-targets'),details);
  return new Promise(resolve=>{
    let accepted=false;
    const finish=()=>{
      dialog.removeEventListener('close',finish);
      confirmationPending=false;
      if(previous?.isConnected && typeof previous.focus==='function') previous.focus();
      resolve(accepted);
    };
    const confirm=get('shared-confirmation-accept'),cancel=get('shared-confirmation-cancel');
    cancel.textContent=review?.cancel||'Cancel';
    cancel.hidden=!!review?.notice;
    confirm.disabled=false;
    scope.onchange=()=>{confirm.disabled=!scope.querySelector('input:checked:enabled');};
    if(!scope.hidden)scope.onchange();
    resetScope.onchange=()=>{confirm.disabled=!resetScope.querySelector('input:checked:enabled');};
    if(!resetScope.hidden)resetScope.onchange();
    alternative.onclick=()=>{accepted='eligible';dialog.close();};
    confirm.onclick=()=>{accepted=review?.resetGroups?[...resetScope.querySelectorAll('input:checked:enabled')].map(input=>input.value):true;dialog.close();};
    cancel.onclick=()=>dialog.close();
    dialog.addEventListener('close',finish);
    try { dialog.showModal(); (cancel.hidden?confirm:cancel).focus(); }
    catch { dialog.removeEventListener('close',finish);confirmationPending=false;resolve(false); }
  });
}
let selected;
let busy = false;
let herdrRunning = false;
let lastHerdrStatus = '';
let settings;
let dashboardPrefs, recentNoticeTasks=[];
let herdrConfigState = 'loading';
let activeTask = false;
let activityVisible = false;
let archivedView = false, currentTask, activityKey;
let taskRequest = 0, savedTaskReport, pendingTaskRead;
let taskEntries = [], historyTotal = 0, dashboardTaskKey, activeFolder = '';
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle:'medium', timeStyle:'short' });
const localTime = new Intl.DateTimeFormat(undefined, { timeStyle:'short' });
const goals = new Map();
const label = value => String(value ?? 'Unknown').replaceAll('_', ' ');
const ownerLink = /^#k=([A-Za-z0-9_-]{22})$/.exec(location.hash) || /^#owner=([a-f0-9]{64})$/.exec(location.hash);
let ownerKey = ownerLink?.[1] || '';
try {
  if (ownerKey) sessionStorage.setItem('multivision-owner', ownerKey);
  else ownerKey = sessionStorage.getItem('multivision-owner') || '';
} catch {}
if (ownerLink) window.history.replaceState(null, '', location.pathname + location.search);

let resetComplete=false;
async function read(url, options) {
  if(resetComplete)throw Error('The dashboard has closed.');
  const headers = { 'X-Herdr-Dashboard': '1', ...options?.headers };
  if (ownerKey) headers['X-MultiVision-Owner'] = ownerKey;
  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(body?.error || 'Herdr data is temporarily unavailable.'),{status:response.status});
  }
  if(options?.method==='POST')sharedReads.clear();
  return response.json();
}

// One owner per dashboard document. Share only concurrent, identical list reads.
// Never reuse a completed response or a pre-mutation request for a new load.
const sharedReads=new Map();
function sharedRead(url){
  if(sharedReads.has(url))return sharedReads.get(url);
  const options={cache:'no-store'};
  if(typeof AbortSignal!=='undefined'&&AbortSignal.timeout)options.signal=AbortSignal.timeout(20000);
  const pending=read(url,options).finally(()=>{
    if(sharedReads.get(url)===pending)sharedReads.delete(url);
  });
  sharedReads.set(url,pending);
  return pending;
}

let rolesLoadPending = false;
async function run(action, background = false) {
  if (busy) {
    if (!background) notify('Another dashboard action is running', 'info', 'Try again when it finishes.');
    return;
  }
  busy = true;
  syncApprovalControls();
  updateWorkflowActions();
  get('message').textContent = '';
  try { await action(); }
  catch (error) { notify('Dashboard action failed','error',error.message); }
  finally {
    busy = false;
    syncApprovalControls();
    updateWorkflowActions();
    if (rolesLoadPending) {
      rolesLoadPending = false;
      if (location.hash === '#agents' && !roleData) await run(loadRoles);
    }
  }
}

let resourceInventory;
function route() {
  hideToast();
  const pages = ['dashboard', 'workflow', 'configuration', 'agents', 'ai-connections'];
  const target = location.hash.slice(1);
  const page = pages.includes(target) ? target : 'dashboard';
  for (const id of pages) get(id).hidden = id !== page;
  resourceInventory?.syncVisibility();
  syncTaskView();
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === '#' + page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

const toast=get('toast');
const dismissToast=toast.querySelector('button');
let toastTimer;
function hideToast(){
  clearTimeout(toastTimer);
  toast.removeAttribute('data-open');
  dismissToast.disabled=true;
  toast.querySelector('strong').textContent='';
  toast.querySelector('span').textContent='';
}
dismissToast.disabled=true;
dismissToast.addEventListener('click',hideToast);

function notify(title,tone='success',detail=''){
  if(resetComplete)return;
  hideToast();
  const paths={success:'M8 12l3 3 5-6',info:'M12 16v-5m0-3v0',error:'M12 8v5m0 3v0'};
  toast.dataset.tone=tone;
  toast.querySelector('path').setAttribute('d',paths[tone]);
  toast.querySelector('strong').textContent=title;
  toast.querySelector('span').textContent=detail;
  toast.dataset.open='';
  dismissToast.disabled=false;
  toastTimer=setTimeout(hideToast,tone==='error'?12000:4500);
}

get('skip-nav').addEventListener('click', event => {
  event.preventDefault();
  get('main-content').focus();
});
function composeTask() {
  if (get('submit').hidden) return;
  showActivity(false);
  get('task-workspace').dataset.view = 'compose';
  get('goal').focus();
}
get('new-task').addEventListener('click', composeTask);
get('dashboard-new-task').addEventListener('click', event => {
  event.preventDefault();
  location.hash = 'workflow';
  route();
  composeTask();
});
get('back-to-tasks').addEventListener('click', () => {
  const fromTask = get('task-workspace').dataset.view === 'detail';
  get('task-workspace').dataset.view = 'list';
  const currentRow = get('tasks').querySelector('[aria-current="true"]');
  (fromTask ? currentRow || get('task-search') : get('new-task')).focus();
});

function showActivity(active, details = false) {
  activityVisible = active;
  get('conversation').hidden = active || details;
  get('task-details').hidden = !details;
  get('details-tab').setAttribute('aria-pressed', String(details));
  get('activity').hidden = !active;
  get('conversation-tab').setAttribute('aria-pressed', String(!active && !details));
  get('activity-tab').setAttribute('aria-pressed', String(active));
}

function markdownPreview(text) {
  const root = document.createElement('div');
  root.className = 'report-preview';
  const lines = String(text ?? '').split(/\r?\n/).map(line => {
    const match=/^\s*HERDR_ASSIGNMENT_RESULT [a-f0-9]{24}:\s*(\{.*\})\s*$/.exec(line);
    if(!match)return line;
    try {
      const result=JSON.parse(match[1]);
      if(!['completed','blocked','failed'].includes(result?.outcome)||!Array.isArray(result.requests))return line;
      const headline='Assignment: '+result.outcome[0].toUpperCase()+result.outcome.slice(1);
      const check=typeof result.qa?.passed==='boolean'?' · Checks: '+(result.qa.passed?'Passed':'Failed'):'';
      const requests=result.requests.filter(r=>typeof r?.reason==='string').map(r=>'Follow-up: '+r.reason);
      return [headline+check,...requests].join(' — ');
    }catch{return line;}
  });
  const inline = (node, value) => {
    const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|_([^_\n]+)_/g;
    let offset = 0;
    for (const match of value.matchAll(pattern)) {
      node.append(value.slice(offset, match.index));
      const part = document.createElement(match[1] ? 'code' : (match[2] || match[3]) ? 'strong' : 'em');
      part.textContent = match.slice(1).find(Boolean);
      node.append(part); offset = match.index + match[0].length;
    }
    node.append(value.slice(offset));
  };
  const append = (parent, tag, value) => { const node = document.createElement(tag); inline(node, value); parent.append(node); return node; };
  const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(value => value.trim().replace(/\\\|/g, '|'));
  const title = /^(#{1,6})\s+(.+?)\s*#*$/;
  const item = /^\s*([-+*]|\d+[.)]|\u2022)\s+(.+)$/;
  const fence = /^\s*(`{3,}|~{3,})/;
  const divider = /^(\s*[-*_])\1{2,}\s*$|^\s*(?:-\s*){3,}$/;
  const tableAt = i => {
    if (!lines[i]?.includes('|') || !lines[i + 1]?.includes('|')) return false;
    const header = cells(lines[i]), columns = cells(lines[i + 1]);
    return header.length === columns.length && columns.every(value => /^:?-{3,}:?$/.test(value));
  };
  let transcriptRole = null;
  for (let i = 0; i < lines.length;) {
    const line = lines[i], code = line.match(fence), heading = line.match(title), entry = line.match(item);
    if (!line.trim()) { i++; continue; }
    if (code) {
      const marker = code[1], block = []; i++;
      while (i < lines.length && !new RegExp('^\\s*' + marker[0] + '{' + marker.length + ',}\\s*$').test(lines[i])) block.push(lines[i++]);
      if (i < lines.length) i++;
      const pre = document.createElement('pre'), content = document.createElement('code');
      content.textContent = block.join('\n'); pre.append(content);
      if (transcriptRole && /^(?:text|console|terminal)$/i.test(line.trim().slice(marker.length).trim())) {
        const section = document.createElement('details'), summary = document.createElement('summary');
        section.className = 'terminal-transcript';
        section.dataset.transcriptRole = transcriptRole;
        summary.textContent = 'Open ' + transcriptRole.toUpperCase() + ' terminal transcript';
        pre.setAttribute('role', 'region');
        pre.setAttribute('aria-label', transcriptRole.toUpperCase() + ' captured terminal output');
        pre.tabIndex = 0;
        section.append(summary, pre); root.append(section);
      } else root.append(pre);
      transcriptRole = null;
    } else if (heading) {
      const agent = heading[1]==='##' && heading[2].match(/^(?:([a-z][a-z0-9_-]*)\s+\(hso[a-z0-9_-]+\)|Released specialist:\s*([a-z][a-z0-9_-]*))$/i);
      transcriptRole = agent ? agent[1] || agent[2] : null;
      append(root, 'h' + Math.min(6, heading[1].length + 1), heading[2]); i++;
    } else if (tableAt(i)) {
      const columns = cells(line); i += 2;
      const wrap = document.createElement('div'); wrap.className = 'report-table';
      const table = document.createElement('table'), header = table.createTHead().insertRow(), body = table.createTBody();
      columns.forEach(value => { const th = append(header, 'th', value); th.scope = 'col'; });
      while (i < lines.length && lines[i].includes('|') && cells(lines[i]).length === columns.length) {
        const row = body.insertRow(); cells(lines[i++]).forEach(value => append(row, 'td', value));
      }
      wrap.append(table); root.append(wrap);
    } else if (entry) {
      const ordered = /^\d/.test(entry[1]); const list = document.createElement(ordered ? 'ol' : 'ul');
      if (ordered) list.start = Number.parseInt(entry[1], 10);
      while (i < lines.length) {
        const next = lines[i].match(item); if (!next || /^\d/.test(next[1]) !== ordered) break;
        append(list, 'li', next[2]); i++;
      }
      root.append(list);
    } else if (divider.test(line)) { root.append(document.createElement('hr')); i++; }
    else {
      const paragraph = [line]; i++;
      while (i < lines.length && lines[i].trim() && !title.test(lines[i]) && !item.test(lines[i]) && !fence.test(lines[i]) && !divider.test(lines[i]) && !tableAt(i)) paragraph.push(lines[i++]);
      append(root, 'p', paragraph.join('\n'));
    }
  }
  return root;
}

let conversationKey, conversationText;
const transcriptWindow = get('messages');
function updateConversationControls() {
  const overflow = transcriptWindow.clientHeight > 0 && transcriptWindow.scrollHeight > transcriptWindow.clientHeight + 1;
  get('conversation-tools').hidden = !overflow;
  transcriptWindow.tabIndex = overflow ? 0 : -1;
  for (const table of transcriptWindow.querySelectorAll('.report-table')) {
    const wide = table.clientWidth > 0 && table.scrollWidth > table.clientWidth + 1;
    table.tabIndex = wide ? 0 : -1;
    if (wide) { table.setAttribute('role', 'region'); table.setAttribute('aria-label', 'Scrollable report table'); }
    else { table.removeAttribute('role'); table.removeAttribute('aria-label'); }
  }
}
function renderConversation(id, messages) {
  const text = JSON.stringify(messages);
  if (conversationKey === id && conversationText === text) return;
  const sameTask = conversationKey === id, top = transcriptWindow.scrollTop;
  const atEnd = sameTask && transcriptWindow.clientHeight > 0 && transcriptWindow.scrollHeight > transcriptWindow.clientHeight &&
    transcriptWindow.scrollHeight - transcriptWindow.clientHeight - top < 12;
  const expanded = new Set(sameTask ? [...transcriptWindow.querySelectorAll('.terminal-transcript[open]')].map(section=>section.dataset.transcriptRole) : []);
  transcriptWindow.replaceChildren();
  for (const message of messages) addOutput('messages', message.title, message.body, message.markdown);
  for (const section of transcriptWindow.querySelectorAll('.terminal-transcript')) section.open = expanded.has(section.dataset.transcriptRole);
  conversationKey = id; conversationText = text;
  transcriptWindow.scrollTop = atEnd ? transcriptWindow.scrollHeight : sameTask ? top : 0;
  updateConversationControls();
}
new ResizeObserver(updateConversationControls).observe(transcriptWindow);
get('conversation-end').addEventListener('click', () => {
  transcriptWindow.focus({ preventScroll: true });
  transcriptWindow.scrollTop = transcriptWindow.scrollHeight;
});

function addOutput(container, title, text, markdown = false) {
  const article = document.createElement('article');
  const heading = document.createElement('strong');
  heading.textContent = title;
  const body = markdown ? markdownPreview(text) : document.createElement('pre');
  if (!markdown) body.textContent = text;
  article.append(heading, body);
  get(container).append(article);
  return article;
}

const canShowHerdr=()=>herdrConfigState==='ready'&&settings?.canOpenHerdr===true;
function showHerdrAvailability(){
  get('overview-teams').hidden=get('refresh-team-recovery').disabled=!canShowHerdr();
  resourceInventory?.syncVisibility();
  const detail=herdrConfigState==='loading'?'Checking dashboard access…':herdrConfigState==='failed'?
    'Dashboard access could not be checked. Refresh the connection in Settings.':canShowHerdr()?'':
    settings?.herdrTabUnavailable==='windows_required'?'Opening a Herdr tab requires Windows.':
    'Open the normal owner dashboard to show the Herdr tab.';
  const unavailable=herdrConfigState==='ready'&&!canShowHerdr();
  for(const id of ['dashboard-open-herdr','open-herdr'])get(id).hidden=unavailable;
  for(const id of ['dashboard-herdr-feedback','workflow-herdr-feedback'])get(id).textContent=unavailable?'':detail;
  get('settings-herdr-feedback').textContent=detail;
  updateWorkflowActions();
}

function updateWorkflowActions() {
  get('settings-check-herdr').disabled = busy || !(settings?.canRunDiagnostics || settings?.canUseSettings);
  get('settings-start-herdr').hidden = herdrRunning;
  get('settings-start-herdr').disabled = busy || settings?.canStartHerdr !== true;
  get('settings-open-herdr').classList.toggle('primary', herdrRunning && canShowHerdr());
  get('check-cli-hooks').disabled = busy || settings?.canCheckCliHooks !== true;
  for(const id of ['setup-connect-codex','setup-disconnect-codex','setup-project-submit'])
    get(id).disabled = busy || herdrConfigState!=='ready' || settings?.canReviewSetup!==true;
  const archive = get('archive-task');
  archive.hidden = !settings?.canArchiveTasks || !(currentTask?.dashboard?.archived || currentTask?.dashboard?.can_archive);
  archive.disabled = busy;
  archive.textContent = currentTask?.dashboard?.archived ? 'Restore to Recent' : 'Remove from Tasks';
  if(get('remove-all-tasks'))get('remove-all-tasks').hidden=!settings?.canArchiveTasks||archivedView;
  for (const id of ['open-herdr','dashboard-open-herdr','settings-open-herdr']) {
    get(id).disabled = busy || !canShowHerdr();
  }
  get('review-in-herdr').disabled = busy || !canShowHerdr();
  get('actions').hidden = !currentTask;
  get('live').textContent = currentTask?.dashboard?.in_project===false?'Refresh recorded activity':'Refresh activity';
  get('live').disabled = busy;
  for (const id of ['recent-tasks','archived-tasks','refresh']) get(id).disabled = busy;
}

function clearWorkflowTask() {
  showActivity(false);
  get('details-tab').disabled = true;
  taskRequest++; pendingTaskRead = undefined;
  savedTaskReport = undefined;
  get('task-report-disclosure').open = false;
  selected = undefined; currentTask = undefined; activeTask = false; activityKey = undefined;
  if (get('task-workspace').dataset.view === 'detail') get('task-workspace').dataset.view = 'list';
  get('workflow-attention').hidden = true;
  get('workflow-task-header').hidden = true;
  get('task-overview').hidden = true;
  renderReviewedWorkflow(null);
  get('summary').textContent = 'Select a task to see its progress.';
  get('output').replaceChildren();
  get('conversation-empty').hidden = false;
  renderConversation(null, []);
  updateWorkflowActions();
}

const workflowPhaseNames = {
  opencode:'OpenCode', codex:'Codex', qa:'QA', cto:'CTO',
  waiting_for_approval:'Waiting for approval', blocked:'Waiting for input', idle:'Idle',
  working:'Working', starting:'Starting', done:'Done', exit_verified:'Exit verified',
  completed:'Completed', not_reserved:'Not allocated', running:'Running', released:'Released',
  unavailable:'Unavailable', not_registered:'Not registered', identity_mismatch:'Could not verify identity'
};
const phaseName = value => Object.hasOwn(workflowPhaseNames,value) ? workflowPhaseNames[value] :
  (value ? label(value).replace(/^./, char => char.toUpperCase()) : 'No status yet');

function activitySection(title, parent = get('output')) {
  const section = document.createElement('section'), heading = document.createElement('h3');
  section.className = 'workflow-activity-section'; heading.textContent = title; section.append(heading);
  parent.append(section); return section;
}
function addActivityRows(section, items) {
  const list = document.createElement('ul');
  list.className = 'workflow-activity-rows';
  for (const { name, status, note, workingNow } of items) {
    const row = document.createElement('li'), heading = document.createElement('strong');
    if (workingNow) row.className = 'working-now';
    heading.textContent = name;
    row.append(heading);
    if (status) { const badge = document.createElement('span'); badge.className = 'task-state'; badge.textContent = status; badge.dataset.tone = ['Passed','Completed','Exit verified'].includes(status) ? 'complete' : ['Failed','Blocked','Waiting for input','Waiting for approval','Invalidated'].includes(status) ? 'attention' : 'neutral'; row.append(badge); }
    if (note) { const text = document.createElement('span'); text.className = 'muted'; text.textContent = note; row.append(text); }
    list.append(row);
  }
  section.append(list);
}

function taskAttentionText(attention) {
  if (attention?.kind === 'owner_review') return 'Action needed: owner review';
  if (attention?.kind !== 'terminal_input') return '';
  return 'Action needed: ' + attention.roles.map(role => role === 'ceo' ? 'CEO' : phaseName(role)).join(', ');
}
function taskTitle(goal) {
  const topic = (goal || '').trim().split(/\r?\n|(?<=[.!?])\s+/)[0].replace(/\s+/g,' ');
  if (!topic) return 'Untitled task';
  if (topic.length <= 64) return topic;
  return topic.slice(0,63).replace(/\s+\S*$/, '').trimEnd() + '…';
}
function activityModel(task) {
  const monitoring = task.monitoring || {};
  const members = new Map();
  const ceoStatus=task.dashboard?.ceo_status;
  const terminal=['reported','completed','failed','cancelled','incomplete'].includes(task.state ?? task.status);
  if (task.dashboard?.ceo_dispatched || ceoStatus) members.set('ceo',{
    role:'ceo',harness:task.dashboard?.ceo_runtime,
    recorded_status:ceoStatus || (terminal?'unknown':'dispatched')
  });
  for (const agent of monitoring.roles || []) {
    if (agent.recorded_status || agent.attempt_count || agent.current_report_read || agent.allocation==='released')
      members.set(agent.role,agent);
  }
  if (members.has('ceo') && ceoStatus) members.set('ceo',{...members.get('ceo'),recorded_status:ceoStatus});
  else if (terminal && members.get('ceo')?.recorded_status==='dispatched') members.set('ceo',{...members.get('ceo'),recorded_status:'unknown'});
  if (monitoring.active && monitoring.live?.status==='observed') {
    for (const agent of monitoring.live.agents || []) {
      if (agent.live_status==='unallocated') continue;
      members.set(agent.role,{...members.get(agent.role),...agent});
    }
  }
  const agents = Array.from(members.values(),agent=>({...agent,workingNow:
    monitoring.active===true && monitoring.live?.status==='observed' && agent.live_status==='working'}));
  agents.sort((a,b)=>Number(b.workingNow)-Number(a.workingNow));
  const milestones = (task.milestones?.rows || []).filter(row=>{
    if (['excluded','not_required'].includes(row.status)) return false;
    const role = row.id==='git_handoff' ? 'engineer' :
      ['qa_baseline','qa_execution'].includes(row.id) ? 'qa' : row.role;
    return !role || ['owner','orchestrator'].includes(role) || members.has(role);
  });
  return {agents,milestones};
}
function renderTaskActivity(task) {
  const monitoring = task.monitoring || {}, sample = monitoring.live;
  const timeline = monitoring.timeline?.events || [];
  const {agents,milestones} = activityModel(task);
  const { progress } = monitoring;
  const fingerprint = JSON.stringify([task.task_id, monitoring.active, milestones,
    agents.map(({role,harness,phase,live_status,recorded_status,allocation,action})=>[role,harness,phase,live_status,recorded_status,allocation,action]),
    timeline, sample?.status, sample?.note, progress]);
  const time = new Date(sample?.observed_at || '');
  const source = sample?.status === 'observed' ? 'Live observation' :
    sample ? 'Live observation unavailable · showing recorded activity' : 'Recorded activity';
  const summary = source + (sample && Number.isFinite(time.valueOf()) ? ' · checked ' + localTime.format(time) : '');
  if (get('summary').textContent !== summary) get('summary').textContent = summary;
  if (activityKey === fingerprint) return;
  activityKey = fingerprint;
  get('output').replaceChildren();
  get('task-check-details').replaceChildren();

  const team = activitySection('Team');
  team.classList.add('task-participants');
  if (agents.length) addActivityRows(team, agents.map(agent => {
    const liveStatus = sample?.status === 'observed' && agent.live_status;
    const source = liveStatus ? 'Live status' : agent.recorded_status ? 'Recorded status' :
      agent.phase ? 'Recorded phase' : agent.allocation ? 'Allocation' : '';
    return {
      name: agent.role === 'ceo' ? 'CEO' : phaseName(agent.role),
      workingNow:agent.workingNow,
      status: agent.workingNow ? 'Working now' : phaseName(liveStatus || agent.recorded_status || agent.phase || agent.allocation),
      note: [agent.harness && phaseName(agent.harness), source, agent.action].filter(Boolean).join(' · ')
    };
  }));
  else { const empty = document.createElement('p'); empty.className = 'muted'; empty.textContent = 'No agent activity has been recorded for this task yet.'; team.append(empty); }
  if (sample?.note && sample.status!=='observed') { const note = document.createElement('p'); note.className = 'muted'; note.textContent = sample.note; team.append(note); }
  const eventNames = {
    cancellation_requested:'Cancellation requested',lifecycle_pending:'Worker action pending',
    retry_started:'Retry started',assignment_started:'Assignment started',assignment_report_recorded:'Worker report saved',
    assignment_evidence_superseded:'Earlier evidence superseded',release_requested:'Worker release requested',
    exit_requested:'Worker exit requested',exit_verified:'Worker exit verified'
  };
  const events = timeline.filter(event => Object.hasOwn(eventNames,event.type)).slice(-5).reverse();
  if (events.length) {
    const recent = activitySection('Recent events');
    addActivityRows(recent, events.map(event => {
      const at = new Date(event.at);
      return {name:eventNames[event.type],status:event.outcome ? phaseName(event.outcome) : null,
        note:[event.role === 'ceo' ? 'CEO' : event.role && phaseName(event.role), Number.isFinite(at.valueOf()) && dateTime.format(at)].filter(Boolean).join(' · ')};
    }));
  }
  if (milestones.length) {
    const checks = activitySection('Capability milestones',get('task-check-details'));
    if (progress?.total_required > 0) {
      const counts = document.createElement('p'); counts.className = 'muted';
      counts.textContent = progress.passed_required + ' of ' + progress.total_required + ' required checks passed';
      checks.append(counts);
    }
    addActivityRows(checks, milestones.map(row => ({name:row.label,status:row.status==='blocked'?'Blocked':phaseName(row.status)})));
  }
}

function openTask(id) {
  if (pendingTaskRead?.id === id) return pendingTaskRead.promise;
  const pending = {id};
  pendingTaskRead = pending;
  pending.promise = readSelectedTask(id).finally(() => {
    if (pendingTaskRead === pending) pendingTaskRead = undefined;
  });
  return pending.promise;
}

function liveEligible(task) {
  const state = task?.state ?? task?.status;
  return !archivedView && task?.dashboard?.in_project !== false &&
    (['starting','running','awaiting_report','needs_attention','blocked'].includes(state) ||
      task?.monitoring?.active === true && state !== 'queued');
}

async function readSelectedTask(id) {
  const request = ++taskRequest, listedTasks=taskEntries;
  const previous = selected === id ? currentTask?.monitoring?.live : undefined;
  const lastSuccess = previous?.status === 'observed' ? previous.observed_at : previous?.last_success_at;
  const taskUrl = '/api/tasks/' + id;
  const live = liveEligible(selected === id && currentTask ? currentTask : taskEntries.find(row => row.task_id === id));
  let task;
  try {
    task = await read(taskUrl + (live ? '?live=1' : ''));
    if (request !== taskRequest) return false;
    if (!live && liveEligible(task)) {
      try { task = await read(taskUrl + '?live=1'); }
      catch { task = {...task,monitoring:{...task.monitoring,live:{status:'unavailable',last_success_at:lastSuccess}}}; }
    }
  }
  catch (error) {
    if (request !== taskRequest) return false;
    if (!live) throw error;
    try {
      task = await read(taskUrl);
      task = {...task,monitoring:{...task.monitoring,live:{status:'unavailable',last_success_at:lastSuccess}}};
    } catch {
      if (request !== taskRequest) return false;
      if (selected === id && currentTask?.monitoring?.active) {
        currentTask = {...currentTask,monitoring:{...currentTask.monitoring,live:{status:'unavailable',last_success_at:lastSuccess}}};
        renderTaskActivity(currentTask);
        renderTaskOverview(currentTask);
      }
      throw error;
    }
  }
  if (request !== taskRequest) return false;
  const sameTask = selected === id;
  if (!sameTask) {
    savedTaskReport = undefined;
    get('task-report-disclosure').open = false;
    get('task-copy-feedback').textContent = '';
  }
  if (task.monitoring?.live && task.monitoring.live.status !== 'observed' && lastSuccess)
    task.monitoring.live = {...task.monitoring.live,last_success_at:lastSuccess};
  activeTask = task.monitoring?.active === true;
  selected = id;
  currentTask = task;
  get('workflow-task-header').hidden = false;
  get('task-overview').hidden = false;
  const goal = task.dashboard?.goal || goals.get(id);
  get('workflow-task-id').textContent = taskTitle(goal);
  get('detail-goal').textContent = goal || 'Not recorded';
  get('details-tab').disabled = false;
  get('detail-id').textContent = id;
  get('workflow-task-meta').textContent = task.dashboard?.project_label ? taskProjectText(task.dashboard) : task.project || 'Not recorded';
  get('detail-directory').textContent = task.dashboard?.working_directory || 'Not recorded';
  const created = new Date(task.created_at || '');
  get('detail-created').textContent = Number.isFinite(created.valueOf()) ? dateTime.format(created) : 'Not recorded';
  const details=get('detail-task-milestones');
  if(details){
    const labels={task_registered:'Accepted',task_started:'Started',task_settled:'Finished'};
    details.replaceChildren();
    for(const event of task.monitoring?.timeline?.events||[]){
      if(!Object.hasOwn(labels,event.type))continue;
      const row=document.createElement('li'),at=new Date(event.at);
      row.textContent=labels[event.type]+(Number.isFinite(at.valueOf())?' · '+dateTime.format(at):'');
      details.append(row);
    }
    if(!details.childElementCount)details.textContent='Not recorded';
  }
  const plan = (task.monitoring?.roles || []).filter(a=>a.harness).map(a=>phaseName(a.role)+' · '+phaseName(a.harness));
  if (task.dashboard?.ceo_runtime) plan.unshift('CEO · '+phaseName(task.dashboard.ceo_runtime));
  get('detail-runtime').textContent = plan.join('\n') || 'Not recorded';
  get('detail-mode').hidden = !task.dashboard?.folder_edit;
  get('detail-reason').textContent = task.reason || '';
  get('detail-reason').parentElement.hidden = !task.reason;
  const status = get('workflow-task-state');
  setTaskText(status, taskStateLabel(task));
  status.dataset.tone = taskTone(task);
  renderTaskOverview(task);
  renderReviewedWorkflow(task.workflow);
  const attention = task.dashboard?.attention;
  const notice = get('workflow-attention');
  const terminalInput = attention?.kind === 'terminal_input' || Boolean(task.monitoring?.active && (
    task.monitoring.blockers?.some(item => item.code === 'owner_approval_required') ||
    (task.monitoring.live?.status === 'observed' && task.monitoring.live.agents?.some(agent => agent.live_status === 'blocked'))));
  const noticeText = terminalInput
    ? [attention?.kind === 'terminal_input' && taskAttentionText(attention), 'Review the pending prompt in the agent’s Herdr terminal.'].filter(Boolean).join(' · ')
    : attention?.kind === 'owner_review' ? 'Owner review is required. Open Agent activity to check the task details.' :
      task.owner_action_required ? 'Review the saved report and required checks.' :
        '';
  const noticeCopy = get('workflow-attention-text');
  if (noticeCopy.textContent !== (noticeText || '')) noticeCopy.textContent = noticeText || '';
  notice.hidden = !noticeText;
  notice.dataset.tone = taskTone(task);
  get('review-in-herdr').hidden = !terminalInput || !canShowHerdr() || task.dashboard?.in_project === false;
  updateWorkflowActions();
  for (const button of get('tasks').querySelectorAll('button')) {
    button.setAttribute('aria-current', String(button.dataset.id === id));
    if (button.dataset.id !== id || !task.dashboard || listedTasks!==taskEntries) continue;
    const state = button.querySelector('.task-state');
    if (state) {
      state.textContent = taskBadgeLabel(task);
      button.setAttribute('aria-label',taskAccessibleName(goal,task));
      state.dataset.tone = taskTone(task);
      const workflowProgressLabel = button.querySelector('.reviewed-workflow-progress');
      if (workflowProgressLabel && task.workflow) setTaskText(workflowProgressLabel, workflowProgress(task.workflow));
    }
  }
  renderTaskActivity(task);
  get('conversation-empty').hidden = true;
  renderConversation(id, goal ? [{title:'You',body:goal}] : []);
  if (savedTaskReport?.path !== task.report_path) savedTaskReport = undefined;
  renderSavedTaskReport(task.report_path ? 'Checking saved report.' : 'No saved report yet.');
  if (task.report_path) {
    try {
      const report = await read('/api/tasks/' + id + '/report');
      if (request !== taskRequest) return false;
      if (report.report_available) savedTaskReport = {path:task.report_path,text:report.report_excerpt};
      else savedTaskReport = undefined;
      renderSavedTaskReport('No saved report yet.');
    } catch {
      if (request !== taskRequest) return false;
      renderSavedTaskReport('Could not load the saved report. Refresh activity to check again.');
    }
  }
  return true;
}

let reviewedWorkflowKey;

function workflowProgress(workflow) {
  return Number.isInteger(workflow?.completed_steps) && Number.isInteger(workflow?.total_steps)
    ? workflow.completed_steps + ' of ' + workflow.total_steps + ' steps'
    : 'Step count unavailable';
}

function renderReviewedWorkflow(workflow) {
  const card = get('reviewed-workflow');
  if (!workflow) {
    card.hidden = true;
    card.replaceChildren();
    reviewedWorkflowKey = undefined;
    return;
  }

  const key = JSON.stringify(workflow);
  card.hidden = false;
  if (key === reviewedWorkflowKey) return;
  reviewedWorkflowKey = key;

  const heading = document.createElement('h3');
  heading.textContent = 'Reviewed workflow';

  const progress = document.createElement('p');
  let status = phaseName(workflow.status);
  if (workflow.completion_verified === true) {
    status = 'Verified';
  } else if (workflow.status === 'awaiting_final_verification' ||
      (workflow.graph_status === 'completed' && workflow.status === 'completed')) {
    status = 'Awaiting final verification';
  }
  progress.textContent = [
    workflowProgress(workflow),
    status,
    workflow.cleanup_pending && 'Cleanup pending',
    workflow.requires_owner_review && 'Owner review required',
    workflow.recovery_status && 'Recovery: ' + phaseName(workflow.recovery_status)
  ].filter(Boolean).join(' · ');

  const parts = [heading, progress];
  if (workflow.notice) {
    const notice = document.createElement('p');
    notice.textContent = workflow.notice;
    parts.push(notice);
  }

  const list = document.createElement('ol');
  list.className = 'reviewed-workflow-steps';
  for (const step of workflow.steps || []) {
    const item = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = (step.goal || step.id || 'Step') +
      (step.goal && step.id ? ' (' + step.id + ')' : '');

    const state = document.createElement('span');
    state.className = 'task-state';
    state.dataset.tone = step.status === 'succeeded' ? 'complete' :
      ['uncertain', 'failed', 'blocked'].includes(step.status) ? 'attention' :
      'neutral';
    state.textContent = phaseName(step.status);

    const detail = document.createElement('p');
    const names = (step.eligible_agents || [])
      .map(agent => agent.name || agent.id).filter(Boolean);
    detail.textContent = [
      step.capability && 'Capability: ' + step.capability,
      step.agent_name || step.agent_id
        ? 'Assigned: ' + (step.agent_name || step.agent_id)
        : names.length ? 'Eligible: ' + names.join(', ') : '',
      step.depends_on?.length
        ? 'Depends on: ' + step.depends_on.join(', ')
        : 'No dependencies',
      step.reason
    ].filter(Boolean).join(' · ');

    item.append(title, state, detail);
    list.append(item);
  }
  parts.push(list);
  card.replaceChildren(...parts);
}

function setTaskText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function renderTaskOverview(task) {
  const state = task.state ?? task.status;
  const reason = task.reason || '';
  const reserved = !task.monitoring?.active && /folder remains reserved|reservation retained|occupying the checkout|team remains blocked/i.test(reason);
  setTaskText(get('task-overview-reason'), reason.length > 145 ? reason.slice(0,142).trimEnd()+'…' : reason);
  get('task-overview-reason').hidden = !reason;
  get('task-review-reservation').hidden = !reserved || !canShowHerdr();
  const next = task.workflow?.recovery_status || task.workflow?.cleanup_pending
    ? 'Inspect the saved workflow and its existing resources.'
    : reserved ? 'Check the reservation before retrying.' :
    task.dashboard?.attention?.kind === 'terminal_input' ? 'Review the pending prompt in Herdr.' :
    task.owner_action_required || task.dashboard?.attention?.kind === 'owner_review' ? 'Review the saved evidence and required checks.' :
    ['failed','blocked','needs_attention'].includes(state) ? 'Check the task message before trying again.' :
    '';
  setTaskText(get('task-overview-next'), next);
  get('task-overview-next').hidden = !next;
  const sample = task.monitoring?.live;
  const stamp = new Date(sample?.observed_at || '');
  const last = new Date(sample?.last_success_at || '');
  const priorCheck = Number.isFinite(last.valueOf()) ? ' · last live check ' + dateTime.format(last) : '';
  const liveLabel = !task.monitoring?.active || task.dashboard?.in_project === false || task.state === 'queued' ||
    sample?.status === 'historical_or_not_started' ? 'Recorded task' :
    sample?.status === 'observed' ? 'Live · checked ' + (Number.isFinite(stamp.valueOf()) ? dateTime.format(stamp) : 'time unavailable') :
    sample ? (sample.status === 'state_changed' ? 'Live status changed · showing recorded activity' : 'Live unavailable · showing recorded activity') + priorCheck :
    'Waiting for live status';
  setTaskText(get('task-overview-live'), liveLabel);
}

let renderedTaskReport;
function renderSavedTaskReport(fallback) {
  const disclosure = get('task-report-disclosure');
  disclosure.hidden = !savedTaskReport;
  get('task-open-report').hidden = !savedTaskReport;
  setTaskText(get('task-overview-report'), savedTaskReport ? 'Saved report available.' : fallback);
  if (renderedTaskReport === savedTaskReport?.text) return;
  renderedTaskReport = savedTaskReport?.text;
  get('task-saved-report').replaceChildren(...(savedTaskReport ? [markdownPreview(savedTaskReport.text)] : []));
}

function taskBadgeLabel(task) {
  const state=task.state??task.status;
  if(['failed','cancelled','incomplete','needs_review','needs_attention','blocked'].includes(state)){
    return state==='needs_review'?'Needs Review':phaseName(state);
  }
  const attention=task.dashboard?.attention??task.attention;
  if(attention?.kind==='terminal_input')return 'Input needed';
  if(attention?.kind==='owner_review'||task.owner_action_required)return 'Needs Review';
  if(task.waiting_for_response)return 'Waiting for reply';
  return taskStateLabel(task);
}
function taskAccessibleName(goal,task) {
  return [
    goal || 'Untitled task',
    taskBadgeLabel(task),
    taskAttentionText(task.dashboard?.attention ?? task.attention),
    (task.workflow_summary || task.workflow) && workflowProgress(task.workflow_summary || task.workflow)
  ].filter(Boolean).join(', ');
}
function taskStateLabel(task) {
  if (task.waiting_for_response) return 'Waiting for agent response';
  if (task.owner_action_required) return 'Needs Review';
  const state = task.state ?? task.status;
  if (state === 'needs_review') return 'Needs Review';
  if (state === 'completed' || state === 'reported') return 'Completed';
  return phaseName(state);
}

async function selectTask(id) {
  if (id !== selected) renderReviewedWorkflow(null);
  if (!await openTask(id)) return;
  get('task-workspace').dataset.view = 'detail';
  get('workflow-task-id').focus();
}

function taskTone(task) {
  const state = task.state ?? task.status;
  if (state === 'failed') return 'failed';
  if (task.attention || task.dashboard?.attention || task.owner_action_required ||
      ['blocked', 'needs_attention', 'needs_review'].includes(state)) return 'attention';
  if (['completed', 'reported'].includes(state)) return 'complete';
  if (['starting', 'running', 'awaiting_report', 'queued'].includes(state)) return 'active';
  return 'neutral';
}

function taskProjectText(task) {
  return task.one_off ? String(task.project_label || 'Folder').replace(/^Current folder: /i, '').replace(/\s*\(\s*one\s*-\s*off\s*\)\s*$/i, '') : task.project_label;
}
function taskProjectLabel(task) {
  const text = document.createElement('span');
  text.className = 'task-project';
  text.textContent = taskProjectText(task);
  return text;
}
function renderTaskCounts(summary) {
  if (!summary) return;
  const values = {'in-progress':summary.in_progress,attention:summary.needs_attention,
    completed:summary.completed,failed:summary.failed,started:summary.started};
  for (const [key, value] of Object.entries(values)) get('task-count-' + key).textContent = value.toLocaleString();
  get('task-count-queued').textContent = summary.queued ? summary.queued.toLocaleString() + ' queued' : '';
  get('task-count-attention').closest('.task-counter').dataset.action = String(summary.needs_attention > 0);
  get('task-overview-note').textContent = settings?.allProjectHistory
    ? 'All folders, excluding archived tasks.'
    : 'This project, excluding archived tasks.';
  get('task-overview-title').closest('section').hidden = false;
}
function renderDashboardTasks(tasks) {
  recentNoticeTasks=tasks;
  renderDashboardNotices();
  const list = get('home-task-list');
  const rank = { attention: 0, active: 1 };
  const recent = [...tasks].sort((a, b) => (rank[taskTone(a)] ?? 2) - (rank[taskTone(b)] ?? 2)).slice(0, 6);
  const attentionCount = tasks.filter(task => taskTone(task) === 'attention').length;
  const notice = get('home-attention-note');
  notice.hidden = !attentionCount;
  notice.textContent = attentionCount + (attentionCount === 1 ? ' recent task needs attention' : ' recent tasks need attention');
  const key = JSON.stringify(recent);
  if (key === dashboardTaskKey) return;
  dashboardTaskKey = key;
  const focusedId = document.activeElement && list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  list.replaceChildren();
  get('home-task-empty').hidden = tasks.length > 0;
  get('home-task-empty').textContent = settings?.canSubmit ? 'No recent tasks. Create a task to get started.' : 'No recent tasks in this workspace.';
  for (const task of recent) {
    const entry = document.createElement('li'), button = document.createElement('button');
    const item = document.createElement('span'), id = document.createElement('span'), status = document.createElement('span');
    item.className = 'home-task-meta';
    id.className = 'task-title';
    id.textContent = taskTitle(task.goal_preview);
    item.append(id);
    if (task.project_label) item.append(taskProjectLabel(task));
    const created = new Date(task.created_at);
    if (Number.isFinite(created.valueOf())) {
      const stamp = document.createElement('time');
      stamp.dateTime = created.toISOString();
      stamp.textContent = dateTime.format(created);
      item.append(stamp);
    }
    status.className = 'task-state';
    status.textContent = taskBadgeLabel(task);
    status.dataset.tone = taskTone(task);
    button.type = 'button';
    button.dataset.id = task.task_id;
    button.append(item, status);
    button.addEventListener('click', () => {
      run(async () => {
        // Set the requested scope before routing so navigation never reads the old filter.
        const previousFolder=activeFolder;
        const reset=previousFolder||archivedView;
        if(reset){activeFolder='';get('task-folder').value='';}
        const recent=reset&&changeHistoryView(false);
        location.hash = 'workflow';
        route();
        if(recent){
          try{await recent;}
          catch(error){activeFolder=previousFolder;get('task-folder').value=previousFolder;throw error;}
        }
        showActivity(taskTone(task) === 'attention');
        await selectTask(task.task_id);
      });
    });
    entry.append(button);
    list.append(entry);
    if (button.dataset.id === focusedId) button.focus({ preventScroll: true });
  }
}
function renderFolderOptions(folders, selectedFolder){
  const control=get('task-folder');
  const list=Array.isArray(folders)?folders:[];
  const repeated=new Map();
  for(const folder of list)repeated.set(folder.label,(repeated.get(folder.label)||0)+1);
  const options=list.map(folder=>{
    const option=new Option(repeated.get(folder.label)>1?folder.label+' ('+folder.directory+')':folder.label,folder.id);
    option.title=folder.directory;
    return option;
  });
  control.replaceChildren(new Option('All folders',''),...options);
  control.value=list.some(folder=>folder.id===selectedFolder)?selectedFolder:'';
  control.disabled=!list.length;
  control.hidden=get('task-folder-label').hidden=!settings?.allProjectHistory;
}

let historyRequest=0,historyPage='',historyReady=false,historyForeground=false,folderKey;
function invalidateTaskHistory(){
  ++historyRequest;
  for(const url of sharedReads.keys())if(url==='/api/tasks'||url.startsWith('/api/tasks?'))sharedReads.delete(url);
}
function readHistory(archived,folder){
  const query=new URLSearchParams();
  if(archived)query.set('archived','1');
  if(folder)query.set('folder',folder);
  return sharedRead('/api/tasks'+(query.size?'?'+query:''));
}

async function loadTaskHistory(background=false) {
  if(background&&historyForeground)return;
  if(!background)historyForeground=true;
  const request=++historyRequest,overview=background&&historyPage==='dashboard';
  const archived=overview?false:archivedView;
  let folder=overview?'':activeFolder;
  try{
    let result=await readHistory(archived,folder);
    if(request!==historyRequest)return;
    if(!background&&folder&&!result.folders?.some(f=>f.id===folder)){
      result=await readHistory(archived,'');
      if(request!==historyRequest)return;
      activeFolder=folder='';
    }
    // Only an unfiltered, recent snapshot can populate both views.
    if(!archived&&!folder){
      renderTaskCounts(result.summary);
      renderDashboardTasks(result.tasks);
    }
    if(archived!==archivedView||folder!==activeFolder)return;
    const options=JSON.stringify(result.folders||[]);
    if(!background||options!==folderKey&&(!folder||result.folders?.some(f=>f.id===folder))){
      renderFolderOptions(result.folders,folder);
      folderKey=options;
    }
    get('recent-tasks').setAttribute('aria-pressed',String(!archived));
    get('archived-tasks').setAttribute('aria-pressed',String(archived));
    const total=result.total??result.tasks.length;
    if(!background||historyTotal!==total||JSON.stringify(taskEntries)!==JSON.stringify(result.tasks)||get('tasks-empty').textContent.startsWith('Could not')){
      taskEntries=result.tasks;
      historyTotal=total;
      renderTaskList();
    }
  }catch(error){
    if(request!==historyRequest)return;
    if(!archived&&!folder)get('task-overview-note').textContent='Could not refresh task counts. Showing the last check.';
    if(archived===archivedView&&folder===activeFolder)
      get('tasks-empty').textContent=taskEntries.length?'Could not refresh tasks. Showing the last results.':'Could not load tasks. Try Refresh list.';
    if(!background)throw error;
    return;
  }finally{
    if(!background){
      historyForeground=false;
      if(historyPage==='dashboard'&&(archived||folder))refreshVisibleTasks();
    }
  }
  if(background)return;
  if(taskEntries.some(task=>task.task_id===selected))await openTask(selected);
  else if(selected)clearWorkflowTask();
}

function renderTaskList() {
  const list=get('tasks'),scrollTop=list.scrollTop;
  const focus=list.contains(document.activeElement)?document.activeElement:null;
  const focusedId=focus?.dataset.id||focus?.closest('li')?.querySelector('[data-id]')?.dataset.id;
  const search = (get('task-search').value || '').trim().toLocaleLowerCase();
  const filter = get('task-filter').value || 'all';
  const count = [search,filter!=='all',activeFolder].filter(Boolean).length;
  get('filter-count').hidden = !count;
  get('clear-filters-quick').hidden = !count;
  get('filter-count').textContent = String(count);
  get('history-filter-button').setAttribute('aria-label',count?'Search and filter tasks, '+count+' active':'Search and filter tasks');
  const tasks = taskEntries.filter(task => (filter === 'all' || taskTone(task) === filter) &&
    [task.goal_preview, task.project_label, task.project, task.task_id].some(value => value?.toLocaleLowerCase().includes(search)));
  list.replaceChildren();
  get('filter-results').textContent = tasks.length + (tasks.length===1?' matching task':' matching tasks') +
    (historyTotal > taskEntries.length ? ' in the latest '+taskEntries.length+' loaded' : '');
  get('tasks-empty').textContent = tasks.length
    ? historyTotal > taskEntries.length && tasks.length === taskEntries.length
      ? 'Latest ' + taskEntries.length + ' of ' + historyTotal + ' tasks'
      : tasks.length + (tasks.length === 1 ? ' task' : ' tasks') +
      (historyTotal > taskEntries.length ? ' · latest ' + taskEntries.length + ' loaded' : '')
    : search || filter !== 'all' || activeFolder ? (historyTotal > taskEntries.length ? 'No matches in the latest '+taskEntries.length+' loaded. Try another filter.' : 'No matching tasks. Try another folder, status, or search.') :
      archivedView ? 'No archived tasks.' : 'No tasks yet.';
  for (const task of tasks) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.dataset.id = task.task_id;
    button.setAttribute('aria-label',taskAccessibleName(task.goal_preview,task));
    const state = document.createElement('span');
    state.className = 'task-state';
    state.textContent = taskBadgeLabel(task);
    state.dataset.tone = taskTone(task);
    const title = document.createElement('strong');
    title.className = 'task-title';
    title.textContent = taskTitle(task.goal_preview);
    title.title = task.goal_preview || title.textContent;
    const meta = document.createElement('span');
    meta.className = 'task-meta';
    const stamp = document.createElement('time');
    const date = new Date(task.created_at);
    if (Number.isFinite(date.valueOf())) {
      stamp.dateTime = date.toISOString();
      stamp.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
      stamp.title = dateTime.format(date);
    } else {
      stamp.textContent = 'Time unavailable';
    }
    if (task.project_label) meta.append(taskProjectLabel(task));
    meta.append(stamp);
    button.append(title, state, meta);
    if (task.workflow_summary) {
      const progress = document.createElement('span');
      progress.className = 'reviewed-workflow-progress';
      progress.textContent = workflowProgress(task.workflow_summary);
      button.append(progress);
    }
    button.setAttribute('aria-current', String(task.task_id === selected));
    button.addEventListener('click', () => run(() => selectTask(task.task_id)));
    row.append(button);
    if(settings?.canArchiveTasks&&!archivedView&&task.can_archive){
      row.classList.add('task-list-actions');
      row.append(iconManagementButton('Remove from Tasks','trash',()=>run(()=>removeTaskHistory(task.task_id))));
    }
    list.append(row);
    if(button.dataset.id===focusedId){
      const target=focus.dataset.id?button:button.nextElementSibling||button;
      target.focus({preventScroll:true});
    }
  }
  list.scrollTop = scrollTop;
}
get('history-filter-button').addEventListener('click',()=>{
  get('history-filter-button').focus();
  get('history-filters').showModal();
});
for(const id of ['finish-filters','close-filters'])get(id).addEventListener('click',()=>get('history-filters').close());
get('task-search').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing)get('history-filters').close();});
get('clear-filters-quick').addEventListener('click',()=>{
  get('history-filter-button').focus();
  get('clear-filters').click();
});
get('clear-filters').addEventListener('click',()=>{
  get('task-search').value='';
  get('task-filter').value='all';
  if(activeFolder){
    get('task-folder').value='';
    get('task-folder').dispatchEvent(new Event('change'));
  }
  renderTaskList();
});
get('task-search').addEventListener('input', renderTaskList);
get('task-filter').addEventListener('change', renderTaskList);
get('task-folder').addEventListener('change',event=>{
  const folder=event.currentTarget.value;
  if(busy)event.currentTarget.value=activeFolder;
  run(async()=>{
    const previous=activeFolder;
    activeFolder=folder;
    try{await loadTaskHistory();}
    catch(error){activeFolder=previous;get('task-folder').value=previous;get('filter-results').textContent='Folder unavailable. Try again.';throw error;}
  });
});

const approvalLabels={read:'Read and report',edit:'Edit',test:'Run checks',delegate:'Delegate and collect'};
const approvalIds={read:'approval-toggle-read',edit:'approval-toggle-edit',test:'approval-toggle-test',delegate:'ceo-broker-toggle'};
let capabilityApprovals=null,checkDraft=null,checkDraftRevision=null,approvalRequestKnown=false;
function isCapabilityApprovalSnapshot(value){
 return !!value&&typeof value.canChange==='boolean'&&(typeof value.revision==='string'||!value.canChange&&value.revision===null)&&
  Object.keys(approvalLabels).every(cap=>typeof value.profiles?.[cap]==='boolean')&&Array.isArray(value.checks)&&
  value.checks.every(c=>typeof c.id==='string'&&typeof c.command==='string'&&typeof c.label==='string'&&typeof c.enabled==='boolean');
}
const enabledCheckIds=snapshot=>snapshot.checks.filter(c=>c.enabled).map(c=>c.id);
const validApprovalEffective=value=>!!value&&value.native==='runtime-managed'&&['routine','manual'].includes(value.coordination)&&['routine-limited','manual'].includes(value.workflow)&&typeof value.workflowReviewAvailable==='boolean';
const checkDraftDirty=()=>!!capabilityApprovals&&!!checkDraft&&JSON.stringify([...checkDraft].sort())!==JSON.stringify(enabledCheckIds(capabilityApprovals).sort());
function setRoutineState(button,enabled){
 button.setAttribute('aria-checked',String(enabled));button.querySelector('.routine-state').textContent=enabled?'On':'Off';
}
function syncApprovalControls(){
 const available=capabilityApprovals?.canChange??(!approvalRequestKnown&&settings?.ceoBrokerApprovals?.canChange===true);
 const disabled=busy||!available;
 for(const cap of Object.keys(approvalIds))get(approvalIds[cap]).disabled=disabled;
 get('ceo-broker-summary').disabled=disabled;
 get('enable-scoped-workflow').disabled=disabled;
 for(const input of get('capability-check-list').querySelectorAll('input'))input.disabled=disabled;
 const dirty=checkDraftDirty();
 get('capability-check-save').disabled=disabled||!dirty;
 get('check-count').textContent=!capabilityApprovals?'':dirty?'Unsaved changes':
   enabledCheckIds(capabilityApprovals).length+' of '+capabilityApprovals.checks.length+' checks approved';
}
function drawApprovalCatalog(){
 const list=get('capability-check-list');list.replaceChildren();if(!capabilityApprovals)return;
 const selected=checkDraft||new Set(enabledCheckIds(capabilityApprovals));
 if(!capabilityApprovals.checks.length){const empty=document.createElement('p');empty.className='muted';empty.textContent='No approved commands offered by this version.';list.append(empty);}
 for(const command of capabilityApprovals.checks){
  const holder=document.createElement('label'),input=document.createElement('input'),copy=document.createElement('span'),title=document.createElement('strong'),code=document.createElement('code');
  input.type='checkbox';input.value=command.id;input.checked=selected.has(command.id);
  title.textContent=command.label;code.textContent=command.command;if(command.label!==command.command)copy.append(title);copy.append(code);holder.append(input,copy);
  input.addEventListener('change',()=>{if(!checkDraft)return;input.checked?checkDraft.add(command.id):checkDraft.delete(command.id);syncApprovalControls();});
  list.append(holder);
 }
}
function renderCapabilityApprovals({preserveDraft=false}={}){
 const legacy=!approvalRequestKnown?settings?.ceoBrokerApprovals:null;
 const snapshot=capabilityApprovals,exists=!!(snapshot||legacy);
 get('ceo-broker-settings').hidden=get('ceo-broker-summary').hidden=get('approval-settings-link').hidden=!exists;
 for(const cap of Object.keys(approvalLabels)){
  document.querySelector('[data-approval-profile="'+cap+'"]').hidden=cap!=='delegate'&&!snapshot;
  setRoutineState(get(approvalIds[cap]),snapshot?.profiles[cap]===true||!snapshot&&cap==='delegate'&&legacy?.enabled===true);
  const support=snapshot?.support?.[cap];
  get('approval-support-'+cap).textContent=snapshot?
   (support==='unavailable'||typeof support!=='string'?'Runtime approval unavailable. Permission still required.':support.replace(/\bRoutine\b/g,'Auto-review').replace(/\broutine\b/g,'auto-review')):
   cap==='delegate'?'Legacy worker coordination preference. Native prompts remain in effect.':'';
 }
 const effective=validApprovalEffective(snapshot?.effective)?snapshot.effective:null;
 get('approval-effective').textContent=effective?'Native approvals: runtime-managed. Coordination: '+(effective.coordination==='routine'?'Auto-review':'manual')+'. Workflow: '+(effective.workflow==='routine-limited'?'scoped Auto-review':'manual')+'.':'Effective runtime support is not available; native prompts remain managed by the runtime.';
 get('enable-scoped-workflow').hidden=!(snapshot?.canChange&&effective?.workflowReviewAvailable===true);
 setRoutineState(get('ceo-broker-summary'),snapshot?.profiles.delegate===true||!snapshot&&legacy?.enabled===true);
 get('overview-routine').textContent='Auto-review · '+(!exists?'Unavailable':snapshot?.profiles.delegate===true||!snapshot&&legacy?.enabled===true?'On':'Off');
 get('capability-check-catalog').hidden=!snapshot;
 if(snapshot){
  if(!preserveDraft||!checkDraft)checkDraft=new Set(enabledCheckIds(snapshot));
  checkDraftRevision=snapshot.revision;drawApprovalCatalog();
 }else{checkDraft=null;checkDraftRevision=null;get('capability-check-list').replaceChildren();}
 if(exists&&!(snapshot?.canChange??legacy?.canChange))get('ceo-broker-status').textContent='Open the normal owner dashboard to change these preferences.';
 syncApprovalControls();
}
async function loadCapabilityApprovals(){
 try{
  const value=await read('/api/capability-approvals');
  if(!isCapabilityApprovalSnapshot(value))throw Error('Invalid capability approval response');
  approvalRequestKnown=true;capabilityApprovals=value;
 }catch(error){
  if(approvalRequestKnown&&capabilityApprovals)capabilityApprovals={...capabilityApprovals,canChange:false};
  else{capabilityApprovals=null;if(error.status!==404)approvalRequestKnown=true;}
 }
 renderCapabilityApprovals();
}
get('approval-settings-link').addEventListener('click',event=>{
 event.preventDefault();location.hash='#configuration';route();
 document.querySelector('[data-settings-view="automation"]').click();get('approval-title').focus();
});
const delegateReview='Eligible coordination actions are reviewed within the approved task scope. New scoped workflow retries, unknown actions and scope expansion require review; previously approved legacy tasks retain their prior bounded retry terms.';
async function saveCapabilityApprovalChange(reviewed,profiles,enabledChecks,status,{preserveDraft=false,reviewScopedWorkflow=false}={}){
 if(!capabilityApprovals||reviewed.revision!==capabilityApprovals.revision||busy)return;
 await run(async()=>{
  status.textContent='Saving approval preferences.';
  try{
   const value=await read('/api/capability-approvals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:reviewed.revision,profiles,enabledChecks,...(reviewScopedWorkflow?{reviewScopedWorkflow:true}:{})})});
   if(!isCapabilityApprovalSnapshot(value))throw Error('Could not verify saved approvals. Refresh Settings.');
   capabilityApprovals=value;status.textContent='';
   notify(status===get('capability-check-status')?'Approved checks saved':'Approval preferences saved','success','Applies to new tasks only.');
   renderCapabilityApprovals({preserveDraft});
  }catch(error){await loadCapabilityApprovals();status.textContent=error.message;}
 });
}
async function toggleRoutine(cap,workflow=false){
 const status=get(workflow?'workflow-approval-status':'ceo-broker-status'),reviewed=capabilityApprovals;
 if(reviewed){
  if(!reviewed.canChange||busy)return;
  const enabled=!reviewed.profiles[cap],support=reviewed.support?.[cap];
  const text=(enabled?'Enable':'Disable')+' Auto-review for '+approvalLabels[cap]+' across this installation? '+
   (cap==='delegate'&&enabled?delegateReview+' ':cap==='test'&&enabled?'Only explicitly approved check commands are eligible; repository scripts can run in any approved project. ':'')+
   (enabled&&typeof support==='string'?'Current support: '+support.replace(/\bRoutine\b/g,'Auto-review').replace(/\broutine\b/g,'auto-review')+' ':'')+
   'Changes apply to new tasks on their next managed launch; already queued or running tasks keep their approvals. Native approvals, sandbox and task scope remain unchanged.';
  if(!await confirmReview(text))return;
  await saveCapabilityApprovalChange(reviewed,{...reviewed.profiles,[cap]:enabled},enabledCheckIds(reviewed),status,{preserveDraft:checkDraftDirty()});
  return;
 }
 const legacy=settings?.ceoBrokerApprovals;
 if(approvalRequestKnown||cap!=='delegate'||!legacy?.canChange||busy)return;
 const enabled=!legacy.enabled;
 if(!await confirmReview((enabled?'Use legacy Auto-review for future tasks across this installation? Legacy evidence-tracked paths may approve up to two eligible retries; other retries require review.':'Disable Auto-review for future tasks across this installation? Worker actions will use standard prompts.')+' File and shell permissions stay unchanged.'))return;
 if(settings?.ceoBrokerApprovals?.revision!==legacy.revision||busy)return;
 await run(async()=>{
  status.textContent='Saving approval profile.';
  try{
   const result=await read('/api/ceo-broker-approvals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled,revision:legacy.revision})});
   settings.ceoBrokerApprovals={...legacy,enabled:result.enabled,revision:result.revision};
   status.textContent='';
   notify(result.enabled?'Auto-review enabled':'Standard prompts restored','success','Applies to new tasks only.');
  }catch(error){const refreshed=await read('/api/config').catch(()=>null);settings.ceoBrokerApprovals=refreshed?.ceoBrokerApprovals??{...legacy,canChange:false};status.textContent=error.message;}
  finally{renderCapabilityApprovals();}
 });
}
get('ceo-broker-summary').addEventListener('click',()=>void toggleRoutine('delegate',true));
get('enable-scoped-workflow').addEventListener('click',async()=>{
 const reviewed=capabilityApprovals;
 if(!reviewed?.canChange||!validApprovalEffective(reviewed.effective)||reviewed.effective.workflowReviewAvailable!==true||busy)return;
 if(!await confirmReview('Enable scoped workflow Auto-review for future tasks? Only eligible initial actions within the approved workflow scope are covered. Retries, unknown actions and scope expansion still require review. Accepted tasks keep their existing settings. Native prompts and sandbox permissions remain managed by the runtime.'))return;
 await saveCapabilityApprovalChange(reviewed,{...reviewed.profiles},enabledCheckIds(reviewed),get('ceo-broker-status'),{preserveDraft:checkDraftDirty(),reviewScopedWorkflow:true});
});
for(const cap of Object.keys(approvalIds))get(approvalIds[cap]).addEventListener('click',()=>void toggleRoutine(cap));
get('capability-check-save').addEventListener('click',async()=>{
 const reviewed=capabilityApprovals;
 if(!reviewed?.canChange||busy||!checkDraftDirty()||checkDraftRevision!==reviewed.revision)return;
 const chosen=reviewed.checks.filter(c=>checkDraft.has(c.id)).map(c=>c.id);
 const changes=reviewed.checks.filter(c=>c.enabled!==checkDraft.has(c.id)).map(c=>(checkDraft.has(c.id)?'Allow: ':'Remove: ')+c.command);
 if(!await confirmReview('Save this global check catalog? The exact approved commands can execute repository scripts in any approved project. Changes apply to new tasks on their next managed launch; already queued or running tasks keep their approvals. Scope and native approvals still apply; unknown commands still ask.',changes))return;
 await saveCapabilityApprovalChange(reviewed,{...reviewed.profiles},chosen,get('capability-check-status'));
});

async function configuration() {
  herdrConfigState = 'loading';
  get('settings-start-herdr').disabled = true;
  get('check-cli-hooks').disabled = true;
  showHerdrAvailability();
  get('submit').hidden = true;
  get('new-task').hidden = true;
  get('dashboard-new-task').hidden = true;
  get('opencode-read-pilot').hidden = true;
  get('opencode-read-pilot').open = false;
  get('opencode-edit-pilot').hidden = true;
  get('opencode-edit-pilot').open = false;
  get('roles').replaceChildren();
  try {
    settings = await read('/api/config');
    get('application-reset').hidden=!(ownerKey && settings.canReviewSetup===true);
    get('settings-start-herdr').disabled = settings.canStartHerdr !== true;
    get('check-cli-hooks').disabled = settings.canCheckCliHooks !== true;
    herdrConfigState = 'ready';
    showHerdrAvailability();
    await loadCapabilityApprovals();
    get('profile').textContent = settings.historyOnly ? 'Private owner dashboard' : settings.project + (settings.canSubmit ? ' · Can submit tasks' : ' · View only');
    get('workspace').textContent = settings.projectless
      ? 'All projects and folders'
      : settings.historyOnly
      ? 'All folders. Launch with a project name to start a task.'
      : settings.allProjectHistory ? 'All projects and folders. New tasks go to ' + settings.project + '.'
        : 'Project: ' + settings.project;
    get('projectless-next').hidden = !settings.projectless;
    get('setup-writing-help').hidden = settings.canReviewSetup===true;
    renderSetupProjects();
    get('sidebar-workspace').textContent = settings.historyOnly ? 'All projects' : settings.project;
    get('dashboard-scope').textContent = settings.historyOnly ? 'All projects and folders' :
      settings.allProjectHistory ? 'All projects · New tasks go to ' + settings.project :
      settings.project;
    get('archived-tasks').hidden = !settings.canArchiveTasks && !settings.allProjectHistory;
    updateWorkflowActions();
    for (const { role, harness, model } of settings.roles) {
      const row = document.createElement('li');
      row.textContent = [role, harness, model].filter(Boolean).join(' · ');
      get('roles').append(row);
    }
    const pilotRoles = Array.isArray(settings.opencodeReadRoles) ? settings.opencodeReadRoles : [];
    get('opencode-read-role').replaceChildren(...pilotRoles.map(role => new Option(role === 'notetaker' ? 'Note-taker' : label(role), role)));
    get('opencode-read-pilot').hidden = !settings.canSubmit || pilotRoles.length === 0;
    get('opencode-edit-pilot').hidden = settings.canReviewOpenCodeEdit !== true;
    get('submit').hidden = !settings.canSubmit;
    get('new-task').hidden = !settings.canSubmit;
    get('dashboard-new-task').hidden = !settings.canSubmit;
    await loadDashboardPreferences();
    if(location.hash==='#configuration'&&document.querySelector('[data-settings-view="automation"]')?.getAttribute('aria-pressed')==='true')void loadSpecialistCapacity(true);
  } catch (error) {
    herdrConfigState = 'failed';
    showHerdrAvailability();
    configureExtraControls(false);
    get('profile').textContent = error.message;
    get('dashboard-scope').textContent = 'Workspace disconnected. Refresh the workspace in Settings.';
    get('home-task-empty').textContent = 'Task history is unavailable until the local connection is ready.';
  }
}

window.addEventListener('hashchange', () => {
  route();
  if (location.hash === '#agents' && !roleData) {
    if (busy) rolesLoadPending = true;
    else run(loadRoles);
  }
});
get('conversation-tab').addEventListener('click', () => showActivity(false));
get('details-tab').addEventListener('click', () => showActivity(false,true));
get('task-copy-id').addEventListener('click', async () => {
  const id = selected;
  if (!id) return;
  try {
    await navigator.clipboard.writeText(id);
    if (selected === id) { get('task-copy-feedback').textContent=''; notify('Task ID copied'); };
  } catch {
    if (selected === id) get('task-copy-feedback').textContent = 'Could not copy automatically. Select the ID to copy it.';
  }
});
get('task-open-report').addEventListener('click', () => {
  showActivity(false,true);
  const disclosure = get('task-report-disclosure');
  disclosure.open = true;
  disclosure.querySelector('summary').focus();
});
function showInventory(){
  location.hash='configuration';
  route();
  document.querySelector('[data-settings-view="teams"]').click();
  const button=get('refresh-team-recovery');
  button.focus();
  button.scrollIntoView({block:'center'});
}
get('overview-teams').addEventListener('click',showInventory);
get('overview-routine').addEventListener('click',event=>{
  event.preventDefault();
  get('approval-settings-link').click();
});
async function checkConnections(runtime){
  const startPage=location.hash;
  const name=runtime?runtimeLabels[runtime]:'connections';
  notify('Checking '+name+'\u2026', 'info');
  const checked=await refreshAiConnections(runtime);
  if(location.hash!==startPage)return;
  if(checked)notify((runtime?name:'Connections')+' checked');
  else notify('Could not refresh '+name,'error','See Connections for details.');
}
get('overview-refresh').addEventListener('click',()=>run(()=>checkConnections()));
get('task-review-reservation').addEventListener('click', () => {
  showInventory();
});
get('activity-tab').addEventListener('click', () => {
  showActivity(true);
});
get('refresh').addEventListener('click', () => run(loadTaskHistory));
get('live').addEventListener('click', () => {
  if (selected) run(async () => {
    get('summary').textContent = 'Checking activity…';
    try { await openTask(selected); }
    catch(error) { get('summary').textContent = 'Could not refresh. Showing recorded activity.'; throw error; }
  });
});
async function changeHistoryView(value) {
  const previous = archivedView; archivedView = value;
  try { await loadTaskHistory(); } catch(error) { archivedView = previous; throw error; }
}
get('recent-tasks').addEventListener('click', () => run(() => changeHistoryView(false)));
get('archived-tasks').addEventListener('click', () => run(() => changeHistoryView(true)));
async function removeTaskHistory(id){
  const feedback=get('workflow-feedback');
  try{
    const result=await reviewManagement({kind:'tasks',...(id?{ids:[id]}:{all:true})},
      'Remove these tasks from Recent? Records and reports remain under Archived.');
    if(!result)return;
    invalidateTaskHistory();
    clearWorkflowTask();
    await loadTaskHistory();
    feedback.textContent='';
    notify(result.archived+(result.archived===1?' task':' tasks')+' removed from Recent','success','Reports and recovery evidence were kept.');
  }catch(error){feedback.textContent=error.message;}
}
get('archive-task').addEventListener('click', () => run(async () => {
  const task=currentTask;if(!task)return;
  if(!task.dashboard?.archived)return removeTaskHistory(task.task_id);
  try{
    const result=await reviewManagement({kind:'restore',id:task.task_id},'Restore this task to Recent?');
    if(result){
      invalidateTaskHistory();
      clearWorkflowTask();
      await loadTaskHistory();
      get('workflow-feedback').textContent='';
      notify('Task restored to Recent');
    }
  }catch(e){get('workflow-feedback').textContent=e.message;}
}));
get('remove-all-tasks')?.addEventListener('click',()=>run(()=>removeTaskHistory()));
get('review-in-herdr').addEventListener('click', () => get('open-herdr').click());

function openHerdrFrom(feedback) {
  if(!canShowHerdr())return;
  return run(async () => {
    const status = get(feedback);
    status.textContent = 'Checking the dashboard’s Herdr session…';
    try {
      const result = await read('/api/open-herdr',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
      if(result.action==='focused'||result.action==='opening'){
        status.textContent='';
        return result.action==='focused'?notify('Selected the existing Herdr tab'):notify('Opening the running Herdr session','info');
      }
      status.textContent = result.action === 'ambiguous' ? 'More than one Herdr client is open. Switch to the right tab in Windows Terminal. No new tab was opened.'
        : result.action === 'unverified' ? 'Could not verify which tab belongs to this session. Open it from Windows Terminal. No new tab was opened.'
        : 'Could not bring the verified Herdr tab forward. Switch to it in Windows Terminal. No new tab was opened.';
      notify('Could not show Herdr tab','info',status.textContent);
    } catch(error) {
      status.textContent = error.message;
      notify('Could not show Herdr tab','error',error.message);
    }
  });
}
get('open-herdr').addEventListener('click', () => openHerdrFrom('workflow-herdr-feedback'));
get('dashboard-open-herdr').addEventListener('click', () => openHerdrFrom('dashboard-herdr-feedback'));
get('settings-open-herdr').addEventListener('click', () => openHerdrFrom('settings-herdr-feedback'));
get('settings-check-herdr').addEventListener('click',async()=>{
 await run(async()=>{
  const status=get('herdr-readiness');
  status.textContent='Checking the local Herdr server…';
  try{
    const {herdr}=await read('/api/diagnostics?check=preflight');
    herdrRunning=herdr.reachable;
    lastHerdrStatus=herdrRunning?'Herdr server is running and reachable.':
      herdr.installed?'Herdr is installed. The dashboard could not reach the server.':
      'Herdr CLI was not detected. Run multivision init to review installation.';
    status.textContent=lastHerdrStatus;
  }catch{
    status.textContent='Status check failed. '+(lastHerdrStatus?'Last result: '+lastHerdrStatus:'Try checking again.');
  }
 });
 if(document.activeElement===document.body)get('settings-check-herdr').focus();
});
get('settings-start-herdr').addEventListener('click',async()=>{
 await run(async()=>{
  const button=get('settings-start-herdr'), status=get('settings-herdr-feedback');
  button.disabled=true;
  status.textContent='Checking the local Herdr server...';
  try{
    const result=await read('/api/start-herdr',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    herdrRunning=['started','already-running'].includes(result.action);
    if(herdrRunning){
      lastHerdrStatus='Herdr server is running.';
      get('herdr-readiness').textContent=lastHerdrStatus;
    }
    status.textContent=herdrRunning?'':'Herdr was not detected. Run multivision init to review installation.';
    if(herdrRunning)notify(result.action==='started'?'Herdr started':'Herdr is already running',result.action==='started'?'success':'info');
  }catch(error){status.textContent=error.message;}
 });
 if(herdrRunning&&document.activeElement===document.body)
  get(settings?.canOpenHerdr?'settings-open-herdr':'settings-check-herdr').focus();
});
async function checkCliHooks(manual=false){
  const button=get('check-cli-hooks'),status=get('cli-hooks-status'),list=get('cli-hooks-results');
  button.disabled=true;
  status.textContent='Checking local CLI configuration…';
  const labels={owned:'Configured',absent:'Missing',partial:'Incomplete',outdated:'Outdated',review:'Needs manual review',installed_copy:'Configured for installed MultiVision',unverified:'Could not check'};
  try {
    const rows=await read('/api/cli-hooks');
    list.replaceChildren();
    for(const row of rows){
      const li=document.createElement('li');
      const title=document.createElement('strong'),facts=document.createElement('dl');
      title.textContent=(row.id==='codex'?'Codex CLI':'OpenCode')+' · '+(row.detected?'Detected':'Not detected');
      const matchedInstall=[row.hooks,row.mcp].includes('installed_copy');
      const build={installed:'Installed MultiVision',other:'Development or alternate copy',local:'Current dashboard copy'};
      const verification=row.id==='codex'?[
        ...(row.source?[['Dashboard copy',build[row.source]||build.local]]:[]),
        ['Session hook configuration',labels[row.hooks]||'Could not check'],
        ['MultiVision MCP registration',labels[row.mcp]||'Could not check'],
        ['Hook execution','Not tested by this check'],
        ['MCP connection','Not tested by this check']
      ]:[['MultiVision owner connection','Not supported for OpenCode in this build']];
      for(const [name,value] of [...verification,['Herdr integration',row.herdr]]){
        const term=document.createElement('dt'),description=document.createElement('dd');
        term.textContent=name;description.textContent=value;facts.append(term,description);
      }
      li.append(title,facts);
      if(matchedInstall){
        const hint=document.createElement('p');
        hint.textContent='Open the installed dashboard with multivision dashboard to review that configuration. No checkout repair is needed.';
        li.append(hint);
      }
      const action=(id,text)=>{
        const control=document.createElement('button');
        control.type='button';control.textContent=text;
        control.addEventListener('click',()=>reviewConnection(id));
        li.append(control);
      };
      if(settings?.canReviewSetup&&row.detected&&row.id==='codex'&&[row.hooks,row.mcp].every(state=>['absent','partial','outdated','owned'].includes(state))&&
          (row.hooks!=='owned'||row.mcp!=='owned'))action('multivision-codex','Review MultiVision MCP & hooks');
      if(settings?.canReviewSetup&&row.detected&&['codex','opencode'].includes(row.id)&&['Not installed','Outdated'].includes(row.herdr))
        action('herdr-'+row.id,row.herdr==='Outdated'?'Review Herdr update':'Review Herdr connection');
      list.append(li);
    }
    status.textContent='';
    if(manual)notify('Configuration checked','success','No hooks or agents were run.');
  } catch(error){status.textContent=error.message;}
  finally{button.disabled=settings?.canCheckCliHooks!==true;}
}
get('check-cli-hooks').addEventListener('click',()=>run(()=>checkCliHooks(true)));
function setupPost(route,body){
  return read('/api/connection-'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}
async function reviewConnection(action,feedback='cli-hooks-status'){
  const removing=action==='disconnect-multivision-codex';
  let updated=false;
  await run(async()=>{
    const status=get(feedback);
    try{
      status.textContent='Checking proposed changes.';
      const plan=await setupPost('review',{action});
      if(!plan.review){status.textContent='';notify(removing?'No MultiVision setup to remove':'Already configured','info');return;}
      const changes=plan.steps.map(step=>step.name+': '+step.action).join('\n');
      const note=removing?'Only verified MultiVision hooks and MCP registration are removed. Other Codex settings and Herdr stay. Reopen Codex afterward.':action==='multivision-codex'?'Restart Codex after applying and review the hooks with /hooks.':'No agents will start. Reopen the CLI before using the integration.';
      if(!await confirmReview('Apply these connection changes?\n\n'+changes+'\n\n'+note)){
        status.textContent='';return;
      }
      const result=await setupPost('apply',{review:plan.review});
      await checkCliHooks();
      status.textContent=result.changed?note:'';
      notify(result.changed?'Connection settings updated':'No changes needed',result.changed?'success':'info');
      updated=true;
    }catch(error){status.textContent=error.message;}
  });
  if(updated&&feedback==='cli-hooks-status')get('check-cli-hooks').focus();
}
get('open-get-started').addEventListener('click',event=>{
  event.preventDefault();
  location.hash='configuration';
  route();
  document.querySelector('[data-settings-view="connections"]').click();
  get('get-started-title').focus();
});
get('setup-go-herdr').addEventListener('click',()=>{
  const target=get('herdr-settings-title');
  target.focus();
});
get('setup-connect-codex').addEventListener('click',()=>reviewConnection('multivision-codex','setup-codex-status'));
get('setup-disconnect-codex').addEventListener('click',()=>reviewConnection('disconnect-multivision-codex'));
// The dashboard receives the active project, not the full project registry.
const registeredThisSession=new Map();
function renderSetupProjects(){
  const list=get('setup-project-list');
  list.replaceChildren();
  function add(label,key,folder){
    const item=document.createElement('li');
    item.textContent=label+' '+key+(folder?' \u00b7 '+folder:'');
    list.append(item);
  }
  if(settings.project)add('Current project',settings.project,settings.directory);
  for(const [key,folder] of registeredThisSession){
    if(key!==settings.project)add('Registered this session',key,folder);
  }
}
get('setup-project-form').addEventListener('submit',event=>{
  event.preventDefault();
  if(settings?.canReviewSetup!==true)return;
  const key=get('setup-project-key').value.trim(),folder=get('setup-project-folder').value.trim();
  const status=get('setup-project-status');
  return run(async()=>{
    status.textContent='Checking the selected folder.';
    try{
      const plan=await setupPost('review',{action:'register-local-project',key,folder});
      if(!plan.review){status.textContent='';notify('Folder already registered','info');return;}
      if(!await confirmReview('Register '+key+' in MultiVision settings?\n\n'+folder+
        '\n\nNo project files will change and no agents will start.')){
        status.textContent='';return;
      }
      const result=await setupPost('apply',{review:plan.review});
      if(result.changed){
        registeredThisSession.set(key,folder);
        renderSetupProjects();
      }
      status.textContent='';
      notify(result.changed?'Folder registered':'No changes needed',result.changed?'success':'info',result.changed?'Reopen MultiVision to select it.':'');
    }catch(error){status.textContent=error.message;}
  });
});
get('connection').addEventListener('click', () => run(configuration));
function configureExtraControls(allowed){
  for(const id of ['run-doctor','health'])get(id).disabled=!allowed&&settings?.canRunDiagnostics!==true;
  const roles=allowed&&Array.isArray(settings.sampleRoles)?settings.sampleRoles:[];
  get('sample-role').replaceChildren(...roles.map(r=>new Option(r==='ceo'?'CEO':phaseName(r),r)));
  get('sample-role').disabled=!roles.length;
  get('run-sample').disabled=!roles.length;
  if(!roles.length)get('sample-status').textContent='Open a normal dashboard for a project with a compatible Codex role to run the sample.';
  else get('sample-status').textContent='';
  get('dashboard-preferences').hidden=!dashboardPrefs;
  get('dashboard-color-scheme').hidden=!allowed;
  document.querySelector('label[for="dashboard-color-scheme"]').hidden=!allowed;
}
function renderDashboardNotices(){
  const element=get('dashboard-notices');
  if(!element)return;
  const n=dashboardPrefs?.notifications;
  const count=[
    [n?.attention,recentNoticeTasks.filter(t=>t.attention||t.owner_action_required).length,'need attention'],
    [n?.failed,recentNoticeTasks.filter(t=>t.status==='failed').length,'failed'],
    [n?.completed,recentNoticeTasks.filter(t=>['reported','completed'].includes(t.status)&&!t.owner_action_required).length,'completed']
  ].filter(([enabled,num])=>enabled&&num).map(([,num,label])=>num+' '+label);
  const value=count.length?'Recent tasks: '+count.join(' · '):'';
  if(element.textContent!==value)element.textContent=value;
  element.hidden=!value;
}
function uiButton(text,handler){
  const button=document.createElement('button');
  button.type='button';button.textContent=text;
  button.addEventListener('click',handler);
  return button;
}
function renderDashboardPreferences(data){
  dashboardPrefs=data;
  if(document.documentElement)document.documentElement.dataset.dashboardTheme=data.theme;
  get('dashboard-theme').value=data.theme;
  applyScheme?.(data.colorScheme);
  for(const [key,enabled] of Object.entries(data.notifications))get('notice-'+key).checked=enabled;
  configureExtraControls(settings?.canUseSettings===true);
  renderDashboardNotices();
}
let capacitySnapshot=null,capacitySaving=false,capacityLoadVersion=0;
function renderSpecialistCapacity(data){
 if(!data||!Number.isInteger(data.limit)||!Number.isInteger(data.min)||!Number.isInteger(data.max)||
    data.min>data.limit||data.limit>data.max||!Number.isInteger(data.reserved)||data.reserved<0||
    typeof data.canChange!=='boolean'||!/^[a-f0-9]{64}$/.test(data.revision||''))throw Error('Invalid capacity response');
 capacitySnapshot=data;
 const input=get('specialist-capacity-limit');input.min=String(data.min);input.max=String(data.max);input.value=String(data.limit);
 input.disabled=get('specialist-capacity-save').disabled=!data.canChange||capacitySaving;
 input.removeAttribute('aria-invalid');
 const usage=get('specialist-capacity-current'),over=data.reserved>data.limit;
 usage.classList.toggle('over-limit',over);
 usage.textContent=data.reserved+'/'+data.limit+' slots in use'+(over?' \u00b7 Above limit':'');
 get('specialist-capacity-status').textContent=data.canChange?'':'Open the normal owner dashboard to change this limit.';
 get('specialist-capacity-settings').hidden=false;
}
async function loadSpecialistCapacity(preserveDraft=false){
 if(capacitySaving)return;
 const version=++capacityLoadVersion;
 try{
  const data=await sharedRead('/api/specialist-capacity');
  if(version!==capacityLoadVersion||capacitySaving)return;
  if(preserveDraft&&capacitySnapshot&&data.canChange&&get('specialist-capacity-limit').value!==String(capacitySnapshot.limit))return;
  renderSpecialistCapacity(data);
 }catch(error){
  if(version!==capacityLoadVersion||capacitySaving)return;
  capacitySnapshot=null;get('specialist-capacity-limit').disabled=get('specialist-capacity-save').disabled=true;
  if(!get('specialist-capacity-settings').hidden){
   get('specialist-capacity-current').textContent='Usage unavailable';
   get('specialist-capacity-current').classList.remove('over-limit');
   get('specialist-capacity-status').textContent='Reopen Preferences to reload the current limit.';
  }
 }
}
get('specialist-capacity-limit').addEventListener('input',event=>event.target.removeAttribute('aria-invalid'));
get('specialist-capacity-form').addEventListener('submit',event=>{
 event.preventDefault();
 if(!capacitySnapshot?.canChange||capacitySaving)return;
 const input=get('specialist-capacity-limit'),save=get('specialist-capacity-save');
 const limit=input.valueAsNumber,reviewed=capacitySnapshot;
 if(!Number.isInteger(limit)||limit<reviewed.min||limit>reviewed.max){
  input.setAttribute('aria-invalid','true');
  input.focus();
  notify('Check the specialist limit','error','Enter a whole number from '+reviewed.min+' to '+reviewed.max+'.');
  return;
 }
 run(async()=>{
  capacityLoadVersion++;
  capacitySaving=true;
  input.disabled=save.disabled=true;
  save.textContent='Saving...';
  try{
   renderSpecialistCapacity(await settingsPost('/api/specialist-capacity',{revision:reviewed.revision,limit}));
   void loadIdleCleanup();
   notify('Agent capacity saved','success','New assignments use the updated limit.');
  }catch(error){
   capacitySaving=false;
   await loadSpecialistCapacity();
   notify('Could not save agent capacity','error',error.message||'Review the limit and try again.');
  }finally{
   capacitySaving=false;
   save.textContent='Save limit';
   input.disabled=save.disabled=!capacitySnapshot?.canChange;
  }
 });
});
let idleCleanupVersion=0,idleCleanupSnapshot=null,idleCleanupSaving=false;
const idleInput=get('idle-cleanup-minutes'),idleSave=get('idle-cleanup-save');
function renderIdleCleanup(data,reset=false){
  if(typeof data?.enabled!=='boolean'||!Number.isInteger(data.idleMinutes)||data.idleMinutes<1||data.idleMinutes>1440)
    throw Error('Invalid cleanup status.');
  const editable=data.canChange===true&&data.min===1&&data.max===1440&&/^[a-f0-9]{64}$/.test(data.revision||'');
  const draft=idleCleanupSnapshot&&idleInput.value!==String(idleCleanupSnapshot.idleMinutes);
  const stale=draft&&!reset&&editable&&idleCleanupSnapshot.revision!==data.revision;
  if(reset||!editable||!draft)idleInput.value=String(data.idleMinutes);
  if(!stale)idleCleanupSnapshot=data;
  if(reset||!draft)idleInput.removeAttribute('aria-invalid');
  idleInput.disabled=idleSave.disabled=!editable;
  get('idle-cleanup-settings').hidden=false;
  get('idle-cleanup-state').textContent=data.enabled?(data.running?'Checking':'Active'):'Unavailable';
  get('idle-cleanup-note').textContent=data.enabled?
    'Only verified idle specialists are released. Completed work can be released sooner. Active tasks and coordinators stay protected.':
    'Automatic cleanup requires the local dashboard with Herdr available.';
  get('idle-cleanup-access').textContent=!editable?'Open the owner dashboard to edit this timeout.':
    stale?'Settings changed. Current timeout: '+data.idleMinutes+' minutes. Reload before saving.':'';
  const labels={no_work:'No eligible specialists',completed:'Completed',deferred:'Waiting for safe exit verification',partial_failure:'Some exits need review',already_running:'Another cleanup is running',unexpected_failure:'Check failed',unknown:'Unknown result'};
  get('idle-cleanup-last').textContent=data.last?.outcome==='no_work'&&!data.last.released?'':data.last?'Last check: '+new Date(data.last.timestamp).toLocaleString()+' · '+(labels[data.last.outcome]||'Unknown result')+' · '+data.last.released+' released':'Last check: not run yet';
}
async function loadIdleCleanup(reset=false){
 if(idleCleanupSaving)return;
 const version=++idleCleanupVersion;
 try{
  const data=await sharedRead('/api/idle-cleanup');
  if(version===idleCleanupVersion)renderIdleCleanup(data,reset);
 }catch{
  if(version!==idleCleanupVersion)return;
  idleInput.disabled=idleSave.disabled=true;
  idleCleanupSnapshot=null;
  get('idle-cleanup-state').textContent='Unavailable';
  get('idle-cleanup-last').textContent='Could not load cleanup status. Reopen Preferences to try again.';
 }
}
idleInput.addEventListener('input',()=>idleInput.removeAttribute('aria-invalid'));
get('idle-cleanup-form').addEventListener('submit',event=>{
 event.preventDefault();
 if(!idleCleanupSnapshot?.canChange||idleInput.disabled||idleCleanupSaving)return;
 const {min,max,revision}=idleCleanupSnapshot,idleMinutes=idleInput.valueAsNumber;
 if(!Number.isInteger(idleMinutes)||idleMinutes<min||idleMinutes>max){
  idleInput.setAttribute('aria-invalid','true');idleInput.focus();
  notify('Check the idle timeout','error','Enter a whole number from 1 to 1,440 minutes.');
  return;
 }
 run(async()=>{
  idleCleanupVersion++;idleCleanupSaving=true;
  idleInput.disabled=idleSave.disabled=true;idleSave.textContent='Saving...';
  try{
   const saved=await settingsPost('/api/idle-cleanup',{idleMinutes,revision});
   renderIdleCleanup(saved,true);
   if(saved.changed)void loadSpecialistCapacity(true);
   notify(saved.changed?'Idle timeout saved':'Timeout unchanged',saved.changed?'success':'info',
    'Future checks use '+saved.idleMinutes+(saved.idleMinutes===1?' minute.':' minutes.'));
  }catch(error){
   idleCleanupSaving=false;
   await loadIdleCleanup(true);
   notify('Could not save idle timeout','error',error.message);
  }finally{idleCleanupSaving=false;idleSave.textContent='Save timeout';}
 });
});
async function loadDashboardPreferences(){
  configureExtraControls(settings?.canUseSettings===true);
  if(settings?.canUseAppearance)await loadAppearance();
  if(!settings?.canUseSettings&&!settings?.canUseAppearance){dashboardPrefs=null;configureExtraControls(false);get('preferences-status').textContent='Dashboard preferences are unavailable in this view.';return;}
  get('preferences-status').textContent='Loading dashboard preferences…';
  try{renderDashboardPreferences(await read(preferencesEndpoint()));get('preferences-status').textContent='';}
  catch(error){dashboardPrefs=null;configureExtraControls(settings?.canUseSettings===true);get('preferences-status').textContent=error.message;}
}
function preferencesEndpoint(){return settings?.canUseSettings?'/api/dashboard-preferences':'/api/dashboard-local-preferences';}
function renderAppearance(data){
  if(!data||!['indigo','green'].includes(data.palette)||!['system','light','dark'].includes(data.colorScheme)||typeof data.revision!=='string')throw Error('Appearance is unavailable. Refresh Settings.');
  appearanceSnapshot=data;
  document.documentElement.dataset.palette=data.palette;
  get('appearance-palette').value=data.palette;
  get('appearance-scheme').value=data.colorScheme;
  get('appearance-scheme-field').hidden=!!settings?.canUseSettings;
  get('appearance-settings').hidden=false;
  applyScheme?.(data.colorScheme);
}
async function loadAppearance(){
  try{renderAppearance(await read('/api/dashboard-appearance'));get('appearance-status').textContent='';}
  catch(error){get('appearance-settings').hidden=true;get('preferences-status').textContent=error.message;}
}
async function saveAppearance(change){
  if(!settings?.canUseAppearance||!appearanceSnapshot||busy)return;
  await run(async()=>{
    try{
      renderAppearance(await settingsPost('/api/dashboard-appearance',{revision:appearanceSnapshot.revision,...change}));
      if(dashboardPrefs){
        const previous=dashboardPrefs;
        let current;
        try{current=await read(preferencesEndpoint());}
        catch(error){dashboardPrefs=null;configureExtraControls(settings?.canUseSettings===true);get('preferences-status').textContent='Preferences unavailable: '+error.message;throw error;}
        const unchanged=current.theme===previous.theme&&['attention','failed','completed'].every(key=>current.notifications?.[key]===previous.notifications?.[key]);
        if(unchanged)dashboardPrefs=current;
        else get('preferences-status').textContent='Preferences changed in another dashboard. Your draft is preserved; refresh the connection to review the saved settings before saving.';
      }
      get('appearance-status').textContent='Appearance saved.';
    }catch(error){await loadAppearance();get('appearance-status').textContent=error.message;}
  });
}
get('appearance-palette').addEventListener('change',event=>void saveAppearance({palette:event.target.value}));
get('appearance-scheme').addEventListener('change',event=>void saveAppearance({colorScheme:event.target.value}));
function settingsPost(url,data){
  return read(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
}
function resetSessionWarning(dependencies){
  if(Array.isArray(dependencies)&&dependencies.length===0)return '';
  const session=dependencies?.[0];
  if(!Array.isArray(dependencies)||dependencies.length!==1||session?.name!=='Default Herdr session'||typeof session.existing!=='boolean'||
     ![session.workspaceCount,session.shellCount].every(value=>Number.isSafeInteger(value)&&value>=0))
    throw Error('Could not verify which Herdr session would stop. Review the reset again.');
  const {workspaceCount,shellCount}=session;
  const target=session.existing?'existing Default Herdr session':session.name;
  return 'If you confirm, MultiVision will stop the '+target+' and close '+workspaceCount+' workspace'+(workspaceCount===1?'':'s')+
    ' and '+shellCount+' live idle shell'+(shellCount===1?'':'s')+
    '. Saved layouts and data remain. Unsaved terminal history may be lost.';
}

const resetButton=get('reset-review');
resetButton.addEventListener('click',()=>run(async()=>{
  const endpoint='/api/application-reset';
  resetButton.disabled=true;
  hideToast();
  try{
    const {review,items,groups,count,dependencies}=await settingsPost(endpoint,{action:'review'});
    if(typeof review!=='string'||!review.trim()||!Array.isArray(items)||!items.length||
       items.some(item=>typeof item!=='string'||!item.trim())||!Number.isSafeInteger(count)||count<items.length)
      throw Error('Review the reset again to verify the backup contents.');
    if(!Array.isArray(groups)||!groups.length||new Set(groups.map(group=>group?.id)).size!==groups.length||
       groups.some(group=>!group||typeof group.id!=='string'||typeof group.label!=='string'||!Array.isArray(group.items)||!group.items.length||group.items.some(item=>typeof item!=='string'||!items.includes(item))))
      throw Error('Could not verify the reset categories. Review again.');
    const accepted=await confirmReview(
      'Only checked categories move into a private, recoverable backup. Unchecked categories stay in place. The dashboard closes afterwards. If application settings are reset, register projects again. This review expires in two minutes.\n\n'+
      'Projects, worktrees, independent Herdr data, CLI credentials and integrations, and installed packages stay in place. To disconnect Codex, use Connections before resetting.\n\n'+
      'Finish or cancel active tasks and close other MultiVision dashboards and MCP servers. In Workspaces & sessions, stop active or named Herdr sessions and close any extra sessions.',
      [],{title:'Reset MultiVision?',resetGroups:groups,warning:resetSessionWarning(dependencies),destructive:'Reset selected data'});
    if(!accepted)return;
    const result=await settingsPost(endpoint,{action:'apply',review,groups:accepted});
    if(result.reset!==true||result.restartRequired!==true||!result.backup)
      throw Error('Could not verify reset completion.');
    resetComplete=true;
    clearInterval(dashboardPolling);
    clearTimeout(batchPolling);
    clearTimeout(compatibilityPoll);
    hideToast();
    get('reset-backup').textContent=result.backup;
    get('reset-next-step').textContent=accepted.includes('application')?'Run multivision to start fresh.':'Run multivision to reopen the dashboard. Unchecked categories were kept.';
    const complete=get('reset-complete');
    complete.addEventListener('cancel',event=>event.preventDefault());
    complete.showModal();
  }catch(error){
    notify('Reset unavailable','error',error.message);
  }finally{
    if(!resetComplete){
      resetButton.disabled=false;
      resetButton.focus();
    }
  }
}));

get('dashboard-preferences').addEventListener('submit',event=>{
  event.preventDefault();
  if(!dashboardPrefs)return;
  const status=get('preferences-status');
  run(async()=>{
    try{
      const theme=get('dashboard-theme').value,notifications=Object.fromEntries(['attention','failed','completed'].map(key=>[key,get('notice-'+key).checked]));
      const colorScheme=settings?.canUseSettings?get('dashboard-color-scheme').value:(appearanceSnapshot?.colorScheme||dashboardPrefs.colorScheme);
      renderDashboardPreferences(await settingsPost(preferencesEndpoint(),{revision:dashboardPrefs.revision,theme,notifications,colorScheme}));
      if(settings?.canUseAppearance)await loadAppearance();
      status.textContent='';
    notify('Preferences saved');
    }catch(error){status.textContent=error.message;}
  });
});
function runDiagnostic(check){
  return run(async()=>{
    const status=get('diagnostics-status');get('checks').replaceChildren();
    status.textContent='Checking your local setup…';
    try{
      const result=await read('/api/diagnostics?check='+check);
      for(const [name,value] of result.rows)addOutput('checks',name,value);
      status.textContent=result.notes.join(' ');
      notify(result.title+' finished','info');
    }catch(error){status.textContent=error.message;}
  });
}
get('run-doctor').addEventListener('click',()=>runDiagnostic('doctor'));
get('health').addEventListener('click',()=>runDiagnostic('preflight'));
get('run-sample').addEventListener('click',async()=>{
  const role=get('sample-role').value;
  if(!role||!settings?.sampleRoles?.includes(role)||
     !await confirmReview('Start a short read-only sample for '+role.toUpperCase()+' in '+settings.project+'? No edits or tests are authorized.'))return;
  run(async()=>{
    const status=get('sample-status');
    try{
      const result=await settingsPost('/api/sample-task',{role});
      invalidateTaskHistory();
      status.textContent='';
      notify('Sample task accepted','success','View progress in Tasks.');
      await loadTaskHistory();
    }catch(error){status.textContent=error.message;}
  });
});
// Native management reviews carry a short-lived exact server-side plan.
async function reviewManagement(input,question,onBlocked,dependency){
 const preview=()=>settingsPost('/api/owner-management-review',input);
 let plan=await preview();
 while(dependency&&plan.prerequisites?.length){
   const next=await dependency(plan);
   if(!next){onBlocked?.([],true);return null;}
   if(next!=='refresh')break;
   plan=await preview();
 }
 const eligible=plan.eligible||[],blocked=Array.isArray(plan.blocked)?plan.blocked:[];
 const names=eligible.map(x=>[x.id||x.team,x.project,x.workspaceIds?.length?'Workspaces: '+x.workspaceIds.join(', '):'',x.action].filter(Boolean).join(' · '));
 const skipped=blocked.map(x=>[x.id||x.team,x.reason].filter(Boolean).join(': '));
 const note=skipped.length?'\n\nKept:\n'+skipped.join('\n'):Number.isInteger(plan.blocked)&&plan.blocked>0?'\n\n'+plan.blocked+' ineligible task(s) kept.':'';
 if(onBlocked)onBlocked(blocked,!!plan.review);
 if(!plan.review){
   if((dependency||input.workspaceIds||['session','empty-session','native-workspace-agents','native-agents'].includes(input.kind))&&blocked.length){
     await confirmReview(blocked.length===1?skipped[0]:'Nothing can be changed safely right now. Refresh the list to check again.',blocked.length===1?[]:skipped,
       {title:'No eligible targets',accept:'Done',notice:true});
     if(!onBlocked)notify('No changes made','info',blocked[0].reason);
     return null;
   }
   if(onBlocked)return null;
   throw Error('Nothing eligible for this action.'+note);
 }
 const workspace=input.kind==='workspaces'||input.kind==='native-workspaces';
 const action=workspace||input.kind==='native-workspace'?{title:input.kind==='workspaces'?'Review managed workspaces':'Review native workspaces',destructive:names.length===1?'Close workspace':'Close workspaces'}:
   ['session','native-session','empty-session'].includes(input.kind)?{title:'Review session stop',destructive:'Stop session'}:
   ['native-workspace-agents','native-agents','native-agent','teams'].includes(input.kind)?{title:'Review agents',destructive:'Confirm'}:undefined;
 if(workspace){
   const summary=names.length+' eligible'+(skipped.length?' · '+skipped.length+' kept':'');
   const details=skipped.map(line=>'Kept: '+line);
   const many=names.length>3;
   if(many)details.unshift(...names.map(line=>'Eligible: '+line));
   const preview=many?'Inspect the exact targets and actions in Review details.':names.join('\n');
   if(!await confirmReview([question,summary,preview].join('\n\n'),details,action))return null;
 }else if(!await confirmReview(question+'\n\n'+names.join('\n')+note,[],action))return null;
 return settingsPost('/api/owner-management-apply',{review:plan.review});
}
function iconManagementButton(label,icon,handler){
 const button=uiButton(label,handler);button.title=label;button.setAttribute('aria-label',label);
 if(document.createElementNS){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d',icon==='trash'?'M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m5 4v6m4-6v6':'M4 6h16M4 12h16M4 18h16m-3-3 3 3-3 3');svg.append(path);
  button.replaceChildren(svg,document.createTextNode(' '+label));
 }
 button.classList.add('management-icon-button');return button;
}
const settingsViews=document.querySelectorAll('[data-settings-view]');
for(const view of settingsViews)view.addEventListener('click',()=>{
  for(const button of settingsViews)button.setAttribute('aria-pressed',String(button===view));
  for(const panel of document.querySelectorAll('[data-settings-panel]'))
    panel.hidden=panel.dataset.settingsPanel!==view.dataset.settingsView;
  resourceInventory?.syncVisibility();
  if(view.dataset.settingsView==='diagnostics'){updateCompatibility();void refreshRoleTests();}
  if(view.dataset.settingsView==='teams')void loadAgentTeamPlans();
  if(view.dataset.settingsView==='automation'){void loadSpecialistCapacity();void loadIdleCleanup();}
});

let roleData;
let catalogs = new Map();
const mcpInventories=new Map();
const codexMcpInventory=()=>mcpInventories.get('codex');
let mcpChoices = {};
const allowedEfforts = ['low','medium','high','xhigh'];
const assignments = new Map();


const runtimeLabels={codex:'Codex CLI',opencode:'OpenCode',copilot:'GitHub Copilot CLI'};
const runtimeInventory=new Map();
const connectionCards=new Map();
let checkingConnections=false;
const failedReadinessChecks = new Set();
let assignmentCheckRunning = false;

function assignmentReadiness(role) {
  const id = role.harness || 'codex', provider = runtimeInventory.get(id);
  const timestamp = new Date(provider?.checkedAt || '');
  const checked = Number.isFinite(timestamp.valueOf()) ? dateTime.format(timestamp) : null;
  const result = (headline,detail) => ({headline,detail});
  if (!['codex','opencode'].includes(id)) return result('Managed checks unavailable','This runtime does not support a managed assignment check.');
  if (failedReadinessChecks.has(id)) return result('Check failed','Try Check assignment again. An older result does not establish current availability.');
  if (!provider || provider.cached) return result(checked?'Saved connection result · '+checked:'Not checked', 'Check the saved assignment without starting an agent or changing its settings.');
  const suffix = checked ? ' · '+checked : '';
  const model = (provider.models||[]).some(m=>m.id===role.model);
  const assignable = provider.assignment?.roles?.includes(role.role) && (provider.assignment.modelsByRole?.[role.role]||provider.assignment.models)?.some(m=>m.id===role.model);
  if (!provider.detected || !model || !assignable || !isReadyConnection(provider.readiness)) {
    const blocker = !model && isReadyConnection(provider.readiness)
      ? 'The saved model was not reported. Start its provider or choose an available model.'
      : readinessNotes[provider.readiness] || (model?'This model was reported, but the saved role or model is not eligible for managed work.':'The saved model was not reported. Check the local runtime and refresh.');
    return result((model ? 'Model reported, assignment not verified' : 'Assignment not ready')+suffix, blocker);
  }
  return result('Setup checks passed'+suffix, '');
}

function renderAssignmentReadiness(role=roleData?.agents.find(agent=>agent.role===get('role').value)) {
  if (!role) return;
  const {headline,detail} = assignmentReadiness(role);
  get('assignment-check-summary').textContent=assignmentCheckRunning?'Checking '+roleLabel(role.role)+'…':headline;
  const detailText=assignmentCheckRunning?'':detail;
  get('assignment-check-detail').textContent=detailText;
  get('assignment-check-detail').hidden=!detailText;
  get('check-assignment').disabled=assignmentCheckRunning||!['codex','opencode'].includes(role.harness||'codex');
}
get('check-assignment').addEventListener('click', () => run(async () => {
  const role=roleData?.agents.find(agent=>agent.role===get('role').value);
  if (!role) return;
  const id=role.harness||'codex';
  if (!['codex','opencode'].includes(id)) return;
  const selector=get('role'), wasDisabled=selector.disabled;
  assignmentCheckRunning=true;
  selector.disabled=true;
  renderAssignmentReadiness();
  try {
    if (!await refreshAiConnections(id)) failedReadinessChecks.add(id);
  } finally {
    assignmentCheckRunning=false;
    selector.disabled=wasDisabled;
    renderAssignmentReadiness();
  }
}));

function setModelInventory(result,runtime) {
  const targets=runtime?[runtime]:Object.keys(runtimeLabels);
  for(const id of targets){runtimeInventory.delete(id);failedReadinessChecks.delete(id);}
  for(const provider of result.providers||[]) {
    if(targets.includes(provider.id))runtimeInventory.set(provider.id,provider);
  }
  for(const id of targets) {
    if(id==='copilot')continue;
    const models=runtimeInventory.get(id)?.models||[];
    catalogs.set(id,{status:models.length?'reported':'unverified',models});
  }
}

const connectionIcons = {
  refresh: 'M20 7v5h-5 M4 17v-5h5 M5.7 8a7 7 0 0 1 11.6-2L20 9 M4 15l2.7 3a7 7 0 0 0 11.6 2',
  ready: 'M5 12l4 4L19 6',
  pending: 'M6 12h12'
};
function connectionIcon(kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const shape = document.createElementNS(ns, 'path');
  shape.setAttribute('d', connectionIcons[kind]);
  svg.append(shape);
  return svg;
}

const readinessNotes = {
  cli_missing:'CLI not found on PATH.',
  cli_unverified:'Launcher found; the managed executable could not be verified.',
  managed_unavailable:'This connection is not supported yet.',
  integration_missing:'Connect this CLI to Herdr first.',
  integration_outdated:'The Herdr integration needs an update.',
  integration_unverified:'Could not verify the Herdr integration.',
  herdr_unreachable:'Start Herdr, then check again.',
  version_unverified:'Requires OpenCode v1.18.29 or a newer v1 release.',
  managed_v2_unverified:'Check the Windows OpenCode 2.5.0 installation, Herdr v13 integration, and local OpenCode configuration.',
  managed_v2_model_offline:'Start a model configured in your local OpenCode profile, then refresh this connection.',
  models_unverified:'No models reported. Check your runtime setup and refresh.'
};
function makeConnectionRow(id,name) {
  const card=document.createElement('article');
  card.className='runtime-row';
  card.dataset.runtime=id;
  const header=document.createElement('header');
  header.className='runtime-heading';
  const identity=document.createElement('div');
  const title=document.createElement('h3');
  title.textContent=name;
  const state=document.createElement('p');
  state.className='runtime-summary';
  identity.append(title,state);
  const refresh=document.createElement('button');
  refresh.type='button';
  refresh.className='runtime-refresh';
  refresh.title='Check '+name;
  refresh.setAttribute('aria-label','Refresh '+name);
  refresh.append(connectionIcon('refresh'));
  refresh.addEventListener('click',()=>run(()=>checkConnections(id)));
  header.append(identity,refresh);

  const details=document.createElement('details');
  details.className='runtime-details';
  const summary=document.createElement('summary');
  summary.textContent='Details';
  summary.setAttribute('aria-label',name+' details');
  details.append(summary);
  const data=document.createElement('div');
  data.className='runtime-details-body';
  const facts=document.createElement('dl');
  facts.className='runtime-facts';
  const fact=label=>{
    const term=document.createElement('dt'),value=document.createElement('dd');
    term.textContent=label;
    facts.append(term,value);
    return value;
  };
  const cli=fact('CLI');
  const integration=fact('Herdr integration');
  const models=fact('Reported models');
  const nativeBudget=id==='opencode'?fact('Native model budget'):null;
  const nativeFailure=document.createElement('p');nativeFailure.className='muted runtime-note';nativeFailure.hidden=true;
  const note=document.createElement('p');
  note.className='muted runtime-note';
  data.append(facts,note,nativeFailure);
  const connect=document.createElement('details');
  connect.className='runtime-setup';
  connect.hidden=true;
  const connectSummary=document.createElement('summary');
  connectSummary.textContent='Connect to Herdr';
  const guidance=document.createElement('p');
  guidance.textContent='This updates the runtime’s local hook settings. Review your current setup, then run this yourself in a regular terminal and refresh here.';
  const command=document.createElement('code');
  if(id==='codex'||id==='opencode')command.textContent='herdr integration install '+id;
  connect.append(connectSummary,guidance,command);
  data.append(connect);
  details.append(data);

  card.append(header,details);
  return {card,state,cli,integration,models,nativeBudget,nativeFailure,note,connect,connectSummary,refresh};
}

function createConnectionCards() {
  if(connectionCards.size)return;
  for(const [id,name] of Object.entries(runtimeLabels)){
    const row=makeConnectionRow(id,name);
    connectionCards.set(id,row);
    get('ai-not-ready-list').append(row.card);
    renderConnection(id);
  }
  updateConnectionGroups();
}
const isReadyConnection=state=>['ready','managed_v2_role_needed','managed_v2_read_ready','managed_v2_edit_ready'].includes(state);
function connectionPresentation(provider,stale=false) {
  const readiness=provider?.readiness||'unchecked';
  // Saved availability affects presentation only. Testing and assignment require fresh discovery.
  const ready=!stale&&(provider?.cached?provider.lastAvailable===true:provider?.connectionReady===true||isReadyConnection(readiness));
  if(provider?.cached&&!stale){
    const date=new Date(provider.checkedAt);
    const stamp=provider.checkedAt&&Number.isFinite(date.valueOf())?' · '+date.toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'';
    const title=ready?'Last verified'+stamp:provider.lastAvailable===false?'Last unavailable'+stamp:'Not checked';
    return {readiness,ready,title,note:'Refresh to check current availability.'};
  }
  const title=stale?'Refresh to verify':ready?'Available':!provider?'Not checked':
    readiness==='cli_missing'?'CLI not detected':provider.detected?'CLI detected; setup needed':'Verification incomplete';
  let note=stale?'The last connection check failed. Refresh to verify availability.':!provider?'Refresh this connection to check your local setup.':ready?'Connection check passed.':readinessNotes[readiness]||'Connection readiness was not verified.';
  if(provider?.checkedAt&&!provider.cached&&!stale)note+=' Last checked '+new Date(provider.checkedAt).toLocaleString()+'.';
  return {readiness,ready,title,note};
}
function renderConnection(id) {
  const row=connectionCards.get(id);
  const provider=runtimeInventory.get(id);
  const prior=row.card.dataset.connectionReady;
  const {readiness,ready,title:statusTitle,note}=connectionPresentation(provider,failedReadinessChecks.has(id));
  row.card.dataset.readiness=readiness;
  row.card.dataset.connectionReady=String(ready);
  const title=document.createElement('strong');
  title.textContent=statusTitle;
  row.state.replaceChildren(connectionIcon(ready?'ready':'pending'),title);
  row.cli.textContent=provider?.detected?(provider.version?'Installed · '+provider.version:'Installed'):
    !provider?'Not checked':'Not found on PATH';
  row.integration.textContent=provider?.integration||'Not checked';
  row.note.textContent=note;
  if(row.nativeBudget){
    const safeLimit=v=>v&&['context','input','output'].every(k=>Number.isSafeInteger(v[k])&&v[k]>=0)?v.context+' context / '+v.input+' input / '+v.output+' output':'Unverified';
    const budgets=provider?.nativeBudgets||[];
    row.nativeBudget.textContent='';
    const list=document.createElement('ul');list.className='runtime-models';
    for(const model of budgets){const item=document.createElement('li');item.textContent=model.id+' · '+(model.source==='verified_native'?'Verified native window':'Conservative configured window')+' · Engineer: '+safeLimit(model.engineer)+' · Read / QA / coordinator: '+safeLimit(model.reader);list.append(item);}
    if(budgets.length)row.nativeBudget.append(list);else row.nativeBudget.textContent='Refresh to check the effective budget.';
    const recent=provider?.recentNativeFailures?.[0];row.nativeFailure.hidden=!recent;
    row.nativeFailure.textContent=recent?('Last native failure: '+recent.model+' · '+recent.reason):'';
  }
  row.connect.hidden=id==='copilot'||!['integration_missing','integration_outdated'].includes(readiness);
  if(!row.connect.hidden)row.connectSummary.textContent=readiness==='integration_outdated'?'Update Herdr integration':'Connect to Herdr';
  if(!provider?.models?.length){
    row.models.textContent=!provider?'Not checked':id==='copilot'?'Model discovery is not supported':'None reported';
  }else{
    const list=document.createElement('ul');
    list.className='runtime-models';
    for(const model of provider.models){
      const item=document.createElement('li');
      item.textContent=model.name||model.id;
      list.append(item);
    }
    row.models.replaceChildren(list);
  }
  if(prior!==undefined&&prior!==String(ready)){
    get(ready?'ai-ready-list':'ai-not-ready-list').append(row.card);
  }
}
const compatibilityChecks={
  read:{label:'Read and report',managed:"Verify the assigned worker's native read of approved synthetic input and collect its actual report.",direct:'Verify the model reads one synthetic file and returns its exact result.'},
  edit:{label:'Edit',managed:'Verify a worker changes only the approved synthetic file.',direct:'Verify the exact change to one synthetic file.'},
  test:{label:'Run checks',managed:'Verify a worker runs an approved check and reports its result.',direct:'Verify the runtime ran the fixed check and observed its result.'},
  delegate:{label:'Delegate and collect',managed:'Verify a real specialist handoff and that the coordinator received its report.',direct:'Delegation requires a managed handoff.'}
};
const directCompatibilityScope={
  read:'MultiVision uses one disposable synthetic file and verifies the exact read result and clean exit.',
  edit:'MultiVision uses one disposable synthetic file and verifies the exact allowed edit and clean exit.',
  test:'MultiVision uses a disposable synthetic file and verifies the fixed native check and clean exit.'
};
function capabilityReviewScope(runtime,row){
  if(row.executionPath==='direct'&&runtime==='codex'&&row.capability==='read')
    return 'MultiVision gives Codex one fixed MCP tool to read a disposable synthetic file, then verifies the exact result and clean exit. Herdr does not start.';
  if(row.executionPath==='direct')return (directCompatibilityScope[row.capability]||'This runs directly in the selected runtime.')+' Herdr does not start.';
  if(row.executionPath==='managed-coordinator'&&runtime==='opencode')
    return 'This starts a fresh isolated Herdr session. The OpenCode coordinator delegates a synthetic text task to a Codex Note-taker using scoped Auto-review. Codex is only its test specialist.';
  if(runtime==='codex'&&(row.capability==='read'||row.capability==='delegate'))
    return 'This starts a fresh isolated Herdr session and uses the separate Codex compatibility profile. It verifies the synthetic read, the actual worker report, and the worker exit.';
  return 'This runs a task using a disposable fixture and verifies the selected managed workflow in an isolated Herdr session.';
}
let compatibilityTests=[], compatibilityPoll, compatibilityLoading=false, compatibilitySubmitting=false, reviewedRoleTest;
const canRunDirectRoleTests=()=>settings?.canRunRoleTests===true;
const compatibilityModel=(runtime,model)=>runtimeInventory.get(runtime)?.capabilityCompatibility?.models?.find(entry=>entry.id===model);
const compatibilityResult=(tests,runtime,model,row)=>tests.find(test=>
  test.runtime===runtime&&test.model===model&&test.capability===row.capability&&test.executionPath===row.executionPath&&
  test.version===row.version&&test.profileIdentity===row.profileIdentity&&test.runtimeFingerprint===row.runtimeFingerprint);
const compatibilityRowId=row=>row.capability+':'+row.executionPath;
const roleTestEndpoint='/api/capability-tests';

function renderCompatibilityRows(){
  const selector=get('role-compatibility-model'), option=selector.selectedOptions?.[0];
  const [runtime,model]=JSON.parse(option?.value||'[]'),info=compatibilityModel(runtime,model);
  const managedBody=get('role-compatibility-rows'),directBody=get('direct-compatibility-rows'),stale=failedReadinessChecks.has(runtime);
  const focused=document.activeElement;
  const focusedRow=managedBody.contains(focused)||directBody.contains(focused)?focused.dataset.check:undefined;
  let restore;
  const checks=info?.checks||[];
  const managed=info?Object.entries(compatibilityChecks).map(([capability,setting])=>{
    const executionPath=capability==='delegate'?'managed-coordinator':'managed-worker';
    return checks.find(row=>row.capability===capability&&row.executionPath===executionPath)||
      {capability,executionPath,label:setting.label,pathLabel:capability==='delegate'?'Managed coordinator':'Managed worker',runnable:false,reason:'No managed check is available for this model.'};
  }):[];
  const direct=Object.keys(compatibilityChecks).map(capability=>checks.find(row=>row.capability===capability&&row.executionPath==='direct')).filter(Boolean);
  managedBody.replaceChildren();directBody.replaceChildren();
  get('role-compatibility-table').hidden=!managed.length;
  get('advanced-compatibility').hidden=!direct.length;
  for(const row of [...managed,...direct]){
    const isDirect=row.executionPath==='direct',body=isDirect?directBody:managedBody;
    const tr=document.createElement('tr'),name=document.createElement('th'),lane=document.createElement('td'),
      summary=document.createElement('td'),result=document.createElement('td'),actionCell=document.createElement('td');
    tr.setAttribute('role','row');name.setAttribute('role','rowheader');for(const cell of [lane,summary,result,actionCell])cell.setAttribute('role','cell');
    name.setAttribute('scope','row');name.textContent=row.label;
    lane.textContent=row.pathLabel;
    summary.textContent=compatibilityChecks[row.capability][isDirect?'direct':'managed'];
    const history=compatibilityResult(compatibilityTests,runtime,model,row),attempt=history?.latest;
    const testTerminalVisible=row.requiresApprovedWorkspace&&workspaceState?.managedTerminal?.runId===attempt?.taskId&&!!attempt?.taskId;
    const waiting=testTerminalVisible&&['blocked','coordinator-blocked'].includes(workspaceState?.workspace?.status);
    const headline=attempt?.running?(waiting?'Blocked':isDirect?'N/A':'Running'):attempt?.result==='passed'?'Passed':attempt?.result==='failed'?'Failed':'N/A';
    result.textContent=headline;
    if(history?.lastPass?.finishedAt&&attempt?.result!=='passed'){
      const pass=document.createElement('p');pass.className='muted';
      pass.textContent='Last pass: '+new Date(history.lastPass.finishedAt).toLocaleString();
      result.append(pass);
    }
    const action=document.createElement('button'), detail=document.createElement('p');
    const fixedQa=row.workspacePurpose==='fixed-qa';
    const fixtureReview=row.requiresApprovedWorkspace&&typeof workspaceState!=='undefined'?(fixedQa?workspaceState?.managedQaReview:workspaceState?.managedEditReview):null;
    const fixtureMissing=row.requiresApprovedWorkspace===true&&!fixtureReview?.revision;
    action.type='button';action.dataset.check=compatibilityRowId(row);
    action.hidden=true; // Existing per-check results remain visible; new runs use the batch.
    action.textContent=attempt?.running?'Running…':!row.runnable?'Unavailable':attempt?.result?'Rerun':'Run test';
    action.disabled=!row.runnable||stale||!canRunDirectRoleTests()||!!attempt?.running||fixtureMissing;
    action.setAttribute('aria-label',action.textContent+' for '+row.label+' via '+row.pathLabel);
    if(focusedRow===action.dataset.check&&!action.disabled)restore=action;
    detail.className='muted';
    detail.textContent=stale?'Refresh the connection before testing.':attempt?.running?(waiting?workspaceState.workspace.reason:
      testTerminalVisible?'Open the individual test terminal to check for native prompts.':'Results refresh automatically.'):
      !row.runnable?row.reason:fixtureMissing?(fixedQa?'Create the approved synthetic workspace, then check its status.':'Create or reset the approved test workspace, then check its status.'):!canRunDirectRoleTests()?'Open the normal owner dashboard to run this diagnostic.':
      attempt?.result&&attempt.reason?attempt.reason:'Use Run compatibility test to check the selected model.';
    if(attempt?.taskId)detail.textContent+=' Diagnostic ID: '+attempt.taskId+'.';
    action.addEventListener('click',()=>{
      if(action.disabled)return;
      reviewedRoleTest={runtime,model,capability:row.capability,executionPath:row.executionPath,
        version:row.version,profileIdentity:row.profileIdentity,runtimeFingerprint:row.runtimeFingerprint,
        ...(fixtureReview?{workspaceRevision:fixtureReview.revision}:{})};
      get('role-test-feedback').textContent='';
      get('role-test-review').textContent='Run '+row.label+' via '+row.pathLabel+' with '+model+'?';
      get('role-test-scope').textContent=fixtureReview?(fixedQa?
        'Allow one OpenCode fixed check in '+fixtureReview.path+'. No shell commands, file edits, Git, or native settings changes. Use Open test terminal to review native prompts.':
        'Allow one managed edit to '+fixtureReview.fixture+' in '+fixtureReview.path+'. The installed roster, Git and native settings are unchanged. While running, use Open test terminal and review any native prompt yourself.'):
        capabilityReviewScope(runtime,row)+' No project files or role assignments are changed.';
      get('role-test-dialog').showModal();
      get('role-test-cancel').focus();
    });
    actionCell.append(action,detail);
    tr.append(name,lane,summary,result,actionCell);body.append(tr);
  }
  if(restore)restore.focus({preventScroll:true});
  else if(focusedRow!==undefined)get('role-tests-refresh').focus({preventScroll:true});
  get('role-compatibility-status').textContent=!info?'Choose Refresh all to discover runtime models.':
    stale?'Refresh failed. Shown results are from previous checks.':
    'Results apply to this model only. N/A means no completed result for the check.';
}

const batchEndpoint='/api/capability-batches';
let batchRecords=[],batchReview,batchPolling,batchBusy=false;
const batchLabels={read:'Read and report',edit:'Edit',test:'Run checks',delegate:'Delegate and collect'};
const batchStatuses={passed:'Passed',failed:'Failed',blocked:'Blocked',unavailable:'Unavailable'};
function batchSelection(){
  const option=get('role-compatibility-model')?.selectedOptions?.[0];
  const [runtime,model]=JSON.parse(option?.value||'[]');
  const inventory=runtimeInventory.get(runtime),fingerprint=inventory?.capabilityBindings?.[model]||
    compatibilityModel(runtime,model)?.checks.find(row=>row.runtimeFingerprint)?.runtimeFingerprint;
  if(!['codex','opencode'].includes(runtime)||!model||!/^[a-f0-9]{64}$/.test(fingerprint||''))return null;
  return {runtime,model,fingerprint};
}
const activityLabels={
  starting:'Starting test',session_ready:'Herdr session ready',read_delegate:'Read and delegate',
  edit:'Edit the test file',test:'Run checks',cleanup:'Clean up test files',finished:'Test finished'
};
function activityRows(batch){
  const rows=[];
  if(!Array.isArray(batch.activity))return rows;
  for(const event of batch.activity.slice(-7)){
    if(!Object.hasOwn(activityLabels,event?.phase))continue;
    const row=document.createElement('li'),date=new Date(event.at);
    row.textContent=activityLabels[event.phase];
    if(event.at&&Number.isFinite(date.getTime())){
      const time=document.createElement('time');
      time.dateTime=date.toISOString();time.title=date.toLocaleString();
      time.textContent=date.toLocaleTimeString();row.append(time);
    }
    rows.push(row);
  }
  return rows;
}
let openingLive=false,batchReadVersion=0;
const runningBatch=()=>batchRecords.find(batch=>batch.status==='running');
function liveReady(batch){
  return canRunDirectRoleTests()&&batchLoad==='ready'&&batch?.status==='running'&&
    !batch.stale&&batch.liveAvailable===true&&typeof batch.batchId==='string'&&/^[a-f0-9]{10}$/.test(batch.batchId);
}
function renderLiveTest(){
  const batch=runningBatch(),panel=get('live-test'),button=get('view-live-test');
  panel.hidden=!batch||!canRunDirectRoleTests();
  button.disabled=openingLive||!liveReady(batch);
  if(panel.hidden)return;
  get('live-test-target').textContent='Running test: '+batch.selection.runtime+' / '+batch.selection.model;
  const note=openingLive?'Opening Herdr...':batchLoad!=='ready'||batch.stale?
    'Refresh results to verify the live session.':batch.liveAvailable===true&&!liveReady(batch)?
    'Refresh results to verify the test ID.':batch.activity?.at(-1)?.phase==='cleanup'&&!batch.liveAvailable?
    'Closing the test session. Results will update automatically.':batch.liveAvailable===true?
    'Opens the existing Herdr test session. No new chat starts.':'Waiting for the Herdr session. This updates automatically.';
  if(get('live-test-note').textContent!==note)get('live-test-note').textContent=note;
  get('live-test-activity').replaceChildren(...activityRows(batch).slice(-3));
}
async function openLiveTest(){
  const batch=runningBatch();
  if(openingLive||!liveReady(batch))return;
  openingLive=true;renderLiveTest();
  try{
    const result=await batchPost({action:'open-live',batchId:batch.batchId});
    if(result?.opened===true)notify('Live test opening in Herdr','success',result.reason||'');
    else notify('Live test unavailable','error',result?.reason||'Refresh results to check whether the test is still running.');
  }catch(error){
    notify('Could not open the live test','error',error.status===410?'The session ended. Check the test results.':'Refresh results and try again while the test is running.');
  }finally{
    await readCompatibilityBatch();
    openingLive=false;renderLiveTest();
  }
}
function renderCompatibilityBatch(){
  if(!get('capability-batch-review'))return;
  renderLiveTest();
  renderTestWorkspace();
  const selection=batchSelection(),fixture=workspaceState?.managedQaReview;
  const [runtime,model]=JSON.parse(get('role-compatibility-model').value||'[]');
  const batch=batchRecords.findLast(x=>runtime&&x.selection.runtime===runtime&&x.selection.model===model);
  const outstanding=runningBatch()||batchRecords.find(x=>['pending','retained'].includes(x.cleanup));
  const stale=batch&&(batch.stale||failedReadinessChecks.has(runtime)||batch.selection.fingerprint!==selection?.fingerprint);
  const reason=!canRunDirectRoleTests()?'Open the owner dashboard to review a test.':
    !model?(checkingConnections?'Checking connections...':'Use Refresh all to discover models.'):failedReadinessChecks.has(runtime)?'Refresh the connection to verify availability.':
    !['codex','opencode'].includes(runtime)?'Compatibility tests require Codex or OpenCode.':
    !selection?'No verified runtime fingerprint. Refresh the connection.':
    !fixture?.revision&&workspaceState?.workspace?.status==='blocked'?'Review the native prompt in the test workspace below.':
    !fixture?.revision?(workspaceState?.workspace?.status==='approved'?'Refresh workspace status to verify the test files.':
      workspaceState?.workspace?.reason||'Create or refresh the test workspace below.'):'';
  get('capability-batch-review').disabled=batchBusy||!!outstanding||!!reason||batchLoad!=='ready';
  const option=get('role-compatibility-model').selectedOptions?.[0];
  const exact=option?.textContent.endsWith(' '+model)&&option.textContent.length<=32;
  get('batch-target').textContent=model&&!exact?runtime+' / '+model:'';
  const state=get('capability-batch-state'),list=get('capability-batch-stages'),details=get('batch-details');
  const messages=[];
  if(batchBusy)messages.push(get('capability-batch-dialog').open?'Starting test...':'Preparing review...');
  if(batchLoad==='loading')messages.push('Loading results...');
  if(batchLoad==='error')messages.push('Could not load results. Choose Refresh results to retry.');
  if(batch){
    const older=stale||batchLoad==='error';
    if(older)messages.push('Older result.');
    if(batch.status==='running')messages.push(older?'Last seen running.':'Running all four checks.');
    else if(!older)messages.push(batchLoad==='ready'?'Current results.':'Saved results.');
    messages.push(batch.cleanup==='verified'?'Cleanup verified.':batch.cleanup==='retained'?'Cleanup unverified. Temporary files retained for review.':'Cleanup pending.');
  }else if(selection&&batchLoad==='ready')messages.push('No results yet.');
  if(outstanding&&outstanding!==batch)messages.push(outstanding.selection.runtime+' / '+outstanding.selection.model+
    (outstanding.status==='running'?' is running.':outstanding.cleanup==='pending'?' has pending cleanup.':' needs cleanup review.'));
  if(reason)messages.push(reason);
  else if(batchLoad==='idle')messages.push('Refresh results before reviewing a test.');
  state.textContent=messages.join(' ');
  list.replaceChildren();
  const notes=get('batch-notes');
  notes.replaceChildren();
  if(details.dataset.batch!==batch?.batchId)details.open=false;
  details.dataset.batch=batch?.batchId||'';
  const note=text=>{const p=document.createElement('p');p.textContent=text;notes.append(p);};
  if(batch&&batch.status!=='running'){
    const rows=activityRows(batch);
    if(rows.length){
      const history=document.createElement('ol');
      history.className='batch-activity';history.setAttribute('aria-label','Test activity');
      history.append(...rows);notes.append(history);
    }
  }
  if(batch?.finishedAt)note('Finished '+new Date(batch.finishedAt).toLocaleString());
  if(batch?.cleanupDetail)note(batch.cleanupDetail);
  for(const [key,label] of Object.entries(batchLabels)){
    const stage=batch?.stages?.[key];
    const item=document.createElement('li'),name=document.createElement('strong'),scope=document.createElement('span'),status=document.createElement('b');
    name.textContent=label;
    scope.textContent=stage?.reason&&['failed','blocked','unavailable'].includes(stage.status)?stage.reason:batchScopes[key];
    status.textContent=stage&&Object.hasOwn(batchStatuses,stage.status)?batchStatuses[stage.status]:
      batch?.status==='running'?'Pending':batch?'Unavailable':batchLoad==='error'?'Unknown':batchLoad==='loading'||!model&&checkingConnections?'Loading':!model?'No model':!selection?'Unavailable':'Not run';
    status.dataset.status=stale||batchLoad!=='ready'?'older':stage?.status||'';
    if(stage?.reason&&scope.textContent!==stage.reason)note(label+' - '+stage.reason);
    item.append(name,scope,status);
    list.append(item);
  }
  details.hidden=!notes.childElementCount;
}
let batchLoad='idle';
const batchScopes={read:'Read a synthetic file and report the result.',edit:'Change only the approved test file.',
  test:'Run one fixed synthetic check. No arbitrary shell commands.',delegate:'Assign a task and collect the worker report.'};
async function readCompatibilityBatch(){
  if(resetComplete)return;
  clearTimeout(batchPolling);
  const version=++batchReadVersion;
  if(!canRunDirectRoleTests()){renderCompatibilityBatch();return;}
  if(batchLoad==='idle'||batchLoad==='error')batchLoad='loading';
  renderCompatibilityBatch();
  try{
    const data=await read(batchEndpoint);
    if(version!==batchReadVersion||resetComplete)return;
    if(!Array.isArray(data.batches))throw new Error();
    batchRecords=data.batches;
    batchLoad='ready';
    renderCompatibilityBatch();
    if(batchRecords.some(x=>x.status==='running'||x.cleanup==='pending'))
      batchPolling=setTimeout(readCompatibilityBatch,3000);
  }catch{
    if(version!==batchReadVersion||resetComplete)return;
    batchLoad='error';renderCompatibilityBatch();
    if(batchRecords.some(x=>x.status==='running'||x.cleanup==='pending'))batchPolling=setTimeout(readCompatibilityBatch,10000);
  }
}
const batchPost=body=>read(batchEndpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
function bindCompatibilityBatch(){
  get('view-live-test').addEventListener('click',openLiveTest);
  const button=get('capability-batch-review'),dialog=get('capability-batch-dialog');
  button.addEventListener('click',async()=>{
    const selected=batchSelection(),fixture=workspaceState?.managedQaReview;
    if(button.disabled||batchBusy||!selected||!fixture?.revision)return;
    hideToast();batchBusy=true;renderCompatibilityBatch();
    try{
      const {review}=await batchPost({action:'review',...selected,workspaceRevision:fixture.revision});
      if(get('role-compatibility').hidden||get('ai-connections').hidden)return;
      const current=batchSelection();
      if(current?.runtime!==selected.runtime||current.model!==selected.model||current.fingerprint!==selected.fingerprint){
        notify('Selection changed. Review the current model again.','info');return;
      }
      const validText=value=>typeof value==='string' && value.trim()!=='' && !/[\x00-\x1f\x7f]/.test(value);
      const folder=review?.fixture?.path;
      if(!validText(review?.id) || review.selection?.runtime!==selected.runtime || review.selection?.model!==selected.model ||
         !validText(folder) || !/^(?:[A-Za-z]:[\\/]|\/|\\\\).+/.test(folder) ||
         !Array.isArray(review.team) || !review.team.length || review.team.some(member=>
           !validText(member?.role) || !validText(member.runtime) || !validText(member.model)) ||
         !validText(review.scope) || !validText(review.approval))throw Error('Could not load the test review. Try again.');
      batchReview=review;
      get('capability-batch-submit').disabled=false;
      get('capability-batch-error').textContent='';
      const count=review.team.length;
      get('capability-batch-plan').textContent=count+' temporary team '+(count===1?'member':'members')+' · '+selected.runtime+' / '+selected.model;
      get('capability-batch-team').replaceChildren(...review.team.map(member=>{
        const row=document.createElement('li');
        const identity=validText(member.label)?member.label+' ('+member.role+')':member.role;
        row.textContent=identity+': '+member.runtime+' / '+member.model;
        return row;
      }));
      get('capability-batch-folder').textContent=folder;
      get('capability-batch-approval').textContent=review.approval;
      get('capability-batch-scope').textContent=review.scope;
      get('capability-batch-scope-details').open=false;
      dialog.showModal();get('capability-batch-cancel').focus();
    }catch(error){notify(error.message,'error');}
    finally{batchBusy=false;renderCompatibilityBatch();}
  });
  get('capability-batch-cancel').addEventListener('click',()=>{if(!batchBusy)dialog.close();});
  dialog.addEventListener('close',()=>{batchReview=null;if(!button.disabled)button.focus();else get('role-compatibility-model').focus();});
  dialog.addEventListener('cancel',event=>{if(batchBusy)event.preventDefault();});
  get('capability-batch-form').addEventListener('submit',async event=>{
    event.preventDefault();if(batchBusy||!batchReview?.id)return;
    const id=batchReview.id;batchReview=null;batchBusy=true;renderCompatibilityBatch();
    const submit=get('capability-batch-submit'),cancel=get('capability-batch-cancel');
    submit.disabled=true;cancel.disabled=true;
    get('capability-batch-error').textContent='Starting test. Please wait for confirmation.';
    try{await batchPost({action:'run',reviewId:id});dialog.close();await readCompatibilityBatch();}
    catch(error){dialog.close();notify(error.message,'error');await readCompatibilityBatch();}
    finally{batchBusy=false;cancel.disabled=false;submit.disabled=!batchReview&&dialog.open;renderCompatibilityBatch();}
  });
}
const workspaceEndpoint='/api/capability-test-workspace';
let workspaceState=null,workspaceReview=null,workspaceBusy=false;
const workspaceLabels={missing:'No test workspace',approved:'Workspace approved',invalid:'Workspace needs attention',blocked:'Native approval required','coordinator-blocked':'Coordinator blocked before delegating'};
const canCreateWorkspace=()=>workspaceState?.canCreate===true;
const workspaceIdle=()=>!batchBusy&&batchLoad==='ready'&&!batchRecords.some(batch=>batch.status==='running'||batch.cleanup==='pending');
const canResetWorkspace=()=>workspaceIdle()&&workspaceState?.workspace?.canReset===true;
const canOpenWorkspaceTerminal=()=>workspaceState?.workspace?.status==='blocked'&&workspaceState.workspace.canOpenTerminal===true;
const canOpenNativeReview=()=>workspaceIdle()&&workspaceState?.workspace?.status==='approved'&&workspaceState.workspace.canOpenNativeReview===true;
const reviewRuntimes=new Set(['codex','opencode']);
function selectedReviewModel(){
  try{
    const choice=JSON.parse(get('role-compatibility-model').selectedOptions?.[0]?.value||'[]');
    return Array.isArray(choice)&&choice.length===2&&reviewRuntimes.has(choice[0])&&typeof choice[1]==='string'?choice:null;
  }catch{return null;}
}
const selectedReviewRuntime=()=>selectedReviewModel()?.[0]??null;
function nativeReviewRuntime(){
  const chosen=selectedReviewRuntime()||get('test-workspace-runtime').value;
  return reviewRuntimes.has(chosen)?chosen:null;
}
async function workspacePost(body){
  return read(workspaceEndpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}
function individualTerminalAvailable(runId){
  if(!canRunDirectRoleTests()||typeof runId!=='string'||!/^[a-f0-9]{10}$/.test(runId))return false;
  return !batchRecords.some(batch=>batch.status==='running')||
    compatibilityTests.some(test=>test.latest?.running===true&&test.latest.taskId===runId);
}
function renderTestWorkspace(){
  const ws=workspaceState?.workspace;
  const status=get('test-workspace-status'),path=get('test-workspace-path'),reason=get('test-workspace-reason');
  status.textContent=ws&&Object.hasOwn(workspaceLabels,ws.status)?workspaceLabels[ws.status]:'Workspace status is not checked.';
  path.hidden=typeof ws?.path!=='string'||!ws.path;path.textContent=path.hidden?'':ws.path;
  const approved=ws?.status==='approved';
  reason.textContent=approved&&(!ws.reason||ws.reason.startsWith('The synthetic workspace is owner-approved.'))?
    'The test files are approved. Native approval is separate.':ws?.reason||'';
  reason.hidden=!reason.textContent;
  get('test-workspace-prompt').hidden=approved;
  for(const [id,enabled] of [['create',canCreateWorkspace()],['reset',canResetWorkspace()],['terminal',canOpenWorkspaceTerminal()]]){
    const button=get('test-workspace-'+id);button.hidden=!enabled;button.disabled=workspaceBusy||!enabled;
  }
  const showNative=canOpenNativeReview(),runtimeNeeded=showNative&&!selectedReviewRuntime();
  const nativeButton=get('test-workspace-native-review'),picker=get('test-workspace-runtime');
  nativeButton.hidden=!showNative;nativeButton.disabled=workspaceBusy||!showNative||!nativeReviewRuntime();
  picker.hidden=!runtimeNeeded;picker.disabled=workspaceBusy||!runtimeNeeded;
  get('test-workspace-runtime-label').hidden=!runtimeNeeded;
  const nativeNote=get('test-workspace-native-note');
  nativeNote.hidden=!showNative;
  get('workspace-troubleshooting').hidden=!showNative;
  get('test-workspace-refresh').disabled=workspaceBusy||!canRunDirectRoleTests();
  if(!canRunDirectRoleTests())status.textContent='Owner access required';
  nativeNote.textContent=(runtimeNeeded&&!nativeReviewRuntime()?'Choose a runtime. ':'')+
    'Opens a separate CLI for native prompts. It cannot show the live test or grant approval.';
  const attached=get('test-workspace-managed-terminal'),runId=workspaceState?.managedTerminal?.runId;
  attached.hidden=!individualTerminalAvailable(runId);
  attached.disabled=attached.hidden||workspaceBusy;
  if(attached.hidden||attached.dataset?.runId!==runId){
    if(attached.dataset)attached.dataset.runId=runId||'';
    const command=get('test-workspace-managed-terminal-command');
    command.hidden=true;command.textContent='';
  }
}
function updateTestWorkspace(state){
  workspaceState=state?.workspace&&Object.hasOwn(workspaceLabels,state.workspace.status)?state:null;
  renderTestWorkspace();
  if(typeof renderCompatibilityRows==='function')renderCompatibilityRows();
  renderCompatibilityBatch();
}
function workspaceError(error,fallback){
  return error?.status&&typeof error.message==='string'&&error.message.trim()?error.message:fallback;
}
async function refreshTestWorkspace(manual=false){
  if(workspaceBusy||!canRunDirectRoleTests())return;
  workspaceBusy=true;renderTestWorkspace();
  try{updateTestWorkspace(await read(workspaceEndpoint));if(manual)notify('Workspace status refreshed');}
  catch(error){updateTestWorkspace(null);notify(workspaceError(error,'Could not check workspace status. Try again.'),'error');}
  finally{workspaceBusy=false;renderTestWorkspace();}
}
function bindTestWorkspace(){
  const dialog=get('test-workspace-dialog'),submit=get('test-workspace-submit'),cancel=get('test-workspace-cancel');
  async function requestReview(action,allowed){
    if(workspaceBusy||!canRunDirectRoleTests()||!allowed())return;
    workspaceReview=null;workspaceBusy=true;renderTestWorkspace();
    try{
      const {review}=await workspacePost({action});
      if(!review||typeof review.id!=='string'||!review.id||typeof review.path!=='string'||!review.path||
        !Array.isArray(review.fixtures)||review.fixtures.some(file=>typeof file!=='string'))throw Error('No review');
      workspaceReview={id:review.id,action};
      get('test-workspace-review-title').textContent=action==='review-reset'?'Review test workspace reset':'Review test workspace';
      get('test-workspace-review-reason').textContent=review.reason||'Review the exact folder and owned fixtures before confirming.';
      get('test-workspace-review-path').textContent=review.path;
      const files=get('test-workspace-review-files');
      files.replaceChildren(...(review.fixtures.length?review.fixtures:['No fixture files']).map(file=>{
        const item=document.createElement('li');item.textContent=file;return item;
      }));
      submit.textContent=action==='review-reset'?'Reset approved workspace':'Create approved workspace'; submit.disabled=false;
      dialog.showModal();cancel.focus();
    }catch(error){notify(workspaceError(error,'Could not prepare this workspace review.'),'error');}
    finally{workspaceBusy=false;renderTestWorkspace();}
  }
  get('test-workspace-create').addEventListener('click',()=>requestReview('review-create',canCreateWorkspace));
  get('test-workspace-reset').addEventListener('click',()=>requestReview('review-reset',canResetWorkspace));
  get('test-workspace-refresh').addEventListener('click',()=>refreshTestWorkspace(true));
  get('test-workspace-managed-terminal').addEventListener('click',async()=>{
    const runId=workspaceState?.managedTerminal?.runId;
    if(workspaceBusy||!individualTerminalAvailable(runId))return;
    const command=get('test-workspace-managed-terminal-command');
    workspaceBusy=true;renderTestWorkspace();command.hidden=true;command.textContent='';
    try{
      const response=await workspacePost({action:'open-managed-test-terminal',runId});
      updateTestWorkspace(response);
      const result=response.managedTerminalAction;
      notify(result?.reason||'The exact test terminal could not be verified.',result?.opened?'success':'error');
      if(response.managedTerminal?.runId===runId&&typeof result?.manualCommand==='string'){
        command.textContent=result.manualCommand;command.hidden=false;
      }
    }catch(error){notify(workspaceError(error,'Could not open the isolated test terminal.'),'error');}
    finally{workspaceBusy=false;renderTestWorkspace();}
  });
  get('test-workspace-runtime').addEventListener('change',renderTestWorkspace);
  get('test-workspace-native-review').addEventListener('click',async()=>{
    const runtime=nativeReviewRuntime();
    if(workspaceBusy||!canRunDirectRoleTests()||!canOpenNativeReview()||!runtime)return;
    const command=get('test-workspace-manual-command');
    workspaceBusy=true;renderTestWorkspace();command.textContent='';command.hidden=true;
    try{
      const response=await workspacePost({action:'open-native-review',runtime});
      if(response?.workspace)updateTestWorkspace(response);
      const result=response?.nativeReview;
      if(result?.opened===true)notify('Native review opened','success','Review prompts in the separate CLI. No compatibility test started.');
      else notify(result?.reason||'Opening the native review terminal was not confirmed.','error');
      if(result?.opened!==true&&typeof result?.manualCommand==='string'&&result.manualCommand){
        command.textContent=result.manualCommand;command.hidden=false;
      }
    }catch(error){notify(workspaceError(error,'Could not open native review. Check workspace status and try again.'),'error');}
    finally{workspaceBusy=false;renderTestWorkspace();}
  });
  get('test-workspace-terminal').addEventListener('click',async()=>{
    if(workspaceBusy||!canRunDirectRoleTests()||!canOpenWorkspaceTerminal())return;
    workspaceBusy=true;renderTestWorkspace();
    try{
      const response=await workspacePost({action:'open-terminal'});
      if(response?.workspace)updateTestWorkspace(response);
      const result=response?.terminal;
      notify(result?.opened===true?'Review the pending prompt in the terminal.':
        typeof result?.reason==='string'&&result.reason?result.reason:'Opening the pending terminal was not confirmed.',result?.opened===true?'info':'error');
    }catch(error){notify(workspaceError(error,'Could not open the pending terminal. Check workspace status again.'),'error');}
    finally{workspaceBusy=false;renderTestWorkspace();}
  });
  cancel.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{workspaceReview=null;});
  dialog.addEventListener('cancel',event=>{if(workspaceBusy)event.preventDefault();});
  get('test-workspace-form').addEventListener('submit',async event=>{
    event.preventDefault();
    if(workspaceBusy||!workspaceReview||!canRunDirectRoleTests())return;
    const {id:reviewId,action}=workspaceReview;workspaceReview=null;
    if(action==='review-reset'&&!canResetWorkspace()){
      dialog.close();notify('Reset unavailable','info','Refresh results and review the workspace again after cleanup.');return;
    }
    workspaceBusy=true;submit.disabled=true;cancel.disabled=true;renderTestWorkspace();
    let failure;
    try{updateTestWorkspace(await workspacePost({action:'apply',reviewId}));}
    catch(error){failure=workspaceError(error,'Could not apply this review. Check the workspace before trying again.');}
    dialog.close();
    let refreshed=false;
    try{updateTestWorkspace(await read(workspaceEndpoint));refreshed=true;}
    catch{updateTestWorkspace(null);}
    finally{workspaceBusy=false;cancel.disabled=false;renderTestWorkspace();}
    const retry=canCreateWorkspace()?'create':canResetWorkspace()?'reset':null;
    const success=workspaceState?.workspace?.status==='approved'?
      (action==='review-create'?'Test workspace created and approved':'Test workspace reset and approved'):'Workspace updated';
    notify(failure||success,failure||!refreshed?'error':'success',
      !refreshed?'Refresh workspace status to verify the result.':failure&&retry?'Review the current files again before retrying.':'');
    get('test-workspace-'+(failure&&retry||'refresh')).focus();
  });
}
function scheduleRoleTestRefresh(){
  clearTimeout(compatibilityPoll);
  if(canRunDirectRoleTests()&&!get('ai-connections').hidden&&!get('role-compatibility').hidden&&compatibilityTests.some(test=>test.latest?.running))
    compatibilityPoll=setTimeout(refreshRoleTests,2500);
}
async function refreshRoleTests(){
  if(resetComplete)return;
  if(compatibilityLoading)return;
  const refresh=get('role-tests-refresh'),status=get('role-test-results-status');
  const historyRefresh=get('history-refresh');
  if(historyRefresh)historyRefresh.disabled=true;
  if(!canRunDirectRoleTests()){
    refresh.disabled=true;
    status.textContent=settings?'Open the normal owner dashboard to view saved diagnostic results.':'';
    return;
  }
  compatibilityLoading=true;
  if(get('test-workspace-refresh'))void refreshTestWorkspace();
  if(get('capability-batch-review'))void readCompatibilityBatch();
  refresh.disabled=true;
  try{
    const {tests}=await read(roleTestEndpoint);
    if(Array.isArray(tests)&&JSON.stringify(tests)!==JSON.stringify(compatibilityTests)){
      compatibilityTests=tests;renderCompatibilityRows();
      if(get('test-workspace-refresh'))renderTestWorkspace();
    }
    status.textContent='';
    scheduleRoleTestRefresh();
  }catch{notify('Could not refresh diagnostic results.','error');}
  finally{refresh.disabled=false;if(historyRefresh)historyRefresh.disabled=false;compatibilityLoading=false;}
}
function bindCompatibilityTests(){
  const dialog=get('role-test-dialog'),submit=get('role-test-submit'),cancel=get('role-test-cancel');
  get('role-tests-refresh').addEventListener('click',refreshRoleTests);
  cancel.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if(compatibilitySubmitting)event.preventDefault();});
  get('role-test-form').addEventListener('submit',async event=>{
    event.preventDefault();
    if(compatibilitySubmitting||!reviewedRoleTest)return;
    const {runtime,model,capability,executionPath,version,profileIdentity,runtimeFingerprint,workspaceRevision}=reviewedRoleTest;
    const status=get('role-test-feedback');
    const row=compatibilityModel(runtime,model)?.checks?.find(entry=>entry.capability===capability&&entry.executionPath===executionPath);
    const previous=compatibilityResult(compatibilityTests,runtime,model,row||{});
    if(!canRunDirectRoleTests()||!row?.runnable||row.version!==version||row.profileIdentity!==profileIdentity||row.runtimeFingerprint!==runtimeFingerprint||
        failedReadinessChecks.has(runtime)||previous?.latest?.running){
      status.textContent='Refresh the connection and review the selected capability and execution path.';
      return;
    }
    compatibilitySubmitting=true;submit.disabled=true;cancel.disabled=true;
    status.textContent='Starting the reviewed test.';
    try{
      const {taskId}=await read(roleTestEndpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({runtime,model,capability,executionPath,runtimeFingerprint,...(workspaceRevision?{workspaceRevision}:{})})});
      compatibilityTests=compatibilityTests.filter(test=>test!==previous);
      compatibilityTests.push({runtime,model,capability,executionPath,version,profileIdentity,runtimeFingerprint,
        latest:{result:null,taskId,running:true},lastPass:previous?.lastPass??null});
      dialog.close();status.textContent='';renderCompatibilityRows();
      get('role-tests-refresh').focus({preventScroll:true});
      await refreshRoleTests();scheduleRoleTestRefresh();
    }catch(error){dialog.close();notify(error.message,'error');}
    finally{compatibilitySubmitting=false;submit.disabled=false;cancel.disabled=false;}
  });
}

function updateCompatibility(){
  const model=get('role-compatibility-model'), previous=model.value, options=[];
  for(const runtime of Object.keys(runtimeLabels)){
    const provider=runtimeInventory.get(runtime);
    if(!provider||provider.cached)continue;
    for(const entry of provider.capabilityCompatibility?.models||[]){
      options.push(new Option((provider.name||runtimeLabels[provider.id])+' · '+(entry.name||entry.id),
        JSON.stringify([provider.id,entry.id])));
    }
  }
  const empty=checkingConnections?'Checking connections...':'Refresh all to discover models';
  model.replaceChildren(...(options.length?options:[new Option(empty,'')]));
  if(options.some(o=>o.value===previous))model.value=previous;
  model.disabled=!options.length;
  const historyModel=get('history-model');
  if(historyModel){
    historyModel.replaceChildren(...(options.length?options.map(o=>new Option(o.textContent,o.value)):[new Option('Refresh AI Connections first','')]));
    historyModel.value=model.value;
    historyModel.disabled=model.disabled;
  }
  if(get('capability-batch-review'))renderCompatibilityBatch();
  renderCompatibilityRows();
  if(get('test-workspace-native-review'))renderTestWorkspace();
}

function showConnectionView(isCompatibility,{refresh=true}={}){
  get('role-compatibility').hidden=!isCompatibility;
  get('connection-inventory').hidden=isCompatibility;
  get('role-compatibility-tab').setAttribute('aria-pressed',String(isCompatibility));
  get('connection-inventory-tab').setAttribute('aria-pressed',String(!isCompatibility));
  if(isCompatibility){
    updateCompatibility();
    if(refresh)void refreshRoleTests();
  }else clearTimeout(compatibilityPoll);
}
for(const [tab,isCompatibility] of [['connection-inventory-tab',false],['role-compatibility-tab',true]]){
  get(tab).addEventListener('click',()=>showConnectionView(isCompatibility));
}
function openInitialConnectionsView(){
  if(location.hash)return;
  const view=new URLSearchParams(location.search).get('view');
  if(view!=='connections'&&view!=='role-tests')return;
  window.history.replaceState(null,'',location.pathname+location.search+'#ai-connections');
  showConnectionView(view==='role-tests',{refresh:false});
}
get('role-compatibility-model').addEventListener('change',()=>{get('history-model').value=get('role-compatibility-model').value;renderCompatibilityRows();renderTestWorkspace();renderCompatibilityBatch();});
get('history-model').addEventListener('change',event=>{
  const model=get('role-compatibility-model');
  model.value=event.target.value;
  model.dispatchEvent(new Event('change'));
});
get('history-refresh').addEventListener('click',()=>refreshRoleTests());
get('open-model-history').addEventListener('click',event=>{
  event.preventDefault();
  location.hash='configuration';route();
  document.querySelector('[data-settings-view="diagnostics"]').click();
  const history=get('model-history');
  history.open=true;
  history.querySelector('summary').focus();
});
bindCompatibilityTests();
bindCompatibilityBatch();
bindTestWorkspace();

function updateConnectionGroups(){
  updateCompatibility();
  const rows=[...connectionCards.values()];
  const count=rows.filter(row=>row.card.dataset.connectionReady==='true').length;
  get('ai-ready-empty').hidden=count>0;
  get('ai-not-ready-group').hidden=count===connectionCards.size;
  get('ai-cache-notice').hidden=![...runtimeInventory.values()].some(provider=>provider.cached);
}

async function loadCachedAiConnections(){
  try{
    const result=await read('/api/ai-connections?cached=1');
    for(const provider of result.providers||[]){
      if(!provider.cached||!connectionCards.has(provider.id)||runtimeInventory.has(provider.id))continue;
      runtimeInventory.set(provider.id,provider);
      renderConnection(provider.id);
    }
    updateConnectionGroups();
    if (!checkingConnections && [...runtimeInventory.values()].some(provider=>provider.cached))
      get('ai-status').textContent='';
  }catch{/* The refresh controls still work if no saved result can be read. */}
}

async function refreshAiConnections(runtime) {
  if(checkingConnections)return;
  createConnectionCards();
  checkingConnections=true;
  updateCompatibility();
  const targets=runtime?[runtime]:Object.keys(runtimeLabels);
  get('refresh-ai').disabled=true;
  for(const [id,{card,refresh}] of connectionCards){
    refresh.setAttribute('aria-disabled','true');
    if(targets.includes(id))card.setAttribute('aria-busy','true');
  }
  get('ai-status').textContent='';
  try {
    const result=await read('/api/ai-connections'+(runtime?'?runtime='+encodeURIComponent(runtime):''));
    setModelInventory(result,runtime);
    const clicked=runtime&&connectionCards.get(runtime)?.refresh;
    const restoreFocus=clicked&&document.activeElement===clicked;
    for(const id of targets)renderConnection(id);
    if(restoreFocus)clicked.focus({preventScroll:true});
    updateConnectionGroups();
    const role=roleData?.agents.find(agent=>agent.role===get('role').value);
    if(role){mcpChoices=currentMcpChoices();renderModelOptions(role,get('model').value);setEffortOptions(role,get('effort').value);showMcpOptions(role);}
    renderAgentRoster();
    renderAssignmentReadiness();
    return true;
  } catch {
    for(const id of targets){failedReadinessChecks.add(id);renderConnection(id);}
    const currentRole=roleData?.agents.find(agent=>agent.role===get('role').value);
    if(currentRole){renderModelOptions(currentRole,get('model').value);setEffortOptions(currentRole,get('effort').value);}
    if(roleData)renderAgentRoster();
    updateConnectionGroups();
    return false;
  } finally {
    for(const {card,refresh} of connectionCards.values()){
      card.removeAttribute('aria-busy');
      refresh.removeAttribute('aria-disabled');
    }
    get('refresh-ai').disabled=false;
    checkingConnections=false;
    updateCompatibility();
  }
}
createConnectionCards();
get('refresh-ai').addEventListener('click',()=>run(()=>checkConnections()));

function displayModel(id,prefix='',name=''){
  return !id||id==='choose-with-codex'?'Choose a model':prefix+(name||id);
}
const plannedCapabilities=['read','edit','test','delegate'];
let agentTeamPlans, planningAgent, planningTeam, savingAgentTeamPlans=false;
const projectPlanCapability=id=>agentTeamPlans?.capabilities?.find(item=>item.id===id)?.label||id;
const reusableAgents=()=>[...(agentTeamPlans?.rosterAgents||[]),...(agentTeamPlans?.agents||[])];
const planMember=id=>reusableAgents().find(agent=>agent.id===id);
const planNewOption=(text,value='')=>new Option(text,value);
const planLabel=(tag,text)=>{const item=document.createElement(tag);item.textContent=text;return item;};

function plannedModelOptions(preferred=''){
  const runtime=get('planned-agent-runtime').value,select=get('planned-agent-model');
  const provider=runtimeInventory.get(runtime);
  const capabilities=plannedCapabilities.filter(value=>get('planned-agent-'+value).checked);
  const passes=provider?.capabilityPasses;
  const discovered=provider&&!provider.cached&&!failedReadinessChecks.has(runtime)?(provider.models||[]):[];
  const models=discovered.filter(model=>!passes||capabilities.every(cap=>passes[model.id]?.includes(cap)));
  const options=models.map(model=>planNewOption(modelLabel(model)+(passes?' \u00b7 '+(passes[model.id]||[]).map(projectPlanCapability).join(', '):''),model.id));
  // An existing plan may be edited without changing its last model. Never put
  // an unchecked value into the picker for a newly created plan.
  if(preferred&&planningAgent?.runtime===runtime&&planningAgent.model===preferred&&!models.some(m=>m.id===preferred))
    options.unshift(planNewOption(displayModel(preferred,'',preferred+' (saved; not checked)'),preferred));
  const placeholder=planNewOption(options.length?'Choose a model':passes?'No model has passed the required capabilities':'Refresh AI Connections for models');
  placeholder.disabled=true;
  select.replaceChildren(placeholder,...options);
  select.value=options.some(o=>o.value===preferred)?preferred:'';
  get('planned-agent-model-help').textContent=passes?'Matches current capability test results only. Running tasks still require a supported workflow and reviewed native permissions.':'Refresh AI Connections to load models. A listed model does not grant permission or verify a capability.';
}
function editPlannedAgent(entry){
  planningAgent=entry||null;
  const form=get('planned-agent-form');
  form.reset();
  form.hidden=!entry||!agentTeamPlans?.canEdit;
  get('planned-agent-cancel').hidden=!entry;
  get('planned-agent-name').value=entry?.name||'';
  get('planned-agent-instructions').value=entry?.instructions||'';
  get('planned-agent-runtime').value=entry?.runtime||'codex';
  for(const value of plannedCapabilities)get('planned-agent-'+value).checked=entry?entry.requiredCapabilities.includes(value):value==='read';
  const role=get('planned-agent-link');
  role.replaceChildren(planNewOption('No linked roster role'),...(agentTeamPlans?.roster||[]).map(item=>planNewOption(roleLabel(item.role),item.role)));
  role.value=entry?.legacyRole||'';
  plannedModelOptions(entry?.model);
  if(entry){get('planned-agent-panel').open=true;get('planned-agent-name').focus();}
}
function editPlannedTeam(entry){
  if(entry)returnTeam=null;
  planningTeam=entry||null;
  get('planned-team-form').reset();
  if(entry)get('add-agent-panel').hidden=true;
  get('planned-team-heading').textContent=entry?'Edit team':'New team';
  get('planned-team-save').textContent=entry?'Save changes':'Create team';
  get('planned-team-cancel').hidden=false;
  get('planned-team-name').value=entry?.name||'';
  get('planned-team-panel').hidden=!entry;
  teamMemberIds=[...(entry?.agents||[])];
  get('team-picker').open=false;
  get('team-search').value='';
  renderTeamMembers(entry?.coordinator||'');
  if(entry)focusTeamEditor();
}
function focusTeamEditor(){
  get('planned-team-name').focus({preventScroll:true});
  get('planned-team-panel').scrollIntoView({block:'start',behavior:'instant'});
}
let teamMemberIds=[],returnTeam;
const selectedPlannedMembers=()=>[...teamMemberIds];
function renderTeamOptions(){
  const options=get('team-options'),query=get('team-search').value.trim().toLowerCase();
  options.replaceChildren();
  for(const agent of agentTeamPlans?.rosterAgents||[]){
    if(teamMemberIds.some(id=>id===agent.id||agent.legacyRole&&planMember(id)?.legacyRole===agent.legacyRole))continue;
    const label=agent.name+' / '+displayModel(agent.model);
    if(!label.toLowerCase().includes(query))continue;
    const add=planLabel('button',label);
    add.type='button';add.dataset.agentId=agent.id;
    add.addEventListener('click',()=>{
      teamMemberIds.push(agent.id);
      get('team-search').value='';
      get('team-picker').open=false;
      renderTeamMembers();
      get('team-picker').querySelector('summary').focus();
    });
    options.append(add);
  }
  if(!options.childElementCount)options.append(planLabel('p',query?'No matches.':'No more agents available.'));
}
get('team-search').addEventListener('input',renderTeamOptions);
get('team-picker').addEventListener('toggle',()=>{
  // A queued toggle can arrive after Enter has already focused a result.
  const picker=get('team-picker');
  if(picker.open&&document.activeElement===picker.querySelector('summary'))get('team-search').focus();
});
get('team-picker').addEventListener('keydown',event=>{
  if(event.key==='Escape'){
    get('team-picker').open=false;get('team-picker').querySelector('summary').focus();
  }else if(event.key==='Enter'&&event.target===get('team-search')){
    event.preventDefault();get('team-options').querySelector('button')?.focus();
  }
});
get('planned-team-coordinator').addEventListener('change',()=>renderTeamMembers());
function renderTeamMembers(preferred=get('planned-team-coordinator').value){
  const members=teamMemberIds.map(planMember).filter(Boolean);
  const delegating=planningTeam?.mode!=='solo';
  const candidates=members.filter(agent=>agent.canCoordinate===true);
  const select=get('planned-team-coordinator'),placeholder=planNewOption(candidates.length?'Choose a coordinator':'Add a Codex member');
  placeholder.disabled=true;
  select.replaceChildren(placeholder,...candidates.map(agent=>planNewOption(agent.name,agent.id)));
  select.value=delegating&&candidates.some(a=>a.id===preferred)?preferred:'';
  select.disabled=!delegating||!candidates.length;
  select.required=delegating;
  get('planned-team-coordinator-field').hidden=!delegating;
  const list=get('planned-team-members');
  list.replaceChildren();
  for(const agent of members){
    const row=document.createElement('div'),copy=document.createElement('div');
    row.dataset.agentId=agent.id;row.setAttribute('role','listitem');
    const lead=agent.id===select.value;
    row.classList.toggle('team-lead',lead);
    copy.append(planLabel('strong',agent.name),planLabel('small',displayModel(agent.model)),
      planLabel('small',lead?'Coordinator':agent.requiredCapabilities.map(projectPlanCapability).join(', ')));
    const remove=planLabel('button','Remove');
    remove.type='button';remove.className='member-remove';
    remove.setAttribute('aria-label','Remove '+agent.name+' from team');
    remove.addEventListener('click',()=>{
      teamMemberIds=teamMemberIds.filter(id=>id!==agent.id);
      renderTeamMembers();
      get('team-picker').querySelector('summary').focus();
    });
    row.append(copy,remove);list.append(row);
  }
  const unused=members.find(a=>a.legacyRole==='ceo'&&a.id!==select.value);
  get('planned-team-coordinator-help').textContent=unused?'Choose '+unused.name+' as coordinator or remove this member. It has no specialist capabilities.':
    !candidates.length?'Add a supported Codex member to coordinate.':
    members.length<2?'Add a specialist alongside the coordinator.':
    'The coordinator only delegates and collects reports on this team. Global permissions stay unchanged.';
  get('planned-team-save').disabled=savingAgentTeamPlans||members.length!==teamMemberIds.length||
    (delegating?members.length<2||!select.value||!!unused:members.length!==1);
  get('team-new-agent').hidden=!roleData?.canManage;
  renderTeamOptions();
}
function treeIcon(kind){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',({info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6M12 7v.25',folder:'M3 7h7l2 2h9v11H3V7Z',edit:'m15 5 4 4M4 20l5-1L20 8a2.8 2.8 0 0 0-4-4L5 15l-1 5Z',remove:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'})[kind]);svg.append(path);return svg;
}
function treeAction(kind,title,action){
  const button=document.createElement('button');button.type='button';button.className='team-icon-button agent-'+kind;
  button.title=title;button.setAttribute('aria-label',title);button.append(treeIcon(kind));button.addEventListener('click',action);return button;
}
function agentIdentity(copy,agent,coordinator){
  const heading=planLabel('span','');
  heading.className='agent-heading';
  heading.append(planLabel('strong',agent.name));
  const modelLabel=planLabel('span',displayModel(agent.model));
  modelLabel.className='agent-model-label';
  heading.append(modelLabel);
  if(coordinator){const badge=planLabel('small','Coordinator');badge.className='agent-coordinator-badge';heading.append(badge);}
  if(agent.soloReason)heading.append(planLabel('small','Unavailable'));
  copy.append(heading);
  const button=treeAction('info','Details for '+agent.name,()=>{
    const dialog=get('agent-info'),fields=get('agent-info-fields');
    get('agent-info-title').textContent=agent.name;
    fields.replaceChildren();
    const field=(name,value)=>fields.append(planLabel('dt',name),planLabel('dd',value));
    field('Runtime',runtimeLabels[agent.runtime]||agent.runtime||'Unavailable');
    field('Model',displayModel(agent.model));
    field('Capabilities',agent.requiredCapabilities.map(projectPlanCapability).join(', ')||'None assigned');
    const proofStatus=proof=>proof?.latest==='failed'?'Failed':proof?.lastPass===true?'Passed':'Not verified';
    for(const check of Array.isArray(agent.checks)?agent.checks:[]){
      const name=projectPlanCapability(check.capability),diagnostic=check.runtimeDiagnostics;
      field(name+' — Runtime diagnostic','Direct: '+proofStatus(diagnostic?.direct)+' · Managed: '+proofStatus(diagnostic?.managed));
      field(name+' — Configured agent verification','Direct: '+proofStatus(check.direct)+' · Managed: '+proofStatus(check.managed)+(check.eligible===true?' · Eligible':check.eligible===false?' · Not eligible':' · Eligibility not verified'));
    }
    if(Array.isArray(agent.checks)&&agent.checks.length)field('Evidence note','Runtime diagnostics use synthetic tests; they do not verify this configured agent or grant capabilities.');
    if(coordinator)field('Responsibility','Team coordinator');
    if(agent.soloEnabled)field('Solo requests',agent.soloReason||'Enabled');
    if(!agent.builtIn)field('Saved record',agent.legacyRole?'Linked to '+agent.legacyRole:'Unlinked. Unavailable for direct requests.');
    dialog.showModal();
  });
  button.setAttribute('aria-haspopup','dialog');
  return button;
}
function projectPlanRow(agent,coordinator,canEdit,edit,remove){
  const row=planLabel('li',''),copy=planLabel('div',''),title=agent.name;
  row.className='team-member-row';copy.className='team-member-copy';
  row.append(copy,agentIdentity(copy,agent,coordinator));
  if(canEdit){if(edit)row.append(treeAction('edit','Edit '+title,edit));if(remove)row.append(treeAction('remove','Remove '+title,remove));}
  return row;
}
function selectRosterAgent(role){
  const select=get('role');if(!roleData?.agents.some(a=>a.role===role))return;
  if(select.value!==role){select.value=role;showRole();}
  const title=get('assignment-title');
  title.focus({preventScroll:true});
  title.scrollIntoView({block:'start',behavior:'instant'});
}
function teamFolder(team,canEdit,open){
  const row=planLabel('li',''),folder=document.createElement('details'),header=planLabel('div',''),summary=planLabel('summary',''),title=planLabel('span',team.name),count=planLabel('span',team.agents.length+' '+(team.agents.length===1?'agent':'agents'));
  row.className='team-folder team-tree-entry';folder.open=open;folder.dataset.teamId=team.id;
  count.className='muted';summary.append(treeIcon('folder'),title,count);folder.append(summary);
  const members=planLabel('ul','');members.className='team-member-list';
  for(const id of team.agents){const agent=planMember(id);if(!agent){members.append(planLabel('li','Unavailable agent'));continue;}
   const member=projectPlanRow(agent,id===team.coordinator,canEdit,agent.builtIn?()=>selectRosterAgent(agent.legacyRole):()=>editPlannedAgent(agent),null);
   members.append(member);
  }
  const readiness=typeof team.directoryReady==='boolean'&&typeof team.readOnlyReady==='boolean'
   ?team.readOnlyReady?(team.directoryReady?'Compatible with inspection and delivery':'Compatible with inspection only')
    :(team.directoryReady?'Compatible with delivery only':'Unavailable for inspection and delivery')
   :team.directoryReady===true?'Available for current-directory tasks':team.dispatchReady===true?'Ready to review':team.eligibility==='verified-capabilities'?'Capabilities verified; review required':'Review required before use';
  const status=planLabel('p',team.mode==='solo'?'Previous solo record. Unavailable for direct requests.':readiness);status.className='muted team-folder-status';
  folder.append(status,members);if(team.dispatchReason){const why=document.createElement('details');why.className='team-folder-status';why.append(planLabel('summary','Run availability'),planLabel('p',team.dispatchReason));folder.append(why);}row.append(folder);
  header.className='team-folder-actions';
  if(canEdit)header.append(
    treeAction('edit','Edit '+team.name,()=>editPlannedTeam(team)),
    treeAction('remove','Remove '+team.name,async()=>{
      if(await confirmReview('All agents and task history will be kept.',[],{title:'Remove '+team.name+'?',destructive:'Remove team'}))
        await saveAgentTeamPlan({action:'delete-team',id:team.id});
    })
  );
  const reviewable=agentTeamPlans.canReviewTeam===true&&team.mode==='delegating'&&(team.dispatchReady===true||team.dispatchReady===undefined&&team.eligibility==='verified-capabilities');
  if(reviewable){const review=planLabel('button','Review read-only run');review.type='button';review.addEventListener('click',()=>openPlannedTeamRun(team));folder.append(review);}
  row.append(header);return row;
}

let reviewedPlannedRun=null,reviewingPlannedTeam=null,submittingPlannedRun=false;
function openPlannedTeamRun(team){
  reviewedPlannedRun=null;
  reviewingPlannedTeam={id:team.id,revision:agentTeamPlans.revision};
  get('planned-run-review-text').textContent='';
  get('planned-run-feedback').textContent='';
  get('planned-run-brief').value='';
  get('planned-run-brief').readOnly=false;
  get('planned-run-start').textContent='Review team';
  get('planned-run-dialog').showModal();
  get('planned-run-brief').focus();
}
get('planned-run-cancel').addEventListener('click',()=>get('planned-run-dialog').close());
get('planned-run-dialog').addEventListener('cancel',event=>{if(submittingPlannedRun)event.preventDefault();});
get('planned-run-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(submittingPlannedRun||!reviewingPlannedTeam||agentTeamPlans?.canReviewTeam!==true)return;
  const status=get('planned-run-feedback'),button=get('planned-run-start'),cancel=get('planned-run-cancel');
  submittingPlannedRun=true;button.disabled=true;cancel.disabled=true;
  try{
    const headers={'Content-Type':'application/json'};
    if(!reviewedPlannedRun){
      const goal=get('planned-run-brief').value.trim();
      const review=await read('/api/team-review',{method:'POST',headers,
        body:JSON.stringify({teamId:reviewingPlannedTeam.id,revision:reviewingPlannedTeam.revision,goal})});
      reviewedPlannedRun=review.review;
      get('planned-run-brief').value=review.goal;
      get('planned-run-brief').readOnly=true;
      get('planned-run-review-text').textContent='Project: '+review.project+'. Members: '+
       review.members.map(member=>roleLabel(member.role)+' ('+displayModel(member.model)+')').join(', ')+
       '. '+(review.approvalProfile==='Routine'?'Auto-review for scoped coordination':'Standard worker prompts')+'. Native approvals remain unchanged. No shell, project file access, edits or tests are granted by this run.';
      button.textContent='Start reviewed team';
      status.textContent='Review these details before starting.';
      return;
    }
    const token=reviewedPlannedRun;
    reviewedPlannedRun=null;
    const accepted=await read('/api/tasks',{method:'POST',headers,body:JSON.stringify({team_review:token})});
    invalidateTaskHistory();
    refreshVisibleTasks();
    get('planned-run-dialog').close();
    notify('Read-only team task queued','success','View progress in Tasks.');
  }catch(error){
    if(!reviewedPlannedRun){
      button.textContent='Review team';
      get('planned-run-brief').readOnly=false;
    }
    status.textContent=error.message||'The read-only team was not started.';
  }finally{submittingPlannedRun=false;button.disabled=false;cancel.disabled=false;}
});

function renderTeamTemplates(){
  const list=get('team-templates-list'),status=get('team-templates-status');
  get('refresh-team-templates').disabled=savingAgentTeamPlans;
  list.replaceChildren();
  if(!agentTeamPlans){status.textContent='Could not load templates. Refresh to try again.';return;}
  status.textContent='';
  const labels={delegate:'Coordinate',read:'Read',edit:'Edit',test:'Check'};
  if(!agentTeamPlans.canEdit)status.textContent='Open the owner dashboard to add teams.';
  for(const template of agentTeamPlans.templates||[]){
    const row=document.createElement('li'),title=planLabel('h3',template.name);
    const summary=planLabel('p',template.description);
    const modelList=document.createElement('ul');
    modelList.setAttribute('aria-label',template.name+' assignments');
    for(const member of template.members||[]){
      const item=document.createElement('li');
      const skills=member.capabilities.map(id=>labels[id]||projectPlanCapability(id)).join(' + ');
      const runtime=runtimeLabels[member.runtime]||member.runtime;
      item.append(planLabel('strong',member.name),planLabel('small',skills),
        planLabel('span',displayModel(member.model,runtime+' \u00b7 ')));
      modelList.append(item);
    }
    const button=planLabel('button',template.existingTeamId?'Added':'Add team');
    button.type='button';
    button.setAttribute('aria-label',button.textContent+' \u00b7 '+template.name);
    if(template.available&&agentTeamPlans.canEdit)button.className='primary';
    if(template.existingTeamId)button.className='template-added';
    button.disabled=!agentTeamPlans.canEdit||!template.available||savingAgentTeamPlans;
    button.addEventListener('click',async()=>{
      if(!agentTeamPlans?.canEdit||savingAgentTeamPlans)return;
      const revision=agentTeamPlans.revision;
      if(!await confirmReview('Add '+template.name+' using these existing agents?\n'+template.members.map(a=>a.name+' - '+displayModel(a.model,(runtimeLabels[a.runtime]||a.runtime)+' / ')).join('\n')))return;
      if(agentTeamPlans?.revision!==revision){status.textContent='Assignments changed. Refresh and review again.';return;}
      await saveAgentTeamPlan({action:'apply-template',id:null,template:template.id});
      status.textContent=get('agent-team-plans-status').textContent;
    });
    row.append(title,summary);
    if(modelList.children.length)row.append(modelList);
    if(template.reason&&!template.existingTeamId){
      const reason=planLabel('p',template.reason);
      reason.id='template-reason-'+template.id;
      reason.className='template-reason';
      button.setAttribute('aria-describedby',reason.id);
      row.append(reason);
      if(template.id==='demo-studio'&&/Edit-capable/i.test(template.reason)&&agentTeamPlans.canEdit){
        reason.textContent='Product Delivery needs two different agents with Edit.';
        const link=planLabel('a','Create or edit agents');
        link.href='#agents';
        reason.append(document.createElement('br'),link);
      }
    }else if(!agentTeamPlans.canEdit)button.setAttribute('aria-describedby',status.id);
    row.append(button);list.append(row);
  }
  if(!list.children.length)status.textContent='No starter templates available. Refresh your agents.';
}
function renderAgentTeamPlans(keepTeamDraft=false){
  if(!agentTeamPlans)return;
  const canEdit=agentTeamPlans.canEdit===true;
  get('planned-agent-form').hidden=!canEdit;
  get('planned-team-form').hidden=!canEdit;
  get('create-team-shortcut').hidden=!canEdit;
  const agents=get('planned-agent-list'),teams=get('planned-team-list');
  const expanded=new Set([...teams.querySelectorAll('details[open][data-team-id]')].map(folder=>folder.dataset.teamId));
  agents.replaceChildren();teams.replaceChildren();
  const toggle=get('default-team-toggle'),builtIn=agentTeamPlans.defaultTeam;
  toggle.hidden=!canEdit||!builtIn?.id;
  toggle.title=builtIn?.enabled===false?'Enable Default Team':'Disable Default Team';
  toggle.setAttribute('aria-label',toggle.title);
  get('default-team-disabled').hidden=builtIn?.enabled!==false;
  toggle.onclick=async()=>{
    const enabled=builtIn.enabled===false;
    if(!canEdit||savingAgentTeamPlans||!builtIn.id)return;
    if(!await confirmReview(enabled?'Make this team available for new tasks.':'New tasks cannot use this team. Agents and history are kept.',[],
      {title:toggle.title+'?',accept:enabled?'Enable team':'Disable team'}))return;
    if(builtIn!==agentTeamPlans?.defaultTeam)return notify('Team settings changed','info','Review the latest settings.');
    toggle.disabled=true;
    try{await saveAgentTeamPlan({action:'set-default-team-enabled',id:builtIn.id,enabled});}
    finally{toggle.disabled=false;toggle.focus();}
  };
  get('default-team-name').textContent=agentTeamPlans.defaultTeam?.name||'Default Team';
  for(const agent of agentTeamPlans.agents){
    const row=projectPlanRow(agent,false,canEdit,()=>editPlannedAgent(agent),async()=>{
      if(await confirmReview('Remove the plan for '+agent.name+'? The existing roster will not change.'))
        void saveAgentTeamPlan({action:'delete-agent',id:agent.id});
    });
    agents.append(row);
  }
  get('planned-agent-panel').hidden=!agentTeamPlans.agents.length;
  for(const team of agentTeamPlans.teams)teams.append(teamFolder(team,canEdit,expanded.has(team.id)));
  editPlannedAgent(null);
  if(!keepTeamDraft)editPlannedTeam(null);
  renderTeamTemplates();
}
let teamLoadVersion=0;
async function loadAgentTeamPlans(){
  if(savingAgentTeamPlans)return;
  const version=++teamLoadVersion;
  const status=get('agent-team-plans-status');
  get('refresh-agent-team-plans').disabled=true;
  status.textContent='Loading teams.';
  try {
    const latest=await sharedRead('/api/agent-teams');
    if(version!==teamLoadVersion)return;
    const editing=!get('planned-team-panel').hidden;
    const keep=editing&&latest.canEdit&&latest.revision===agentTeamPlans?.revision;
    agentTeamPlans=latest;
    renderAgentTeamPlans(keep);
    if(roleData)renderAgentRoster();
    status.textContent=!latest.canEdit?'Teams are read-only in this dashboard.':editing&&!keep?'Team settings changed. Reopen the team to review the latest members.':'';
    if(editing&&!keep)status.scrollIntoView({block:'center'});
  }catch{
    if(version!==teamLoadVersion)return;
    agentTeamPlans=null;
    get('default-team-toggle').hidden=true;
    renderTeamTemplates();
    get('planned-agent-form').hidden=true;get('planned-team-form').hidden=true;get('planned-team-panel').hidden=true;
    get('create-team-shortcut').hidden=true;get('planned-agent-panel').hidden=true;
    get('planned-agent-list').replaceChildren();get('planned-team-list').replaceChildren();
    status.textContent='Could not load teams. Refresh to try again.';
  }finally{if(version===teamLoadVersion)get('refresh-agent-team-plans').disabled=false;}
}
async function saveAgentTeamPlan(change){
  if(!agentTeamPlans?.canEdit||savingAgentTeamPlans)return;
  const status=get('agent-team-plans-status');
  const index=agentTeamPlans.teams.findIndex(team=>team.id===change.id);
  const revision=agentTeamPlans.revision;
  teamLoadVersion++;
  const templateName=agentTeamPlans.templates?.find(t=>t.id===change.template)?.name;
  savingAgentTeamPlans=true;renderTeamTemplates();
  status.textContent='Saving changes.';
  const buttons=['planned-agent-save','planned-team-save','refresh-agent-team-plans'].map(get);
  for(const button of buttons)button.disabled=true;
  try{
    agentTeamPlans=await read('/api/agent-teams',{method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({...change,revision})});
    renderAgentTeamPlans();
    status.textContent='';
    if(change.action==='delete-team'||change.action==='save-team'){
      const summaries=get('planned-team-list').querySelectorAll('details[data-team-id] > summary');
      (summaries[index]||summaries[summaries.length-1]||get('create-team-shortcut')).focus();
    }
    const actionTitles={'set-default-team-enabled':change.enabled?'Default Team enabled':'Default Team disabled','delete-team':'Team removed','save-team':'Team saved','delete-agent':'Saved record removed','save-agent':'Agent record saved'};
    notify(actionTitles[change.action]||(templateName?templateName+' added':'Team saved'),'success',
      change.action==='delete-team'?'Agents and reports were kept.':'Existing assignments and native permissions were not changed.');
  }catch(error){status.textContent=error.message;}
  finally{
    savingAgentTeamPlans=false;renderTeamTemplates();
    for(const button of buttons)button.disabled=false;
    if(!get('planned-team-panel').hidden)renderTeamMembers();
  }
}
get('refresh-agent-team-plans').addEventListener('click',()=>void loadAgentTeamPlans());
get('refresh-team-templates').addEventListener('click',()=>void loadAgentTeamPlans());
get('create-team-shortcut').addEventListener('click',()=>{returnTeam=null;get('add-agent-panel').hidden=true;editPlannedTeam(null);get('planned-team-panel').hidden=false;focusTeamEditor();});
get('planned-agent-cancel').addEventListener('click',()=>editPlannedAgent(null));
get('planned-team-cancel').addEventListener('click',()=>{
  const entry=[...get('planned-team-list').querySelectorAll('details[data-team-id]')].find(el=>el.dataset.teamId===planningTeam?.id);
  editPlannedTeam(null);
  (entry?.parentElement.querySelector('.team-folder-actions .agent-edit')||get('create-team-shortcut')).focus();
});
get('planned-agent-runtime').addEventListener('change',()=>plannedModelOptions());
for(const cap of plannedCapabilities)get('planned-agent-'+cap).addEventListener('change',()=>plannedModelOptions(get('planned-agent-model').value));
get('planned-agent-form').addEventListener('submit',event=>{
  event.preventDefault();
  if(!planningAgent)return;
  void saveAgentTeamPlan({action:'save-agent',id:planningAgent.id,name:get('planned-agent-name').value.trim(),
   instructions:get('planned-agent-instructions').value.trim(),runtime:get('planned-agent-runtime').value,
   model:get('planned-agent-model').value,legacyRole:get('planned-agent-link').value||null,
   requiredCapabilities:plannedCapabilities.filter(value=>get('planned-agent-'+value).checked)});
});
get('planned-team-form').addEventListener('submit',event=>{
  event.preventDefault();
  if(get('planned-team-save').disabled)return;
  const mode=planningTeam?.mode||'delegating';
  void saveAgentTeamPlan({action:'save-team',id:planningTeam?.id||null,name:get('planned-team-name').value.trim(),
   mode,agents:selectedPlannedMembers(),coordinator:mode==='delegating'?get('planned-team-coordinator').value:null});
});

async function loadRoles(preferred=get('role').value) {
  void loadAgentTeamPlans();
  roleData = await read('/api/roles');
  for(const id of guidanceDrafts.keys()){
    if(!roleData.agents.some(agent=>agent.role===id))guidanceDrafts.delete(id);
  }
  get('guidance-editor').hidden=!roleData.agents.length;
  get('role-settings-mode').hidden=roleData.canApply;
  get('role-settings-mode').textContent=roleData.canApply?'':'Read-only preview. Open the owner dashboard with editing enabled to change assignments.';
  get('role').replaceChildren(...roleData.agents.map(agent => new Option(agent.displayName||roleLabel(agent.role), agent.role)));
  if(roleData.agents.some(agent=>agent.role===preferred))get('role').value=preferred;
  renderAgentRoster();
  if(!get('planned-team-panel').hidden)renderTeamMembers();
  get('role').disabled = false;
  showRole();
}

async function refreshModels() {
  const button = get('refresh-models');
  if (button.disabled) return;
  button.disabled = true;
  get('model-source').textContent = 'Checking the AI Connections inventory.';
  try {
    if(!await refreshAiConnections())get('model-source').textContent='Could not verify current models. Refresh to try again.';
  }finally{button.disabled=false;}
}

const isOpenCodeModelRole=role=>role?.harness==='opencode'&&roleData?.opencodeModelRoles?.includes(role.role);
const canChooseLocal=role=>isOpenCodeModelRole(role)||role?.role==='engineer'&&roleData?.canUseLocalEngineer||roleModelGroups(role).some(group=>group.runtime==='opencode');
const canChooseCodex=role=>role?.harness==='codex'||roleData?.canRestoreCodexRoles?.includes(role?.role)||role?.role==='engineer'&&roleData?.canRestoreCodexEngineer;
function inventoryGroups(eligible){
  return [...runtimeInventory.values()]
    .filter(p=>!p.cached&&!failedReadinessChecks.has(p.id)&&p.assignment?.models?.length&&eligible(p.assignment))
    .map(p=>({runtime:p.id,label:p.name||runtimeLabels[p.id]||p.id,models:p.assignment.models,byRole:p.assignment.modelsByRole}));
}
const addAgentModelGroups=()=>inventoryGroups(assignment=>assignment.canCreateAgent).map(group=>({...group,models:group.runtime==='opencode'?(runtimeInventory.get(group.runtime)?.assignment?.creationModels||[]):group.models})).filter(group=>group.models.length);
const addAgentModels=()=>addAgentModelGroups().flatMap(group=>group.models);
function roleModelGroups(role){
  if(!role)return [];
  return inventoryGroups(assignment=>assignment.roles.includes(role.role)).map(group=>{
    const models=group.byRole?group.byRole[role.role]||[]:group.models;
    // A saved model ID must not silently resolve to another runtime.
    return {...group,models:models.filter(model=>model.id!==role.model||group.runtime===role.harness)};
  }).filter(group=>group.models.length);
}
const roleModelChoices=role=>roleModelGroups(role).flatMap(group=>group.models);
function modelOptionGroup({label,models}){
  const group=document.createElement('optgroup');
  group.label=label;
  group.append(...models.map(model=>new Option(modelLabel(model),model.id)));
  return group;
}
const canSelectRoleModel=role=>canChooseCodex(role)||canChooseLocal(role);
const modelLabel=model=>displayModel(model?.id,'',model?.name);
const savedCapabilities=role=>role.capabilities??(role.capability?[role.capability]:[]);
function localAssignmentScope(role){
 const caps=savedCapabilities(role);
 if(caps.includes('delegate'))return 'OpenCode coordination is a restricted read-only workflow with one configured Codex reader; edits and project checks are unavailable.';
 if(caps.includes('edit')&&caps.every(cap=>['read','edit'].includes(cap)))return 'Approved non-Git directory edits use native file tools. Shell and external directories remain unavailable.';
 if(caps.length===1&&caps.includes('read'))return 'Only approved read-only tasks are supported.';
 return 'Only verified managed workflows are available.';
}
const roleLabel=role=>Object.hasOwn(profileLabels,role)?profileLabels[role]:role.replace(/^./,char=>char.toUpperCase()).replaceAll('-',' ').replaceAll('_',' ');
function assignmentAction(role,model){
  if(!role||!model)return null;
  const runtime=roleModelGroups(role).find(group=>group.models.some(m=>m.id===model))?.runtime;
  if(role.harness==='codex'&&runtime==='opencode')return 'use-local';
  if(role.harness==='opencode'&&runtime==='codex'&&canChooseCodex(role))return 'use-codex';
  return null;
}
function showAssignmentHint(role){
  const action=assignmentAction(role,get('model').value);
  get('model-help').textContent=action==='use-local'?localAssignmentScope(role)+' Shell and extra MCP tools are off.':
    action==='use-codex'?'The agent will return to its saved Codex permissions.':
    !canSelectRoleModel(role)?'Model changes are not available for this agent.':
    role.harness==='opencode'?localAssignmentScope(role):
    selectedAgentCapabilities().includes('test')?'Project checks require a verified workflow. Compatibility tests do not grant permissions.':
    '';
}
function renderModelOptions(role,selectedModel) {
  const reported=roleModelChoices(role);
  const select=get('models');
  const preferred=selectedModel||role.model;
  const selected=reported.some(entry=>entry.id===preferred)?preferred:'';
  const placeholder=new Option(reported.length?'Choose a model':'No available models','');
  placeholder.disabled=true;
  select.replaceChildren(placeholder,...roleModelGroups(role).map(modelOptionGroup));
  select.value=selected;
  select.disabled=!roleData.canApply||!reported.length;
  get('model').value=selected;
  get('current-role-model').textContent=displayModel(role.model,'Assigned: ',reported.find(entry=>entry.id===role.model)?.name||catalogs.get(role.harness)?.models.find(entry=>entry.id===role.model)?.name);
  get('model-source').textContent=reported.length===1?'1 available model':reported.length?reported.length+' available models':'Refresh models to check what is available now.';
  showAssignmentHint(role);
  syncAgentCapabilities(role);
  get('apply-role').disabled=!selected||!roleData.canApply;
}

function setEffortOptions(role,previous) {
  const model=catalogs.get(role.harness)?.models.find(entry=>entry.id===get('model').value.trim());
  const known=model?.efforts?.length;
  const efforts=role.harness==='codex' ? (known ? allowedEfforts.filter(effort=>model.efforts.includes(effort)) : allowedEfforts) : [role.effort];
  get('effort').replaceChildren(...efforts.map(effort=>new Option(effort,effort)));
  const selected=efforts.includes(previous) ? previous : '';
  if (!selected) get('effort').prepend(new Option('Choose a supported effort',''));
  get('effort').value=selected;
  get('effort').disabled=!roleData.canApply||role.harness!=='codex';
}

const profileLabels={
  ceo:'CEO',cto:'CTO',devops:'DevOps',engineer:'Engineer',qa:'QA',notetaker:'Note-taker','note-taker':'Note-taker',
  'backend-engineer':'Backend Engineer','ui-ux-engineer':'UI/UX Engineer'
};
const agentCapabilityNames={read:'Read and report',edit:'Edit (create or modify files)',test:'Run checks',delegate:'Delegate and collect'};
function selectedAgentCapabilities(){return [...get('agent-capabilities').querySelectorAll('input:checked')].map(input=>input.value);}
function showAgentCapabilities(role){
  const box=get('agent-capabilities');
  box.replaceChildren();
  for(const [id,name] of Object.entries(agentCapabilityNames)){
    const label=document.createElement('label'),input=document.createElement('input');
    input.type='checkbox';
    input.value=id;
    input.checked=savedCapabilities(role).includes(id);
    label.append(input,document.createTextNode(name));
    box.append(label);
  }
}
function syncAgentCapabilities(role){
  const selectable=role.selectableCapabilities||[];
  const coordinator=savedCapabilities(role).includes('delegate');
  const switching=assignmentAction(role,get('model').value);
  const restricted=isOpenCodeModelRole(role);
  for(const input of get('agent-capabilities').querySelectorAll('input')){
    input.disabled=!roleData.canApply||!!switching||restricted||input.value==='delegate'||coordinator||!selectable.includes(input.value);
    input.closest('label').hidden=input.value==='delegate'&&!coordinator;
  }
  get('agent-capability-help').textContent=!roleData.canApply?'Read-only preview.':
    switching?'These are the current runtime settings. Save capability changes separately before switching runtimes.':
    restricted?'Only the model can change for this OpenCode agent. Its capabilities are fixed by the managed workflow.':
    coordinator?'The coordinator requires Delegate and collect.':
    !selectable.length?'Capability editing is unavailable for this assignment.':
    'Choose at least one capability. Native approvals still apply.';
}
function showProfileSummary(role){
  const profile=role.permissionProfile;
  const selected=selectedAgentCapabilities();
  get('permission-summary').textContent=role.harness!=='codex'
    ?'Native permissions are configured in the runtime. Enforcement is unverified here.'
    :['backend-engineer','ui-ux-engineer'].includes(profile)
      ?'Launch blocked. This runtime cannot enforce separate write paths in the shared checkout.'
      :selected.includes('edit')
        ?'Approved directory edits require a supported workspace-write workflow. Paths within the checkout are not isolated from one another.'
        :profile==='engineer'
          ?'File editing is not selected for directory work. Native permissions still apply.'
        :profile==='ceo'
          ?'Native read-only launch. MultiVision checks access to task coordination tools.'
          :profile==='qa'
            ?'Native read-only launch. QA relies on verified execution evidence. Test-file writes are blocked when their paths cannot be enforced.'
            :'Native read-only launch. CEO coordination tools are unavailable to this role.';
}
get('agent-capabilities').addEventListener('change',()=>{
 const role=roleData?.agents.find(agent=>agent.role===get('role').value);
 if(!role)return;
 showProfileSummary(role);
 showAssignmentHint(role);
});
const guidanceDrafts=new Map();
const guidanceInput=get('agent-guidance');
const guidanceRole=()=>roleData?.agents.find(agent=>agent.role===get('role').value);
function syncGuidance(role){
  const draft=guidanceDrafts.get(role.role);
  const editable=roleData.canManage===true&&typeof role.guidance==='string'&&!!roleData.revision;
  guidanceInput.readOnly=!editable||!!draft?.saving;
  get('save-guidance').hidden=!editable;
  get('save-guidance').disabled=!draft||guidanceInput.readOnly||!!draft.stale||draft.value.length>1600;
  get('discard-guidance').hidden=!draft||guidanceInput.readOnly;
  get('reload-guidance').hidden=!editable||!draft?.stale;
  get('guidance-count').textContent=guidanceInput.value.length+' / 1600';
  get('guidance-status').textContent=!editable?'Custom instructions are read-only.':draft?.stale?'Settings changed. Reload to review your draft.':
    draft?.error||(draft?'Unsaved instructions':'');
}
function showGuidance(role){
  const draft=guidanceDrafts.get(role.role);
  if(draft&&draft.base!==role.guidance)draft.stale=true;
  get('guidance-editor').hidden=false;
  guidanceInput.value=draft?.value??role.guidance??'';
  get('core-guidance').open=false;
  get('instructions').textContent=role.coreInstructions??role.instructions??'';
  syncGuidance(role);
}
guidanceInput.addEventListener('input',()=>{
  const role=guidanceRole();
  if(!role||guidanceInput.readOnly)return;
  const draft=guidanceDrafts.get(role.role)||{base:role.guidance};
  draft.value=guidanceInput.value;
  if(!draft.stale&&draft.value.trim()===role.guidance)guidanceDrafts.delete(role.role);
  else guidanceDrafts.set(role.role,draft);
  syncGuidance(role);
});
get('discard-guidance').onclick=()=>{
  const role=guidanceRole();
  guidanceDrafts.delete(role.role);showGuidance(role);guidanceInput.focus();
};
get('reload-guidance').onclick=()=>run(async()=>{
  const role=guidanceRole(),draft=guidanceDrafts.get(role.role);
  if(!draft?.stale)return;
  if(!await confirmReview('Reloading resets unsaved model and permission edits. Your instructions draft will be kept.',[],{title:'Reload agent settings?',accept:'Reload'}))return;
  await loadRoles(role.role);
  const latest=guidanceRole();
  if(latest?.role!==role.role||!roleData.canManage)return;
  if(!await confirmReview('Compare your draft with the latest saved instructions. You can still edit before saving.',[],
    {title:'Keep your draft?',rows:[['Instructions',latest.guidance||'None',draft.value||'None']],accept:'Keep draft'}))return;
  draft.base=latest.guidance;draft.stale=false;draft.error='';
  syncGuidance(latest);guidanceInput.focus();
});
get('guidance-editor').addEventListener('submit',event=>{
  event.preventDefault();
  const role=guidanceRole(),draft=guidanceDrafts.get(role?.role);
  if(!draft||!roleData.canManage||get('save-guidance').disabled)return;
  run(async()=>{
    const guidance=draft.value.trim(),revision=roleData.revision;
    draft.saving=true;syncGuidance(role);
    try{
      const result=await read('/api/agent-roster',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'set-guidance',role:role.role,revision,guidance})});
      if(!result?.revision)throw Error('Refresh agent settings to verify the save.');
      role.guidance=guidance;roleData.revision=result.revision;
      guidanceDrafts.delete(role.role);
      if(guidanceRole()===role)guidanceInput.value=guidance;
      notify(guidance?'Instructions saved':'Instructions cleared','success','Applies on the next agent launch.');
    }catch(error){
      const active=/active task|running task|release this agent/i.test(error.message);
      draft.stale=error.status===409&&!active&&/changed|reload|revision/i.test(error.message);
      draft.error=active?'Finish active tasks and release this agent before saving instructions.':error.message;
      notify('Instructions not saved','error',draft.stale?'Settings changed. Reload to review your draft.':draft.error);
    }finally{
      draft.saving=false;
      if(guidanceRole()===role)syncGuidance(role);
    }
  });
});
function showRole() {
  const role = roleData.agents.find(agent => agent.role === get('role').value);
  if (!role) return;
  for(const button of document.querySelectorAll('.agent-roster [data-role]'))
    button.setAttribute('aria-pressed',String(button.dataset.role===role.role));

  const toggle=get('toggle-solo'),enabled=!!role.soloEnabled;
  toggle.hidden=!roleData.canManage||role.role==='ceo'||(!enabled&&(role.harness!=='codex'||!savedCapabilities(role).includes('edit')));
  toggle.textContent=enabled?'Disable solo requests':'Enable solo requests';
  toggle.onclick=async()=>{
    if(await confirmReview(toggle.textContent+' for '+(role.displayName||roleLabel(role.role))+'? Team membership and native permissions will stay the same.'))
      run(()=>updateTeam({action:'set-solo',role:role.role,enabled:!enabled},'Solo availability updated.'));
  };
  get('assignment-title').textContent='Edit '+(role.displayName||roleLabel(role.role));
  if(!roleData.canApply)get('assignment-title').textContent=role.displayName||roleLabel(role.role);
  get('role-editor').hidden = false;
  renderAssignmentReadiness(role);
  showAgentCapabilities(role);
  showProfileSummary(role);
  get('model').value = role.model;
  renderModelOptions(role,role.model);
  setEffortOptions(role,role.effort);
  showGuidance(role);
  mcpChoices={...role.mcpServers};
  showMcpOptions(role);
  get('role-status').textContent = '';
  get('apply-role').hidden = !canSelectRoleModel(role)||!roleData.canApply;
  get('apply-role').disabled = !roleData.canApply||!get('models').value;
  get('apply-help').textContent=roleData.canApply?
    'Changes apply across projects and do not restart running agents.':
    '';
}

function selectedMcpRuntime(role){
  const picked=get('model').value;
  return roleModelGroups(role).find(group=>group.models.some(m=>m.id===picked))?.runtime||role.harness;
}
const internalMcpServer=name=>typeof name==='string'&&(name.toLowerCase().startsWith('mvscope_')||['multivision','herdr-session','multivision_ceo','multivision_report','mvreport'].includes(name.toLowerCase()));
let mcpToolReviewGeneration=0;
function addMcpToolReview(role,servers){
  const host=get('mcp-assignments'),generation=++mcpToolReviewGeneration;
  const scope=role.mcpToolSelection;
  if(scope){const summary=document.createElement('p');summary.textContent='Saved tool scope: '+scope.server+' · '+scope.checkout+' · '+(scope.tools?.map(tool=>tool.name).join(', ')||'No tools (server disabled)');host.append(summary);}
  const guidance=text=>{const message=document.createElement('p');message.className='muted';message.textContent=text;host.append(message);};
  if(!roleData.canApply||!settings?.project||settings.historyOnly||settings.projectless){guidance('Open the normal owner dashboard for a registered project to review MCP tools.');return;}
  if(role.harness!=='codex'||selectedMcpRuntime(role)!=='codex'||savedCapabilities(role).includes('delegate')||role.appsEnabled!==false||roleData.useModelOverrides!==true){guidance('Choose a supported non-delegating Codex agent with apps disabled and model overrides enabled before reviewing tools.');return;}
  if(role.mcpSelectionOnly!==true){guidance('Save an exact server selection before reviewing individual tools.');return;}
  const enabled=Object.entries(role.mcpServers||{}).filter(([name,value])=>value===true&&!internalMcpServer(name)).map(([name])=>name);
  if((!scope&&enabled.length>1)||(scope&&enabled.some(name=>name!==scope.server))){guidance('Disable other ordinary servers and save the selection before reviewing tools.');return;}
  const candidates=(servers||[]).filter(server=>server.enabled===true&&!internalMcpServer(server.name)&&(scope||enabled.length===0||server.name===enabled[0]));
  if(!candidates.length){guidance('Refresh MCP inventory and select an enabled registered ordinary server compatible with the saved selection.');return;}
  const box=document.createElement('section'),heading=document.createElement('h3'),note=document.createElement('p'),label=document.createElement('label'),select=document.createElement('select'),prepare=document.createElement('button'),status=document.createElement('p'),steps=document.createElement('div');
  box.className='mcp-tool-review';
  heading.textContent='Review individual MCP tools';note.textContent='This reviews the saved agent configuration and does not save model or capability drafts. Only a verified local credential-free stdio server can be reviewed. Unsupported transports cannot be reviewed. Tool selection does not change native sandbox or approval prompts.';
  label.textContent='Server';select.setAttribute('aria-label','Server to review');for(const server of candidates)select.append(new Option(server.name,server.name));
  prepare.type='button';prepare.textContent='Review server transport';status.setAttribute('role','status');box.append(heading,note,label,select,prepare,status,steps);host.append(box);
  const identity={role:role.role,revision:roleData.revision};
  const current=()=>generation===mcpToolReviewGeneration&&get('role').value===identity.role&&roleData?.revision===identity.revision;
  const request=data=>read('/api/mcp-tool-review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  let token=null,attempt=0;
  const invalidate=()=>{attempt++;token=null;steps.replaceChildren();};
  select.addEventListener('change',invalidate);
  prepare.addEventListener('click',async()=>{
    invalidate();if(!current()||busy)return;const activeAttempt=attempt;prepare.disabled=true;status.textContent='Reviewing transport; the server has not started.';
    try{
      const server=select.value,result=await request({action:'prepare',role:identity.role,revision:identity.revision,server});
      if(!current()||attempt!==activeAttempt||server!==select.value)return;
      if(result.stage!=='transport'||result.role!==identity.role||result.server!==server||typeof result.review!=='string'||typeof result.checkout!=='string'||typeof result.transport?.command!=='string'||!Array.isArray(result.transport.args)||result.transport.args.some(arg=>typeof arg!=='string')||typeof result.transport.cwd!=='string'||!/^[a-f0-9]{64}$/i.test(result.transport.commandSha256||'')||(result.transport.scriptSha256&&!/^[a-f0-9]{64}$/i.test(result.transport.scriptSha256)))throw Error('Transport review is unavailable.');
      token=result.review;const t=result.transport,details=document.createElement('pre'),start=document.createElement('button'),cancel=document.createElement('button');
      details.textContent='Checkout: '+result.checkout+'\nCommand: '+String(t.command||'')+'\nArguments: '+JSON.stringify(t.args||[])+'\nWorking directory: '+String(t.cwd||'')+'\nCommand SHA-256: '+String(t.commandSha256||'')+(t.scriptSha256?'\nScript SHA-256: '+t.scriptSha256:'');
      start.type=cancel.type='button';start.textContent='Start reviewed server and inspect tools';cancel.textContent='Cancel';cancel.onclick=()=>{invalidate();status.textContent='Review cancelled.';};
      steps.replaceChildren(details,start,cancel);status.textContent='Review the exact transport before starting the server.';
      start.onclick=async()=>{
        if(!current()||!token)return;const review=token;token=null;start.disabled=true;status.textContent='Starting reviewed server to inspect its catalog…';
        try{
          const catalog=await request({action:'catalog',review});if(!current()||attempt!==activeAttempt||server!==select.value)return;
          if(catalog.stage!=='catalog'||catalog.role!==identity.role||catalog.server!==server||typeof catalog.review!=='string'||!/^[a-f0-9]{64}$/.test(catalog.catalogFingerprint||'')||!Array.isArray(catalog.tools)||catalog.tools.length>256||new Set(catalog.tools.map(tool=>tool?.name)).size!==catalog.tools.length||catalog.tools.some(tool=>!/^[A-Za-z0-9_.-]{1,128}$/.test(tool?.name||'')||!/^[a-f0-9]{64}$/.test(tool.descriptorFingerprint||'')))throw Error('Catalog review is unavailable.');
          token=catalog.review;const list=document.createElement('fieldset'),legend=document.createElement('legend'),help=document.createElement('p'),apply=document.createElement('button'),cancelCatalog=document.createElement('button');
          legend.textContent='Select tools';list.append(legend);help.textContent='One ordinary server is supported. Applying replaces previous broad ordinary server selections. Selecting none disables all ordinary MCP servers. Native sandbox and approval prompts do not change.';
          for(const tool of catalog.tools){const item=document.createElement('label'),input=document.createElement('input'),text=document.createElement('span');input.type='checkbox';input.value=tool.name;text.textContent=tool.name+(tool.description?' — '+tool.description:'');item.append(input,text);list.append(item);}
          apply.type=cancelCatalog.type='button';apply.textContent='Apply reviewed tools';cancelCatalog.textContent='Cancel';cancelCatalog.onclick=()=>{invalidate();status.textContent='Review cancelled.';};steps.replaceChildren(help,list,apply,cancelCatalog);status.textContent='Catalog fingerprint: '+catalog.catalogFingerprint;
          apply.onclick=async()=>{
            if(apply.disabled||!current()||attempt!==activeAttempt||!token)return;
            const names=[...list.querySelectorAll('input:checked')].map(input=>input.value);
            if(names.length>32){status.textContent='Select at most 32 tools.';return;}
            apply.disabled=true;
            const accepted=await confirmReview('This replaces prior broad ordinary server selections. Only one ordinary server is supported; an empty selection disables all ordinary MCP servers. Native sandbox and approval prompts remain unchanged.',names,{title:'Apply reviewed tools?',accept:'Apply reviewed tools'});
            if(!accepted||!current()||attempt!==activeAttempt||!token){if(current()&&attempt===activeAttempt)apply.disabled=false;return;}
            const reviewToken=token;token=null;cancelCatalog.disabled=true;status.textContent='Applying reviewed tools…';
            try{
              const result=await request({action:'apply',review:reviewToken,tools:names});
              if(!current()||attempt!==activeAttempt)return;
              if(typeof result.revision!=='string')throw Error('Could not verify the saved scope. Refresh agent settings.');
              roleData.revision=result.revision;
              role.mcpToolSelection={server,checkout:resultCheckout,tools:catalog.tools.filter(tool=>names.includes(tool.name)),catalogFingerprint:catalog.catalogFingerprint};
              role.mcpSelectionOnly=true;
              role.mcpServers=Object.fromEntries(Object.entries(role.mcpServers||{}).filter(([name,value])=>internalMcpServer(name)&&value===false));
              if(names.length)role.mcpServers[server]=true;
              mcpChoices={...role.mcpServers};
              invalidate();showMcpOptions(role);get('role-status').textContent='Reviewed tools saved.';
            }catch(error){if(current()&&attempt===activeAttempt){invalidate();status.textContent=error.message;}}
          };
        }catch(error){if(current()&&attempt===activeAttempt){invalidate();status.textContent=error.message;}}
      };
      const resultCheckout=result.checkout;
    }catch(error){if(current()&&attempt===activeAttempt){invalidate();status.textContent=error.message;}}finally{if(current())prepare.disabled=false;}
  });
}
function showMcpOptions(role) {
  mcpToolReviewGeneration++;
  get('mcp-assignments').replaceChildren();
  assignments.clear();
  const runtime=selectedMcpRuntime(role),supported=['codex','opencode'].includes(runtime);
  const inventory=mcpInventories.get(runtime),servers=inventory?.servers;
  const runtimeName=runtimeLabels[runtime]||runtime;
  get('refresh-mcp').hidden=!supported;
  get('mcp-unavailable').textContent='';
  if(!supported||runtime==='opencode'||runtime!==role.harness){
    get('mcp-status').textContent=!supported?'MCP inventory is not available for this connection.':
      inventory?.error||(servers?servers.length+' configured in the '+runtimeName+' profile. Connection status was not checked.':
        'Refresh to see the servers configured in the '+runtimeName+' profile.');
    if(runtime==='opencode')get('mcp-unavailable').textContent='Read-only list. These servers are not enabled for managed OpenCode tasks.';
    else if(supported)get('mcp-unavailable').textContent='Apply the model assignment before editing MCP settings.';
    for(const server of servers||[]){
      const item=document.createElement('p');
      item.textContent=server.name+' — '+(internalMcpServer(server.name)?'internal managed':server.enabled?'enabled in profile':'disabled in profile');
      get('mcp-assignments').append(item);
    }
    addMcpToolReview(role,servers);
    return;
  }
  const byName=new Set((servers||[]).map(server=>server.name));
  get('mcp-status').textContent=inventory?.error||(servers?servers.length+' configured in the Codex profile.':
    'Refresh to see the MCP servers configured for Codex.');
  const savedNames=Object.keys(mcpChoices).filter(name=>!internalMcpServer(name)&&!byName.has(name));
  get('mcp-unavailable').textContent=savedNames.length?(servers?'Saved entries not registered in this profile: ':'Saved entries not checked: ')+savedNames.join(', ')+(servers?'. Unregistered overrides are preserved in inheritance mode.':'.'):'';
  for (const server of servers||[]) {
    const name=server.name, caption=document.createElement('label'), control=document.createElement('select');
    if(internalMcpServer(name)){
      caption.textContent=name+' — internal managed';control.id='mcp-'+name;caption.htmlFor=control.id;
      control.append(new Option('Managed internally',''));control.disabled=true;
      get('mcp-assignments').append(caption,control);continue;
    }
    caption.textContent=name+' (profile '+(server.enabled?'enabled':'disabled')+')';
    control.id='mcp-'+name;
    caption.htmlFor=control.id;
    if(role.mcpSelectionOnly){
      control.append(new Option('Not selected','false'),new Option('Selected','true'));
    }else{
      control.append(new Option('Inherit ('+(server.enabled?'enabled':'disabled')+')',''),new Option('Enable','true'),new Option('Disable','false'));
    }
    control.value=Object.hasOwn(mcpChoices,name)?String(mcpChoices[name]):role.mcpSelectionOnly?'false':'';
    control.disabled=!roleData.canApply||!!role.mcpToolSelection;
    assignments.set(name,control);
    get('mcp-assignments').append(caption,control);
  }
  addMcpToolReview(role,servers);
}
function currentMcpChoices() {
  const choices={...mcpChoices};
  for(const [name,control] of assignments){
    if(control.disabled) continue;
    if(control.value==='') delete choices[name];
    else choices[name]=control.value==='true';
  }
  return choices;
}
function reviewedMcpOverrides(){
  return Object.fromEntries([...assignments].filter(([,control])=>!control.disabled&&control.value!=='')
    .sort(([a],[b])=>a.localeCompare(b)).map(([name,control])=>[name,control.value==='true']));
}
function selectedMcpNames() {
  return [...assignments].filter(([, control])=>!control.disabled && control.value==='true').map(([name])=>name).sort();
}
get('refresh-mcp').addEventListener('click',async()=>{
  const control=get('refresh-mcp'),role=roleData?.agents.find(agent=>agent.role===get('role').value);
  if(control.disabled||!role)return;
  const runtime=selectedMcpRuntime(role);
  if(!['codex','opencode'].includes(runtime))return;
  control.disabled=true;
  get('mcp-status').textContent='Checking the '+runtimeLabels[runtime]+' profile.';
  try {
    const data=await read('/api/mcp-servers?runtime='+encodeURIComponent(runtime));
    if(data.runtime!==runtime||!Array.isArray(data.servers))throw new Error('Could not verify the selected MCP inventory.');
    mcpInventories.set(runtime,{servers:data.servers});
  }catch(error){
    mcpInventories.set(runtime,{error:error.message+' Saved settings were not changed.'});
  }finally{
    control.disabled=false;
    const current=roleData?.agents.find(agent=>agent.role===get('role').value);
    if(current){mcpChoices=currentMcpChoices();showMcpOptions(current);}
  }
});
function renderAgentRoster(){
  if(!roleData)return;
  const list=get('agent-roster'),solo=get('solo-roster'),other=get('other-roster');
  list.replaceChildren();solo.replaceChildren();other.replaceChildren();
  get('team-size').textContent=roleData.agents.length+(roleData.agents.length===1?' agent':' agents');
  const configured=agentTeamPlans?.rosterAgents||[];
  for(const agent of roleData.agents){
    const info=configured.find(a=>a.legacyRole===agent.role);
    const defaultMember=!(agent.directoryOnly||info?.directoryOnly);
    const destinations=defaultMember?[list]:[];
    if(agent.soloEnabled||info?.soloEnabled)destinations.push(solo);
    if(!destinations.length)destinations.push(other);
    for(const destination of destinations){
      const row=document.createElement('li'),copy=document.createElement('button');
      copy.type='button';copy.dataset.role=agent.role;copy.setAttribute('aria-pressed',String(get('role').value===agent.role));
      copy.addEventListener('click',()=>selectRosterAgent(agent.role));
      const name=agent.displayName||info?.name||roleLabel(agent.role);
      const capabilities=savedCapabilities(agent);
      const coordinator=agentTeamPlans?.defaultTeam?.coordinator?planMember(agentTeamPlans.defaultTeam.coordinator)?.legacyRole:'ceo';
      const identity={...info,name,builtIn:true,legacyRole:agent.role,runtime:agent.harness,model:agent.model,
        requiredCapabilities:capabilities,soloEnabled:agent.soloEnabled||info?.soloEnabled};
      row.append(copy,agentIdentity(copy,identity,agent.role===coordinator));
      if(roleData.canManage){
        row.append(treeAction('edit','Edit '+name,()=>selectRosterAgent(agent.role)));
        if(!defaultMember&&agent.role!==coordinator)row.append(treeAction('remove','Remove '+name,async()=>{
          if(await confirmReview('Past reports will be kept.',[],{title:'Remove '+(agent.displayName||roleLabel(agent.role))+'?',destructive:'Remove agent'}))run(()=>updateTeam({action:'remove',role:agent.role},'Agent removed.'));
        }));
      }

      destination.append(row);
    }
  }
  get('default-team-count').textContent=list.children.length+' agents';
  get('solo-count').textContent=String(solo.children.length);
  get('other-folder').hidden=!other.children.length;
  get('new-agent').hidden=!roleData.canManage;
  if(!roleData.canManage)get('add-agent-panel').hidden=true;
  const model=get('agent-model'),previous=model.value;
  const options=addAgentModels();
  const empty=new Option(options.length?'Choose a model':'Refresh AI Connections for an available model','');
  empty.disabled=true;
  model.replaceChildren(empty,...addAgentModelGroups().map(modelOptionGroup));
  model.value=options.some(m=>m.id===previous)?previous:'';
  syncNewAgent();
}
async function updateTeam(change,message){
  try{
    await read('/api/agent-roster',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...change,revision:roleData.revision})});
    await loadRoles(change.action==='remove'?undefined:change.role);
    if(['add','add-local','use-local','use-codex'].includes(change.action))await refreshModels();
    await configuration();
    get('roster-status').textContent='';
    if(['add','add-local'].includes(change.action)){
      get('add-agent-form').reset();get('add-agent-panel').hidden=true;
      if(returnTeam){await loadAgentTeamPlans();if(returnToTeam(change.role))return;}
    }
    notify(message);
    if(['add','add-local','remove'].includes(change.action))get('role').focus();
  }catch(error){
    get('roster-status').textContent=error.message;
    if(change.action==='use-local'||change.action==='use-codex')get('role-status').textContent=error.message;
  }
}
const newSkills=()=>[...get('new-skills').querySelectorAll('input:checked')].map(el=>el.value);
function newRuntime(){
  const model=get('agent-model');
  return addAgentModelGroups().find(group=>group.label===model.selectedOptions[0]?.parentElement.label&&group.models.some(m=>m.id===model.value))?.runtime;
}
function syncNewAgent(){
  const runtime=newRuntime(),local=runtime==='opencode';
  const detail=get('new-model-detail');detail.hidden=!runtime;
  detail.textContent=runtime?runtimeLabels[runtime]+' / '+get('agent-model').value:'';
  for(const input of get('new-skills').querySelectorAll('input')){
    input.disabled=local;
    if(local)input.checked=input.value==='read';
  }
  const skills=newSkills();
  get('new-solo').disabled=runtime!=='codex'||!skills.includes('edit');
  if(get('new-solo').disabled)get('new-solo').checked=false;
  get('new-solo-help').textContent=local?'OpenCode creation supports verified readers only. Solo editing is unavailable.':
    get('new-solo').disabled?'Solo directory work requires a Codex editor.':'Allow direct requests by name, independently of team membership.';
  get('add-agent').disabled=!runtime||!skills.length;
}
const teamSignature=team=>JSON.stringify([team.name,team.mode,team.agents,team.coordinator]);
function returnToTeam(role){
  const draft=returnTeam;
  if(!draft||!agentTeamPlans?.canEdit)return false;
  returnTeam=null;
  const entry=draft.id?agentTeamPlans.teams.find(team=>team.id===draft.id):null;
  if(draft.id&&(!entry||teamSignature(entry)!==draft.signature)){
    notify('Team changed','info','Reopen the latest team before adding members.');return true;
  }
  editPlannedTeam(entry);
  get('planned-team-panel').hidden=false;
  get('planned-team-name').value=draft.name;
  teamMemberIds=draft.members;
  const added=role&&agentTeamPlans.rosterAgents.find(agent=>agent.legacyRole===role);
  if(added&&!teamMemberIds.includes(added.id))teamMemberIds.push(added.id);
  renderTeamMembers(draft.coordinator);
  get('team-picker').querySelector('summary').focus();
  if(role)notify(added?'Agent added to draft':'Agent created',added?'success':'info',
    added?'Save the team to keep this change.':'Refresh the roster to add this agent.');
  return true;
}
get('team-new-agent').addEventListener('click',()=>get('new-agent').click());
get('new-agent').addEventListener('click',()=>{
  if(!get('planned-team-panel').hidden)returnTeam={id:planningTeam?.id,signature:planningTeam&&teamSignature(planningTeam),name:get('planned-team-name').value,
    members:selectedPlannedMembers(),coordinator:get('planned-team-coordinator').value};
  get('planned-team-panel').hidden=true;get('add-agent-panel').hidden=false;get('agent-key').focus();
  if(!addAgentModels().length)void refreshModels();
});
get('new-agent-cancel').addEventListener('click',()=>{
  get('add-agent-form').reset();syncNewAgent();get('add-agent-panel').hidden=true;if(!returnToTeam())get('new-agent').focus();
});
get('new-skills').addEventListener('change',syncNewAgent);
get('agent-model').addEventListener('change',syncNewAgent);
get('add-agent-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(!roleData?.canManage)return;
  const name=get('agent-key').value.trim(),model=get('agent-model').value,runtime=newRuntime();
  const role=name.toLowerCase().replace(/ +/g,'-');
  if(!/^[a-z][a-z0-9_-]{0,23}$/.test(role)||!runtime){
    get('roster-status').textContent='Start with a letter and use letters, spaces, numbers, hyphens or underscores. Choose an available model.';
    return;
  }
  const local=runtime==='opencode',capabilities=newSkills(),profile=capabilities.includes('edit')?'engineer':capabilities.includes('test')?'qa':'note-taker';
  const agentOptions={name,guidance:get('new-guidance').value.trim(),profile,capabilities,solo:get('new-solo').checked};
  const summary=[runtimeLabels[runtime]+' / '+model,local?'Read and report only. No shell, edits or extra MCP allowed.':capabilities.map(id=>agentCapabilityNames[id]).join(', '),
    agentOptions.solo?'Direct solo requests enabled.':'Team requests only.',agentOptions.guidance].filter(Boolean);
  if(await confirmReview('Add '+name+'?\n\n'+summary.join('\n')))
    run(()=>updateTeam({action:local?'add-local':'add',role,model,agentOptions},'Agent added.'));
});
get('role').addEventListener('change', showRole);
get('refresh-models').addEventListener('click',()=>{if(roleData) run(refreshModels);});
get('models').addEventListener('change', () => {
  const picked = get('models').value;
  const role=roleData.agents.find(agent=>agent.role===get('role').value);
  get('model').value=picked;
  if(role){mcpChoices=currentMcpChoices();setEffortOptions(role,get('effort').value);showAssignmentHint(role);syncAgentCapabilities(role);showMcpOptions(role);}
  get('apply-role').disabled=!picked||!roleData.canApply;
});
function readRoleChange(){
  const role = roleData?.agents.find(agent => agent.role === get('role').value);
  if(!role)return;
  const model = get('model').value.trim();
  if(model!==role.model && !(canSelectRoleModel(role)&&roleModelChoices(role).some(entry=>entry.id===model))) {
    get('role-status').textContent='Choose a currently discovered model supported by this role.';
    return;
  }
  const action=assignmentAction(role,model);
  const validModel=!!model&&roleModelChoices(role).some(entry=>entry.id===model);
  if (!validModel || (!get('effort').value&&!action)) {
    get('role-status').textContent = 'Choose a verified model and effort.';
    return;
  }
  const selectedMcpServers=!role.mcpToolSelection&&role.harness==='codex'&&role.mcpSelectionOnly&&codexMcpInventory()?.servers?selectedMcpNames():undefined;
  const mcpOverrides=!role.mcpToolSelection&&role.harness==='codex'&&!role.mcpSelectionOnly&&codexMcpInventory()?.servers?reviewedMcpOverrides():undefined;
  const mcpServers=selectedMcpServers ? Object.fromEntries(selectedMcpServers.map(name=>[name,true])) : currentMcpChoices();
  const draft = { role: role.role, harness: role.harness, permissionProfile:role.permissionProfile, capabilities:selectedAgentCapabilities(), model, effort: get('effort').value, mcpServers, action,
    ...(selectedMcpServers ? {selectedMcpServers,mcpSelectionOnly:true} : {}),...(mcpOverrides ? {mcpOverrides} : {}) };
  return draft;
}
get('role-editor').addEventListener('submit',event=>{event.preventDefault();get('apply-role').click();});
get('apply-role').addEventListener('click', async () => {
  const role = roleData?.agents.find(agent=>agent.role===get('role').value);
  if (!roleData?.canApply || !canSelectRoleModel(role)) return;
  if (busy) {
    get('role-status').textContent='Another dashboard check is still running. Try Review and apply again when it finishes.';
    return;
  }
  const draft=readRoleChange();
  if(!draft)return;
  if(!draft.capabilities.length&&role.selectableCapabilities?.length&&!isOpenCodeModelRole(role)){
    get('role-status').textContent='Choose at least one capability before applying.';
    return;
  }
  if(draft.action){
    const saved=savedCapabilities(role);
    if(JSON.stringify([...saved].sort())!==JSON.stringify([...draft.capabilities].sort())){
      get('role-status').textContent='Save capability changes for this runtime before switching models.';return;
    }
    if(!roleData.canManage)return;
    const label=roleLabel(role.role);
    const review=draft.action==='use-local'?
      'Assign '+draft.model+' to '+label+'? This applies across your projects. '+localAssignmentScope(role)+' Shell and extra MCP tools are off; prior Codex settings are kept for switching back.':
      'Switch '+label+' back to '+draft.model+' across your projects and restore its saved permissions?';
    if(await confirmReview(review))run(async()=>{await updateTeam({action:draft.action,role:role.role,model:draft.model},label+' model assigned.');get('role-status').textContent=get('roster-status').textContent;});
    return;
  }
  const modelOnly=isOpenCodeModelRole(role);
  const selected=modelOnly?undefined:draft.selectedMcpServers;
  const overrides=modelOnly?undefined:draft.mcpOverrides;
  if ((selected && (!role.mcpSelectionOnly||!codexMcpInventory()?.servers||JSON.stringify(selected)!==JSON.stringify(selectedMcpNames())))||
      (overrides && (role.mcpSelectionOnly||!codexMcpInventory()?.servers||JSON.stringify(overrides)!==JSON.stringify(reviewedMcpOverrides())))) {
    get('role-status').textContent='Refresh MCP servers and review your current selections before applying.';
    return;
  }
  const rows=[];
  const change=(field,before,after)=>{
    if(before!==after)rows.push([field,before||'None',after||'None']);
  };
  change('Model',displayModel(role.model),displayModel(draft.model));
  if(!modelOnly){
    change('Permission profile',roleLabel(role.permissionProfile),roleLabel(draft.permissionProfile||role.permissionProfile));
    const describe=ids=>Object.keys(agentCapabilityNames).filter(id=>ids.includes(id))
      .map(id=>id==='edit'?'Edit files':agentCapabilityNames[id]).join(', ');
    change('Capabilities',describe(savedCapabilities(role)),describe(draft.capabilities));
    change('Effort',role.effort,draft.effort);
    if(selected||overrides){
      const before=role.mcpServers||{},after=draft.mcpServers;
      const state=value=>value===undefined?(selected?'Not selected':'Inherit'):value?'Enabled':'Disabled';
      for(const name of new Set([...Object.keys(before),...Object.keys(after)])){
        change('MCP \u00b7 '+name,state(before[name]),state(after[name]));
      }
    }
  }
  if(!rows.length){notify('No changes to apply','info');return;}
  const review={title:'Update '+roleLabel(role.role)+'?',rows};
  if(!await confirmReview('',[],review))return;
  run(async () => {
    get('apply-role').disabled=true;
    try {
      const result=await read('/api/role-settings',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({role:role.role,model:draft.model,effort:draft.effort,revision:roleData.revision,...(modelOnly?{}:{permissionProfile:draft.permissionProfile||role.permissionProfile,...(role.selectableCapabilities?{capabilities:draft.capabilities}:{})}),...(selected ? {selectedMcpServers:selected} : {}),...(overrides ? {mcpOverrides:overrides} : {})})});
      roleData.revision=result.revision;
      role.model=draft.model; role.effort=draft.effort; role.permissionProfile=draft.permissionProfile||role.permissionProfile;
      if(!modelOnly&&role.selectableCapabilities){
        role.capabilities=draft.capabilities;
        showAssignmentHint(role);
      }
      get('current-role-model').textContent=displayModel(role.model,'Assigned: ',roleModelChoices(role).find(m=>m.id===role.model)?.name);
      renderAssignmentReadiness(role);
      renderAgentRoster();
      if (overrides){
        role.mcpServers={...draft.mcpServers};
        if(get('role').value===role.role){mcpChoices={...role.mcpServers};showMcpOptions(role);}
      }
      if (selected) {
        role.mcpServers=Object.fromEntries(selected.map(name=>[name,true]));
        role.mcpSelectionOnly=true;
        if (get('role').value===role.role) { mcpChoices={...role.mcpServers}; showMcpOptions(role); }
      }
      if(result.changed&&!modelOnly)await loadAgentTeamPlans();
      get('role-status').textContent='';
      notify(result.changed?roleLabel(role.role)+' updated':'No changes to apply',result.changed?'success':'info');
    } catch(error) {
      get('role-status').textContent=error.message;
    } finally {
      if(get('role').value===role.role) get('apply-role').disabled=false;
    }
  });
});
const editPilot=get('opencode-edit-pilot'),readPilot=get('opencode-read-pilot');
let engineerDraft;
const selectedEditFiles=new Set();
function clearEngineerDraft(){
  engineerDraft=undefined;
  selectedEditFiles.clear();
  get('opencode-file-search').value='';
  get('opencode-file-choices').replaceChildren();
  get('opencode-file-status').textContent='';
}
function renderEngineerFiles(){
  const choices=get('opencode-file-choices'),status=get('opencode-file-status');
  choices.replaceChildren();
  if(!engineerDraft)return;
  const search=get('opencode-file-search').value.trim().toLowerCase().replaceAll('\\','/');
  const selected=[...selectedEditFiles], all=engineerDraft.files;
  const matches=all.filter(file=>!selectedEditFiles.has(file)&&file.toLowerCase().includes(search));
  for(const file of [...selected,...matches.slice(0,Math.max(0,40-selected.length))]){
    const row=document.createElement('label'), check=document.createElement('input'), name=document.createElement('span');
    check.type='checkbox';
    check.checked=selectedEditFiles.has(file);
    check.disabled=selected.length>=8&&!check.checked;
    name.textContent=file;
    check.addEventListener('change',()=>{
      if(check.checked&&selectedEditFiles.size<8)selectedEditFiles.add(file);
      else selectedEditFiles.delete(file);
      renderEngineerFiles();
      for(const option of choices.querySelectorAll('input'))if(option.parentElement.lastElementChild.textContent===file){
        option.focus();break;
      }
    });
    row.append(check,name);choices.append(row);
  }
  status.textContent=!all.length?'No supported tracked files at this baseline.':
    (selected.length?selected.length+' of 8 selected. ':'')+(matches.length>40?'Search to narrow the file list.':
    !matches.length&&!selected.length?'No matching tracked files.':'');
}
async function loadEngineerFiles(){
  const status=get('opencode-file-status'), reload=get('opencode-refresh-files');
  if(reload.disabled)return;
  reload.disabled=true;
  status.textContent='Finding tracked files…';
  try{
    const plan=await read('/api/engineer-edit-options');
    engineerDraft=plan;
    for(const file of selectedEditFiles)if(!plan.files.includes(file))selectedEditFiles.delete(file);
    renderEngineerFiles();
  }catch(error){
    engineerDraft=undefined;
    get('opencode-file-choices').replaceChildren();
    status.textContent=error.message;
  }finally{reload.disabled=false;}
}
function namedEngineerFiles(goal,files){
  const terms=new Set((goal.replaceAll('\\','/').match(/[A-Za-z0-9_-][A-Za-z0-9_./-]*/g)||[]).map(x=>x.replace(/\.+$/,'').toLowerCase()));
  const byName=new Map();
  for(const file of files){
    const name=file.split('/').at(-1).toLowerCase();
    if(byName.has(name))byName.set(name,null);
    else byName.set(name,file);
  }
  return files.filter(file=>{
    const name=file.split('/').at(-1).toLowerCase();
    return file.includes('/')&&terms.has(file.toLowerCase())||terms.has(name)&&byName.get(name)===file;
  });
}
get('opencode-file-search').addEventListener('input',renderEngineerFiles);
get('opencode-refresh-files').addEventListener('click',loadEngineerFiles);

function showSubmitMode(){
  const edit=!editPilot.hidden&&editPilot.open;
  get('task-submit-mode').textContent=edit?'OpenCode Engineer':'Read-only task';
  get('task-submit').textContent=edit?'Review edit':'Send to team';
}
editPilot.addEventListener('toggle',()=>{
  if(editPilot.open){
    readPilot.open=false;
    if(!engineerDraft&&!editPilot.hidden)loadEngineerFiles();
  }
  showSubmitMode();
});
readPilot.addEventListener('toggle',()=>{if(readPilot.open)editPilot.open=false;showSubmitMode();});
get('submit').addEventListener('submit', event => {
  event.preventDefault();
  const button = event.submitter || event.currentTarget.querySelector('button[type="submit"]');
  run(async () => {
    const goal = get('goal').value.trim();
    if (!goal) return;
    let payload = { goal };
    const pilot=readPilot,useEdit=!editPilot.hidden&&editPilot.open;
    if (!useEdit&&!pilot.hidden&&pilot.open) {
      const path = get('opencode-read-path').value.trim(), role = get('opencode-read-role').value;
      if (!path || !role) {
        get('submission').textContent = 'Choose a reader and enter one project-relative file path.';
        return;
      }
      payload.opencode_read = { role, path };
    }
    button.disabled = true;
    get('submission').textContent = 'Submitting…';
    try {
      if(useEdit){
        if(!engineerDraft){get('submission').textContent='Reload files before reviewing the edit.';return;}
        const files=selectedEditFiles.size?[...selectedEditFiles]:namedEngineerFiles(goal,engineerDraft.files);
        if(!files.length||files.length>8){
          get('submission').textContent='Choose one to eight tracked files to review.';return;
        }
        for(const file of files)selectedEditFiles.add(file);
        renderEngineerFiles();
        get('submission').textContent='Checking the checkout and selected model.';
        const review=await read('/api/engineer-edit-review',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({goal,plan:engineerDraft.plan,files})});
        if(!await confirmReview(['Approve this OpenCode Engineer task?','New checkout: '+review.worktree,
          'Branch: '+review.newBranch,'Baseline: '+review.baseline,
          'Approved files:',...review.files.map(f=>'  '+f),
          'Model: '+review.model,'Task: '+review.goal,'No other file edits, shell, tests, or MCP are authorized.'].join('\n'))){
          get('submission').textContent='Edit not submitted.';return;
        }
        payload={edit_review:review.review};
        get('submission').textContent='Submitting the approved edit.';
      }
      const task = await read('/api/tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      invalidateTaskHistory();
      archivedView = false;
      showActivity(false);
      get('submission').textContent = '';
      get('workflow-feedback').textContent = 'Task accepted · ' + task.task_id + '. Follow its progress here. Closing the dashboard does not cancel the task.';
      get('goal').value = '';
      get('opencode-read-path').value = '';
      pilot.open = false;
      editPilot.open = false;
      clearEngineerDraft();
      selected = task.task_id;
      goals.set(selected, goal);
      get('task-search').value = '';
      get('task-filter').value = 'all';
      get('task-folder').value = activeFolder = '';
      get('task-workspace').dataset.view = 'detail';
    } catch (error) {
      get('submission').textContent = error.message + ' Refresh task history before retrying.';
      return;
    } finally {
      button.disabled = false;
    }
    await loadTaskHistory();
    if (currentTask) get('workflow-task-id').focus();
  });
});
openInitialConnectionsView();
route();
// History and live monitoring have different latency and failure modes.
function refreshVisibleTasks(){
  if(!settings||!historyReady||!historyPage||document.hidden)return;
  void loadTaskHistory(true);
  if(historyPage==='workflow'&&!busy&&selected&&activeTask&&!pendingTaskRead&&get('task-workspace').dataset.view!=='compose')
    void openTask(selected).catch(()=>{}); // readSelectedTask displays unavailable monitoring.
}
function syncTaskView(){
  const page=document.hidden?'':!get('dashboard').hidden?'dashboard':!get('workflow').hidden?'workflow':'';
  if(page===historyPage)return;
  historyPage=page;
  if(!page){
    if(!historyForeground)invalidateTaskHistory();
    return;
  }
  refreshVisibleTasks();
}
document.addEventListener?.('visibilitychange',syncTaskView);
const dashboardPolling=setInterval(()=>{
  if(settings&&location.hash==='#configuration'&&!document.hidden&&document.querySelector('[data-settings-view="automation"]')?.getAttribute('aria-pressed')==='true'&&!busy)void loadIdleCleanup();
  refreshVisibleTasks();
},10000);
run(async () => {
  await configuration();
  if (settings) {
    await loadCachedAiConnections();
    historyReady=true;
    if(historyPage)await loadTaskHistory();
    if(location.hash==='#ai-connections'&&!get('role-compatibility').hidden)await refreshRoleTests();
  }
  if (location.hash === '#agents') await loadRoles();
});
