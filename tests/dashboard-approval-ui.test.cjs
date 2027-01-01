
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
let chromium;
try{({chromium}=require('playwright'));}catch(error){if(process.env.MV_REQUIRE_PLAYWRIGHT==='1'||error.code!=='MODULE_NOT_FOUND')throw error;}
const root=path.join(__dirname,'../dashboard');
test('Auto-review switches and global exact-check catalog use confirmation, revisioned preferences and readable light/dark states',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(8000);
  const profiles={read:false,edit:false,test:false,delegate:false},checks=[{id:'npm-test',label:'npm test',command:'npm test',enabled:false},{id:'npm-lint',label:'Lint',command:'npm run lint',enabled:false}];
  const effective=(delegate,scoped,canChange=true)=>({native:'runtime-managed',coordination:delegate?'routine':'manual',workflow:delegate&&scoped?'routine-limited':'manual',workflowReviewAvailable:canChange&&delegate&&!scoped});
  let snapshot={effective:effective(false,false),revision:'a'.repeat(64),canChange:true,profiles,checks,support:{read:'Existing read scope only.',edit:'Existing edit scope only.',test:'Saved checks remain subject to native runtime approval; no automatic shell approval is granted yet.',delegate:'Task-scoped worker actions.'}};
  const capacityPosts=[];let capacity={limit:2,min:1,max:8,reserved:3,canChange:true,revision:'c'.repeat(64)};
  const posts=[],pageErrors=[],registration=[];let fallback=false,legacy={enabled:false,canChange:true,revision:'l'.repeat(64)};
  page.on('pageerror',error=>pageErrors.push(error.message));
  let registrationMode=false;
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
   let json={};
   if(p==='/api/config')json={projectless:true,historyOnly:true,roles:[],canUseSettings:true,ceoBrokerApprovals:legacy};
   if(p==='/api/config'&&registrationMode)Object.assign(json,{projectless:false,project:'demo',directory:'C:/Fixture/demo',canReviewSetup:true});
   if(p==='/api/connection-review'||p==='/api/connection-apply'){
    registration.push(req.postDataJSON());
    json=p.endsWith('review')?{review:'fixture-token'}:{changed:true};
   }
   if(p==='/api/tasks')json={tasks:[],total:0,folders:[]};
   if(p==='/api/dashboard-preferences')json={revision:'pref',theme:'default',colorScheme:'system',notifications:{},presets:[],sources:[]};
   if(p==='/api/specialist-capacity'){
    if(req.method()==='POST'){
     const body=req.postDataJSON();capacityPosts.push(body);
     if(body.revision!==capacity.revision)return route.fulfill({status:409,json:{error:'Stale capacity revision'}});
     capacity={...capacity,revision:String(capacityPosts.length+2).repeat(64),limit:body.limit};
    }json=capacity;
   }
   if(p==='/api/capability-approvals'){
    if(fallback)return route.fulfill({status:404,json:{error:'Unknown route'}});
    if(req.method()==='POST'){
     const body=req.postDataJSON();posts.push(body);
     if(body.revision!==snapshot.revision)return route.fulfill({status:409,json:{error:'Stale approval revision'}});
     snapshot={...snapshot,revision:String(posts.length).repeat(64).slice(0,64),profiles:body.profiles,checks:snapshot.checks.map(c=>({...c,enabled:body.enabledChecks.includes(c.id)})),effective:effective(body.profiles.delegate,snapshot.effective.workflow==="routine-limited"||body.reviewScopedWorkflow===true||(!snapshot.profiles.delegate&&body.profiles.delegate))};
    }
    json=snapshot;
   }
   if(p==='/api/ceo-broker-approvals'&&req.method()==='POST'){
    const body=req.postDataJSON();posts.push(body);legacy={...legacy,enabled:body.enabled,revision:'m'.repeat(64)};json=legacy;
   }
   return route.fulfill({json});
  });
  const id=x=>page.locator('#'+x),switchState=x=>id(x).getAttribute('aria-checked');
  const dialog=id('shared-confirmation'),confirm=id('shared-confirmation-accept'),cancel=id('shared-confirmation-cancel');
  async function workflow(){
   await page.goto('http://fixture.invalid/?view=connections');await page.locator('nav a[href="#workflow"]').click();await id('ceo-broker-summary').waitFor();
  }
  await workflow();
  assert.equal(await switchState('ceo-broker-summary'),'false');
  await id('ceo-broker-summary').click();await dialog.waitFor();await cancel.click();
  assert.equal(posts.length,0);assert.equal(await switchState('ceo-broker-summary'),'false');
  await id('ceo-broker-summary').click();await dialog.waitFor();
  assert.match(await id('shared-confirmation-message').textContent(),/New scoped workflow retries, unknown actions and scope expansion require review/);await confirm.click();
  await page.waitForFunction(()=>document.querySelector('#ceo-broker-summary').getAttribute('aria-checked')==='true');
  assert.deepEqual(posts[0],{revision:'a'.repeat(64),profiles:{...profiles,delegate:true},enabledChecks:[]});
  await id('approval-settings-link').click();await id('approval-toggle-read').waitFor();
  await id('specialist-capacity-settings').waitFor();
  const capacityInput=page.getByLabel('Maximum active specialists'),capacitySave=id('specialist-capacity-save');
  assert.equal(await capacityInput.inputValue(),'2');
  assert.match(await id('specialist-capacity-current').innerText(),/3\/2.*Above limit/);
  await capacityInput.fill('9');await capacitySave.click();assert.equal(capacityPosts.length,0,'capacity input range validation');
  await capacityInput.fill('4');await capacitySave.click();
  await page.locator('#toast[data-open][data-tone=success]').filter({hasText:'Agent capacity saved'}).waitFor();
  assert.equal(await id('specialist-capacity-status').textContent(),'');
  assert.deepEqual(capacityPosts[0],{revision:'c'.repeat(64),limit:4});
  assert.match(await id('specialist-capacity-current').innerText(),/3\/4/);
  await capacityInput.fill('1');await capacitySave.click();
  await id('specialist-capacity-current').filter({hasText:'3/1'}).waitFor();
  assert.equal(capacityPosts.length,2);assert.match(await id('specialist-capacity-current').innerText(),/Above limit/);
  assert.equal(posts.length,1,'capacity must not alter approval profiles');
  assert.equal(await switchState('ceo-broker-toggle'),'true');
  assert.equal(await switchState('approval-toggle-read'),'false');
  assert.match(await id('approval-support-test').textContent(),/no automatic shell approval/);
  await id('approval-toggle-test').click();await dialog.waitFor();await cancel.click();assert.equal(posts.length,1);
  await id('approval-toggle-test').click();await dialog.waitFor();await confirm.click();
  await page.waitForFunction(()=>document.querySelector('#approval-toggle-test').getAttribute('aria-checked')==='true');
  assert.deepEqual(posts[1].profiles,{...profiles,delegate:true,test:true});
  const npm=id('capability-check-list').locator('input[value="npm-test"]'),lint=id('capability-check-list').locator('input[value="npm-lint"]');
  const routine=id('routine-actions').locator('summary');
  assert.equal(await npm.isVisible(),false);
  assert.equal(await id('capability-check-save').isVisible(),false);
  await routine.press('Enter');
  await id('capability-check-help').waitFor();
  assert.equal(await npm.isChecked(),false);assert.equal(await lint.isChecked(),false);await npm.check();await lint.check();
  await routine.click();
  assert.equal(await npm.isVisible(),false);
  assert.equal(await id('check-count').innerText(),'Unsaved changes');
  await routine.press('Space');
  await id('approval-toggle-edit').click();await dialog.waitFor();await confirm.click();
  await page.waitForFunction(()=>document.querySelector('#approval-toggle-edit').getAttribute('aria-checked')==='true');
  assert.deepEqual(posts[2].enabledChecks,[],'Unreviewed command selections must not hitchhike on profile changes');
  assert.equal(await npm.isChecked(),true);assert.equal(await lint.isChecked(),true);
  await id('capability-check-save').click();await dialog.waitFor();
  assert.match(await id('shared-confirmation-message').textContent(),/repository scripts in any approved project/);
  await id('review-targets').locator('summary').click();
  assert.deepEqual(await id('review-targets').locator('li').allTextContents(),['Allow: npm test','Allow: npm run lint']);
  await cancel.click();assert.equal(posts.length,3);
  await id('capability-check-save').click();await dialog.waitFor();await confirm.click();
  await id('toast').filter({hasText:'Approved checks saved'}).waitFor();
  assert.deepEqual(posts[3].enabledChecks,['npm-test','npm-lint']);assert.equal(await id('capability-check-save').isDisabled(),true);
  await routine.click();
  assert.equal(await id('check-count').innerText(),'2 of 2 checks approved');
  assert.equal(await id('capability-check-status').isVisible(),false);
  await id('ceo-broker-toggle').click();await dialog.waitFor();await cancel.click();
  assert.equal(await switchState('ceo-broker-toggle'),'true');assert.equal(posts.length,4);
  await id('ceo-broker-toggle').click();await dialog.waitFor();await confirm.click();
  await page.waitForFunction(()=>document.querySelector('#ceo-broker-toggle').getAttribute('aria-checked')==='false');
  assert.deepEqual(posts[4].profiles,{read:false,edit:true,test:true,delegate:false});
  await workflow();await id('approval-settings-link').click();await id('approval-toggle-test').waitFor();
  assert.equal(await switchState('approval-toggle-test'),'true');assert.equal(await switchState('ceo-broker-toggle'),'false');
  assert.equal(await npm.isChecked(),true);
  await routine.click();
  for(const colorScheme of ['light','dark']){
   await page.emulateMedia({colorScheme});await page.waitForFunction(mode=>document.documentElement.dataset.scheme===mode,colorScheme);
   const contrasts=await page.evaluate(()=>{
    const lum=s=>{const c=s.match(/[\d.]+/g).slice(0,3).map(v=>Number(v)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2]};
    return ['#approval-toggle-test','#capability-check-list label:has(input:checked)'].map(q=>{const s=getComputedStyle(document.querySelector(q)),a=lum(s.color),b=lum(s.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)});
   });
   assert.ok(contrasts.every(c=>c>=4.5),JSON.stringify(contrasts));
   await id('routine-actions').screenshot({path:path.join(require('node:os').tmpdir(),'mv-routine-'+colorScheme+'.png')});
   for(const width of [360,720,1024,1440]){await page.setViewportSize({width,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow at '+width+' '+colorScheme);}
  }
  // Existing owner with legacy coordination ON must explicitly review the new workflow scope.
  snapshot={...snapshot,revision:'g'.repeat(64),profiles:{...snapshot.profiles,delegate:true},effective:effective(true,false)};
  await workflow();await id('approval-settings-link').click();
  const upgrade=id('enable-scoped-workflow');
  await upgrade.waitFor();assert.match(await id('approval-effective').innerText(),/Native approvals: runtime-managed.*Workflow: manual/);
  const beforeUpgrade=posts.length;
  await routine.click();await npm.uncheck();
  await upgrade.click();await dialog.waitFor();assert.match(await id('shared-confirmation-message').textContent(),/future tasks/);
  await cancel.click();assert.equal(posts.length,beforeUpgrade);assert.equal(await npm.isChecked(),false);
  await upgrade.click();await dialog.waitFor();await confirm.click();
  await upgrade.waitFor({state:'hidden'});
  assert.deepEqual(posts.at(-1),{revision:'g'.repeat(64),profiles:{...snapshot.profiles},enabledChecks:['npm-test','npm-lint'],reviewScopedWorkflow:true});
  assert.equal(await npm.isChecked(),false,'unreviewed catalog draft survives upgrade and is not saved');
  assert.match(await id('approval-effective').innerText(),/Workflow: scoped Auto-review/);
  snapshot={...snapshot,canChange:false,revision:null,effective:effective(true,true,false)};
  await workflow();assert.equal(await id('ceo-broker-summary').isDisabled(),true);
  await id('approval-settings-link').click();assert.equal(await switchState('approval-toggle-test'),'true');assert.equal(await id('approval-toggle-test').isDisabled(),true);assert.equal(await npm.isDisabled(),true);
  fallback=true;await workflow();assert.equal(await id('ceo-broker-summary').isDisabled(),false);
  await id('ceo-broker-summary').click();await dialog.waitFor();await confirm.click();
  await page.waitForFunction(()=>document.querySelector('#ceo-broker-summary').getAttribute('aria-checked')==='true');
  assert.deepEqual(posts.at(-1),{enabled:true,revision:'l'.repeat(64)});
  await id('approval-settings-link').click();assert.equal(await id('approval-toggle-read').isVisible(),false);assert.equal(await id('capability-check-catalog').isVisible(),false);
  registrationMode=true;
  await page.goto('http://fixture.invalid/#configuration');
  await page.locator('[data-settings-view="connections"]').click();
  const projects=id('project-registration'),scope=projects.locator('summary');
  await scope.waitFor();
  assert.equal(await id('setup-project-form').isVisible(),false);
  assert.equal(await id('setup-project-list').isVisible(),false);
  await scope.press('Enter');
  await id('setup-project-key').fill('new-project');
  await id('setup-project-folder').fill('C:/Fixture/new');
  assert.match(await id('setup-project-list').innerText(),/Current project demo/);
  await scope.click();
  assert.equal(await id('setup-project-submit').isVisible(),false);
  await scope.press('Space');
  await id('setup-project-submit').click();
  await dialog.waitFor();
  await cancel.click();
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(registration,[{action:'register-local-project',key:'new-project',folder:'C:/Fixture/new'}]);
  await id('setup-project-submit').click();
  await dialog.waitFor();
  await confirm.click();
  await id('setup-project-list').filter({hasText:'new-project'}).waitFor();
  await id('toast').filter({hasText:'Folder registered'}).waitFor();
  assert.deepEqual(registration.at(-1),{review:'fixture-token'});
  for(const colorScheme of ['light','dark']){
   await page.emulateMedia({colorScheme});
   await page.waitForFunction(mode=>document.documentElement.dataset.scheme===mode,colorScheme);
   for(const width of [360,1440]){
    await page.setViewportSize({width,height:900});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await projects.screenshot({path:path.join(require('node:os').tmpdir(),'mv-registration-'+width+'-'+colorScheme+'.png')});
   }
  }
  await scope.click();
  assert.equal(await id('setup-project-list').isVisible(),false);
  assert.equal(await id('setup-project-status').textContent(),'');
  assert.deepEqual(pageErrors,[]);
 }finally{await browser.close()}
});
