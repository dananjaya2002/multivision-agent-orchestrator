'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
let chromium;
try{({chromium}=require('playwright'));}catch(error){if(process.env.MV_REQUIRE_PLAYWRIGHT==='1'||error.code!=='MODULE_NOT_FOUND')throw error;}
const dashboardRoot=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard');
const verified='verified';
function fixtureSnapshot(sessions=[],teams=[],missing=[]){
 const checkedAt=new Date().toISOString();
 return {checkedAt,verifiedAt:missing.length?null:checkedAt,partial:!!missing.length,missing,
   sessions,review:{teams,workspaces:[]},hiddenAbsent:0};
}
function session(name,spaces=[],verifiedState=verified){
 return {key:JSON.stringify([name]),name,default:name==='default',running:true,inspection:verifiedState,
  agentInspection:verifiedState,workspaceInspection:verifiedState,unassignedAgents:[],
  workspaces:spaces.map(w=>({...w,key:JSON.stringify([name,w.id]),agentInspection:verifiedState,
    teams:w.teams||[],agents:(w.agents||[]).map(a=>({...a,key:JSON.stringify([name,w.id,a.pane])}))}))};
}
const worker=pane=>({pane,status:'idle',runtime:'opencode',origin:'native',process:'foreground process active'});
const owned=(id,project,fields={})=>({id,origin:'managed',label:project,managed:{id,project,previewAvailable:true,...fields}});
const independent=(id,label,agents=[])=>({id,label,agents,paneCount:Math.max(1,agents.length),origin:'native'});

test('Owner dashboard reviews bulk recovery and task archive before applying exact records',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:860}});page.setDefaultTimeout(5000);
  const calls=[],views=[],errors=[],reviewPlans={};
  const settled={task_id:'aaaaaaaaaa',project:'demo',project_label:'Demo',goal_preview:'Finished task',status:'reported',created_at:'2026-01-01',can_archive:true};
  const active={task_id:'bbbbbbbbbb',project:'demo',project_label:'Demo',goal_preview:'Active task',status:'running',created_at:'2026-01-02',can_archive:false};
  let inventoryMode,archived=false,nativeDialogs=0,taskFailure=false,workspaceFailure=false;
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>{nativeDialogs++;void d.dismiss();});
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(dashboardRoot,p==='/'?'index.html':p)});
   let data={};
   if(p==='/api/diagnostics')data={title:'Preflight',rows:[['Herdr','Available']],notes:['Check project access.']};
   if(p==='/api/config')data={project:'demo',historyOnly:true,allProjectHistory:true,canSubmit:false,canArchiveTasks:true,canUseSettings:true,canOpenHerdr:true,canRunDiagnostics:true,roles:[]};
   if(p==='/api/tasks'){
    if(taskFailure)return route.fulfill({status:503,json:{error:'Fixture unavailable'}});
    data={tasks:url.searchParams.get('archived')==='1'?(archived?[{...settled,archived:true}]:[]):archived?[active]:[settled,active],total:2,summary:{started:2,in_progress:1,queued:0,completed:1,failed:0,needs_attention:0},folders:[]};
   }
   if(p==='/api/tasks/'+settled.task_id)data={task_id:settled.task_id,state:'reported',created_at:'2026-01-01',dashboard:{goal:'Finished task',can_archive:true,archived:false,in_project:false},monitoring:{timeline:{events:[{type:'task_registered',at:'2026-01-01'},{type:'task_started',at:'2026-01-01'},{type:'task_settled',at:'2026-01-02'},{type:'assignment_report_recorded',at:'2026-01-01',role:'engineer'}]}}};
   if(p==='/api/dashboard-preferences')data={revision:'fixture',theme:'system',notifications:{},presets:[],sources:[]};
   if(p==='/api/resource-inventory'){
    const spaces=workspaceFailure?[]:[owned('w1','Release notes'),owned('w2','Docs')];
    const named=session('demo',[independent('w1','Independent named',[worker('w1:p1'),worker('w1:p2')])]);
    const teams=[{team:'aaaaaaaaaa',folder:'demo',pending:false},{team:'bbbbbbbbbb',folder:'demo',pending:true},{team:'cccccccccc',folder:'Notes',pending:false}];
    const missing=workspaceFailure?[{reason:'Managed inventory unavailable'}]:[];
    if(inventoryMode==='empty')data=fixtureSnapshot();
    else if(inventoryMode==='partial')data=fixtureSnapshot([session('unknown',[],'unavailable')],teams,[{reason:'Session unverified'}]);
    else if(inventoryMode==='blocked')data=fixtureSnapshot([session('default',[...spaces,...Array.from('HIKTMNPQ',(letter,i)=>independent('w'+letter,i?'Research '+letter:'Long synthetic workspace '.repeat(8)))])],teams);
    else if(inventoryMode==='scoped')data=fixtureSnapshot([session('default',spaces),named],teams,missing);
    else data=fixtureSnapshot([session('default',[...spaces,independent('w99','Independent default')]),named],teams,missing);
   }
   if(p==='/api/herdr-session-view'){const input=req.postDataJSON();views.push(input);data={requested:true,action:input.name==='demo'?'opening':'focused'};}
   if(p==='/api/owner-management-review'){
    const input=req.postDataJSON();calls.push(['review',input]);
    const review='review-'+calls.length;reviewPlans[review]=input.kind;
    if(inventoryMode==='mixed'&&input.kind==='native-workspaces'){
     data={review,eligible:input.targets.slice(0,4).map(({name,target})=>({id:name+' / '+target,action:'Close idle workspace'})),
      blocked:input.targets.slice(4).map(({name,target})=>({id:name+' / '+target,reason:'Agent active'}))};
    }else if(inventoryMode==='blocked'&&input.kind==='native-workspaces'){
     data={eligible:[],blocked:input.targets.map(({name,target},i)=>({id:name+' / '+target,reason:i%2?'Use MultiVision owned-workspace recovery for this retained workspace.':'herdr.exe pane process-info failed (exit 1, command or target not found)'}))};
    }else if(input.kind==='workspaces'&&input.ids.length===1){
     data={review,eligible:[{id:'w1',project:'demo',action:'Close current idle workspace (directory changed): C:/Synthetic/Relocated project'}],blocked:[]};
    }else if(input.kind==='workspaces')data={review,eligible:[{id:'w1',project:'demo'}],blocked:[{id:'w2',reason:'Agent active'}]};
    else if(input.kind==='teams'&&input.ids.length===1){reviewPlans[review]='single-team';data={review,eligible:[{id:input.ids[0],action:'release'}],blocked:[]};}
    else if(input.kind==='teams')data={review,eligible:[{id:'aaaaaaaaaa',action:'stop'}],blocked:[{team:'bbbbbbbbbb',reason:'Pending work'}]};
    else if(input.kind==='session')data={review,eligible:[{id:'default',action:'Stop idle session; workspace layout retained'}],blocked:[]};
    else if(input.kind==='native-workspaces')data={review,eligible:[{id:'demo / w1',action:'Close after verified exits'}],blocked:[{id:'default / w99',reason:'Busy'}]};
    else if(input.kind.startsWith('native-'))data={review,eligible:[{id:input.name,action:'Normally exit reviewed native agents'}],blocked:[]};
    else data={review,eligible:[{id:settled.task_id,project:'demo'}],blocked:1};
   }
   if(p==='/api/owner-management-apply'){
    const input=req.postDataJSON();calls.push(['apply',input]);
    switch(reviewPlans[input.review]){
     case 'tasks':archived=true;data={archived:1};break;
     case 'workspaces':data={results:[{id:'w1',state:'closed'}]};break;
     case 'native-workspaces':data={results:[{id:'demo / w1',state:'closed'}]};break;
     case 'native-workspace':data={results:[{id:'pane-1',state:'exited'},{id:'w1',state:'closed'}]};break;
     case 'single-team':data={results:[{team:'aaaaaaaaaa',state:'closed'}]};break;
     case 'teams':data={results:[{team:'aaaaaaaaaa',state:'awaiting-exit'}]};break;
     default:data={name:'default',state:'stopped'};
    }
   }
   return route.fulfill({json:data});
  });
  const el=id=>page.locator('#'+id),click=id=>el(id).click();
  await page.goto('http://fixture.invalid/');
  await page.locator('nav a[href="#workflow"]').click();
  await page.locator('#tasks button[data-id="aaaaaaaaaa"]').waitFor();
  assert.equal(await el('sidebar-workspace').textContent(),'All projects');
  assert.equal(await page.locator('#tasks button[data-id="aaaaaaaaaa"] .task-state').textContent(),'Completed');
  assert.equal(await page.locator('#tasks').getByRole('button',{name:'Remove from Tasks'}).count(),1);
  await page.locator('#tasks button[data-id="aaaaaaaaaa"]').click();
  await click('activity-tab');
  assert.doesNotMatch(await el('output').textContent(),/Task accepted|Task started|Task finished/);
  await click('details-tab');
  assert.match(await el('detail-task-milestones').textContent(),/Accepted.*Started.*Finished/);
  await page.locator('nav a[href="#configuration"]').click();
  await page.locator('[data-settings-view="diagnostics"]').click();
  await click('health');
  await el('toast').filter({hasText:'Preflight finished'}).waitFor();
  assert.equal(await el('diagnostics-status').innerText(),'Check project access.');
  assert.match(await el('checks').innerText(),/Available/);
  await page.getByRole('button',{name:'Workspaces & sessions',exact:true}).click();
  const sessionRows=page.locator('.resource-session'),spaces=page.locator('.resource-workspace');
  const reload=async()=>{await click('refresh-team-recovery');await page.waitForFunction(()=>!document.querySelector('#refresh-team-recovery').hasAttribute('aria-busy'));};
  await sessionRows.first().getByRole('button',{name:'View Herdr session default'}).click();
  await el('toast').filter({hasText:'Session opened'}).waitFor();
  await el('resource-title').scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-session-desktop.png')});
  const capture=async name=>{
   await page.evaluate(()=>scrollTo(0,0));
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.screenshot({fullPage:true,path:path.join(require('node:os').tmpdir(),'mv-product-after-'+page.viewportSize().width+'-'+name+'.png')});
  };
  await sessionRows.nth(1).locator(':scope > summary').click();
  const named=spaces.filter({hasText:'Independent named'});
  await named.locator(':scope > summary').press('Enter');
  assert.doesNotMatch(await named.innerText(),/demo|w1/);
  await named.locator('.resource-identity summary').click();
  assert.match(await named.innerText(),/demo.*w1/);
  await named.locator('.resource-identity summary').click();
  await named.locator('.resource-agent summary').first().click();
  assert.match(await named.innerText(),/foreground process active/);
  await capture('inventory');
  const scope=el('workspace-scope'),managed=el('close-all-workspaces'),native=el('close-all-native-workspaces');
  const openScope=async()=>{
    await click('bulk-review');await scope.waitFor();
    assert.equal(await managed.isChecked(),await managed.isEnabled());
    assert.equal(await native.isChecked(),false);
  };
  const chooseScope=async (which='managed')=>{
    await openScope();
    if(which==='native'&&await managed.isEnabled())await managed.uncheck();
    if(which!=='managed')await native.check();
    await click('shared-confirmation-accept');await scope.waitFor({state:'hidden'});
  };
  await openScope();await managed.uncheck();
  assert.equal(await el('shared-confirmation-accept').isDisabled(),true);
  await native.check();await managed.check();
  await page.keyboard.press('Escape');await scope.waitFor({state:'hidden'});
  assert.deepEqual(calls,[]);
  await chooseScope();
  await el('shared-confirmation').waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'shared-confirmation-cancel');
  await el('shared-confirmation').locator('summary').click();assert.match(await el('shared-confirmation').innerText(),/Agent active/);
  await page.keyboard.press('Escape');
  await el('shared-confirmation').waitFor({state:'hidden'});
  await page.waitForFunction(()=>document.activeElement.id==='bulk-review');
  await page.waitForFunction(()=>document.querySelector('#close-all-workspaces')&&!document.querySelector('#close-all-workspaces').disabled);
  assert.deepEqual(calls,[['review',{kind:'workspaces',ids:['w1','w2']}]]);
  await page.setViewportSize({width:360,height:760});
  await page.emulateMedia({colorScheme:'dark'});
  await capture('inventory');
  await chooseScope();await el('shared-confirmation').waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await click('shared-confirmation-accept');await el('toast').filter({hasText:'1 workspace closed'}).waitFor();
  assert.deepEqual(calls.at(-1),['apply',{review:'review-2'}]);
  assert.match(await named.innerText(),/opencode.*idle/s);
  await click('close-all-teams');await el('shared-confirmation').waitFor();await click('shared-confirmation-accept');await el('toast').filter({hasText:'Waiting for team exit'}).waitFor();
  await el('team-recovery-list').getByRole('button',{name:'Review team',exact:true}).first().click();
  await el('shared-confirmation').waitFor();await click('shared-confirmation-accept');
  await page.locator('#toast[data-tone=success][data-open]').filter({hasText:'Team released'}).waitFor();
  assert.equal(await el('toast').locator('span').textContent(),'demo');
  assert.doesNotMatch(await el('team-recovery-status').innerText(),/closed|aaaaaaaaaa/);
  await page.screenshot({path:require('node:path').join(require('node:os').tmpdir(),'mv108-team-release.png')});
  assert.match(await sessionRows.nth(1).textContent(),/w1:p1.*foreground process active/);
  await sessionRows.nth(0).getByRole('button',{name:'View Herdr session default'}).click();
  await el('toast').filter({hasText:'Session opened'}).waitFor();
  await sessionRows.nth(1).getByRole('button',{name:'View Herdr session demo'}).click();
  await el('toast').filter({hasText:'Opening session'}).waitFor();
  assert.deepEqual(views,[{name:'default'},{name:'default'},{name:'demo'}]);
  await el('resource-title').scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-session-narrow.png')});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const options=sessionRows.nth(1).locator('.resource-stops summary');
  const beforeOptions=calls.length;
  await options.press('Enter');
  assert.equal(calls.length,beforeOptions);
  assert.ok(await sessionRows.nth(1).getByRole('button',{name:'Stop all agents'}).isVisible());
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await sessionRows.nth(1).getByRole('button',{name:'Stop session'}).click();
  await el('shared-confirmation').waitFor();assert.deepEqual(calls.at(-1),['review',{kind:'native-session',name:'demo'}]);
  assert.match(await el('shared-confirmation-message').textContent(),/unsent input/);await page.keyboard.press('Escape');await el('shared-confirmation').waitFor({state:'hidden'});
  await sessionRows.nth(0).getByRole('button',{name:'Stop session'}).click();
  await el('shared-confirmation').waitFor();
  assert.match(await el('shared-confirmation-message').textContent(),/Stop idle session; workspace layout retained/);
  await click('shared-confirmation-accept');
  await el('toast').filter({hasText:'Session stopped'}).waitFor();
  await named.getByRole('button',{name:'Stop agent',exact:true}).click();await el('shared-confirmation').waitFor();
  assert.deepEqual(calls.at(-1),['review',{kind:'native-agent',name:'demo',target:'w1:p1'}]);await page.keyboard.press('Escape');await el('shared-confirmation').waitFor({state:'hidden'});
  await sessionRows.nth(1).getByRole('button',{name:'Stop all agents',exact:true}).click();await el('shared-confirmation').waitFor();
  assert.deepEqual(calls.at(-1),['review',{kind:'native-agents',name:'demo'}]);await page.keyboard.press('Escape');await el('shared-confirmation').waitFor({state:'hidden'});
  const closeWorkspace=named.getByRole('button',{name:'Close workspace'});
  assert.equal(await closeWorkspace.getAttribute('aria-haspopup'),'dialog');
  await page.waitForFunction(()=>!busy);
  await closeWorkspace.press('Enter');await el('shared-confirmation').waitFor();
  assert.deepEqual(calls.at(-1),['review',{kind:'native-workspace',name:'demo',target:'w1'}]);await page.keyboard.press('Escape');await el('shared-confirmation').waitFor({state:'hidden'});
  assert.ok(await closeWorkspace.evaluate(button=>document.activeElement===button));
  await closeWorkspace.click();
  await el('shared-confirmation').waitFor();
  await click('shared-confirmation-accept');
  await page.locator('#toast[data-tone=success][data-open]').filter({hasText:'Independent named'}).waitFor();
  assert.equal(await el('toast').locator('strong').innerText(),'Workspace closed');
  assert.doesNotMatch(await el('workspaces-status').innerText(),/closed|exited/i);
  assert.equal(await el('workspace-outcomes').isVisible(),false);
  await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv108-workspace-closed.png')});
  workspaceFailure=true;
  await reload();assert.match(await el('resource-state').innerText(),/Partial inventory/);
  assert.equal(await el('close-all-workspaces').isDisabled(),true);
  assert.equal(await el('close-all-native-workspaces').isEnabled(),true);
  await chooseScope('native');await el('shared-confirmation').waitFor();
  assert.deepEqual(calls.at(-1),['review',{kind:'native-workspaces',targets:[{name:'default',target:'w99'},{name:'demo',target:'w1'}]}]);
  await el('shared-confirmation').locator('summary').click();assert.match(await el('shared-confirmation').innerText(),/default \/ w99.*Busy/s);
  await click('shared-confirmation-accept');
  await el('toast').filter({hasText:'1 workspace closed'}).waitFor();
  await el('workspace-outcomes').locator('summary').click();
  assert.doesNotMatch(await el('workspace-outcomes').innerText(),/demo \/ w1.*closed/s);
  assert.match(await el('workspace-outcomes').innerText(),/default \/ w99.*Busy/s);
  workspaceFailure=false;
  await reload();await spaces.first().locator(':scope > summary').click();
  await spaces.first().getByRole('button',{name:'Close workspace'}).click();
  await el('shared-confirmation').waitFor();
  assert.ok((await el('shared-confirmation-message').innerText()).includes('Close current idle workspace (directory changed): C:/Synthetic/Relocated project'));
  await capture('relocated-review');
  await page.keyboard.press('Escape');
  inventoryMode='blocked';
  await reload();assert.equal(await spaces.count(),10);
  const applied=calls.filter(c=>c[0]==='apply').length;
  await chooseScope('native');
  await el('shared-confirmation-title').filter({hasText:'No eligible targets'}).waitFor();await click('shared-confirmation-accept');
  await el('toast').filter({hasText:'8 kept'}).waitFor();
  assert.equal(await el('toast').locator('strong').innerText(),'No eligible workspaces');
  assert.equal(await el('shared-confirmation').isVisible(),false);
  assert.doesNotMatch(await el('workspaces-status').innerText(),/process-info/);
  assert.equal(calls.filter(c=>c[0]==='apply').length,applied);
  const panel=el('resource-panel');
  for(const width of [320,390,1024,1366]){
   await page.setViewportSize({width,height:800});
   for(const scheme of ['dark','light']){
    await page.emulateMedia({colorScheme:scheme});
    await panel.evaluate(e=>e.scrollIntoView());
    await openScope();
    await el('shared-confirmation').screenshot({path:path.join(require('node:os').tmpdir(),'mv108-scope-'+width+'-'+scheme+'.png')});
    assert.ok(await el('shared-confirmation').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    await page.keyboard.press('Escape');await scope.waitFor({state:'hidden'});
    assert.equal((await el('refresh-team-recovery').boundingBox()).y,(await el('bulk-review').boundingBox()).y);
    await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv105-workspaces-'+width+'-'+scheme+'.png')});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.ok(await panel.locator('button:visible').evaluateAll(buttons=>buttons.every((b,i)=>b.scrollWidth<=b.clientWidth+1&&buttons.slice(i+1).every(other=>{
     const a=b.getBoundingClientRect(),c=other.getBoundingClientRect();
     return a.right<=c.left||a.left>=c.right||a.bottom<=c.top||a.top>=c.bottom;
    }))));
   }
  }
  const disclosure=el('workspace-outcomes').locator('summary');
  await disclosure.focus();await page.keyboard.press('Enter');
  assert.match(await el('workspace-outcomes').innerText(),/default \/ wH.*process-info/s);
  assert.equal(await el('workspace-outcomes').locator('li').count(),8);
  await page.setViewportSize({width:360,height:760});
  inventoryMode='mixed';
  await chooseScope('native');await el('shared-confirmation').waitFor();
  assert.match(await el('shared-confirmation-message').innerText(),/4 eligible.*4 kept/);
  assert.equal(await el('review-targets').evaluate(node=>node.open),false);
  await el('review-targets').locator('summary').click();
  assert.equal(await el('review-targets').locator('li').count(),8);
  assert.match(await el('review-targets').innerText(),/default \/ wH.*Close idle workspace/);
  assert.ok(await el('shared-confirmation').evaluate(d=>{
   const dialog=d.getBoundingClientRect();
   return [...d.querySelectorAll('button')].every(b=>b.getBoundingClientRect().bottom<=dialog.bottom);
  }));
  await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv105-mixed-review.png')});
  await page.keyboard.press('Escape');
  assert.equal(calls.filter(c=>c[0]==='apply').length,applied);
  inventoryMode='scoped';
  await reload();assert.equal(await spaces.count(),3);
  await chooseScope('native');await el('shared-confirmation').waitFor();
  assert.deepEqual(calls.at(-1),['review',{kind:'native-workspaces',targets:[{name:'demo',target:'w1'}]}]);
  await page.keyboard.press('Escape');
  workspaceFailure=true;await reload();
  assert.equal(await spaces.count(),1);
  workspaceFailure=false;inventoryMode='partial';await reload();
  assert.match(await el('resource-state').innerText(),/Partial inventory/);
  assert.ok(await native.isDisabled());await capture('partial');
  inventoryMode='empty';await reload();
  assert.match(await el('resource-tree').innerText(),/No running sessions/);
  assert.equal(await page.locator('.resource-workspace,#team-recovery-list li').count(),0);
  assert.ok(await el('close-all-teams').isDisabled());await capture('empty');
  await page.locator('nav a[href="#workflow"]').click();
  await click('back-to-tasks');
  await click('remove-all-tasks');await el('shared-confirmation').waitFor();await click('shared-confirmation-accept');await page.locator('#tasks button[data-id="aaaaaaaaaa"]').waitFor({state:'detached'});
  assert.equal(await page.locator('#tasks button[data-id="bbbbbbbbbb"]').count(),1);
  taskFailure=true;await click('refresh');await el('tasks-empty').filter({hasText:'Could not refresh tasks'}).waitFor();
  assert.equal(await page.locator('#tasks button[data-id="bbbbbbbbbb"]').count(),1);taskFailure=false;
  await click('archived-tasks');await page.locator('#tasks button[data-id="aaaaaaaaaa"]').waitFor();
  await page.setViewportSize({width:360,height:760});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);assert.equal(nativeDialogs,0);
 }finally{await browser.close();}
});

test('Workspace dependencies require scoped stops, fresh reviews and independent owner confirmations',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:320,height:740},colorScheme:'dark'});
  page.setDefaultTimeout(5000);
  const requests=[],applied=[],errors=[];
  let partial=false,mixed=false,managed=true,native=true,closed=false,changed=false,stale=false,token=0;
  const reviews=new Map();
  const managedStop={kind:'teams',ids:['aaaaaaaaaa'],workspaceIds:['w3']},nativeStop={kind:'native-workspace-agents',name:'studio',target:'w8'};
  const prerequisite=(id,review)=>({id,targets:[id],reason:'Idle agents must exit first.',review});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(dashboardRoot,p==='/'?'index.html':p)});
   let data={};
   if(p==='/api/config')data={project:'demo',historyOnly:true,allProjectHistory:true,canUseSettings:true,canOpenHerdr:true,roles:[]};
   if(p==='/api/tasks')data={tasks:[],total:0,folders:[]};
   if(p==='/api/dashboard-preferences')data={revision:'fixture',theme:'system',notifications:{},presets:[],sources:[]};
   if(p==='/api/resource-inventory'){
    const a=owned('w3','Release notes',{previewAvailable:false,reason:'Managed agent exit has not been verified'});
    if(mixed&&native)a.agents=[{...worker('p1'),origin:managed?'managed':'native'}];
    const state=stale?'unavailable':'verified';
    const secondary=owned('w5',partial?'Ready':'Active',{previewAvailable:partial,reason:partial?'':'Active task'});
    data=fixtureSnapshot([session('default',mixed&&!partial?[a]:[a,secondary],state),
      session('studio',closed?[]:[independent('w8','Studio',native?[worker('p1')]:[])],state)],
      [],stale?[{reason:'Session unverified'}]:[]);
    data.review.workspaces=[{id:'w6',project:'Unknown',presence:'unverified',reason:'Ownership unverified'}];
    data.hiddenAbsent=2;
   }
   if(p==='/api/owner-management-review'){
    const input=req.postDataJSON(),{kind}=input;
    requests.push(input);
    const step=['session','native-session'].includes(kind)&&managed?prerequisite('default',managedStop):
     kind==='native-session'&&native?prerequisite('default',{kind:'native-agents',name:'default'}):
     kind==='workspaces'&&managed?prerequisite('w3',managedStop):
     kind==='native-workspaces'&&native?prerequisite('studio / w8',nativeStop):null;
    const blocked=step?[{id:step.id,reason:step.reason}]:[];
    if(!partial&&kind==='workspaces'&&input.ids.includes('w5'))blocked.push({id:'w5',reason:'Active task'});
    if(kind==='empty-session'&&changed)blocked.push({id:'studio',reason:'Other workspaces remain.'});
    const eligible=partial&&kind==='workspaces'?[{id:'w5',action:'Close verified workspace'}]:step||kind==='empty-session'&&changed?[]:[{id:kind==='workspaces'?'w3':kind==='native-workspaces'?'studio / w8':'studio',action:kind}];
    data={eligible,blocked,prerequisites:step?[step]:[]};
    if(eligible.length){data.review='token-'+(++token);reviews.set(data.review,kind);}
   }
   if(p==='/api/owner-management-apply'){
    const {review}=req.postDataJSON(),kind=reviews.get(review);reviews.delete(review);applied.push(kind);
    if(kind==='teams')managed=false;
    if(kind==='native-workspace-agents'||kind==='native-agents')native=false;
    if(kind==='native-workspaces')closed=true;
    data={results:[{id:kind==='native-workspaces'?'studio / w8':'w3',state:kind==='teams'?'awaiting-exit':kind.startsWith('native-')&&kind.endsWith('agents')?'exited':'closed'}]};
   }
   return route.fulfill({json:data});
  });
  const get=id=>page.locator('#'+id),click=id=>get(id).click();
  const accept=()=>click('shared-confirmation-accept');
  const title=text=>get('shared-confirmation-title').filter({hasText:text}).waitFor();
  await page.goto('http://fixture.invalid/');
  await page.locator('nav a[href="#configuration"]').click();
  await page.locator('[data-settings-view="teams"]').click();
  const space=name=>page.locator('.resource-workspace').filter({has:page.getByText(name,{exact:true})});
  const row=name=>space(name).getByRole('button',{name:'Close workspace'});
  const reload=async()=>{await click('refresh-team-recovery');await page.waitForFunction(()=>!document.querySelector('#refresh-team-recovery').hasAttribute('aria-busy'));};
  await space('Release notes').locator(':scope > summary').click();
  assert.match(await space('Active').locator(':scope > summary').innerText(),/Protected/);
  await space('Active').locator(':scope > summary').click();
  assert.ok(await row('Active').isDisabled());assert.match(await get('resource-unresolved').textContent(),/Ownership unverified/);
  await row('Release notes').click();await title('Agents need to exit');
  await get('shared-confirmation').screenshot({path:path.join(require('node:os').tmpdir(),'mv108-dependency-dark.png')});
  await accept();await title('Review agents');
  assert.deepEqual(requests,[{kind:'workspaces',ids:['w3']},managedStop]);
  await page.keyboard.press('Escape');await get('shared-confirmation').waitFor({state:'hidden'});
  assert.deepEqual(applied,[]);
  await click('bulk-review');await get('close-all-native-workspaces').check();await get('close-all-workspaces').uncheck();await accept();
  await title('Agents need to exit');await page.keyboard.press('Escape');
  await get('shared-confirmation').waitFor({state:'hidden'});
  await page.waitForFunction(()=>!busy);
  assert.equal(requests.pop().kind,'native-workspaces');assert.deepEqual(applied,[]);
  assert.equal(await get('message').textContent(),'');
  assert.doesNotMatch(await get('toast').textContent(),/undefined|failed/i);
  await click('bulk-review');await get('close-all-native-workspaces').check();await accept();
  await title('Agents need to exit');await accept();await title('Review agents');
  assert.deepEqual(applied,[]);await accept();
  await title('Waiting for agents to exit');
  assert.equal(await get('shared-confirmation-cancel').innerText(),'Done');
  assert.equal(requests.at(-1).kind,'teams');
  await accept();await title('Review managed workspaces');
  assert.deepEqual(applied,['teams']);assert.deepEqual(requests.at(-1),requests[2]);
  assert.deepEqual(requests.at(-1).ids,['w3']);
  await accept();await title('Agents need to exit');
  assert.deepEqual(applied,['teams','workspaces']);
  await accept();await title('Review agents');assert.deepEqual(requests.at(-1),nativeStop);
  await accept();await title('Review native workspaces');
  assert.equal(await get('toast').locator('strong').textContent(),'1 agent exited');
  assert.deepEqual(requests.at(-1),{kind:'native-workspaces',targets:[{name:'studio',target:'w8'}]});
  assert.deepEqual(applied,['teams','workspaces','native-workspace-agents']);
  await accept();await title('Review empty session?');
  assert.equal(applied.length,4);assert.equal(requests.at(-1).kind,'native-workspaces');changed=true;await accept();
  await title('No eligible targets');
  assert.match(await get('shared-confirmation-message').innerText(),/Other workspaces remain/);await accept();
  assert.deepEqual(requests.at(-1),{kind:'empty-session',name:'studio'});assert.equal(applied.length,4);
  stale=true;await reload();
  assert.match(await get('resource-state').innerText(),/Partial inventory/);
  assert.ok(await row('Release notes').isDisabled());assert.ok(await get('bulk-review').isDisabled());
  assert.equal(await get('resource-tree').locator('button:enabled').count(),0);
  stale=false;mixed=true;managed=true;native=true;
  await page.setViewportSize({width:1366,height:850});await page.emulateMedia({colorScheme:'light'});
  await reload();
  const reviewStop=page.locator('.resource-session').first().getByRole('button',{name:'Stop session'});
  await reviewStop.click();
  await title('Agents need to exit');
  await get('shared-confirmation').screenshot({path:path.join(require('node:os').tmpdir(),'mv108-dependency-light.png')});
  await accept();await title('Review agents');await accept();await title('Waiting for agents to exit');await accept();
  await title('Agents need to exit');await accept();await title('Review agents');await accept();
  await title('Review session stop');
  assert.match(await get('shared-confirmation-message').innerText(),/Affected workspaces: .*w3/);
  assert.deepEqual(requests.slice(-5).map(r=>r.kind),['native-session','teams','native-session','native-agents','native-session']);
  assert.deepEqual(applied.slice(-2),['teams','native-agents']);
  await page.keyboard.press('Escape');await get('shared-confirmation').waitFor({state:'hidden'});
  assert.ok(await reviewStop.evaluate(el=>document.activeElement===el));
  assert.equal(applied.length,6);
  managed=true;managedStop.workspaceIds.push('unrelated');
  const before=requests.length;
  await reviewStop.click();
  await title('Scope not verified');await accept();
  assert.equal(requests.length,before+1);assert.equal(applied.length,6);
  managedStop.workspaceIds.pop();partial=true;
  await reload();await space('Ready').locator(':scope > summary').waitFor();
  await click('bulk-review');await accept();await title('Agents need to exit');
  await click('review-eligible');await title('Review managed workspaces');
  assert.match(await get('shared-confirmation-message').innerText(),/1 eligible.*1 kept/);
  await page.keyboard.press('Escape');await get('shared-confirmation').waitFor({state:'hidden'});
  assert.equal(requests.at(-1).kind,'workspaces');assert.equal(applied.length,6);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('Resources share one visible owner snapshot, retain focus and reject stale responses',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:900}});
  const savedRequests=[],calls=[],errors=[],owner='a'.repeat(64);
  let mode='live',release;
  page.setDefaultTimeout(5000);
  await page.clock.install();
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(dashboardRoot,p==='/'?'index.html':p)});
   let data={};
   if(p==='/api/config')data={project:'demo',historyOnly:true,allProjectHistory:true,canUseSettings:true,canOpenHerdr:true,roles:[]};
   if(p==='/api/tasks')data={tasks:[],total:0,folders:[]};
   if(p==='/api/dashboard-preferences')data={revision:'fixture',theme:'system',notifications:{},presets:[],sources:[]};
   if(mode==='ambiguous'&&p==='/api/owner-management-review'){
    savedRequests.push(req.postDataJSON());
    return route.fulfill({json:{eligible:[{id:'w23',action:'Review saved workspace'}],blocked:[],review:'saved-review'}});
   }
   if(['/api/team-recovery','/api/workspaces','/api/herdr-sessions','/api/owner-management-review','/api/owner-management-apply'].includes(p))errors.push(p);
   if(p==='/api/resource-inventory'){
    calls.push([req.method(),url.search,req.headers()['x-multivision-owner']]);
    if(mode==='error')return route.fulfill({status:503,json:{error:'Session check failed'}});
    const project=owned('w9','Release notes');
    project.agents=[{...worker('w9:p1'),origin:'managed',team:'aaaaaaaaaa',runtime:'Codex'}];
    project.teams=[{team:'aaaaaaaaaa',folder:'Delivery',pending:false}];
    const home=session('default',[project,independent('w6','Documentation')]);
    if(mode==='savedInstead')Object.assign(home.workspaces[1],{origin:'unverified',savedReviewAvailable:true,reason:'Ownership changed'});
    const studio=session('Studio',[independent('w9',mode==='late'?'Obsolete':mode==='changed'?'Updated workspace':'Product site',[worker('w9:p2')])]);
    const saved=Array.from({length:82},(_,i)=>({key:'saved'+i,name:'Historical session '+i,running:false,inspection:'saved',workspaces:[],unassignedAgents:[]}));
    data=fixtureSnapshot(mode==='historyOnly'?saved:[home,studio,...saved]);
    if(mode==='ambiguous'){
      const w=independent('w23','folder-129c6a667f');
      Object.assign(w,{origin:'unverified',savedReviewAvailable:true,paneCount:3,reason:'Workspace ownership is ambiguous.'});
      delete w.teams;
      data=fixtureSnapshot([session('default',[w])],[],[{reason:w.reason}]);
      data.review.workspaces.push({id:'w23',presence:'unverified',reason:w.reason});
      delete data.sessions[0].workspaces[0].teams;
    }
    if(mode==='partial'){
      home.inspection=home.agentInspection='unavailable';
      project.agents=[];project.agentInspection='unavailable';
      data=fixtureSnapshot([home,studio,...saved],[],[{reason:'Agent inspection unavailable'}]);
      data.review.workspaces.push({id:'w1',presence:'unverified',project:'Active project',reason:'Ownership unverified'});
    }
    data.hiddenAbsent=3;
    for(let i=0;i<3;i++)data.review.workspaces.push({id:'old'+i,presence:'absent',project:'herdr-test',reason:'No matching live workspace. Saved ownership and task records are retained.'});
    if(mode==='delay'||mode==='late')await new Promise(resolve=>{release=resolve;});
   }
   return route.fulfill({json:data});
  });
  const id=name=>page.locator('#'+name),refresh=id('refresh-team-recovery'),panel=id('resource-panel');
  const loaded=()=>page.waitForFunction(()=>!document.querySelector('#refresh-team-recovery').hasAttribute('aria-busy'));
  const reload=async()=>{await refresh.click();await loaded();};
  await page.goto('http://fixture.invalid/#owner='+owner);
  await id('overview-teams').waitFor();
  assert.equal(calls.length,0);
  await id('overview-teams').click();await id('resource-state').filter({hasText:'Live'}).waitFor();
  assert.deepEqual(calls,[['GET','',owner]]);
  const noHistory=async()=>{
    assert.equal(await id('resource-saved').count(),0);
    assert.doesNotMatch(await panel.textContent(),/Saved sessions|Historical session|herdr-test|No matching live workspace|absent from the live inventory/i);
  };
  await noHistory();
  assert.ok(await id('resource-unresolved').isHidden());
  assert.equal(await panel.locator('.resource-session').count(),2);
  assert.ok(await id('close-all-teams').isEnabled());
  const summary=panel.locator('.resource-workspace > summary').first();
  await summary.focus();await page.keyboard.press('Enter');
  const agent=panel.locator('.resource-agent > summary').first();
  await agent.waitFor();
  assert.match(await agent.innerText(),/Codex.*managed.*Delivery.*idle/is);
  assert.doesNotMatch(await panel.innerText(),/w9:p1|aaaaaaaaaa/);
  await panel.locator('.resource-session > summary').nth(1).click();
  for(const scheme of ['light','dark']){
   await page.emulateMedia({colorScheme:scheme});
   for(const width of [1366,1024,390,320]){
    await page.setViewportSize({width,height:900});
    assert.ok(await panel.locator('.resource-actions button:visible').evaluateAll(nodes=>nodes.every(node=>{
      const rect=node.getBoundingClientRect();
      return rect.height>=44&&rect.left>=0&&rect.right<=innerWidth;
    })),scheme+' controls '+width);
    await panel.screenshot({path:path.join(require('node:os').tmpdir(),'mv109-resources-'+width+'-'+scheme+'.png')});
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth),scheme+' '+width);
   }
  }
  mode='changed';await agent.focus();
  await page.clock.fastForward(15500);
  await panel.getByText('Updated workspace',{exact:true}).waitFor();
  assert.ok(await agent.evaluate(el=>el===document.activeElement));
  assert.equal(calls.length,2);
  mode='delay';await refresh.click();await refresh.click();
  assert.equal(calls.length,3);release();await loaded();
  const docs=panel.locator('.resource-workspace').filter({hasText:'Documentation'});
  const docsSummary=docs.locator(':scope > summary');
  await docsSummary.press('Enter');
  await docs.getByRole('button',{name:'Close workspace'}).focus();
  mode='savedInstead';await page.clock.fastForward(15500);
  await docs.getByRole('button',{name:'Review saved workspace'}).waitFor();
  assert.ok(await docsSummary.evaluate(el=>document.activeElement===el));
  await loaded();
  const last=await id('resource-time').innerText();
  mode='ambiguous';await reload();
  assert.match(await id('resource-state').innerText(),/Partial inventory.*unverified/i);
  assert.match(await panel.innerText(),/folder-129c6a667f.*3 panes.*0 agents/s);
  assert.ok(await id('bulk-review').isDisabled());
  assert.equal(await panel.getByRole('button',{name:'Stop session',disabled:true}).count(),1);
  assert.equal(await panel.getByRole('button',{name:'Stop session'}).getAttribute('aria-description'),'Workspace ownership is ambiguous.');
  await panel.locator('.resource-workspace > summary').click();
  await panel.getByRole('button',{name:'Review saved workspace'}).click();
  await id('shared-confirmation').waitFor();
  assert.deepEqual(savedRequests,[{kind:'workspaces',ids:['w23']}]);
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!busy);
  mode='partial';await reload();
  assert.equal(await id('resource-time').innerText(),last);
  assert.match(await id('resource-state').innerText(),/Partial/);
  assert.match(await summary.innerText(),/Agents unverified/);
  await noHistory();
  await id('resource-unresolved').locator('summary').click();
  assert.match(await id('resource-unresolved').innerText(),/Agent inspection unavailable.*Active project.*Ownership unverified/s);
  assert.equal(await id('resource-unresolved').locator('li').count(),2);
  assert.equal(await panel.locator('.resource-session').first().locator('button:enabled').count(),0);
  assert.equal(await panel.getByRole('button',{name:'Review saved workspace'}).count(),0);
  await page.evaluate(()=>run(()=>{throw Error('Synthetic failure');}));
  await id('toast').filter({hasText:'Synthetic failure'}).waitFor();
  await page.clock.fastForward(12001);
  assert.equal(await page.locator('#toast[data-open]').count(),0);
  assert.match(await id('resource-state').innerText(),/Partial/);
  mode='error';await reload();
  assert.match(await id('resource-state').innerText(),/unavailable/);
  assert.equal(await id('resource-time').innerText(),last);
  assert.equal(await panel.locator('button:enabled').count(),1);
  mode='late';await refresh.click();
  await page.locator('[data-settings-view="connections"]').click();
  const before=calls.length;
  await page.clock.fastForward(61000);assert.equal(calls.length,before);
  mode='changed';await page.locator('[data-settings-view="teams"]').click();await loaded();
  release();await page.clock.fastForward(100);
  assert.equal(await panel.getByText('Obsolete').count(),0);
  assert.equal(calls.length,before+1);
  const visibility=hidden=>page.evaluate(value=>{
    Object.defineProperty(document,'hidden',{configurable:true,value});document.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  await visibility(true);await page.clock.fastForward(61000);assert.equal(calls.length,before+1);
  await visibility(false);await loaded();assert.equal(calls.length,before+2);
  mode='historyOnly';await reload();await noHistory();
  assert.match(await panel.innerText(),/No running sessions/);
  assert.ok(await id('resource-unresolved').isHidden());
  assert.ok(await id('bulk-review').isDisabled());
  await page.locator('nav a[href="#workflow"]').click();await page.clock.fastForward(61000);
  assert.equal(calls.length,before+3);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
