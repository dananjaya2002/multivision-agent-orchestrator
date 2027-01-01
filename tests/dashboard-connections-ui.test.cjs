'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
let chromium;
try{({chromium}=require('playwright'));}catch(error){if(error.code!=='MODULE_NOT_FOUND'||process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw error;}

test('Connections separates availability, reviewed runs and historical cleanup', {
 skip: !chromium && 'Requires existing Playwright and Chrome'
},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
 const dashboardPath=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard');
 const page=await browser.newPage({viewport:{width:1366,height:820}});
 page.setDefaultTimeout(8000);
 let missing=false,reviews=0,reads=0,verified=false;const applied=[];
 let invalidReview; const errors=[],actions=[];let nativeDialogs=0;
 page.on('pageerror',e=>errors.push(e.message));
 page.on('dialog',d=>{nativeDialogs++;void d.dismiss();});
 const fingerprint='a'.repeat(64),model='synthetic/sample',selection={runtime:'codex',model,fingerprint};
 const provider={id:'codex',name:'Codex',detected:true,readiness:'ready',models:[{id:model}],capabilityBindings:{[model]:fingerprint},capabilityCompatibility:{models:[{id:model,name:'Example',checks:[]}]}};
 const opencode={id:'opencode',name:'OpenCode',detected:true,readiness:'ready',models:[{id:'localtrial/qwen3-instruct-4b'}],
  nativeBudgets:[{id:'localtrial/qwen3-instruct-4b',source:'verified_native',engineer:{context:8192,input:6144,output:2048},reader:{context:8192,input:7168,output:1024}}],
  recentNativeFailures:[{model:'localtrial/qwen3-instruct-4b',reason:'OpenCode reached its output-token limit before finishing.'}]};
 const record={selection,batchId:'demo',status:'finished',cleanup:'verified',stages:Object.fromEntries(['read','edit','test','delegate'].map((k,i)=>[k,{status:['passed','failed','blocked','unavailable'][i],reason:'Fixture'}]))};
 let batches=[],fail=false,runFail=false,release,releaseRun;
 const runDelay=new Promise(resolve=>{releaseRun=resolve});
 const delay=new Promise(resolve=>{release=resolve});
 await page.route('**/*',async route=>{
 const req=route.request(),url=new URL(req.url()),p=url.pathname;
 if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(dashboardPath,p==='/'?'index.html':p)});
 let json={tasks:[],tests:[]};
 if(p==='/api/config')json={canRunRoleTests:true};
 if(p==='/api/ai-connections')json={providers:url.search?[]:[provider,opencode]};
 if(p==='/api/capability-test-workspace')json={workspace:{status:'approved'},managedQaReview:{revision:fingerprint}};
 if(p==='/api/capability-test-workspace'&&applied.length===2&&req.method()==='GET')verified=true;
 if(p==='/api/capability-test-workspace'&&missing){
  if(req.method()==='GET'){reads++;json={workspace:{status:'missing'},canCreate:true};}
  else{
   const body=req.postDataJSON();
   if(body.action==='review-create')json={review:{id:'fresh-'+(++reviews),path:'/synthetic',fixtures:['example.txt']}};
   else{
    assert.equal(body.action,'apply');applied.push(body.reviewId);
    if(applied.length===1)return route.fulfill({status:409,json:{error:'Folder changed. Review again.'}});
    missing=false;
   }
  }
 }
 if(p==='/api/capability-batches'){
 if(req.method()==='POST'){
 const body=req.postDataJSON();actions.push(body.action);
 if(body.action==='review'){json={review:{id:'review',selection,team:[{...selection,role:"ceo",label:"Coordinator"},{...selection,role:"Reader"},{...selection,role:"Editor"},{...selection,role:"QA"}],fixture:{path:'C:\\Synthetic\\workspace'},approval:'Review prompts',scope:'Synthetic only'}};
 if(invalidReview)invalidReview(json.review);}
 else {assert.deepEqual(body,{action:'run',reviewId:'review'});if(runFail)return route.fulfill({status:409,json:{error:'Test could not start'}});await runDelay;batches=[{selection,batchId:'demo',status:'running',cleanup:'pending'}];}
 }else{await delay;if(fail)return route.fulfill({status:503,json:{}});json={batches};}
 }
 return route.fulfill({json});
 });
 const el=id=>page.locator('#'+id),click=id=>el(id).click(),state=page.locator('#capability-batch-state');
 const wait=async s=>state.filter({hasText:s}).waitFor();
 const fit=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.goto('http://fixture.invalid/?view=connections');
 await click('role-compatibility-tab');await wait('discover models');
 assert.match(await el('role-compatibility-model').innerText(),/Refresh all/);
 await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv111-unselected.png')});
 await click('connection-inventory-tab');
 await click('refresh-ai');await el('ai-ready-list').locator('article').first().waitFor();
 await el('ai-not-ready-list').locator('article').first().waitFor();
 const ocCard=el('ai-ready-list').locator('article').filter({hasText:'OpenCode'});
 const budget=ocCard.getByText('Native model budget');assert.equal(await budget.isVisible(),false);
 await ocCard.getByText('Details',{exact:true}).click();
 assert.equal(await ocCard.getByText(/8192 context \/ 6144 input \/ 2048 output/).isVisible(),true);
 assert.equal(await ocCard.getByText(/output-token limit/).isVisible(),true);
 await click('role-compatibility-tab');await wait('Loading');release();await wait('No results');
 assert.equal(await el('batch-target').textContent(),'codex / '+model);
 await fit();
 const workspace=page.locator('details.test-workspace');
 assert.equal(await workspace.evaluate(d=>d.open),false);
 await workspace.locator(':scope > summary').click();
 assert.equal(await workspace.evaluate(d=>d.open),true);
 assert.equal(await workspace.getByText(/Native approval is separate/).isVisible(),true);
 await workspace.locator(':scope > summary').click();
 const review=el('capability-batch-review');
 const shot=label=>page.screenshot({path:path.join(require('node:os').tmpdir(),'mv111-'+label+'.png'),fullPage:true});
 if(await el('toast').locator('button').isVisible())await el('toast').locator('button').click();
 await shot('compatibility');
 missing=true;
 await workspace.locator(':scope > summary').click();
 await click('test-workspace-refresh');
 await el('test-workspace-create').waitFor();
 assert.ok(await review.isDisabled());
 await click('test-workspace-create');
 assert.deepEqual(applied,[]);
 await click('test-workspace-submit');
 await el('toast').filter({hasText:'Folder changed. Review again.'}).waitFor();
 assert.equal(reads,2);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'test-workspace-create');
 await page.setViewportSize({width:375,height:820});await page.emulateMedia({colorScheme:'dark'});
 await fit();await shot('retry-dark');
 await page.keyboard.press('Enter');await el('test-workspace-dialog').waitFor();
 assert.deepEqual(applied,['fresh-1']);
 await click('test-workspace-submit');
 await el('toast').filter({hasText:'Test workspace created and approved'}).waitFor();
 assert.deepEqual(applied,['fresh-1','fresh-2']);
 await shot('workspace-approved');
 assert.ok(verified);
 assert.ok(await review.isEnabled());
 await workspace.locator(':scope > summary').click();
 await page.setViewportSize({width:1366,height:820});await page.emulateMedia({colorScheme:'light'});
 for(const corrupt of [r=>delete r.fixture.path,r=>r.fixture.path='relative',r=>delete r.team[0].role,r=>r.team[1].model=' ',r=>delete r.team[2].runtime]){
  invalidReview=corrupt;
  await review.click();await el('toast').filter({hasText:'Could not load the test review'}).waitFor();
  assert.equal(await el('capability-batch-dialog').isVisible(),false);
  assert.deepEqual(actions.splice(0),['review']);
 }
 invalidReview=null;
 await review.focus();await page.keyboard.press('Enter');await el('capability-batch-dialog').waitFor();
 assert.equal(await page.evaluate(()=>document.activeElement.id),'capability-batch-cancel');
 assert.equal(await el('capability-batch-plan').textContent(),'4 temporary team members \u00b7 codex / synthetic/sample');
 assert.equal(await el('capability-batch-approval').textContent(),'Review prompts');
 assert.equal(await el('capability-batch-scope-details').evaluate(d=>d.open),false);
 await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-capability-review.png')});
 assert.equal(await el('capability-batch-team').isVisible(),false);
 await el('capability-batch-scope-details').locator('summary').click();
 assert.deepEqual(await el('capability-batch-team').locator('li').allInnerTexts(),['Coordinator (ceo)','Reader','Editor','QA'].map(role=>role+': codex / synthetic/sample'));
 assert.equal(await el('capability-batch-folder').innerText(),'C:\\Synthetic\\workspace');
 assert.equal(await el('capability-batch-approval').isVisible(),true);
 await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-product-after-scope.png')});
 assert.equal(await el('capability-batch-scope').textContent(),'Synthetic only');
 await page.keyboard.press('Escape');await page.waitForFunction(()=>document.activeElement.id==='capability-batch-review');
 assert.deepEqual(actions,['review']);
 await page.setViewportSize({width:360,height:760});await fit();
 await review.click();await el('capability-batch-dialog').waitFor();await fit();
 assert.ok(await el('capability-batch-dialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
 assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('#capability-batch-dialog')).borderRadius===getComputedStyle(document.querySelector('#shared-confirmation')).borderRadius),true);
 await click('capability-batch-submit');
 await el('capability-batch-error').filter({hasText:'Starting test'}).waitFor();
 assert.equal(await el('capability-batch-cancel').isDisabled(),true);
 await page.keyboard.press('Escape');assert.equal(await el('capability-batch-dialog').evaluate(d=>d.open),true);
 releaseRun();await wait('Running');await wait('Cleanup pending');
 assert.equal(await el('capability-batch-dialog').evaluate(d=>d.open),false);
 await click('connection-inventory-tab');await click('role-compatibility-tab');
 batches=[record];await click('role-tests-refresh');await wait('Cleanup verified');await fit();
 assert.deepEqual(actions,['review','review','run']);
 assert.deepEqual(await page.locator('#capability-batch-stages b').allTextContents(),['Passed','Failed','Blocked','Unavailable']);
 await shot('results');
 const details=el('batch-details');assert.equal(await details.evaluate(d=>d.open),false);
 await details.locator('summary').click();assert.equal(await details.evaluate(d=>d.open),true);
 assert.equal(await el('batch-notes').getByText('Fixture',{exact:false}).first().isVisible(),true);
 batches=[{...record,stale:true,cleanup:'retained'}];await click('role-tests-refresh');await wait('Older result');await wait('retained');
 batches=[{selection,status:'running',cleanup:'pending'}];await click('role-tests-refresh');await wait('Running');await wait('Cleanup pending');
 fail=true;await click('role-tests-refresh');await wait('Could not load');
 fail=false;batches=[];await click('role-tests-refresh');await wait('No results');
 runFail=true;await review.click();await el('capability-batch-dialog').waitFor();
 await click('capability-batch-submit');await el('toast').filter({hasText:'Test could not start'}).waitFor();
 assert.equal(await el('capability-batch-dialog').isVisible(),false);
 await page.route('**/api/config',route=>route.fulfill({json:{canRunRoleTests:false}}));
 await page.goto('http://fixture.invalid/?view=role-tests');
 await wait('owner dashboard');
 assert.ok(await review.isDisabled());
 assert.ok(await el('role-tests-refresh').isDisabled());
 await workspace.locator(':scope > summary').click();
 assert.ok(await el('test-workspace-refresh').isDisabled());
 assert.deepEqual(errors,[]);assert.equal(nativeDialogs,0);
 }finally{await browser.close()}
});
test('Diagnostic history keeps real labels and result text readable inside a contained responsive table', {
 skip: !chromium && 'Requires existing Playwright and Chrome'
},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:820}});
  page.setDefaultTimeout(8000);
  const dashboardPath=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard');
  const model='synthetic/long-codex-model',fingerprint='c'.repeat(64);
  const names={read:'Read and report',edit:'Edit',test:'Run checks',delegate:'Delegate and collect'};
  const reason='Managed Codex Edit is not verified under the native runtime’s current permissions. MultiVision does not change Codex sandbox or folder trust settings.';
  const checks=Object.keys(names).flatMap(capability=>['managed','direct'].filter(l=>capability!=='delegate'||l!=='direct').map(l=>{
   const executionPath=l==='direct'?'direct':capability==='delegate'?'managed-coordinator':'managed-worker';
   return {capability,label:names[capability],executionPath,pathLabel:l==='direct'?'Direct runtime':capability==='delegate'?'Managed coordinator':'Managed worker',
    version:'fixture-version',profileIdentity:executionPath,runtimeFingerprint:fingerprint,runnable:l==='direct'||capability==='read'||capability==='delegate',reason};
  }));
  const provider={id:'codex',name:'Codex',detected:true,readiness:'ready',models:[{id:model}],capabilityBindings:{[model]:fingerprint},capabilityCompatibility:{models:[{id:model,name:'Synthetic model',checks}]}};
  const tests=checks.filter(r=>r.capability==='read'||r.capability==='delegate').map((r,i)=>({runtime:'codex',model,capability:r.capability,executionPath:r.executionPath,version:r.version,profileIdentity:r.profileIdentity,runtimeFingerprint:fingerprint,latest:{result:i===1?'failed':'passed',reason:'Exact synthetic evidence',taskId:'fixture123'},lastPass:i===1?{finishedAt:'2026-01-01T00:00:00Z'}:null}));
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(dashboardPath,p==='/'?'index.html':p)});
   let json={tasks:[],tests:[]};
   if(p==='/api/config')json={canRunRoleTests:true,canUseSettings:true};
   if(p==='/api/ai-connections')json={providers:[provider]};
   if(p==='/api/capability-tests')json={tests};
   if(p==='/api/dashboard-preferences')json={revision:'fixture',theme:'default',colorScheme:'system',notifications:{},presets:[],sources:[]};
   if(p==='/api/capability-batches')json={batches:[]};
   return route.fulfill({json});
  });
  await page.goto('http://fixture.invalid/?view=connections');
  await page.locator('#refresh-ai').click();
  await page.locator('#ai-ready-list article').first().waitFor();
  await page.locator('#role-compatibility-tab').click();
  await page.locator('#open-model-history').click();
  assert.equal(await page.locator('[data-settings-view=diagnostics]').getAttribute('aria-pressed'),'true');
  await page.locator('#role-compatibility-rows tr').first().waitFor();
  await page.locator('#advanced-compatibility summary').click();
  await page.locator('#direct-compatibility-rows tr').first().waitFor();
  assert.equal(await page.locator('#role-compatibility-rows td:nth-child(4)').nth(1).innerText(),'N/A');
  assert.match(await page.locator('#role-compatibility-rows td:last-child').nth(1).innerText(),/does not change Codex sandbox/);
  for(const width of [360,640,700,850,1024,1100,1280,1440]){
   await page.setViewportSize({width,height:820});
   for(const scheme of ['light','dark']){
    await page.emulateMedia({colorScheme:scheme});
    for(const highContrast of [false,true]){
     await page.evaluate(high=>{document.documentElement.dataset.dashboardTheme=high?'contrast':'default'},highContrast);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'page overflow '+width);
     const problems=await page.locator('.role-compatibility-table').evaluateAll(regions=>regions.flatMap((region,idx)=>{
      const table=region.querySelector('table'),errors=[];
      const tb=table.getBoundingClientRect(),bounds=region.getBoundingClientRect();
      if(bounds.width>innerWidth)errors.push('region overflow');
      const stacked=region.clientWidth<740;
      if(stacked?(region.scrollWidth>region.clientWidth+1):(tb.width<735))errors.push('table width inaccurate');
      for(const row of table.rows){
       if(stacked&&row.parentElement.tagName==='THEAD')continue;
       for(const cell of row.cells){
        const c=cell.getBoundingClientRect();
        if((!stacked&&c.width<78)||c.left<tb.left-1||c.right>tb.right+1||cell.scrollWidth>cell.clientWidth+1)errors.push('bad cell '+cell.textContent);
       }
       if(row.parentElement.tagName==='TBODY'){
        const result=row.cells[3],node=result.firstChild,range=document.createRange();
        range.selectNodeContents(node);
        const r=range.getBoundingClientRect(),cell=result.getBoundingClientRect();
        if(range.getClientRects().length!==1||r.left<cell.left||r.right>cell.right||r.height<10)errors.push('wrapped or clipped result '+node.textContent);
       }
      }
      return errors.map(x=>idx+': '+x);
     }));
     assert.deepEqual(problems,[],width+' '+scheme+' highContrast='+highContrast);
    }
    if([360,700,1024,1440].includes(width)){
     await page.evaluate(()=>document.documentElement.dataset.dashboardTheme='default');
     const region=page.locator('#role-compatibility-table');
     await region.scrollIntoViewIfNeeded();
     await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv105-diagnostic-'+width+'-'+scheme+'.png')});
     assert.ok(await region.evaluate(x=>x.scrollWidth<=x.clientWidth+1),'all results and actions fit the panel');
    }
   }
  }
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('Agents displays only the exact models assigned to each role and reviews OpenCode reader switches',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:900}}),root=path.join(__dirname,'../dashboard');
  page.setDefaultTimeout(8000);
  const qwen={id:'localtrial/qwen3-instruct-4b',name:'Qwen verified'},other={id:'local/other',name:'Other local model'},codex={id:'gpt-fixture',efforts:['low']};
  const roles=['ceo','engineer','qa','notetaker'].map(role=>({role,harness:'codex',model:codex.id,effort:'low',permissionProfile:role==='notetaker'?'note-taker':role,instructions:'',mcpServers:{},...(role==='notetaker'?{capability:'read',capabilities:['read'],selectableCapabilities:['read','edit']}:{} )}));
  const calls=[];
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
   let json={};
   if(p==='/api/config')json={projectless:true,historyOnly:true,roles};
   if(p==='/api/roles')json={agents:roles,canApply:true,canManage:true,canUseLocalEngineer:true,revision:'a'.repeat(64)};
   if(p==='/api/agent-teams')json={agents:[],teams:[],roster:[],capabilities:[]};
   if(p==='/api/tasks')json={tasks:[],folders:[]};
   if(p==='/api/mcp-servers')json={servers:[]};
   if(p==='/api/ai-connections')json={providers:url.searchParams.has('cached')?[]:[
    {id:'codex',name:'Codex',detected:true,readiness:'ready',models:[codex],assignment:{roles:roles.map(a=>a.role),models:[codex],canCreateAgent:true}},
    {id:'opencode',name:'OpenCode',detected:true,readiness:'managed_v2_edit_ready',models:[qwen,other],assignment:{roles:['engineer','notetaker'],models:[qwen,other],modelsByRole:{engineer:[qwen,other],notetaker:[qwen]}}}]};
   if(p==='/api/agent-roster'&&req.method()==='POST')calls.push(req.postDataJSON());
   return route.fulfill({json});
  });
  await page.goto('http://fixture.invalid/?view=connections');
  await page.locator('nav a[href="#agents"]').click();
  await page.locator('#agent-roster [data-role="ceo"]').waitFor();
  await page.locator('#refresh-models').click();
  await page.locator('#models option[value="gpt-fixture"]').waitFor({state:'attached'});
  await page.locator('#agent-roster [data-role="notetaker"]').click();
  assert.deepEqual(await page.locator('#models option').evaluateAll(rows=>rows.map(r=>r.value)),['','gpt-fixture',qwen.id]);
  await page.getByText('Native permissions and MCP servers',{exact:true}).click();
  const caps=page.locator('#agent-capabilities');
  assert.equal(await caps.locator('input[value="read"]').isChecked(),true);
  assert.equal(await caps.locator('input[value="edit"]').isEnabled(),true);
  assert.equal(await caps.locator('input[value="delegate"]').isDisabled(),true);
  await caps.locator('input[value="edit"]').check();
  assert.match(await page.locator('#permission-summary').textContent(),/workspace-write/);
  await page.locator('#apply-role').click();
  await page.locator('#shared-confirmation').waitFor();
  assert.deepEqual(await page.locator('.agent-changes tr').last().locator('th,td').allTextContents(),['Capabilities','Read and report','Read and report, Edit files']);
  await page.locator('#shared-confirmation-cancel').click();
  await page.locator('#models').selectOption(qwen.id);
  assert.equal(await caps.locator('input:enabled').count(),0);
  await page.locator('#models').selectOption(codex.id);
  assert.equal(await caps.locator('input[value="edit"]').isChecked(),true);
  assert.equal(await caps.locator('input[value="test"]').isDisabled(),true);
  await caps.locator('input[value="edit"]').uncheck();
  await page.locator('#models').selectOption(qwen.id);
  await page.locator('#apply-role').click();
  await page.locator('#shared-confirmation').waitFor();
  assert.match(await page.locator('#shared-confirmation-message').textContent(),/Note-taker.*approved read-only tasks/);
  await page.locator('#shared-confirmation-accept').click();
  await page.waitForFunction(()=>document.querySelector('#toast[data-open]')?.textContent.includes('assigned'));
  assert.deepEqual(calls,[{action:'use-local',role:'notetaker',model:qwen.id,revision:'a'.repeat(64)}]);
  for(const role of ['ceo','qa']){
   await page.locator('#agent-roster [data-role="'+role+'"]').click();
   assert.deepEqual(await page.locator('#models option').evaluateAll(rows=>rows.map(r=>r.value)),['','gpt-fixture']);
  }
  await page.locator('#agent-roster [data-role="engineer"]').click();
  assert.deepEqual(await page.locator('#models option').evaluateAll(rows=>rows.map(r=>r.value)),['','gpt-fixture',qwen.id,other.id]);
 }finally{await browser.close()}
});

test('Your Team is a collapsible tree of reusable agents with readable light and dark selection',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:900}}),root=path.join(__dirname,'../dashboard');
  page.setDefaultTimeout(8000);
  const roles=['ceo','notetaker','engineer'].map(role=>({role,harness:'codex',capability:{ceo:'delegate',notetaker:'read',engineer:'edit'}[role],model:'gpt-fixture',effort:'low',permissionProfile:role==='notetaker'?'note-taker':role,instructions:'Fixture instructions',mcpServers:{}}));
  const caps=[{id:'read',label:'Read and report'},{id:'delegate',label:'Delegate and collect'},{id:'edit',label:'Edit approved files'},{id:'test',label:'Run approved checks'}];
  const agents=roles.map((r,i)=>({id:String(i+1).repeat(16),name:['CEO','Note-taker','Engineer'][i],builtIn:true,canCoordinate:true,runtime:r.harness,legacyRole:r.role,model:r.model,requiredCapabilities:[[ 'delegate'],['read'],['edit']][i],checks:[]}));
  const longModel='provider/'+ 'long-model-identifier-'.repeat(4)+'v2';
  agents[1].model=longModel;
  agents[1].checks=[{capability:'read',direct:{},eligible:false,permission:'existing-profile'}];
  async function checkLayout(selector,label){
   for(const colorScheme of ['light','dark']){
    await page.emulateMedia({colorScheme});
    await page.waitForFunction(mode=>document.documentElement.dataset.scheme===mode,colorScheme);
    for(const width of [320,390,1024,1366]){
     await page.setViewportSize({width,height:900});
     const target=page.locator(selector);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' overflow at '+width+' '+colorScheme);
     assert.ok(await target.evaluate(el=>el.scrollWidth<=el.clientWidth+1),label+' panel overflow at '+width);
     if(label==='agents-heading'){
      await target.scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(require('node:os').tmpdir(),'mv-overview-'+width+'-'+colorScheme+'.png')});
      continue;
     }
     await target.screenshot({path:path.join(require('node:os').tmpdir(),'mv-'+label+'-'+width+'-'+colorScheme+'.png')});
    }
   }
  }
  const reviewer={id:'4'.repeat(16),name:'Documentation Reviewer',runtime:'opencode',model:'local/qwen',requiredCapabilities:['read'],instructions:'Review synthetic documents.',legacyRole:null,checks:[]};
  const defaultTeam={id:'default',name:'Default Team',mode:'delegating',agents:agents.map(a=>a.id),coordinator:agents[0].id,builtIn:true,eligibility:'existing-workflow'};
  const teams=['Website Team','Video Team'].map((name,i)=>({id:String(i+5).repeat(16),name,mode:'delegating',agents:[agents[0].id,agents[1].id,reviewer.id],coordinator:agents[0].id,eligibility:'not-verified',dispatchReady:false,dispatchReason:'Exact managed checks required.'}));
  const posts=[],rosterPosts=[],errors=[];
  let legacy=false,canEdit=true;
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
   let json={};
   if(p==='/api/config')json={projectless:true,historyOnly:true,roles};
   if(p==='/api/roles')json={agents:roles,canApply:true,canManage:true,canUseLocalEngineer:true,revision:'a'.repeat(64)};
   if(p==='/api/agent-teams'){
    if(req.method()==='POST'){
      const body=req.postDataJSON();posts.push(body);
      if(body.action==='delete-team')teams.splice(teams.findIndex(team=>team.id===body.id),1);
      if(body.action==='save-team'&&body.id)Object.assign(teams.find(t=>t.id===body.id),body);
      else if(body.action==='save-team')teams.push({...body,id:'6'.repeat(15)+'a',eligibility:'not-verified',dispatchReady:false});
    }
    json={agents:legacy?[reviewer]:[],teams:legacy?teams:teams.map(team=>({...team,agents:team.agents.slice(0,2)})),rosterAgents:agents,defaultTeam,roster:roles.map(r=>({role:r.role,runtime:r.harness,model:r.model})),capabilities:caps,canEdit,canReviewTeam:true,revision:'b'.repeat(64)};
   }
   if(p==='/api/tasks')json={tasks:[],folders:[]};
   if(p==='/api/dashboard-preferences')json={theme:'default',colorScheme:'system',notifications:{},presets:[],sources:[]};
   if(p==='/api/mcp-servers')json={servers:[]};
   if(p==='/api/ai-connections')json={providers:url.searchParams.has('cached')?[]:[
    {id:'codex',name:'Codex',detected:true,readiness:'ready',models:[{id:'gpt-fixture'}],assignment:{roles:roles.map(a=>a.role),models:[{id:'gpt-fixture'},{id:longModel}],canCreateAgent:true}},
    {id:'opencode',name:'OpenCode',detected:true,readiness:'managed_v2_edit_ready',models:[{id:'local/qwen'},{id:'local/other'}],capabilityPasses:{'local/qwen':['read','delegate'],'local/other':['edit']},assignment:{roles:['ceo','engineer'],models:[{id:'local/qwen'},{id:'local/other'}],modelsByRole:{ceo:[{id:'local/qwen'}],engineer:[{id:'local/qwen'},{id:'local/other'}]},creationModels:[{id:'local/qwen'}],canCreateAgent:true}}]};
   if(p==='/api/agent-roster'&&req.method()==='POST'){
    const change=req.postDataJSON();rosterPosts.push(change);
    if(change.action==='set-solo')roles.find(a=>a.role===change.role).soloEnabled=change.enabled;
    if(change.agentOptions?.solo)agents.push({...agents[2],id:'9'.repeat(16),legacyRole:change.role,name:change.agentOptions.name});
    if(change.agentOptions?.solo)roles.push({...roles[2],role:change.role,displayName:change.agentOptions.name,directoryOnly:true,soloEnabled:true});
   }
   return route.fulfill({json});
  });
  await page.goto('http://fixture.invalid/?view=connections');
  await page.locator('nav a[href="#agents"]').click();
  await page.locator('#agent-roster [data-role="ceo"]').waitFor();
  const defaultFolder=page.locator('#default-team'),web=page.locator('#planned-team-list details[data-team-id="'+teams[0].id+'"]'),video=page.locator('#planned-team-list details[data-team-id="'+teams[1].id+'"]');
  await web.waitFor();
  const editWeb=page.getByRole('button',{name:'Edit Website Team',exact:true});
  for(const width of [1366,1024,390,320]){
   await page.setViewportSize({width,height:740});
   await editWeb.click();
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
   const position=await page.locator('#planned-team-name').evaluate(el=>({active:document.activeElement===el,y:el.getBoundingClientRect().top,visible:el.checkVisibility(),heading:document.querySelector('#planned-team-heading').getBoundingClientRect().top}));
   assert.equal(await page.locator('#planned-team-coordinator').inputValue(),agents[0].id);
   assert.ok(position.active&&position.visible&&position.heading>=(width<500?120:0)&&position.y<680);
   assert.equal(await page.locator('#planned-team-name').inputValue(),'Website Team');
   assert.equal(await page.locator('#planned-team-members [data-agent-id]').count(),2);
   await page.locator('#planned-team-cancel').click();
  }
  await editWeb.click();
  await page.locator('#planned-team-name').fill('Working draft');
  await page.locator('#refresh-agent-team-plans').click();
  await page.waitForFunction(()=>!document.querySelector('#refresh-agent-team-plans').disabled);
  assert.equal(await page.locator('#planned-team-name').inputValue(),'Working draft');
  await page.locator('#planned-team-cancel').click();
  legacy=true;
  await page.locator('#refresh-agent-team-plans').click();
  await page.locator('#planned-agent-panel').waitFor();
  assert.equal(await page.locator('#agent-presets').count(),0);
  assert.equal(await page.getByRole('button',{name:/Remove Default Team/}).count(),0);
  assert.equal(await page.locator('#assignment-check-summary').isVisible(),false);
  await page.locator('#assignment-check-toggle').click();
  assert.equal(await page.locator('#assignment-check-summary').innerText(),'Not checked');
  await page.locator('#assignment-check-toggle').click();
  await checkLayout('#agents .page-heading','agents-heading');
  await checkLayout('#role-editor','edit-agent');
  assert.equal(await defaultFolder.getAttribute('open'),'');
  await defaultFolder.locator('summary').click();
  assert.equal(await page.locator('#agent-roster [data-role="ceo"]').isVisible(),false);
  await defaultFolder.locator('summary').click();
  await web.locator(':scope > summary').click();await video.locator(':scope > summary').click();
  for(const folder of [web,video]){assert.equal(await folder.getByText('Note-taker',{exact:true}).isVisible(),true);assert.equal(await folder.getByText('Documentation Reviewer',{exact:true}).isVisible(),true);assert.equal(await folder.getByRole('button',{name:'Review read-only run'}).count(),0);}
  assert.equal(await page.locator('#agent-roster [data-role=ceo] .agent-coordinator-badge').innerText(),'Coordinator');
  assert.equal(await page.locator('#agent-roster [data-role=notetaker] .agent-model-label').innerText(),roles[1].model);
  for(const folder of [web,video]){
   assert.equal(await folder.locator('.agent-coordinator-badge').innerText(),'Coordinator');
   assert.ok((await folder.locator('.agent-model-label').allTextContents()).includes(longModel));
   assert.ok((await folder.locator('.agent-model-label').allTextContents()).includes('local/qwen'));
  }
  await checkLayout('#planned-team-list','team-model-labels');
  const info=web.getByRole('button',{name:'Details for Note-taker'});
  await info.click();
  assert.deepEqual(await page.locator('#agent-info-fields dt').allTextContents(),['Runtime','Model','Capabilities','Read and report — Runtime diagnostic','Read and report — Configured agent verification','Evidence note']);
  assert.deepEqual(await page.locator('#agent-info-fields dd').allTextContents(),['Codex CLI',longModel,'Read and report','Direct: Not verified · Managed: Not verified','Direct: Not verified · Managed: Not verified · Not eligible','Runtime diagnostics use synthetic tests; they do not verify this configured agent or grant capabilities.']);
  await checkLayout('#agent-info','agent-details');
  await page.locator('#agent-info button').click();
  assert.ok(await info.evaluate(el=>document.activeElement===el));
  await page.locator('#agent-roster').getByRole('button',{name:'Edit Note-taker',exact:true}).click();
  assert.equal(await page.locator('#role').inputValue(),'notetaker');
  assert.match(await page.locator('#current-role-model').textContent(),/gpt-fixture/);
  await page.locator('#planned-team-list').getByRole('button',{name:'Edit Website Team',exact:true}).click();
  assert.equal(await page.locator('#planned-team-name').inputValue(),'Website Team');
  assert.equal(await page.locator('#planned-team-members [data-agent-id="'+agents[1].id+'"]').isVisible(),true);
  assert.equal(await page.locator('#planned-team-coordinator').inputValue(),agents[0].id);
  await checkLayout('#planned-team-panel','edit-team');
  await page.locator('#planned-team-cancel').click();
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'Edit Website Team');
  assert.equal(posts.length,0);
  await page.locator('#create-team-shortcut').click();
  await page.locator('#planned-team-name').fill('Third Team');
  assert.ok(await page.locator('#planned-team-save').isDisabled());
  for(const agent of agents.slice(0,2)){
    await page.locator('#team-picker summary').click();
    await page.locator('#team-search').fill(agent.name);
    assert.equal(await page.locator('#team-options button').count(),1);
    if(agent===agents[1])await page.locator('#planned-team-panel').screenshot({path:path.join(require('node:os').tmpdir(),'mv111-picker.png')});
    await page.keyboard.press('Enter');
    // Simulate a delayed opening event between keyboard navigation and selection.
    if(agent===agents[0])await page.locator('#team-picker').dispatchEvent('toggle');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.agentId),agent.id);
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#team-picker').evaluate(el=>el.open),false);
    assert.ok(await page.locator('#planned-team-members [data-agent-id="'+agent.id+'"]').isVisible());
    assert.ok(await page.locator('#team-picker summary').evaluate(el=>el===document.activeElement));
  }
  await page.locator('#planned-team-coordinator').selectOption(agents[1].id);
  assert.ok(await page.locator('#planned-team-save').isDisabled());
  assert.match(await page.locator('#planned-team-coordinator-help').innerText(),/no specialist/);
  await page.locator('#planned-team-coordinator').selectOption(agents[0].id);
  await checkLayout('#planned-team-panel','new-team');
  await page.locator('#planned-team-save').click();
  await page.getByText('Third Team',{exact:true}).waitFor();
  assert.deepEqual(posts[0],{action:'save-team',id:null,name:'Third Team',mode:'delegating',agents:[agents[0].id,agents[1].id],coordinator:agents[0].id,revision:'b'.repeat(64)});
  assert.equal(await web.locator(':scope > summary').isVisible(),true);
  assert.equal(await web.getAttribute('open'),'');
  await web.getByRole('button',{name:'Edit Documentation Reviewer',exact:true}).click();
  assert.equal(await page.locator('#planned-agent-name').inputValue(),'Documentation Reviewer');
  for(const colorScheme of ['light','dark']){
   await page.emulateMedia({colorScheme});await page.waitForFunction(mode=>document.documentElement.dataset.scheme===mode,colorScheme);
   const colors=await page.evaluate(()=>{
    const el=document.querySelector('#agent-roster [data-role="notetaker"]');
    const normal=getComputedStyle(el),selection=getComputedStyle(el,'::selection');
    const lum=s=>{const c=s.match(/[\d.]+/g).slice(0,3).map(v=>Number(v)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return c[0]*.2126+c[1]*.7152+c[2]*.0722};
    const contrast=(fg,bg)=>(Math.max(lum(fg),lum(bg))+.05)/(Math.min(lum(fg),lum(bg))+.05);
    return {selected:contrast(normal.color,normal.backgroundColor),text:contrast(selection.color,selection.backgroundColor)};
   });
   assert.ok(colors.selected>=4.5,JSON.stringify(colors));assert.ok(colors.text>=4.5,JSON.stringify(colors));
   for(const width of [360,720,1024,1440]){await page.setViewportSize({width,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow at '+width+' '+colorScheme);}
  }

  await page.locator('#refresh-models').click();
  await page.locator('#models option[value="gpt-fixture"]').waitFor({state:'attached'});
  await page.locator('#agent-roster [data-role="ceo"]').click();
  await page.locator('#models').selectOption('local/qwen');
  assert.match(await page.locator('#model-help').textContent(),/one configured Codex reader/);
  await page.locator('#apply-role').click();
  await page.locator('#shared-confirmation').waitFor();
  assert.match(await page.locator('#shared-confirmation-message').textContent(),/restricted read-only workflow/);
  await page.locator('#shared-confirmation-cancel').click();
  await page.locator('#new-agent').click();
  const available=await page.locator('#agent-model option').evaluateAll(opts=>opts.map(x=>x.value));
  assert.ok(available.includes('local/qwen'));assert.ok(!available.includes('local/other'));
  await page.locator('#agent-model').selectOption(longModel);
  assert.ok((await page.locator('#new-model-detail').innerText()).includes(longModel));
  await page.locator('#new-agent-cancel').click();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'new-agent');
  assert.equal(rosterPosts.length,0);
  await page.locator('#new-agent').click();
  await page.locator('#agent-key').fill('local-reader');
  await page.locator('#agent-model').selectOption('local/qwen');
  assert.ok(await page.locator('#new-skills [value=edit]').isDisabled());
  assert.ok(await page.locator('#new-solo').isDisabled());
  await page.locator('#add-agent').click();
  await page.locator('#shared-confirmation').waitFor();
  assert.match(await page.locator('#shared-confirmation-message').textContent(),/Read and report only/);
  await page.locator('#shared-confirmation-accept').click();
  await page.waitForFunction(()=>document.querySelector('#toast[data-open]')?.textContent.includes('Agent added.'));
  assert.deepEqual(rosterPosts[0].agentOptions,{name:'local-reader',guidance:'',profile:'note-taker',capabilities:['read'],solo:false});
  assert.equal(rosterPosts[0].model,'local/qwen');
  await editWeb.click();
  await page.locator('#planned-team-name').fill('Draft return');
  await page.locator('#team-new-agent').click();
  await page.locator('#new-agent-cancel').click();
  assert.equal(await page.locator('#planned-team-name').inputValue(),'Draft return');
  await page.locator('#team-new-agent').click();
  await page.locator('#agent-key').fill('Release Writer');
  await page.locator('#agent-model').selectOption('gpt-fixture');
  await page.locator('#new-skills [value=edit]').check();
  await page.locator('#new-solo').check();
  await page.locator('#new-guidance').fill('Write release notes');
  await page.locator('#toast button').evaluateAll(buttons=>buttons.forEach(b=>b.click()));
  await page.locator('#agent-model').selectOption(longModel);
  await checkLayout('#add-agent-panel','create-agent');
  await page.locator('#agent-model').selectOption('gpt-fixture');
  await page.locator('#add-agent').click();
  await page.locator('#shared-confirmation-accept').click();
  await page.waitForFunction(()=>document.querySelector('#add-agent-panel').hidden);
  assert.deepEqual(rosterPosts[1].agentOptions,{name:'Release Writer',guidance:'Write release notes',profile:'engineer',capabilities:['read','edit'],solo:true});
  await page.locator('#solo-roster [data-role]').waitFor();
  assert.match(await page.locator('#solo-roster').innerText(),/Release Writer/);
  await page.locator('#planned-team-members').getByText('Release Writer').waitFor();
  assert.equal(await page.locator('#planned-team-name').inputValue(),'Draft return');
  await page.locator('#planned-team-members [data-agent-id="'+agents[0].id+'"] button').click();
  await page.locator('#planned-team-coordinator').selectOption(agents[1].id);
  assert.equal(await page.locator('.team-lead').getAttribute('data-agent-id'),agents[1].id);
  assert.ok(await page.locator('#planned-team-save').isEnabled());
  assert.equal(await page.locator('#planned-team-coordinator option[value="'+reviewer.id+'"]').count(),0);
  await checkLayout('#planned-team-panel','111-coordinator');
  await page.locator('#planned-team-cancel').click();
 assert.ok(await page.locator('#solo-roster .agent-model-label').count()>0);
  await page.locator('#agent-roster [data-role="engineer"]').click();
  await page.locator('#toggle-solo').click();
  await page.locator('#shared-confirmation-accept').click();
  await page.locator('#solo-roster [data-role="engineer"]').waitFor();
  assert.equal(rosterPosts.at(-1).enabled,true);
  assert.equal(await page.locator('#agent-roster [data-role="engineer"]').count(),1);
  const remove=page.getByRole('button',{name:'Remove Third Team',exact:true});
  await remove.click();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'shared-confirmation-cancel');
  assert.match(await page.locator('#shared-confirmation-title').innerText(),/Remove Third Team/);
  assert.match(await page.locator('#shared-confirmation-message').innerText(),/agents and task history will be kept/);
  await checkLayout('#shared-confirmation','remove-team');
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>document.activeElement.getAttribute('aria-label')==='Remove Third Team');
  assert.equal(posts.length,1);
  await remove.click();
  await page.locator('#shared-confirmation-cancel').click();
  assert.equal(posts.length,1);
  await remove.click();
  await page.locator('#shared-confirmation-accept').click();
  await remove.waitFor({state:'detached'});
  assert.equal(posts[1].action,'delete-team');
  assert.equal(await page.evaluate(()=>document.activeElement.tagName),'SUMMARY');
  await page.getByRole('button',{name:'Edit Video Team',exact:true}).click();
  await page.locator('#planned-team-name').fill('Media team');
  await page.locator('#planned-team-save').click();
  await page.getByRole('button',{name:'Edit Media team',exact:true}).waitFor();
  assert.equal(posts[2].id,teams[1].id);
  assert.deepEqual(posts[2].agents,posts[0].agents.concat(reviewer.id));
  await editWeb.click();
  canEdit=false;
  await page.locator('#refresh-agent-team-plans').click();
  await page.locator('#agent-team-plans-status').filter({hasText:'read-only'}).waitFor();
  assert.equal(await editWeb.count(),0);
  assert.equal(await page.locator('#planned-team-panel').isVisible(),false);
  await info.click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#agent-roster [data-role]').count(),3);
  assert.deepEqual(errors,[]);
 }finally{await browser.close()}
});

test('saved teams reopen from the owner catalog with shared solo members and stable IDs',{skip:!chromium&&'Requires Playwright'},async()=>{
 const plans=require('../dashboard/agent-teams.cjs'),state={},owner='fixture';
 const cfg={useModelOverrides:true,agents:['ceo','engineer','qa'].map(role=>({
  role,harness:'codex',model:'fixture-model',effort:'low',capability:{ceo:'delegate',engineer:'edit',qa:'test'}[role],
  ...(role==='engineer'?{soloEnabled:true,directoryOnly:true}:{}),mcpServers:{}
 }))};
 const view=()=>plans.view(state,owner,cfg,{canEdit:true});
 const [lead,writer,checker]=view().rosterAgents;
 for(let i=1;i<=9;i++)plans.save(state,owner,{action:'save-team',name:'Group '+i,id:null,mode:'delegating',
  agents:[lead.id,writer.id],coordinator:lead.id,revision:view().revision},cfg);
 const id=view().teams.at(-1).id;
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage(),root=path.join(__dirname,'../dashboard'),errors=[];
  page.setDefaultTimeout(5500);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
   let json={};
   if(p==='/api/config')json={projectless:true,historyOnly:true,roles:cfg.agents};
   if(p==='/api/ai-connections')json={providers:[]};
   if(p==='/api/tasks')json={tasks:[],folders:[]};
   if(p==='/api/mcp-servers')json={servers:[]};
   if(p==='/api/roles')json={agents:cfg.agents,canApply:true,canManage:true,revision:'a'.repeat(64)};
   if(p==='/api/agent-teams')json=req.method()==='POST'?plans.save(state,owner,req.postDataJSON(),cfg):view();
   return route.fulfill({json});
  });
  let name='Group 9';
  for(const width of [1366,1024,390,320]){
   await page.setViewportSize({width,height:740});
   await page.goto('http://fixture.invalid/?view=connections');
   await page.locator('nav a[href="#agents"]').click();
   await page.locator('#solo-roster [data-role=engineer]').waitFor();
   await page.getByRole('button',{name:'Edit '+name,exact:true}).click();
   const editor=page.locator('#planned-team-name'),members=page.locator('#planned-team-members');
   assert.equal(await editor.inputValue(),name);
   assert.equal(await page.locator('#planned-team-coordinator').inputValue(),lead.id);
   assert.ok(await members.locator('[data-agent-id="'+writer.id+'"]').isVisible());
   assert.ok(await editor.evaluate(el=>el===document.activeElement&&el.getBoundingClientRect().bottom<innerHeight));
   name='Group '+width;
   await editor.fill(name);
   const check=members.locator('[data-agent-id="'+checker.id+'"]');
   if(width>1000&&!await check.count()){
    await page.locator('#team-picker summary').click();
    await page.locator('#team-options [data-agent-id="'+checker.id+'"]').click();
   }else if(width<=1000&&await check.count())await check.locator('button').click();
   await page.locator('#planned-team-save').click();
   await page.getByRole('button',{name:'Edit '+name,exact:true}).waitFor();
   assert.equal(view().teams.at(-1).id,id);
   assert.equal(view().teams.at(-1).agents.includes(checker.id),width>1000);
   assert.deepEqual(view().teams[0].agents,[lead.id,writer.id]);
   await page.reload();
   await page.getByRole('button',{name:'Edit '+name,exact:true}).click();
   assert.equal(await editor.inputValue(),name);
   assert.equal(await check.isVisible(),width>1000);
   await page.locator('#planned-team-cancel').click();
   const folder=page.locator('details[data-team-id="'+id+'"]');
   await folder.locator(':scope > summary').click();
   await folder.locator('.agent-edit').last().click();
   assert.ok(await page.locator('#assignment-title').evaluate(el=>el===document.activeElement&&el.getBoundingClientRect().bottom<=innerHeight));
   assert.ok(await page.locator('#role').evaluate(el=>el.getBoundingClientRect().bottom<innerHeight));
   if(width===320){
    await page.getByRole('button',{name:'Edit '+name,exact:true}).click();
    plans.save(state,owner,{id:view().teams[0].id,action:'save-team',name:'Changed elsewhere',mode:'delegating',agents:[lead.id,writer.id],coordinator:lead.id,revision:view().revision},cfg);
    await page.locator('#refresh-agent-team-plans').click();
    await page.locator('#agent-team-plans-status').filter({hasText:'Team settings changed'}).waitFor();
    assert.equal(await page.locator('#planned-team-panel').isVisible(),false);
   }
  }
  await page.getByRole('button',{name:'Edit '+name,exact:true}).click();
  await page.locator('#planned-team-members [data-agent-id="'+lead.id+'"] button').click();
  await page.locator('#team-picker summary').click();
  await page.locator('#team-options [data-agent-id="'+checker.id+'"]').click();
  await page.locator('#planned-team-coordinator').selectOption(checker.id);
  await page.locator('#planned-team-save').click();
  await page.locator('#toast').filter({hasText:'Team saved'}).waitFor();
  assert.equal(view().teams.at(-1).coordinator,checker.id);
  await page.reload();
  await page.getByRole('button',{name:'Edit '+name,exact:true}).click();
  assert.equal(await page.locator('#planned-team-coordinator').inputValue(),checker.id);
  assert.equal(await page.locator('.team-lead').getAttribute('data-agent-id'),checker.id);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('Live viewer follows the owner batch through polling, expiry and cleanup',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const root=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard');
  const page=await browser.newPage({viewport:{width:1280,height:860}});
  page.setDefaultTimeout(8000);
  const errors=[],posts=[],fingerprint='b'.repeat(64),batchId='a'.repeat(10);
  const models=[{id:'other-model'},{id:'test-model'}];
  const selection={runtime:'codex',model:'test-model',fingerprint};
  const phases=['starting','session_ready','read_delegate','edit','test','cleanup','finished'];
  const activity=phases.map((phase,i)=>({phase,at:1700000000000+i*1000}));
  const batch={selection,batchId,status:'running',cleanup:'pending',activity:activity.slice(0,1)};
  let release,mode='success',owner=true,individual=false;
  const delayed=new Promise(resolve=>{release=resolve;});
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
   const request=route.request(),url=new URL(request.url()),p=url.pathname;
   if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))
    return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
   let json={tasks:[],tests:[]};
   if(p==='/api/config')json={canRunRoleTests:owner};
   if(p==='/api/capability-tests'&&individual)json={tests:[{latest:{running:true,taskId:'1234567890'}}]};
   if(p==='/api/ai-connections')json={providers:url.search?[]:[{id:'codex',name:'Codex',detected:true,
    readiness:'ready',models,capabilityBindings:Object.fromEntries(models.map(m=>[m.id,fingerprint])),
    capabilityCompatibility:{models:models.map(m=>({...m,checks:[]}))}}]};
   if(p==='/api/capability-test-workspace')json={workspace:{status:'approved',canReset:true,canOpenNativeReview:true},
    managedQaReview:{revision:fingerprint},managedTerminal:{runId:'1234567890'}};
   if(p==='/api/capability-batches'){
    if(request.method()==='POST'){
     posts.push(request.postDataJSON());
     if(mode==='success')await delayed;
     if(mode==='error')return route.fulfill({status:503,json:{error:'Unavailable'}});
     json=mode==='success'?{opened:true,reason:'Terminal launch requested.'}:{opened:false,reason:'Session ended. Refresh results.'};
    }else json={batches:[batch]};
   }
   return route.fulfill({json});
  });
  const el=id=>page.locator('#'+id),button=el('view-live-test'),refresh=()=>el('role-tests-refresh').click();
  const shot=name=>page.screenshot({fullPage:true,path:path.join(require('node:os').tmpdir(),'mv111-live-'+name+'.png')});
  await page.goto('http://fixture.invalid/?view=role-tests');
  await el('live-test-note').filter({hasText:'Waiting'}).waitFor();
  assert.ok(await button.isDisabled());
  await el('refresh-ai').click();
  await page.locator('#role-compatibility-model:enabled').waitFor();
  assert.equal(await el('role-compatibility-model').inputValue(),JSON.stringify(['codex','other-model']));
  assert.match(await el('live-test-target').innerText(),/test-model/);
  await page.locator('.test-workspace > summary').click();
  await el('test-workspace-status').filter({hasText:'Workspace approved'}).waitFor();
  assert.ok(await el('test-workspace-managed-terminal').isHidden());
  assert.ok(await el('test-workspace-reset').isHidden());
  assert.ok(await el('workspace-troubleshooting').isHidden());
  Object.assign(batch,{liveAvailable:true,activity:activity.slice(0,5)});
  // The existing batch poll must make this available without a manual refresh.
  await page.locator('#view-live-test:enabled').waitFor();
  assert.equal(await el('live-test-activity').locator('li').count(),3);
  await shot('desktop');
  individual=true;await refresh();
  await el('test-workspace-managed-terminal').waitFor();
  individual=false;await refresh();
  await el('test-workspace-managed-terminal').waitFor({state:'hidden'});
  await button.focus();await page.keyboard.press('Enter');
  assert.ok(await button.isDisabled());
  await button.evaluate(b=>b.click());
  release();
  await el('toast').filter({hasText:'Live test opening in Herdr'}).waitFor();
  assert.match(await el('toast').innerText(),/Terminal launch requested/);
  assert.deepEqual(posts,[{action:'open-live',batchId}]);
  mode='error';await button.click();
  await el('toast').filter({hasText:'Could not open the live test'}).waitFor();
  batch.stale=true;await refresh();
  await el('live-test-note').filter({hasText:'verify'}).waitFor();
  assert.ok(await button.isDisabled());
  batch.stale=false;batch.batchId='invalid';await refresh();
  await el('live-test-note').filter({hasText:'verify the test ID'}).waitFor();
  assert.ok(await button.isDisabled());
  batch.batchId=batchId;await refresh();
  await page.locator('#view-live-test:enabled').waitFor();
  mode='expired';await button.click();
  await el('toast').filter({hasText:'Session ended'}).waitFor();
  assert.equal(posts.length,3);
  await el('role-compatibility-model').selectOption(JSON.stringify(['codex','test-model']));
  await page.setViewportSize({width:360,height:820});await page.emulateMedia({colorScheme:'dark'});
  await el('toast').locator('button').click();await shot('mobile');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  Object.assign(batch,{status:'finished',cleanup:'verified',activity,finishedAt:activity.at(-1).at,
    stages:{read:{status:'passed'},edit:{status:'failed',reason:'Change could not be verified.'}}});
  await refresh();await el('live-test').waitFor({state:'hidden'});
  assert.ok(await el('test-workspace-reset').isVisible());
  await page.locator('#workspace-troubleshooting summary').click();
  assert.equal(await el('test-workspace-native-review').innerText(),'Review native approval');
  await page.locator('#batch-details summary').click();
  assert.equal(await el('batch-notes').locator('time').count(),7);
  assert.match(await el('batch-notes').innerText(),/Test finished/);
  assert.match(await el('capability-batch-stages').innerText(),/Change could not be verified/);
  await page.evaluate(()=>window.scrollTo(0,0));
  await shot('finished');
  owner=false;batch.status='running';await page.goto('http://fixture.invalid/?view=role-tests');
  await el('capability-batch-state').filter({hasText:'owner dashboard'}).waitFor();
  assert.ok(await button.isHidden());
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
