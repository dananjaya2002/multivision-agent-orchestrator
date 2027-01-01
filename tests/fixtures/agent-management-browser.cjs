'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');

async function exercise({executable,origin,key,dir,captureDir,taskId,editFixture,setFixtureWaiting,readinessOnly,workflowOnly}){
 const profile=fs.mkdtempSync(path.join(dir,'browser-'));
 const child=spawn(executable,['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking',
  '--disable-component-update','--disable-sync','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
  {windowsHide:true,stdio:'ignore'});
 let ws;
 async function until(fn,hint){
  const end=Date.now()+6000;
  do{const result=await fn();if(result)return result;await delay(60);}while(Date.now()<end);
  throw new Error(hint);
 }
 try{
  const portFile=path.join(profile,'DevToolsActivePort');
  const port=await until(()=>fs.existsSync(portFile)&&Number(fs.readFileSync(portFile,'utf8').split('\n')[0]),'Browser did not start');
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
  await new Promise((ok,no)=>{ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',no,{once:true});});
  const browserErrors=[];
  ws.addEventListener('message',({data})=>{const message=JSON.parse(data);
   if(message.method==='Runtime.exceptionThrown')browserErrors.push(message.params.exceptionDetails.text);
   if(message.method==='Runtime.consoleAPICalled'&&message.params.type==='error')browserErrors.push('console.error');
  });
  let id=0;
  function cmd(method,params={}){
   return new Promise((resolve,reject)=>{
    const mine=++id;
    const listener=({data})=>{const msg=JSON.parse(data);if(msg.id!==mine)return;
     clearTimeout(timeout);ws.removeEventListener('message',listener);if(msg.error)reject(Error(msg.error.message));else resolve(msg.result);};
    const timeout=setTimeout(()=>{ws.removeEventListener('message',listener);reject(Error(method+' timed out'));},5000);
    ws.addEventListener('message',listener);ws.send(JSON.stringify({id:mine,method,params}));
   });
  }
  async function evaluate(expression,awaitPromise=false){
    const result=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async function capture(name,w,h){
    await cmd('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});
    await delay(120);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
    if(captureDir){fs.mkdirSync(captureDir,{recursive:true});const result=await cmd('Page.captureScreenshot',{format:'png'});
     fs.writeFileSync(path.join(captureDir,name),Buffer.from(result.data,'base64'));}
  }
  await cmd('Page.enable');
  await cmd('Runtime.enable');
  await cmd('Page.navigate',{url:origin+'/#k='+key});
  await until(()=>evaluate("document.readyState==='complete' && !!document.querySelector('nav a[href=\"#agents\"]')"),'Dashboard did not load');
  if(workflowOnly){
   await until(()=>evaluate("location.hash==='' && !document.querySelector('#dashboard').hidden && !document.querySelector('#projectless-next').hidden"),'Projectless private launch did not retain Overview');
   assert.equal(await evaluate("document.querySelector('nav a[aria-current=page]').hash"),'#dashboard');
   await evaluate("document.querySelector('nav a[href=\"#workflow\"]').click()");
   await until(()=>evaluate("location.hash==='#workflow' && !document.querySelector('#workflow').hidden && !document.querySelector('#projectless-next').hidden"),'First launch guidance missing');
   await cmd('Page.reload');
   await until(()=>evaluate("document.readyState==='complete' && location.hash==='#workflow' && !document.querySelector('#workflow').hidden && !document.querySelector('#projectless-next').hidden"),'Explicit Tasks route was not preserved on reload');
   await evaluate("location.hash='#agents'");
   await until(()=>evaluate("document.querySelector('#role-settings-mode').hidden && document.querySelector('#role').options.length>0"),'Agent access missing');
   await evaluate(`location.hash='#configuration';const original=window.fetch;
    window.fetch=(input,options)=>{
      if(String(input)==='/api/resource-inventory')return Promise.resolve(Response.json({checkedAt:new Date().toISOString(),verifiedAt:new Date().toISOString(),partial:false,missing:[],sessions:[],review:{workspaces:[],teams:[{team:'fixture123',folder:'Fixture folder',pending:false}]}}));
      if(String(input)==='/api/owner-management-review'&&JSON.parse(options.body).kind==='teams')return Promise.resolve(Response.json({eligible:[],blocked:[{team:'fixture123',reason:'The folder remains reserved.'}]}));
      return original(input,options);
    };`);
   await until(()=>evaluate("!document.querySelector('#refresh-team-recovery').disabled"),'Recovery unavailable');
   assert.equal(await evaluate("document.querySelector('#refresh-team-recovery').getClientRects().length"),0);
   await evaluate("document.querySelector('[data-settings-view=teams]').click()");
   assert.equal(await evaluate("document.querySelector('#refresh-team-recovery').getClientRects().length"),1);
   await evaluate("document.querySelector('#refresh-team-recovery').click()");
   await until(()=>evaluate("document.querySelector('#team-recovery-list button')"),'Recovery review missing');
   await evaluate("document.querySelector('#team-recovery-list button').click()");
   await until(()=>evaluate("document.querySelector('#team-recovery-list .team-recovery-detail').textContent.includes('remains reserved')"),'Recovery explanation missing');
   assert.equal(await evaluate("document.activeElement.className"),'team-recovery-detail');
   for(const w of [360,768,1280])await capture('workflow-recovery-'+w+'.png',w,850);
   await evaluate(`(async()=>{
    const restore=window.fetch;
    const make=(id,state,reason=null)=>({task_id:id,state,reason,report_path:state==='failed'&&id==='fixture-a'?'fixture-report':null,
      dashboard:{goal:id==='fixture-a'?'First fixture':'Second fixture',in_project:false},monitoring:{active:state==='starting'}});
    const old=make('fixture-a','starting');
    let finishOld;
    try {
      location.hash='#workflow';route();
      get('task-workspace').dataset.view='detail';
      window.fetch=async()=>Response.json({...old,state:'awaiting_report',waiting_for_response:true});
      await openTask('fixture-a');
      if(get('workflow-task-state').textContent!=='Waiting for agent response')throw Error('Missing delivery status');
      window.fetch=async()=>Response.json(old);
      await openTask('fixture-a');
      const pending=()=>{
        window.fetch=()=>new Promise(resolve=>{finishOld=()=>resolve(Response.json(old));});
        return openTask('fixture-a',true);
      };
      const late=pending();
      if(openTask('fixture-a')!==late)throw Error('Duplicate task read was not shared');
      // Change selection before returning to A so its new read can overtake the pending one.
      window.fetch=async()=>Response.json(make('fixture-b','starting'));
      await openTask('fixture-b');
      window.fetch=async url=>Response.json(String(url).endsWith('/report')?
        {report_available:true,report_excerpt:'Fixture failure report'}:make('fixture-a','failed'));
      await openTask('fixture-a');
      get('task-open-report').click();
      const summary=get('task-report-disclosure').querySelector('summary');
      if(document.activeElement!==summary)throw Error('Report disclosure did not receive focus');
      finishOld(); await late;
      if(document.activeElement!==summary || !get('task-report-disclosure').open)throw Error('Old response reset disclosure');
      if(get('workflow-task-state').textContent!=='Failed' || !get('task-saved-report').textContent.includes('Fixture failure report'))
        throw Error('Old response replaced a saved failure');
      const cross=pending();
      window.fetch=async()=>Response.json(make('fixture-b','blocked','Worker exit unverified; folder remains reserved.'));
      await openTask('fixture-b');
      finishOld(); await cross;
      if(get('detail-id').textContent!=='fixture-b' || !get('task-report-disclosure').hidden)
        throw Error('Old task response populated another task');
      if(get('task-review-reservation').hidden || get('task-overview-next').textContent!=='Check the reservation before retrying.')
        throw Error('Blocked task did not offer reservation review');
      get('task-review-reservation').click();
      if(document.activeElement!==get('refresh-team-recovery'))throw Error('Recovery focus missing');
    } finally {window.fetch=restore;clearWorkflowTask();}
   })()`,true);
   for(const section of ['preferences','diagnostics','connections']){
    await evaluate(`document.querySelector('[data-settings-view=${section}]').click()`);
    assert.equal(await evaluate(`document.querySelector('[data-settings-view=${section}]').getAttribute('aria-pressed')`),'true');
    assert.equal(await evaluate(`document.querySelector('[data-settings-panel=${section}]').hidden`),false);
   }
   assert.deepEqual(browserErrors,[]);
   return;
  }
  if(readinessOnly){
   await until(()=>evaluate("location.hash==='' && !document.querySelector('#dashboard').hidden && !document.querySelector('#settings-check-herdr').disabled"),'Project-free Overview configuration did not load');
   await evaluate(`location.hash='#configuration';
    const original=window.fetch;
    window.fetch=(input,options)=>String(input)==='/api/diagnostics?check=preflight'
      ? Promise.resolve(Response.json({herdr:{installed:true,reachable:true}}))
      : window.failReadinessRefresh&&String(input).startsWith('/api/ai-connections')
        ? Promise.resolve(Response.json({error:'Fixture unavailable'},{status:503}))
        : original(input,options);`);
   await until(()=>evaluate("!document.querySelector('#configuration').hidden && !document.querySelector('#settings-check-herdr').disabled"),'Readiness action unavailable');
   await evaluate("document.querySelector('#settings-check-herdr').focus()");
   assert.equal(await evaluate("document.activeElement.id"),'settings-check-herdr');
   await evaluate("document.activeElement.click()");
   await until(()=>evaluate("document.querySelector('#herdr-readiness').textContent.includes('running and reachable')"),'Herdr status did not update');
   assert.equal(await evaluate("document.querySelector('#settings-start-herdr').hidden"),true);
   await evaluate("document.querySelector('#check-cli-hooks').click()");
   await until(()=>evaluate("document.querySelector('#cli-hooks-results').textContent.includes('Not tested by this check')"),'CLI configuration evidence missing');
   await evaluate(`(()=>{
    const original=window.fetch;
    window.connectionApply=0;window.connectionAccepted=false;
    window.confirm=()=>window.connectionAccepted;
    window.fetch=(input,options)=>{
     const route=String(input);
     if(route==='/api/connection-review'){
      window.connectionReview=JSON.parse(options.body).action;
      return Promise.resolve(Response.json({review:'fixture',steps:[{name:'fixture',action:'install'}]}));
     }
     if(route==='/api/connection-apply'){window.connectionApply++;return Promise.resolve(Response.json({changed:true}));}
     if(route==='/api/cli-hooks')return Promise.resolve(Response.json([
      {id:'codex',detected:true,hooks:'absent',mcp:'owned',herdr:'Installed'},
      {id:'opencode',detected:true,hooks:'not_applicable',mcp:'not_applicable',herdr:'Not installed'}
     ]));
     return original(input,options);
    };
    document.querySelector('#check-cli-hooks').click();
   })()`);
   await until(()=>evaluate("document.querySelectorAll('#cli-hooks-results button').length===2"),'Connection actions missing');
   await evaluate("document.querySelector('#cli-hooks-results button').click()");
   await until(()=>evaluate("document.querySelector('#cli-hooks-status').textContent.includes('Cancelled')"),'Connection cancellation not reported');
   assert.equal(await evaluate('window.connectionApply'),0);
   assert.equal(await evaluate('window.connectionReview'),'multivision-codex');
   await evaluate("window.connectionAccepted=true;document.querySelectorAll('#cli-hooks-results button')[1].click()");
   await until(()=>evaluate("document.querySelector('#cli-hooks-status').textContent.includes('configuration updated')"),'OpenCode connection did not refresh');
   assert.equal(await evaluate('window.connectionReview'),'herdr-opencode');
   assert.equal(await evaluate('window.connectionApply'),1);
   assert.equal(await evaluate('document.activeElement.id'),'check-cli-hooks');
   for(const w of [360,768,1280])await capture('readiness-settings-'+w+'.png',w,850);
   await evaluate("location.hash='#ai-connections'");
   await until(()=>evaluate("!document.querySelector('#ai-connections').hidden"),'AI Connections did not open');
   await evaluate("document.querySelector('#refresh-ai').click()");
   await until(()=>evaluate("document.querySelector('#toast strong').textContent==='Connections checked' && !document.querySelector('#ai-status').textContent"),'Connection check did not finish');
   assert.match(await evaluate("document.querySelector('#ai-ready-list').textContent"),/Connection check passed.*Last checked/s);
   await evaluate("window.failReadinessRefresh=true;document.querySelector('#refresh-ai').click()");
   await until(()=>evaluate("document.querySelector('#toast strong').textContent.includes('Could not refresh')"),'Refresh failure was not reported');
   assert.match(await evaluate("document.querySelector('#ai-ready-list').textContent"),/Showing the last result/);
   for(const w of [360,768,1280])await capture('readiness-connections-'+w+'.png',w,850);
   assert.deepEqual(browserErrors,[]);
   return;
  }
  await until(()=>evaluate("document.title==='MultiVision' && !document.querySelector('#dashboard-new-task').hidden"),'Project overview did not load');
  assert.equal(await evaluate("document.querySelector('nav a[aria-current=page]').hash"),'#dashboard');
  await evaluate("window.__phase5cRequests=[];window.__phase5cFetch=window.fetch;window.fetch=(input,options)=>{window.__phase5cRequests.push(String(input));return window.__phase5cFetch(input,options)}");
  await delay(10100);
  const pollRequests=await evaluate("window.__phase5cRequests.reduce((counts,url)=>(counts[url]=(counts[url]||0)+1,counts),{})");
  console.log('[phase5c] idle dashboard API requests / 10.1s:',JSON.stringify(pollRequests));
  await evaluate("window.fetch=window.__phase5cFetch");
  await evaluate("document.querySelector('#skip-nav').click()");
  assert.equal(await evaluate("document.activeElement.id"),'main-content');
  if(taskId){
   await until(()=>evaluate("document.querySelector('#home-task-list').textContent.includes('Fixture message')"),'Recent task missing from the overview');
  }
  await capture('dashboard-overview-desktop.png',1150,825);
  await capture('dashboard-overview-mobile.png',390,844);
  if(taskId){
   await evaluate("document.querySelector('#home-task-list button').click()");
   await until(()=>evaluate("document.activeElement.id==='workflow-task-id'"),'Recent task link did not open the selected task');
   assert.equal(await evaluate("document.querySelector('section.history').getBoundingClientRect().width"),0,'Mobile task detail should hide the list');
   await evaluate("document.querySelector('#back-to-tasks').click()");
   assert.equal(await evaluate("document.activeElement.dataset.id"),taskId,'Back should restore focus to the selected task');
   await evaluate("document.querySelector('#history-filter-button').click()");
   assert.equal(await evaluate("document.activeElement.id"),'task-search');
   await capture('history-filters-mobile.png',390,844);
   await capture('history-filters-desktop.png',950,800);
   await evaluate("{const search=document.querySelector('#task-search'); search.value='no matching fixture'; search.dispatchEvent(new Event('input'));}");
   assert.match(await evaluate("document.querySelector('#tasks-empty').textContent"),/No matching tasks/);
   await evaluate("{const search=document.querySelector('#task-search'); search.value='Fixture message'; search.dispatchEvent(new Event('input'));}");
   assert.equal(await evaluate("document.querySelector('#tasks button').dataset.id"),taskId,'Task goal must be searchable');
   await evaluate("document.querySelector('#clear-filters').click();document.querySelector('#finish-filters').click()");
   assert.equal(await evaluate("document.querySelector('#task-search').value"),'');
   assert.equal(await evaluate("document.activeElement.id"),'history-filter-button');
  }else await evaluate("document.querySelector('nav a[href=\"#workflow\"]').click()");
  await until(()=>evaluate("!document.querySelector('#new-task').hidden"),'New task shortcut missing');
  await evaluate("document.querySelector('#activity-tab').click();document.querySelector('#new-task').click()");
  assert.equal(await evaluate("document.activeElement.id"),'goal');
  assert.equal(await evaluate("document.querySelector('#conversation').hidden"),false);

  await until(()=>evaluate("!document.querySelector('#ceo-broker-settings').hidden && !document.querySelector('#ceo-broker-summary').disabled"),'Approval preference did not load');
  const switchState=()=>evaluate("document.querySelector('#ceo-broker-summary').getAttribute('aria-checked')");
  assert.equal(await switchState(),'false');
  await evaluate("document.querySelector('#ceo-broker-summary').click()");
  await until(()=>evaluate("document.querySelector('#shared-confirmation').open"),'Approval confirmation missing');
  await evaluate("document.querySelector('#shared-confirmation-cancel').click()");
  assert.equal(await switchState(),'false','Cancel must leave the preference unchanged');
  await evaluate("document.querySelector('#ceo-broker-summary').click()");
  await until(()=>evaluate("document.querySelector('#shared-confirmation').open"),'Enable confirmation missing');
  assert.match(await evaluate("document.querySelector('#shared-confirmation-message').textContent"),/New scoped workflow retries, unknown actions and scope expansion require review|Legacy evidence-tracked paths may approve up to two eligible retries/);
  await evaluate("document.querySelector('#shared-confirmation-accept').click()");
  await until(async()=>await switchState()==='true','Worker approval preference did not turn on');
  await evaluate("document.querySelector('#approval-settings-link').click()");
  await capture('workflow-ceo-approvals-desktop.png',1150,825);
  await capture('workflow-ceo-approvals-mobile.png',390,844);
  await evaluate("document.querySelector('#ceo-broker-toggle').click()");
  await until(()=>evaluate("document.querySelector('#shared-confirmation').open"),'Disable confirmation missing');
  await evaluate("document.querySelector('#shared-confirmation-accept').click()");
  await until(async()=>await switchState()==='false','Worker approval preference did not turn back off');
  if(taskId){
   await evaluate("location.hash='#workflow';route()");
   const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
   const item='#tasks button[data-id="'+taskId+'"]';
   await until(()=>evaluate("!!document.querySelector("+JSON.stringify(item)+") && !document.querySelector('#refresh').disabled"),'Recent fixture task missing');
   await click(item);
   await until(()=>evaluate("document.querySelector('#messages').textContent.includes('Fixture message') && !document.querySelector('#archive-task').disabled"),'Saved task request missing');
   await click('#activity-tab');
   assert.match(await evaluate("document.querySelector('#output').textContent"),/Team.*Recent events.*Milestones/s);
   await capture('task-workflow-desktop.png',1150,825);
   await capture('task-workflow-mobile.png',390,844);
   await evaluate(`(async()=>{
    window.fixtureFetch=window.fetch;
    const running={...currentTask,state:'running',reason:null,owner_action_required:false,report_path:null,
     dashboard:{...currentTask.dashboard,attention:null,can_archive:false},
     monitoring:{active:true,live:{status:'observed',observed_at:new Date().toISOString(),
     agents:[{role:'ceo',live_status:'idle',harness:'codex'},{role:'engineer',live_status:'working',harness:'codex'}]},
     timeline:{events:[{type:'assignment_started',role:'engineer',at:new Date().toISOString()}]}},
     milestones:{rows:[{role:'ceo',status:'passed',label:'Scope confirmed'},{role:'engineer',status:'running',label:'Engineer report'},
       {role:'qa',status:'pending',label:'Unused QA report'}]}};
    window.fetch=(url,opts)=>url==='/api/tasks/'+selected+'?live=1'?Promise.resolve(Response.json(running)):window.fixtureFetch(url,opts);
    await openTask(selected,true);
   })()`,true);
   assert.equal(await evaluate("document.querySelector('.working-now strong').textContent"),'Engineer');
   assert.equal(await evaluate("document.querySelector('#output').textContent.includes('Unused QA report')"),false);
   await capture('live-activity-desktop.png',1440,900);
   await capture('live-activity-mobile.png',390,844);
   await evaluate(`window.fetch=()=>Promise.resolve(Response.json({error:'Fixture offline'},{status:503}));document.getElementById('live').click()`);
   await until(()=>evaluate("!document.querySelector('.working-now') && document.querySelector('#summary').textContent.includes('recorded activity')"),'Stale live indicator after refresh failure');
   await evaluate('window.fetch=window.fixtureFetch;run(()=>openTask(selected))',true);
   await click('#details-tab');
   assert.equal(await evaluate("document.querySelector('#detail-id').textContent"),taskId);
   assert.ok(await evaluate("document.querySelector('#detail-directory').textContent.length"));
   assert.equal(await evaluate("document.querySelector('#activity').hidden"),true);
   await capture('task-details-desktop.png',1440,900);
   await click('#conversation-tab');
   await click('#archive-task');
   await until(()=>evaluate("!document.querySelector('#tasks button') && !document.querySelector('#archived-tasks').disabled"),'Archived task did not leave Recent');
   await click('#archived-tasks');
   await until(()=>evaluate("!!document.querySelector("+JSON.stringify(item)+") && !document.querySelector('#archived-tasks').disabled"),'Archived task was not listed');
   await click(item);
   await until(()=>evaluate("document.querySelector('#archive-task').textContent==='Restore to Recent' && !document.querySelector('#archive-task').disabled"),'Restore action missing');
   await click('#archive-task');
   await until(()=>evaluate("!document.querySelector('#tasks button') && !document.querySelector('#recent-tasks').disabled"),'Restored task did not leave Archived');
   await click('#recent-tasks');
   await until(()=>evaluate("!!document.querySelector("+JSON.stringify(item)+") && !document.querySelector('#refresh').disabled"),'Restored task missing from Recent');
   if(setFixtureWaiting){
    setFixtureWaiting(true);
    await click('#refresh');
    await until(()=>evaluate("document.querySelector('#tasks button[aria-label*=\"Action needed: CEO\"]') && !document.querySelector('#refresh').disabled"),'Waiting agent missing from Recent');
    await click(item);
    await until(()=>evaluate("!document.querySelector('#workflow-attention').hidden && document.querySelector('#workflow-attention').textContent.includes('agent’s Herdr terminal')"),'Terminal approval fallback missing');
    const actions=await evaluate("Array.from(document.querySelectorAll('#workflow-attention button:not([hidden])'),b=>b.textContent)");
    assert.deepEqual(actions,process.platform==='win32'?['Review in Herdr']:[]);
    setFixtureWaiting(false);
   }
  }
  await evaluate("document.querySelector('nav a[href=\"#agents\"]').click()");
  await until(()=>evaluate("document.querySelector('#role')?.options.length>0"),'Agent Management did not load');
  assert.equal(await evaluate("document.querySelector('#assignment-readiness-title').textContent"),'Assignment setup checks');
  assert.match(await evaluate("document.querySelector('#assignment-readiness-help').textContent"),/does not verify a running agent/i);
  assert.equal(await evaluate("document.querySelector('#role-editor details:not(.assignment-readiness) > summary').textContent"),'Permissions and advanced settings');
  await evaluate("document.querySelector('#role').focus()");
  await cmd('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await cmd('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await evaluate("document.activeElement.id"),'assignment-check-toggle');
  await evaluate("document.querySelector('#assignment-check-toggle').click()");
  await cmd('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await cmd('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await evaluate("document.activeElement.id"),'check-assignment');
  assert.equal(await evaluate("document.activeElement.matches(':focus-visible')"),true);
  assert.equal(await evaluate("!!document.querySelector('#models option[value=\"gpt-fixture\"]')"),false,'Saved models must not become assignable');
  assert.match(await evaluate("document.querySelector('#assignment-check-summary').textContent"),/Not checked|Saved connection result/);
  await evaluate("document.querySelector('#check-assignment').click()");
  await until(()=>evaluate("document.querySelector('#assignment-check-summary').textContent.includes('Assignment not ready')"),'Assignment check did not flag the missing saved CEO model');
  assert.match(await evaluate("document.querySelector('#assignment-check-detail').textContent"),/saved model was not reported/);
  await evaluate("document.querySelector('#refresh-models').click()");
  await until(()=>evaluate("document.querySelector('#role')?.options.length > 0 && !document.querySelector('#refresh-models').disabled && !!document.querySelector('#models option[value=\"gpt-fixture\"]')"),'Available models did not load');
  assert.equal(await evaluate("!!document.querySelector('#models option[value=\"local/coder\"]')"),false,'CEO cannot choose the scoped Engineer model');
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#models optgroup'), x=>x.label)"),['Codex CLI']);
  assert.equal(await evaluate("document.querySelector('.agent-required')?.textContent"),'Coordinator');
  assert.equal(await evaluate("!!document.querySelector('button[aria-label=\"Remove CEO\"]')"),false);
  assert.equal(await evaluate("document.querySelector('#role-editor details').open"),false);
  await evaluate("var role=document.querySelector('#role'); document.querySelector('#agent-roster [data-role=engineer]').click()");
  assert.equal(await evaluate("role.value"),'engineer');
  assert.deepEqual(await evaluate("Array.from(document.querySelector('#models').options).map(o=>o.value).filter(Boolean)"),['gpt-fixture','local/coder']);
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#models optgroup'), x=>[x.label,Array.from(x.children,o=>o.value)])"),[['Codex CLI',['gpt-fixture']],['OpenCode CLI',['local/coder']]]);
  assert.equal(await evaluate("!!document.querySelector('#models option[value=\"local/standalone\"]')"),false);
  await capture('agents-desktop.png',1150,825);
  await capture('agents-mobile.png',390,844);
  await evaluate("document.querySelector('#role-editor details').open=true;document.querySelector('#refresh-mcp').click()");
  await until(()=>evaluate("document.querySelector('#mcp-assignments').textContent.includes('fixture-codex')"),'Codex inventory did not load');
  await evaluate("var model=document.querySelector('#models');model.value='local/coder';model.dispatchEvent(new Event('change'));document.querySelector('#refresh-mcp').click();");
  await until(()=>evaluate("document.querySelector('#mcp-assignments').textContent.includes('fixture-open')"),'OpenCode inventory did not load');
  assert.equal(await evaluate("document.querySelector('#mcp-assignments').textContent.includes('fixture-codex')"),false);
  assert.equal(await evaluate("!!document.querySelector('#mcp-assignments select')"),false,'OpenCode inventory is read-only');
  assert.ok(await evaluate("document.querySelector('#mcp-unavailable').textContent.includes('not enabled')"));
  await evaluate("window.confirm=text=>(window.rosterReview=text,true);document.querySelector('#apply-role').click();");
  await until(()=>evaluate("document.querySelector('#current-role-model').textContent.includes('Local coder') && document.querySelector('#role-status').textContent.includes('assigned')"),'The selected model was not applied');
  assert.match(await evaluate('window.rosterReview'),/approves up to eight tracked files per task/);
  assert.match(await evaluate("document.querySelector('#assignment-check-summary').textContent"),/Setup checks passed/);
  assert.equal(await evaluate("document.querySelector('#assignment-check-detail').hidden && !document.querySelector('#assignment-check-detail').textContent"),true);
  await evaluate("window.fixtureOriginalFetch=window.fetch;window.fetch=(input,options)=>String(input).startsWith('/api/ai-connections?runtime=opencode')?new Promise(resolve=>window.resolveOpencodeCheck=()=>resolve(window.fixtureOriginalFetch(input,options))):window.fixtureOriginalFetch(input,options);document.querySelector('#check-assignment').click();");
  await until(()=>evaluate("typeof window.resolveOpencodeCheck==='function'"),'OpenCode assignment check did not start');
  assert.equal(await evaluate("document.querySelector('#role').disabled"),true,'Role selection must stay fixed while a runtime-specific check is in flight');
  await evaluate("window.resolveOpencodeCheck()");
  await until(()=>evaluate("!document.querySelector('#check-assignment').disabled"),'OpenCode assignment check did not finish');
  assert.equal(await evaluate("document.querySelector('#role').disabled"),false,'Role selection should resume after the check');
  await evaluate('window.fetch=window.fixtureOriginalFetch');
  await evaluate("window.fixtureOriginalFetch=window.fetch;window.fetch=(input,options)=>String(input).startsWith('/api/ai-connections?runtime=opencode')?Promise.resolve(new Response(JSON.stringify({error:'fixture unavailable'}),{status:503,headers:{'Content-Type':'application/json'}})):window.fixtureOriginalFetch(input,options);document.querySelector('#check-assignment').click();");
  await until(()=>evaluate("document.querySelector('#assignment-check-summary').textContent.includes('Check failed') && !document.querySelector('#check-assignment').disabled"),'Failed runtime check did not invalidate the ready result');
  assert.match(await evaluate("document.querySelector('#assignment-check-detail').textContent"),/older result does not establish current availability/);
  assert.equal(await evaluate("document.querySelector('#current-role-model').textContent.includes('Local coder')"),true);
  await evaluate('window.fetch=window.fixtureOriginalFetch');
  await cmd('Page.reload');
  await until(()=>evaluate("document.readyState==='complete' && !!document.querySelector('#agent-roster')"),'Dashboard did not reload');
  await until(()=>evaluate("!!document.querySelector('#agent-roster li:nth-child(3)') && document.querySelector('#agent-roster').textContent.includes('Engineer')"),'Assigned agent did not reload');
  assert.ok(await evaluate("document.querySelector('#agent-roster').textContent.includes('Local coder') || document.querySelector('#agent-roster').textContent.includes('local/coder')"));
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#models optgroup')).map(x=>x.label)"),[]);
  await evaluate("document.querySelector('nav a[href=\"#ai-connections\"]').click()");
  await until(()=>evaluate("!document.querySelector('#ai-cache-notice').hidden && document.querySelector('[data-runtime=\"opencode\"]')?.textContent.includes('Local coder')"),'Saved models were not shown after reloading');
  assert.equal(await evaluate("document.querySelector('[data-runtime=\"opencode\"]').dataset.readiness"),'cached');
  assert.match(await evaluate("document.querySelector('[data-runtime=\"opencode\"] .runtime-summary').textContent"),/Saved result.*refresh to verify/i);
  await capture('ai-connections-desktop.png',1150,825);
  await capture('ai-connections-mobile.png',390,844);
  await evaluate("document.querySelector('nav a[href=\"#configuration\"]').click()");
  await until(()=>evaluate("!document.querySelector('#configuration').hidden"),'Configuration did not open');
  await until(()=>evaluate("!document.getElementById('dashboard-preferences').hidden && !document.getElementById('run-doctor').disabled"),'Configuration controls did not load');
  await evaluate("document.querySelector('[data-settings-view=diagnostics]').click();document.getElementById('run-doctor').click()");
  await until(()=>evaluate("document.getElementById('diagnostics-status').textContent.includes('Doctor finished')"),'Doctor did not finish');
  await evaluate("document.querySelector('[data-settings-view=preferences]').click();document.getElementById('dashboard-theme').value='contrast';document.querySelector('#dashboard-preferences button[type=submit]').click()");
  await until(()=>evaluate("document.querySelector('#toast strong').textContent==='Preferences saved' && document.documentElement.dataset.dashboardTheme==='contrast'"),'Theme did not save');
  await evaluate("document.getElementById('dashboard-theme').value='default';document.querySelector('#dashboard-preferences button[type=submit]').click()");
  await until(()=>evaluate("document.querySelector('#toast strong').textContent==='Preferences saved' && document.documentElement.dataset.dashboardTheme==='default'"),'Default theme did not restore');
  await capture('configuration-desktop.png',1150,825);
  await capture('configuration-mobile.png',390,844);
  if(editFixture){
   await evaluate("document.querySelector('nav a[href=\"#workflow\"]').click()");
   await until(()=>evaluate("!document.getElementById('workflow').hidden && !document.getElementById('new-task').hidden"),'Engineer edit controls are unavailable');
   await evaluate("document.getElementById('new-task').click();document.getElementById('opencode-edit-pilot').open=true");
   await until(()=>evaluate("document.querySelectorAll('#opencode-file-choices input').length===2"),'Tracked files did not load');
   await evaluate("document.querySelectorAll('#opencode-file-choices input')[0].click();document.querySelectorAll('#opencode-file-choices input')[1].click();"+
    "document.getElementById('goal').value='Fixture: update example.js and helper.js.';"+
    "window.confirm=text=>(window.fileReview=text,false);document.getElementById('task-submit').click()");
   await until(()=>evaluate("!!window.fileReview && document.getElementById('submission').textContent==='Edit not submitted.'"),'The multi-file review did not cancel');
   const review=await evaluate("window.fileReview");
   assert.match(review,/Approved files:\n  example\.js\n  helper\.js/);
   assert.match(review,/New checkout:/);
   assert.ok(review.includes(editFixture.baseline));
  }
  assert.deepEqual(browserErrors,[],'Unexpected browser exceptions or console errors');
 }finally{
  if(ws)ws.close();
  if(child.exitCode===null&&child.signalCode===null){const stopped=new Promise(r=>child.once('exit',r));child.kill();await stopped;}
 }
}
module.exports={exercise};
