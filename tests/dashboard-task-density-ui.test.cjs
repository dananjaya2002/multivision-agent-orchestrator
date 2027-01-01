'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{execFileSync}=require('node:child_process');
let chromium;try{({chromium}=require('playwright'));}catch(e){if(process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw e;}
test('crowded history remains readable and task actions retain their review',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
 const page=await browser.newPage({viewport:{width:953,height:691}});page.setDefaultTimeout(5000);
 const tasks=Array.from({length:26},(_,i)=>({task_id:String(i+1).padStart(10,'0'),project:'p'+i%3,project_label:'Folder '+i%3,
 goal_preview:i%4===0?'Investigate an intentionally long synthetic task description that continues far beyond a useful short title and includes extra instructions for a hypothetical team':'Synthetic task '+i,
 status:['reported','failed','queued','running'][i%4],created_at:'2026-01-01T10:00:00Z',can_archive:i%4!==3}));
 Object.assign(tasks[1],{project_label:'Current folder: herdr-test (one-off)',one_off:true,status:'needs_review',goal_preview:'Review the selected changes and verify the very long report title before publishing'});
 tasks[0].status='needs_review';
 let restoring=false,archived=false,empty=false,reviewCount=0,applyCount=0;const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>{errors.push('native dialog');void d.dismiss()});
 const ui=require('../dashboard/configuration.cjs'),cfg={agents:[]};
 const store={dashboardPreferences:{fixture:{theme:'default',notifications:{attention:true,failed:false,completed:true},presets:[]}}};
 const requests=[];
 let checksFail=false,composing=false,herdrAction="unverified";
 await page.addInitScript(()=>{
  const interval=window.setInterval;
  window.setInterval=(fn,delay,...args)=>{
   if(delay===10000){window.tickHistory=fn;return 0;}
   return interval(fn,delay,...args);
  };
 });
 const preferences=()=>ui.view(store,'fixture',cfg);
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname;
  if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p)){
   const name=p==='/'?'index.html':p.slice(1);
   if(process.env.MV_BASELINE)return route.fulfill({body:execFileSync('git',['show','668014e5d4d6cb465eb6f730946831e5a883e5f9:dashboard/'+name]),contentType:name.endsWith('.css')?'text/css':name.endsWith('.js')?'text/javascript':'text/html'});
   return route.fulfill({path:path.join(process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard'),name)});
  }
  requests.push([req.method(),p]);
  let data={};
  if(p==='/api/capability-approvals')data={canChange:false,revision:null,profiles:{read:true,edit:false,test:false,delegate:true},checks:[]};
  if(p==='/api/resource-inventory')data={checkedAt:new Date().toISOString(),verifiedAt:new Date().toISOString(),partial:false,missing:[],sessions:[],review:{workspaces:[],teams:[]}};
  if(p==='/api/ai-connections'){
   if(checksFail)return route.fulfill({status:503,json:{error:'Offline'}});
   data={providers:['codex','opencode','copilot'].map((id,i)=>({id,cached:true,readiness:'cached',
    lastAvailable:[true,false,undefined][i],checkedAt:'2026-01-02T10:00:00Z',models:[]}))};
  }
  if(p==='/api/open-herdr'){
   assert.equal(req.method(),'POST');assert.deepEqual(req.postDataJSON(),{});
   data={requested:true,action:herdrAction};
  }
  if(p==='/api/config')data={project:'demo',canOpenHerdr:!composing,historyOnly:!composing,allProjectHistory:true,canSubmit:composing,canArchiveTasks:true,canUseSettings:true,roles:[]};
  if(p==='/api/tasks')data={tasks:url.searchParams.get('archived')==='1'?(archived?[{...tasks[0],archived:true}]:[]):empty?[]:tasks.filter((_,i)=>!(archived&&i===0)),total:url.searchParams.get('archived')==='1'?(archived?1:0):empty?0:125,summary:{started:26,in_progress:6,queued:6,completed:7,failed:6,needs_attention:0},folders:[]};
  if(/^\/api\/tasks\/\d{10}$/.test(p)){const id=p.split('/').pop(),task=tasks.find(t=>t.task_id===id);data={task_id:id,state:task.status,created_at:task.created_at,report_path:'synthetic-report',milestones:{rows:[{id:'owner_scope',label:'Owner task scope recorded',status:'passed',role:'owner'}]},dashboard:{goal:task.goal_preview,project_label:task.project_label,can_archive:task.can_archive,archived,in_project:false},monitoring:{timeline:{events:[]}}};}
  if(/\/report$/.test(p))data={report_available:true,report_excerpt:'Synthetic saved report. '.repeat(160)+'\nHERDR_ASSIGNMENT_RESULT '+ 'a'.repeat(24)+': {"outcome":"completed","requests":[{"reason":"Check the guide."}],"qa":{"passed":true}}'};
  if(p==='/api/owner-management-review'){reviewCount++;restoring=req.postDataJSON().kind==='restore';data={review:'synthetic-review',eligible:[{id:tasks[0].task_id}],blocked:[]};}
  if(p==='/api/owner-management-apply'){applyCount++;archived=!restoring;data=restoring?{task_id:tasks[0].task_id}:{archived:1};}
  if(p==='/api/dashboard-preferences'){
   try{data=req.method()==='POST'?ui.save(store,'fixture','preferences',req.postDataJSON(),cfg):preferences();}
   catch(error){return route.fulfill({status:error.status,json:{error:error.message}});}
  }
  return route.fulfill({json:data});
 });
 await page.goto('http://fixture.invalid/?view=connections');
 if(!process.env.MV_BASELINE){
  const nav=id=>page.locator('nav a[href="#'+id+'"]').click();
  await page.locator('#ai-ready-list [data-runtime=codex]').waitFor({state:'attached'});
  await nav('ai-connections');
  assert.match(await page.locator('#ai-ready-list').innerText(),/Last verified.*2026/);
  assert.match(await page.locator('#ai-not-ready-list').innerText(),/Last unavailable/);
  assert.match(await page.locator('#ai-not-ready-list').innerText(),/Not checked/);
  for(const width of [360,1024,1440])for(const scheme of ['light','dark']){
   await page.setViewportSize({width,height:800});
   await page.emulateMedia({colorScheme:scheme});
   for(const id of ['dashboard','ai-connections']){
    await nav(id);
    if(id==='dashboard'){
     const y=await page.locator('.task-counter dd:first-of-type').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().top));
     assert.equal(y[0],y[1]);
    }
    await page.evaluate(()=>scrollTo(0,0));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-polish-'+id+'-'+width+'-'+scheme+'.png')});
   }
  }
  await nav('dashboard');
  assert.match(await page.locator('#overview-routine').innerText(),/On/);
  await page.click('#overview-routine');
  await page.locator('#approval-title').waitFor();
  assert.ok(await page.locator('#ceo-broker-toggle').isDisabled());
  await nav('dashboard');
  assert.equal(await page.locator('#task-count-started').innerText(),'26');
  const toast=page.locator('#toast[data-open]');
  const success=page.locator('#toast[data-tone=success][data-open]');
  const refresh=page.locator('#overview-refresh');
  const checkContrast=async()=>assert.ok(await toast.evaluate(node=>{
   const luminance=color=>{
    const [r,g,b]=color.match(/\d+/g).map(Number).map(n=>n/255)
     .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
   };
   const bg=luminance(getComputedStyle(node).backgroundColor);
   return [...node.querySelectorAll('strong,span,svg')].every(el=>{
    const fg=luminance(getComputedStyle(el).color);
    return (Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)>=(el.matches('svg')?3:4.5);
   });
  }));
  const checkCorner=async()=>assert.ok(await toast.evaluate(node=>{
   const r=node.getBoundingClientRect(),right=innerWidth-r.right;
   return r.top>=12&&r.top<=16&&right>=12&&right<=16&&r.left>=0&&
    r.bottom<=innerHeight&&getComputedStyle(node).position==='fixed'&&
    getComputedStyle(node).pointerEvents==='none'&&getComputedStyle(node.querySelector('button')).pointerEvents==='auto';
  }));
  const checkSuccess=async title=>{
   await success.filter({hasText:title}).waitFor();
   assert.equal(await success.innerText(),title);
   assert.equal(await page.locator('#ai-status').textContent(),'');
   assert.equal(await page.getByText(title,{exact:true}).count(),1);
   await checkCorner();
  };
  // Navigation renders asynchronously; measure only after the action is visible and stable.
  await refresh.click({trial:true});
  const beforeRefresh=await refresh.boundingBox();
  assert.ok(beforeRefresh,'Refresh action must be visible before measuring its layout');
  await refresh.click();
  await checkSuccess('Connections checked');
  await page.locator('#dashboard-open-herdr').click({trial:true,timeout:1500});
  assert.deepEqual(await refresh.boundingBox(),beforeRefresh);
  await checkContrast();
  await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-toast-dark.png')});
  for(const [pageId,button,feedback] of [
   ['dashboard','#dashboard-open-herdr','#dashboard-herdr-feedback'],
   ['workflow','#open-herdr','#workflow-herdr-feedback']
  ]){
   await nav(pageId);
   herdrAction='unverified';
   await page.locator(button).click();
   await toast.filter({hasText:'Could not show Herdr tab'}).waitFor();
   assert.match(await page.locator(feedback).textContent(),/No new tab was opened/);
   assert.match(await toast.innerText(),/Could not verify which tab belongs to this session/);
   herdrAction='focused';
   await page.locator(button).click();
   await success.filter({hasText:'Selected the existing Herdr tab'}).waitFor();
   assert.equal(await page.locator(feedback).textContent(),'');
  }
  assert.equal(requests.filter(([method,p])=>method==='POST'&&p==='/api/open-herdr').length,4);
  await nav('dashboard');
  await refresh.click();
  await success.waitFor();
  const shown=Date.now();
  await toast.waitFor({state:'detached',timeout:6000});
  assert.ok(Date.now()-shown>=4000);
  await nav('ai-connections');
  await page.click('#refresh-ai');
  await checkSuccess('Connections checked');
  await page.click('[data-runtime=codex] .runtime-refresh');
  await checkSuccess('Codex CLI checked');
  assert.match(await page.locator('#ai-ready-list').innerText(),/Last verified.*2026/);
  await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-toast-connections.png')});
  await nav('dashboard');
  await page.setViewportSize({width:360,height:740});
  await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});
  checksFail=true;
  await page.click('#overview-refresh');
  await toast.filter({hasText:'Could not refresh'}).waitFor();
  assert.equal(await toast.getAttribute('data-tone'),'error');
  await checkContrast();
  await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-toast-mobile.png')});
  await checkCorner();
  await page.setViewportSize({width:320,height:640});
  await checkCorner();
  await toast.getByRole('button',{name:'Dismiss notification'}).press('Enter');
  assert.equal(await toast.count(),0);
  await refresh.click();
  await toast.filter({hasText:'Could not refresh'}).waitFor();
  await nav('ai-connections');
  await toast.waitFor({state:'detached'});
  const staleCard=page.locator('#ai-not-ready-list [data-runtime=codex]');
  await staleCard.getByText('Refresh to verify',{exact:true}).waitFor();
  await staleCard.locator('.runtime-details > summary').click();
  await staleCard.getByText('The last connection check failed. Refresh to verify availability.',{exact:true}).waitFor();
  await page.setViewportSize({width:1440,height:800});
  assert.equal(await page.locator('#ai-ready-list [data-runtime=codex]').count(),0);
  await nav('dashboard');
  await Promise.all([page.waitForRequest(r=>new URL(r.url()).pathname==='/api/resource-inventory'),page.click('#overview-teams')]);
  assert.equal(await page.locator('[data-settings-view=teams]').getAttribute('aria-pressed'),'true');
  assert.deepEqual(requests.filter(([,path])=>['/api/resource-inventory','/api/workspaces','/api/team-recovery','/api/herdr-sessions'].includes(path)),[['GET','/api/resource-inventory']]);
  assert.equal(applyCount,0);
 }
 await page.locator('nav a[href="#workflow"]').click();
 await page.locator('#tasks button[data-id]').first().waitFor();
 if(!process.env.MV_BASELINE){
  await page.locator('#tasks button[data-id]').first().click();
  await page.locator('#workflow-task-header').waitFor();
  const title=await page.locator('#workflow-task-id').innerText();
  await page.click('#history-filter-button');
  await page.fill('#task-search','task');
  await page.click('#finish-filters');
  const count=()=>requests.filter(([,url])=>url==='/api/tasks').length;
  const before=count();
  tasks.unshift({...tasks[0],task_id:'9999999999',goal_preview:'Newly arrived task'});
  await page.evaluate(()=>{window.tickHistory();window.tickHistory();});
  await page.locator('#tasks button[data-id="9999999999"]').waitFor({state:'attached'});
  assert.equal(count(),before+1);
  assert.equal(await page.inputValue('#task-search'),'task');
  assert.equal(await page.locator('#workflow-task-id').innerText(),title);
  tasks.shift();
  await page.evaluate(()=>window.tickHistory());
  await page.locator('#tasks button[data-id="9999999999"]').waitFor({state:'detached'});
  composing=true;
  await page.reload();
  await page.locator('#tasks button[data-id]').first().waitFor();
  assert.ok(await page.locator('#overview-teams').isHidden());
  await page.click('#new-task');
  await page.fill('#goal','Synthetic draft');
  tasks.unshift({...tasks[0],task_id:'9999999998'});
  await page.evaluate(()=>window.tickHistory());
  await page.locator('#tasks button[data-id="9999999998"]').waitFor({state:'attached'});
  assert.equal(await page.inputValue('#goal'),'Synthetic draft');
  assert.equal(await page.locator('#task-workspace').getAttribute('data-view'),'compose');
  tasks.shift();
  composing=false;
  await page.reload();
  await page.locator('#tasks button[data-id]').first().waitFor();
 }
 const toggle=page.locator('#theme-toggle');
 for(const width of [360,640,1024,1280,1440]){
  await page.setViewportSize({width,height:800});
  for(const scheme of ['light','dark']){
   await page.emulateMedia({colorScheme:scheme});
   const row=page.locator('#tasks li').nth(1);
   await page.evaluate(()=>scrollTo(0,0));
   await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv105-tasks-'+width+'-'+scheme+'.png')});
   assert.equal(await row.locator('.task-state').innerText(),'Needs Review');
   assert.equal(await row.locator('.task-project').innerText(),'herdr-test');
   assert.doesNotMatch(await page.locator('#tasks').innerText(),/one-off/i);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),scheme);
   const contrast=await row.evaluate(li=>{
    const luminance=value=>{
     const [r,g,b]=value.match(/\d+/g).map(v=>Number(v)/255).map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
     return 0.2126*r+0.7152*g+0.0722*b;
    };
    return ['.task-state','.task-title','.task-meta time'].map(selector=>{
     const node=li.querySelector(selector);
     let parent=node;
     while(getComputedStyle(parent).backgroundColor==='rgba(0, 0, 0, 0)')parent=parent.parentElement;
     const fg=luminance(getComputedStyle(node).color),bg=luminance(getComputedStyle(parent).backgroundColor);
     return (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
    });
   });
   assert.ok(contrast.every(ratio=>ratio>=4.5),JSON.stringify(contrast));
   assert.ok(await row.evaluate(li=>{
    const title=li.querySelector('.task-title'),meta=li.querySelector('.task-meta');
    const button=li.querySelector('button[data-id]'),remove=li.querySelector('.management-icon-button');
    return title.clientHeight<=22 && li.clientHeight<100 && meta.scrollWidth<=meta.clientWidth+1 &&
      button.getBoundingClientRect().right<=remove.getBoundingClientRect().left+1;
   }),width+' '+scheme);
  }
 }
 await page.locator('nav a[href="#configuration"]').click();
 await page.locator('[data-settings-view="preferences"]').click();
 const scheme=page.locator('#dashboard-color-scheme'),contrast=page.locator('#dashboard-theme');
 assert.equal(await scheme.inputValue(),'system');
 await contrast.selectOption('contrast');
 await page.locator('#notice-failed').check();
 await toggle.focus();await page.keyboard.press('Space');
 await page.waitForFunction(()=>document.documentElement.dataset.scheme==='light');
 assert.equal(preferences().colorScheme,'light');
 assert.equal(preferences().theme,'default');
 assert.equal(preferences().notifications.failed,false);
 assert.equal(await contrast.inputValue(),'contrast');
 assert.equal(await page.locator('#notice-failed').isChecked(),true);
 assert.equal(await scheme.inputValue(),'light');
 await page.locator('#dashboard-preferences button[type=submit]').click();
 await page.locator('#toast[data-open]').filter({hasText:'Preferences saved'}).waitFor();
 assert.equal(await page.locator('#preferences-status').textContent(),'');
 const previous=new URL(page.url()).origin;
 await page.goto('http://fixture.invalid:43219/?view=connections');
 assert.notEqual(new URL(page.url()).origin,previous);
 await page.waitForFunction(()=>document.documentElement.dataset.dashboardTheme==='contrast');
 assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),'light');
 assert.equal(await toggle.getAttribute('aria-pressed'),'false');
 await page.locator('nav a[href="#configuration"]').click();
 await page.locator('[data-settings-view="preferences"]').click();
 await scheme.selectOption('system');
 await page.locator('#dashboard-preferences button[type=submit]').click();
 await page.waitForFunction(()=>document.documentElement.dataset.scheme==='dark');
 assert.equal(preferences().colorScheme,'system');
 assert.equal(await toggle.getAttribute('aria-pressed'),'true');
 await page.emulateMedia({colorScheme:'light'});
 await page.waitForFunction(()=>document.documentElement.dataset.scheme==='light');
 await page.locator('nav a[href="#workflow"]').click();
 await page.setViewportSize({width:953,height:691});
 await page.locator('#tasks button[data-id="0000000004"]').click();
 await page.locator('#workflow-task-state').filter({hasText:/running|in progress/i}).waitFor();
 await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-product-after-running.png')});
 await page.locator('#tasks button[data-id]').first().click();await page.locator('#activity-tab').click();
 await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-tasks-'+(process.env.MV_BASELINE?'before':'after')+'.png')});
 if(process.env.MV_BASELINE){
  await page.setViewportSize({width:360,height:760});await page.locator('#back-to-tasks').click();
  await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-tasks-before-narrow.png')});return;
 }
 assert.equal(await page.locator('#output').getByText('Owner task scope recorded').count(),0);
 await page.locator('#details-tab').click();
 assert.match(await page.locator('#detail-goal').textContent(),/beyond a useful short title/);
 assert.equal(await page.locator('#task-check-details').getByText('Owner task scope recorded').isVisible(),true);
 const rows=page.locator('#tasks > li');assert.equal(await rows.count(),26);
 const first=rows.first(),button=first.locator('button[data-id]');
 const geom=await first.evaluate(li=>{const r=li.getBoundingClientRect(),b=li.querySelector('button[data-id]').getBoundingClientRect();return {width:r.width,button:b.width,height:r.height}});
 assert.ok(geom.button>geom.width*.65,JSON.stringify(geom));assert.ok(geom.height<130,JSON.stringify(geom));
 assert.equal(await first.getByRole('button',{name:'Remove from Tasks'}).count(),1);
 await button.focus();await page.keyboard.press('Enter');await page.locator('#task-open-report:not([hidden])').waitFor();
 await page.locator('#task-open-report').click();await page.locator('#task-saved-report').getByText(/Synthetic saved report/).first().waitFor();
 assert.equal(await page.locator('#task-saved-report').evaluate(e=>e.scrollHeight>e.clientHeight),true);
 assert.match(await page.locator('#task-saved-report').innerText(),/Assignment: Completed.*Checks: Passed.*Follow-up: Check the guide/);
 assert.doesNotMatch(await page.locator('#task-saved-report').innerText(),/HERDR_ASSIGNMENT_RESULT/);
 await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-tasks-report.png')});
 await page.locator('#history-filter-button').click();await page.locator('#task-search').fill('no synthetic matches');
 assert.match(await page.locator('#filter-results').textContent(),/latest 26 loaded/i);await page.locator('#finish-filters').click();
 assert.match(await page.locator('#tasks-empty').textContent(),/latest 26 loaded/i);
 await page.locator('#clear-filters-quick').click();
 await first.getByRole('button',{name:'Remove from Tasks'}).click();await page.locator('#shared-confirmation').waitFor();await page.keyboard.press('Escape');await page.locator('#shared-confirmation').waitFor({state:'hidden'});assert.equal(applyCount,0);
 await first.getByRole('button',{name:'Remove from Tasks'}).click();await page.locator('#shared-confirmation-accept').click();await page.locator('#tasks button[data-id="0000000001"]').waitFor({state:'detached'});assert.equal(reviewCount,2);assert.equal(applyCount,1);
 await page.locator('#toast[data-open]').filter({hasText:'removed from Recent'}).waitFor();
 assert.equal(await page.locator('#workflow-feedback').textContent(),'');
 await page.locator('#archived-tasks').click();await page.locator('#tasks button[data-id="0000000001"]').waitFor();
 await page.setViewportSize({width:360,height:760});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-tasks-narrow.png')});
 assert.match(await first.innerText(),/Needs Review/);
 await first.locator('button[data-id]').click();
 await page.locator('#archive-task').filter({hasText:'Restore to Recent'}).click();
 await page.locator('#shared-confirmation-accept').click();
 await page.locator('#tasks button[data-id="0000000001"]').waitFor({state:'detached'});
 await page.locator('#recent-tasks').click();
 await page.locator('#tasks button[data-id="0000000001"]').waitFor();
 assert.match(await first.innerText(),/Needs Review/);
 assert.equal(applyCount,2);
 await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-tasks-after-narrow.png')});empty=true;await page.locator('#refresh').click();await page.locator('#tasks-empty').filter({hasText:'No tasks yet'}).waitFor();
 await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-tasks-empty.png')});
 assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

// Exercise rendered text, including the clipped viewport of the scrollable list.
function inspectBadges(){
 const luminance=value=>{
  const [r,g,b]=value.match(/\d+/g).slice(0,3).map(v=>Number(v)/255).map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
  return 0.2126*r+0.7152*g+0.0722*b;
 };
 const issues=[];
 const inside=(a,b)=>a.left>=b.left-1&&a.top>=b.top-1&&a.right<=b.right+1&&a.bottom<=b.bottom+1;
 const buttons=document.querySelectorAll('#tasks button[data-id]');
 for(const button of buttons){
  const badge=button.querySelector('.task-state');
  badge.scrollIntoView({block:'center',behavior:'instant'});
  const rect=badge.getBoundingClientRect(),style=getComputedStyle(badge);
  const range=document.createRange();range.selectNodeContents(badge);
  const ink=range.getBoundingClientRect();
  const fg=luminance(style.color),bg=luminance(style.backgroundColor);
  const ratio=(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
  const text=badge.innerText.trim();
  const meta=button.querySelector('.task-meta').getBoundingClientRect();
  if(!text||ink.width<8||ink.height<8||!inside(ink,rect)||ratio<4.5||rect.right>meta.left+1||
    ![button,button.closest('li'),button.closest('ul')].every(e=>inside(rect,e.getBoundingClientRect()))||
    !inside(rect,{top:0,left:0,right:innerWidth,bottom:innerHeight})||
    document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)!==badge)
   issues.push({text,ratio,rect:rect.toJSON()});
 }
 return {issues,labels:Array.from(buttons,b=>b.querySelector('.task-state').innerText)};
}

test('history states, refreshed attention and setup disclosures remain readable',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try {
  const page=await browser.newPage({viewport:{width:1024,height:800},colorScheme:'dark'});
  page.setDefaultTimeout(4500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const statuses=['incomplete','needs_attention','needs_review','failed','reported','completed','cancelled','queued','starting','running','awaiting_report','blocked','running','unknown'];
  const tasks=statuses.map((status,i)=>({task_id:String(i+1).padStart(10,'0'),status,can_archive:i<7,
   project:'fixture',project_label:i%2?'herdr-test':'Long folder name '.repeat(10),
   created_at:'2026-09-29T08:45:00Z',goal_preview:'Synthetic '+status+' task with a lengthy title for history',
   waiting_for_response:i===12}));
  const attention={kind:'terminal_input',roles:['ceo','engineer','reader','qa','notetaker']};
  let checks=0,opens=0,contrast='default';
  const root=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard');
  const snapshot=name=>page.screenshot({path:path.join(require('node:os').tmpdir(),'mv105-'+name+'.png')});
  await page.route('**/*',route=>{
   const url=new URL(route.request().url()),p=url.pathname;
   if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))
    return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
   let json={};
   if(p==='/api/config')json={project:'fixture',historyOnly:true,allProjectHistory:true,canArchiveTasks:true,canUseSettings:true,roles:[]};
   if(p==='/api/dashboard-preferences')json={theme:contrast,colorScheme:'system',notifications:{},presets:[],sources:[]};
   if(p==='/api/tasks')json={tasks,total:tasks.length,folders:[]};
   if(p.endsWith('/report'))json={report_available:true,report_excerpt:'Synthetic report '.repeat(80)};
   if(p==='/api/tasks/'+tasks[1].task_id){
    opens++;
    json={task_id:tasks[1].task_id,state:'needs_attention',report_path:'fixture',dashboard:{goal:tasks[1].goal_preview,in_project:false,attention},
     monitoring:{timeline:{events:[]}}};
   }
   if(p==='/api/roles')json={canApply:false,agents:[{role:'engineer',model:'synthetic',harness:'codex',permissionProfile:'engineer',instructions:'',mcpServers:{}}]};
   if(p==='/api/ai-connections'){
    const cached=url.searchParams.has('cached');
    if(!cached)checks++;
    json={providers:[{id:'codex',name:'Codex',cached,checkedAt:'2026-01-01T12:00:00Z',detected:true,readiness:'ready',
     models:[{id:'synthetic'}],assignment:{roles:['engineer'],models:[{id:'synthetic'}]}}]};
   }
   return route.fulfill({json});
  });
  for(contrast of ['default','contrast']){
   await page.goto('http://fixture.invalid/?view=connections');
   await page.locator('nav a[href="#workflow"]').click();
   const selected=page.locator('#tasks button[data-id="0000000002"]');
   await selected.waitFor();
   await page.waitForFunction(value=>document.documentElement.dataset.dashboardTheme===value,contrast);
   for(const scheme of ['dark','light']){
    await page.emulateMedia({colorScheme:scheme});
    await page.waitForFunction(s=>document.documentElement.dataset.scheme===s,scheme);
    for(const width of [360,699,768,850,851,953,1024,1100,1280,1440]){
     await page.setViewportSize({width,height:800});
     const split=width>850;
     if(split){
      await selected.click();
      await page.locator('#task-open-report').click();
      await page.locator('#task-saved-report').waitFor();
      await page.locator('#activity-tab').click();
      const before=opens;
      await page.locator('#live').click();
      await page.waitForFunction(()=>!document.querySelector('#live').disabled);
      assert.ok(opens>before);
      assert.match(await page.locator('#workflow-attention-text').innerText(),/Action needed: CEO.*QA/);
     }else if(!await selected.isVisible())await page.locator('#back-to-tasks').click();
     await page.evaluate(()=>{document.querySelector('#tasks').scrollTop=0;scrollTo(0,0);});
     if([360,953,1280].includes(width))await snapshot('badges-'+width+'-'+scheme+'-'+contrast);
     const {issues,labels}=await page.evaluate(inspectBadges);
     assert.deepEqual(issues,[],width+' '+scheme+' '+contrast+' '+JSON.stringify(issues));
     assert.deepEqual(labels,['Incomplete','Needs attention','Needs Review','Failed','Completed','Completed','Cancelled','Queued','Starting','Running','Awaiting report','Waiting for input','Waiting for reply','Unknown']);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
   }
  }
  for(const scheme of ['light','dark']){
   await page.emulateMedia({colorScheme:scheme});
   await page.setViewportSize({width:scheme==='dark'?360:1280,height:800});
   await page.goto('http://fixture.invalid/?view=connections');
   await page.locator('nav a[href="#agents"]').click();
   const panel=page.locator('.assignment-readiness'),summary=panel.locator('summary'),status=panel.locator('#assignment-check-summary');
   await status.filter({hasText:/Saved connection result/}).waitFor({state:'attached'});
   assert.equal(await status.isVisible(),false);
   assert.equal(await summary.innerText(),'Assignment setup checks');
   assert.ok(await panel.evaluate(el=>el.parentElement.lastElementChild===el));
   assert.equal(await panel.evaluate(d=>d.open),false);
   assert.equal(await page.locator('#check-assignment').isVisible(),false);
   await summary.scrollIntoViewIfNeeded();await snapshot('assignment-'+scheme);
   await summary.focus();await page.keyboard.press('Enter');
   assert.equal(await page.locator('#assignment-readiness-help').isVisible(),true);
   const expected=await page.evaluate(()=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date('2026-01-01T12:00:00Z')));
   assert.ok((await status.innerText()).includes(expected));
   const before=checks;
   await page.locator('#check-assignment').click();
   await status.filter({hasText:'Setup checks passed'}).waitFor();
   assert.equal(checks,before+1);
   await snapshot('assignment-expanded-'+scheme);
   await summary.focus();await page.keyboard.press('Space');
   assert.equal(await panel.evaluate(d=>d.open),false);
   assert.equal(await status.isVisible(),false);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('selected workflow checks live status independently of activity tab and shares in-flight reads',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try {
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  page.setDefaultTimeout(5000);
  await page.addInitScript(()=>{
   const interval=window.setInterval;
   window.setInterval=(fn,ms,...args)=>ms===10000?(window.tickHistory=fn,0):interval(fn,ms,...args);
  });
  const rows=['0000000011','0000000012'].map((task_id,i)=>({task_id,status:'running',goal_preview:'Synthetic task '+i,project_label:'Fixture',created_at:'2026-12-01T00:00:00Z'}));
  const queries=[];
  let mode='observed',release;
  const root=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard');
  await page.route('**/*',async route=>{
   const url=new URL(route.request().url()),p=url.pathname;
   if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))
    return route.fulfill({path:path.join(root,p==='/'?'index.html':p.slice(1))});
   if(p==='/api/config')return route.fulfill({json:{project:'fixture',allProjectHistory:true,historyOnly:true,roles:[]}});
   if(p==='/api/tasks')return route.fulfill({json:{tasks:rows,total:2,folders:[]}});
   const row=rows.find(r=>p==='/api/tasks/'+r.task_id);
   if(row){
    const live=url.searchParams.has('live');queries.push({id:row.task_id,live});
    const sampleMode=mode;
    if(live&&sampleMode==='hold'&&row.task_id===rows[0].task_id)await new Promise(resolve=>release=resolve);
    if(live&&sampleMode==='error')return route.fulfill({status:503,json:{error:'Unavailable'}});
    return route.fulfill({json:{task_id:row.task_id,state:'running',dashboard:{in_project:true,goal:row.goal_preview},monitoring:{active:true,timeline:{events:[]},roles:[],...(live?{live:{status:sampleMode==='unavailable'?'unavailable':'observed',observed_at:'2026-12-01T00:00:00Z',agents:[]}}:{})}}});
   }
   return route.fulfill({json:{}});
  });
  await page.goto('http://fixture.invalid/');
  await page.locator('nav a[href="#workflow"]').click();
  await page.locator('#tasks button[data-id="0000000011"]').click();
  await page.waitForFunction(()=>document.querySelector('#task-overview-live').textContent.includes('Live · checked'));
  assert.equal(await page.locator('#activity-tab').getAttribute('aria-pressed'),'false');
  assert.ok(await page.locator('#task-overview-next').isHidden());
  assert.deepEqual(queries,[{id:rows[0].task_id,live:true}]);
  await page.locator('#activity-tab').click();
  await page.locator('#conversation-tab').click();
  assert.equal(queries.length,1,'switching tabs must reuse last sample');
  mode='error';
  await page.evaluate(()=>window.tickHistory());
  await page.waitForFunction(()=>document.querySelector('#task-overview-live').textContent.includes('last live check'));
  assert.match(await page.locator('#task-overview-live').innerText(),/Live unavailable/);
  mode='hold';
  await page.evaluate(()=>window.tickHistory());
  await page.waitForFunction(()=>document.querySelector('#activity-tab'));
  for(let tries=0;!release&&tries<100;tries++)await new Promise(r=>setTimeout(r,10));
  assert.ok(release,'live request was started');
  const hits=queries.length;
  await page.evaluate(()=>{ void openTask('0000000011'); });
  assert.equal(queries.length,hits,'a second read joins the pending live request');
  mode='observed';
  await page.locator('#tasks button[data-id="0000000012"]').click({noWaitAfter:true});
  await page.waitForFunction(()=>document.querySelector('#detail-id').textContent==='0000000012');
  const oldResponse=page.waitForResponse(r=>r.url().includes('/api/tasks/0000000011?live=1'));
  release();
  await oldResponse;
  await page.waitForFunction(()=>!pendingTaskRead);
  assert.equal(await page.evaluate(()=>selected),'0000000012','the old live response must not replace the new selection');
  assert.equal(await page.locator('#detail-id').innerText(),'0000000012');
  assert.deepEqual(queries.slice(hits),[{id:rows[1].task_id,live:true}]);
 }finally{await browser.close();}
});

test('shared history follows external updates, scope changes and visibility without blocking on live detail',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:768}}),root=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard');
  const hits=[],errors=[],key='a'.repeat(64),id=n=>String(n).padStart(10,'0');
  const make=n=>({task_id:id(n),status:'running',can_archive:true,goal_preview:'Work item '+n,project_label:'Demo',created_at:'2026-12-01T00:00:00Z'});
  const rows=Array.from({length:32},(_,i)=>make(i+1));
  let stall='',release,liveHold=false,finishLive,fail=false,holdPrefs=false;
  const pendingPrefs=[];
  page.setDefaultTimeout(3500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install();
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname,q=p+url.search;
    if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))
      return route.fulfill({path:path.join(root,p==='/'?'index.html':p.slice(1))});
    hits.push(q);
    if(req.method()!=='GET'||req.headers()['x-multivision-owner']!==key)errors.push(q);
    let data={};
    if(p==='/api/config')data={project:'demo',canSubmit:true,canArchiveTasks:true,canUseSettings:true,allProjectHistory:true,roles:[]};
    if(p==='/api/tasks'){
      if(fail)return route.fulfill({status:503,json:{error:'Fixture offline'}});
      const list=url.searchParams.has('archived')?[make(80)]:url.searchParams.has('folder')?[make(70)]:rows;
      data={tasks:structuredClone(list),total:list.length,folders:[{id:'demo',label:'Demo',directory:'C:/Fixture'}],
        summary:{started:rows.length,in_progress:rows.length,needs_attention:0,queued:0,failed:0,completed:0}};
      if(stall===q)await new Promise(resolve=>{release=resolve;});
    }
    if(p.startsWith('/api/tasks/')){
      if(liveHold&&url.search)await new Promise(resolve=>{finishLive=resolve;});
      data={task_id:p.split('/').pop(),state:'running',dashboard:{in_project:true,goal:'Work item'},monitoring:{active:true,timeline:{events:[]},roles:[],live:{status:'observed',agents:[]}}};
    }
    if(holdPrefs&&['/api/agent-teams','/api/specialist-capacity','/api/idle-cleanup'].includes(p))await new Promise(resolve=>pendingPrefs.push(resolve));
    return route.fulfill({json:data});
  });
  const count=q=>hits.filter(x=>x===q).length,nav=async hash=>{await page.locator('nav a[href="#'+hash+'"]').click();await page.locator('#'+hash).waitFor();};
  const row=n=>page.locator('#tasks button[data-id="'+id(n)+'"]');
  const wait=async n=>row(n).waitFor({state:'attached'});
  const visibility=hidden=>page.evaluate(value=>{Object.defineProperty(document,'hidden',{configurable:true,value});document.dispatchEvent(new Event('visibilitychange'));},hidden);
  const tick=()=>page.clock.fastForward(10050);
  const until=async fn=>{for(let i=0;!fn()&&i<150;i++)await new Promise(r=>setTimeout(r,10));assert.ok(fn());};
  await page.goto('http://fixture.invalid/#owner='+key);await wait(1);
  assert.equal(count('/api/tasks'),1);
  await tick();await until(()=>count('/api/tasks')===2);await page.waitForFunction(()=>!sharedReads.has('/api/tasks'));
  await page.locator('#task-count-started').filter({hasText:'32'}).waitFor();
  rows.unshift(make(50));await tick();await page.locator('#home-task-list button[data-id="'+id(50)+'"]').waitFor();
  console.log('Overview GETs',count('/api/tasks'),'History contains external task',await row(50).count(),'capacity at startup',count('/api/specialist-capacity'));
  await nav('configuration');holdPrefs=true;
  const automation=page.locator('[data-settings-view="automation"]'),teams=page.locator('[data-settings-view="teams"]');
  await automation.click();await automation.click();await teams.click();await teams.click();await until(()=>pendingPrefs.length>=3);
  const counts=['/api/agent-teams','/api/specialist-capacity','/api/idle-cleanup'].map(count);
  console.log('Preferences GETs including startup',counts);
  holdPrefs=false;pendingPrefs.splice(0).forEach(resolve=>resolve());
  rows.unshift(make(51));const before=count('/api/tasks');await nav('workflow');
  await wait(51);assert.equal(count('/api/tasks'),before+1);
  await row(1).click();await page.locator('#detail-id').filter({hasText:id(1)}).waitFor({state:'attached'});
  liveHold=true;await tick();await until(()=>!!finishLive);
  // The live and history reads are independent. Wait for the history poll
  // from this tick to settle before introducing the next external update;
  // otherwise a fast virtual-clock jump can correctly coalesce with it.
  await page.waitForFunction(()=>!sharedReads.has('/api/tasks'));
  assert.ok(await page.evaluate(()=>!!pendingTaskRead),'live observation must still be held');
  const held=count('/api/tasks'),liveCount=count('/api/tasks/'+id(1)+'?live=1');
  rows.unshift(make(52));await tick();await wait(52);
  console.log('Workflow navigation GETs',held-before-1,'GETs while live held',count('/api/tasks')-held);
  liveHold=false;finishLive();await page.waitForFunction(()=>!pendingTaskRead);
  assert.equal(count('/api/tasks')-held,1);assert.equal(count('/api/tasks/'+id(1)+'?live=1'),liveCount);
  await wait(52);assert.equal(await page.locator('#detail-id').innerText(),id(1));
  assert.equal(await row(50).count(),1);
  assert.deepEqual(counts,[1,1,1]);
  await row(13).focus();
  const top=await page.locator('#tasks').evaluate(el=>{el.scrollTop=360;return el.scrollTop;});
  assert.ok(top>0);
  rows.unshift(make(53));rows.find(row=>row.task_id===id(13)).status='failed';
  await tick();await wait(53);
  assert.equal(await row(13).locator('.task-state').innerText(),'Failed');
  assert.ok(await row(13).evaluate(el=>document.activeElement===el));
  assert.equal(await page.locator('#tasks').evaluate(el=>el.scrollTop),top);
  const remove=row(13).locator('..').getByRole('button',{name:'Remove from Tasks'});
  await remove.focus();rows.unshift(make(57));await tick();await wait(57);
  assert.ok(await remove.evaluate(el=>document.activeElement===el));
  await visibility(true);
  const inactive=hits.filter(q=>q.startsWith('/api/tasks')).length;
  rows.unshift(make(54));await tick();await tick();
  assert.equal(hits.filter(q=>q.startsWith('/api/tasks')).length,inactive);
  await visibility(false);await wait(54);
  const prior=count('/api/tasks');
  stall='/api/tasks';await tick();await until(()=>!!release);
  await nav('dashboard');await nav('workflow');
  await page.locator('#history-filter-button').click();
  assert.equal(count('/api/tasks'),prior+1);
  await page.fill('#task-search','Work item');
  await page.selectOption('#task-filter','active');
  await page.selectOption('#task-folder','demo');await wait(70);
  assert.equal(count('/api/tasks?folder=demo'),1);
  const old=page.waitForResponse(r=>r.url().endsWith('/api/tasks'));
  stall='';release();await old;await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r())));
  assert.equal(await row(54).count(),0);
  assert.equal(await page.inputValue('#task-folder'),'demo');
  await page.click('#finish-filters');
  await page.click('#archived-tasks');await wait(80);
  const archived='/api/tasks?archived=1&folder=demo';
  assert.equal(count(archived),1);
  await tick();await until(()=>count(archived)===2);
  await nav('dashboard');rows.unshift(make(55));await tick();
  await page.locator('#home-task-list button[data-id="'+id(55)+'"]').waitFor();
  await nav('workflow');await until(()=>count(archived)===3);
  assert.equal(await row(80).count(),1);
  assert.equal(await page.inputValue('#task-search'),'Work item');
  assert.equal(await page.inputValue('#task-filter'),'active');
  assert.equal(await page.inputValue('#task-folder'),'demo');
  assert.equal(await page.locator('#archived-tasks').getAttribute('aria-pressed'),'true');
  await page.click('#recent-tasks');await wait(70);
  await page.click('#clear-filters-quick');await wait(55);
  await page.click('#new-task');await page.fill('#goal','Keep my draft');
  fail=true;await tick();await page.locator('#tasks-empty').filter({hasText:'Could not refresh'}).waitFor({state:'attached'});
  assert.equal(await row(55).count(),1);
  fail=false;rows.unshift(make(56));await tick();await wait(56);
  assert.equal(await page.inputValue('#goal'),'Keep my draft');
  assert.ok(await page.locator('#goal').evaluate(el=>document.activeElement===el));
  await page.click('#archived-tasks');await wait(80);
  await nav('dashboard');await page.locator('#home-task-list button[data-id="'+id(56)+'"]').waitFor();
  const fromHome=count('/api/tasks'),archivedBefore=count('/api/tasks?archived=1');
  await page.locator('#home-task-list button[data-id="'+id(56)+'"]').click();
  await page.locator('#detail-id').filter({hasText:id(56)}).waitFor({state:'attached'});
  assert.equal(count('/api/tasks?archived=1'),archivedBefore,'Opening Recent should not fetch Archived');
  assert.equal(count('/api/tasks'),fromHome+1);
  await nav('configuration');const hidden=count('/api/tasks');await tick();assert.equal(count('/api/tasks'),hidden);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
