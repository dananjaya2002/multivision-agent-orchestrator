'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
let chromium;try{({chromium}=require('playwright'));}catch(error){if(error.code!=='MODULE_NOT_FOUND'||process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw error;}
test('projectless owner preferences preserve appearance, drafts and authority; settings groups remain clear',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:740}}),root=path.join(__dirname,'../dashboard');page.setDefaultTimeout(7000);
  let allowed=true,version=0,appearanceVersion=0,appearance={palette:'indigo',colorScheme:'light',revision:'a0'},preferences={theme:'default',notifications:{attention:true,failed:false,completed:false},colorScheme:'light',revision:'p0'};
  const posts=[],fullRequests=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(['/','/app.js','/inventory.js','/style.css','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(root,p==='/'?'index.html':p.slice(1))});
   if(p==='/api/config')return route.fulfill({json:{project:null,roles:[],canUseSettings:false,canUseAppearance:allowed,canRunDiagnostics:false}});
   if(p==='/api/dashboard-preferences'){fullRequests.push(req.method());return route.fulfill({status:403,json:{error:'Forbidden full preferences'}});}
   if(p==='/api/dashboard-appearance'){
    assert.equal(allowed,true);
    if(req.method()==='POST'){const body=req.postDataJSON();assert.equal(body.revision,appearance.revision);appearance={...appearance,...body,revision:'a'+(++appearanceVersion)};if(preferences.colorScheme!==appearance.colorScheme)preferences={...preferences,colorScheme:appearance.colorScheme,revision:'p'+(++version)};}
    return route.fulfill({json:appearance});
   }
   if(p==='/api/dashboard-local-preferences'){
    assert.equal(allowed,true);
    if(req.method()==='POST'){
     const body=req.postDataJSON();posts.push(body);
     if(body.revision!==preferences.revision)return route.fulfill({status:409,json:{error:'Preferences changed. Refresh and review again.'}});
     preferences={...preferences,...body,revision:'p'+(++version)};
     if(preferences.colorScheme!==appearance.colorScheme)appearance={...appearance,colorScheme:preferences.colorScheme,revision:'a'+(++appearanceVersion)};
    }
    return route.fulfill({json:preferences});
   }
   return route.fulfill({json:p==='/api/tasks'?{tasks:[],folders:[]}:p==='/api/ai-connections'?{providers:[]}:p==='/api/agent-teams'?{agents:[],teams:[],templates:[],canEdit:false}:{}});
  });
  const nav=async()=>{await page.locator('nav a[href="#configuration"]').click();await page.locator('[data-settings-view="preferences"]').click();};
  const input=page.locator('#dashboard-theme'),notice=page.locator('#notice-failed'),submit=page.locator('#dashboard-preferences button[type=submit]'),scheme=page.locator('#appearance-scheme');
  const origin='http://fixture.invalid:13001/';await page.goto(origin);await nav();await input.waitFor();await scheme.waitFor();
  assert.equal(await page.locator('#dashboard-color-scheme').isVisible(),false);assert.equal(await page.locator('#run-sample').isDisabled(),true);
  assert.equal(await input.inputValue(),'default');assert.equal(await notice.isChecked(),false);
  await input.selectOption('contrast');await notice.check();
  await scheme.selectOption('dark');await page.getByText('Appearance saved.').waitFor();
  assert.equal(await input.inputValue(),'contrast');assert.equal(await notice.isChecked(),true);assert.equal(preferences.theme,'default');assert.equal(preferences.notifications.failed,false);
  await submit.click();await page.waitForFunction(()=>document.documentElement.dataset.dashboardTheme==='contrast');
  assert.equal(preferences.theme,'contrast');assert.equal(preferences.notifications.failed,true);assert.equal(preferences.colorScheme,'dark');assert.equal(posts.length,1);
  const wiring=await page.evaluate(()=>Object.fromEntries(['appearance-settings','dashboard-preferences','approval-title','capability-check-catalog','specialist-capacity-settings','idle-cleanup-settings','team-templates-list','resource-panel'].map(id=>[id,document.getElementById(id).closest('[data-settings-panel]').dataset.settingsPanel])));
  assert.deepEqual(wiring,{'appearance-settings':'preferences','dashboard-preferences':'preferences','approval-title':'automation','capability-check-catalog':'automation','specialist-capacity-settings':'automation','idle-cleanup-settings':'automation','team-templates-list':'teams','resource-panel':'teams'});
  await page.locator('[data-settings-view="automation"]').click();assert.equal(await page.locator('#dashboard-preferences').isVisible(),false);
  await page.locator('[data-settings-view="teams"]').click();assert.equal(await page.locator('#team-templates-title').isVisible(),true);
  await page.goto('http://fixture.invalid:13002/');await nav();await input.waitFor();assert.equal(await input.inputValue(),'contrast');assert.equal(await notice.isChecked(),true);
  assert.equal(await scheme.inputValue(),'dark');assert.equal(await page.locator('html').getAttribute('data-dashboard-theme'),'contrast');
  // A different dashboard changes notice preferences while there is a local draft. An appearance-only refresh must not silently rebase that draft.
  await input.selectOption('default');preferences={...preferences,notifications:{...preferences.notifications,completed:true},revision:'p'+(++version)};
  await scheme.selectOption('light');await page.waitForFunction(()=>document.documentElement.dataset.scheme==='light');
  assert.equal(preferences.notifications.completed,true);
  if(await submit.isEnabled()){await submit.click();await page.waitForTimeout(150);}
  assert.equal(preferences.theme,'contrast');assert.equal(preferences.notifications.completed,true);
  allowed=false;await page.goto('http://fixture.invalid:13003/');await nav();await page.getByText('Dashboard preferences are unavailable in this view.').waitFor();assert.equal(await input.isVisible(),false);
  assert.deepEqual(fullRequests,[]);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});