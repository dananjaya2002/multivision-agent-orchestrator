'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os');
let chromium;
try{({chromium}=require('playwright'));}catch(error){if(error.code!=='MODULE_NOT_FOUND'||process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw error;}

test('Workflow & approvals saves live capacity with a single toast and honors owner access and stale revisions',{skip:!chromium&&'Requires Chrome and Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage(),root=path.join(__dirname,'../dashboard'),errors=[],posts=[];
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>{errors.push(d.message());void d.dismiss();});
  const data={min:1,max:8,limit:4,reserved:3,revision:'a'.repeat(64),canChange:true};
  const idlePosts=[],idle={enabled:true,intervalSeconds:60,idleMinutes:30,min:1,max:1440,canChange:true,revision:'a'.repeat(64),
   running:false,last:{timestamp:'2026-12-26T12:00:00Z',outcome:'completed',released:2,pending:0}};
  let conflict=false,unavailable=false;
  await page.route('**/*',route=>{
   const request=route.request(),p=new URL(request.url()).pathname;
   if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p))
    return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
   let json={tasks:[],tests:[],providers:[]};
   if(p==='/api/config')json={project:'demo',historyOnly:true,canUseSettings:true,roles:[]};
   if(p==='/api/dashboard-preferences')json={theme:'default',colorScheme:'system',notifications:{}};
   if(p==='/api/idle-cleanup'){
    if(request.method()==='POST'){
     const body=request.postDataJSON();idlePosts.push(body);
     if(body.revision!==idle.revision)return route.fulfill({status:409,json:{error:'Timeout changed. Review and try again.'}});
     idle.changed=idle.idleMinutes!==body.idleMinutes;
     idle.idleMinutes=body.idleMinutes;idle.revision=data.revision=String(idlePosts.length).repeat(64);
    }
    json=idle;
   }
   if(p==='/api/agent-teams')json={agents:[],teams:[],rosterAgents:[],templates:[],canEdit:false};
   if(p==='/api/specialist-capacity'){
    if(unavailable)return route.fulfill({status:503,json:{error:'Capacity unavailable.'}});
    if(request.method()==='POST'){
     const body=request.postDataJSON();posts.push(body);
     if(conflict){
      Object.assign(data,{revision:'d'.repeat(64),limit:5});
      return route.fulfill({status:409,json:{error:'Limit changed. Review the current value and try again.'}});
     }
     data.limit=body.limit;data.revision=idle.revision=String(posts.length).repeat(64);
    }
    json=data;
   }
   return route.fulfill({json});
  });
  await page.goto('http://fixture.invalid/');
  const preferences=page.locator('[data-settings-view="automation"]');
  await page.locator('nav a[href="#configuration"]').click();
  await preferences.click();
  const get=s=>page.locator('#specialist-capacity-'+s);
  const panel=get('settings'),input=get('limit'),save=get('save'),toast=page.locator('#toast');
  await get('current').filter({hasText:'3/4 slots in use'}).waitFor();
  await page.locator('#idle-cleanup-settings').filter({hasText:'Active'}).waitFor();await page.locator('#idle-cleanup-last').filter({hasText:'2 released'}).waitFor();assert.equal(await page.locator('#toast[data-open]').count(),0);
  const timeout=page.locator('#idle-cleanup-minutes'),idlePanel=page.locator('#idle-cleanup-settings'),idleSave=page.locator('#idle-cleanup-save');
  assert.equal(await timeout.inputValue(),'30');
  assert.match(await idlePanel.innerText(),/minutes.*Completed work can be released sooner/s);
  assert.equal(await timeout.getAttribute('aria-label'),'Idle timeout in minutes');
  for(const value of ['','0','1.5','1441']){
   await timeout.fill(value);await idleSave.click();
   await toast.filter({hasText:'Check the idle timeout'}).waitFor();
   assert.equal(await timeout.getAttribute('aria-invalid'),'true');
  }
  assert.equal(idlePosts.length,0);
  await timeout.fill('1');await timeout.press('Enter');
  await toast.filter({hasText:'Idle timeout saved'}).waitFor();
  assert.deepEqual(idlePosts[0],{idleMinutes:1,revision:'a'.repeat(64)});
  assert.doesNotMatch(await idlePanel.innerText(),/timeout saved/i);
  await timeout.fill('90');
  idle.last={...idle.last,outcome:'no_work',released:0};idle.running=true;await preferences.click();
  await page.locator('#idle-cleanup-state').filter({hasText:'Checking'}).waitFor();
  assert.equal(await timeout.inputValue(),'90');
  assert.equal(await page.locator('#idle-cleanup-last').innerText(),'');
  idle.running=false;idle.idleMinutes=45;idle.revision='c'.repeat(64);
  await idleSave.click();
  await toast.filter({hasText:'Timeout changed'}).waitFor();
  assert.equal(await toast.getAttribute('data-tone'),'error');
  assert.equal(await timeout.inputValue(),'45');
  await timeout.fill('1440');await idleSave.click();
  await toast.filter({hasText:'1440 minutes'}).waitFor();
  assert.deepEqual(idlePosts[2],{idleMinutes:1440,revision:'c'.repeat(64)});
  await toast.locator('button').click();
  const capture=async label=>{
   for(const colorScheme of ['light','dark']){
    await page.emulateMedia({colorScheme});
    await page.waitForFunction(mode=>document.documentElement.dataset.scheme===mode,colorScheme);
    for(const width of [320,390,1024,1366]){
     await page.setViewportSize({width,height:820});
     assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth),String(width));
     if(label==='normal'){
      assert.ok(await idlePanel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await idlePanel.screenshot({path:path.join(os.tmpdir(),'mv108-idle-'+width+'-'+colorScheme+'.png')});
     }
     await panel.screenshot({path:path.join(os.tmpdir(),'mv-capacity-'+label+'-'+width+'-'+colorScheme+'.png')});
    }
   }
  };
  await capture('normal');
  const submit=async value=>{await input.fill(value);await save.click();};
  for(const invalid of ['','0','2.5','9']){
   await submit(invalid);
   await toast.filter({hasText:'Enter a whole number'}).waitFor();
   assert.equal(await input.getAttribute('aria-invalid'),'true');
   assert.ok(await input.evaluate(el=>el===document.activeElement));
  }
  assert.equal(posts.length,0);
  await submit('8');
  await toast.filter({hasText:'Agent capacity saved'}).waitFor();
  assert.equal(await toast.getAttribute('data-tone'),'success');
  assert.equal(await page.locator('#toast[data-open]').count(),1);
  assert.equal(await get('status').textContent(),'');
  const box=await toast.boundingBox();
  assert.ok(box.y<=16&&1366-box.x-box.width<=16);
  assert.deepEqual(posts[0],{limit:8,revision:'3'.repeat(64)});
  await page.locator('#toast[data-open]').waitFor({state:'detached',timeout:6500});
  assert.equal(await toast.evaluate(el=>getComputedStyle(el).clipPath),'inset(100%)');
  await input.fill('1');await input.press('Enter');
  await get('current').filter({hasText:'Above limit'}).waitFor();
  assert.deepEqual(posts[1],{limit:1,revision:'1'.repeat(64)});
  assert.equal(data.reserved,3);
  await toast.locator('button').click();
  await capture('lowered');
  conflict=true;
  await submit('4');
  await toast.filter({hasText:'Review the current value'}).waitFor();
  assert.equal(await toast.getAttribute('data-tone'),'error');
  assert.equal(await input.inputValue(),'5');
  assert.equal(await get('status').textContent(),'');
  assert.ok(await save.isEnabled());
  await toast.locator('button').focus();await page.keyboard.press('Enter');
  conflict=false;await submit('6');
  await get('current').filter({hasText:'3/6 slots'}).waitFor();
  assert.deepEqual(posts[3],{limit:6,revision:'d'.repeat(64)});
  unavailable=true;
  await preferences.click();
  await get('current').filter({hasText:'Usage unavailable'}).waitFor();
  assert.ok(await save.isDisabled());
  unavailable=false;
  data.canChange=false;idle.canChange=false;
  await preferences.click();
  await get('status').filter({hasText:'owner dashboard'}).waitFor();
  assert.ok(await input.isDisabled()&&await save.isDisabled());
  await page.locator('#idle-cleanup-access').filter({hasText:'owner dashboard'}).waitFor();
  assert.ok(await timeout.isDisabled()&&await idleSave.isDisabled());
  assert.equal(idlePosts.length,3);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
