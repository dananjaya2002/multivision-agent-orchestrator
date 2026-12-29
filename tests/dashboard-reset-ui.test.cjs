'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
let chromium;
try{({chromium}=require('playwright'));}catch(error){if(error.code!=='MODULE_NOT_FOUND'||process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw error;}

test('Reset is a review-only entry in Diagnostics & maintenance',()=>{
 const html=require('node:fs').readFileSync(require.resolve('../dashboard/index.html'),'utf8');
 const diagnostics=html.slice(html.indexOf('data-settings-panel="diagnostics"'),html.indexOf('data-settings-panel="preferences"'));
 assert.match(diagnostics,/id="diagnostics-title">Diagnostics &amp; maintenance</);
 assert.equal(html.match(/id="application-reset"/g).length,1);
 assert.match(diagnostics,/id="application-reset" hidden/);
 assert.match(diagnostics,/id="reset-review" aria-haspopup="dialog" aria-describedby="reset-impact">Reset MultiVision</);
 assert.match(html,/id="open-model-history">View history in Diagnostics &amp; maintenance</);
});

test('Diagnostics & maintenance restricts reset, reviews before apply and retires the dashboard', {
 skip: !chromium && 'Requires existing Playwright and Chrome'
},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.clock.install();
  const actions=[],errors=[],late=[],key='a'.repeat(22);
  let closed=false,owner=false,reviews=0;
  page.on('pageerror',e=>errors.push(e.message));
  const session={name:'Default Herdr session',workspaceCount:2,shellCount:1,existing:false};
  let dependencies=[session];
  await page.route('**/*',route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(closed){late.push(p);return route.abort();}
   if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p))
    return route.fulfill({path:path.join(__dirname,'../dashboard',p==='/'?'index.html':p)});
   if(p==='/api/config')return route.fulfill({json:{canReviewSetup:owner,roles:[],project:'Demo'}});
   if(p==='/api/application-reset'){
    assert.equal(req.method(),'POST');
    assert.equal(req.headers()['x-multivision-owner'],key);
    const body=req.postDataJSON();
    actions.push(body);
    if(body.action==='review'){
     if(++reviews===1)return route.fulfill({status:409,json:{error:'Stop active Herdr sessions.'}});
     return route.fulfill({json:{review:'token'+reviews,dependencies,count:2,items:['Demo history','Test workspace'],groups:[{id:'application',label:'Application data',items:['Demo history']},{id:'workspace',label:'Workspace',items:['Test workspace']}]}});
    }
    if(dependencies.length===0)return route.fulfill({status:409,json:{error:'Review expired.'}});
    closed=true;
    return route.fulfill({json:{reset:true,backup:'private/demo',restartRequired:true}});
   }
   return route.fulfill({json:{tasks:[],tests:[],providers:[]}});
  });
  const button=page.locator('#reset-review'),dialog=page.locator('#shared-confirmation');
  for(owner of [false,true]){
   await page.goto('http://fixture.invalid/'+(owner?'?owner=1#k='+key:''));
   await page.waitForLoadState('networkidle');
   await page.locator('nav a[href="#configuration"]').click();
   await page.getByRole('button',{name:'Preferences',exact:true}).click();
   assert.ok(await button.isHidden());
   await page.getByRole('button',{name:'Diagnostics & maintenance',exact:true}).click();
   await page.getByRole('heading',{name:'Diagnostics & maintenance',exact:true}).waitFor();
   assert.equal(await button.isVisible(),owner);
   if(owner){
    assert.equal(await button.innerText(),'Reset MultiVision');
    assert.equal(await page.locator('#application-reset p').count(),1);
    assert.match(await page.locator('#reset-impact').innerText(),/backup/);
   }
  }
  await button.click();
  await page.locator('#toast').getByText('Stop active Herdr sessions.').waitFor();
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({colorScheme:'dark'});
  await button.click();
  await dialog.getByText('Demo history').waitFor();
  assert.match(await dialog.innerText(),/private, recoverable backup/);
  assert.match(await dialog.innerText(),/CLI credentials and integrations/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await dialog.getByText(/stop the Default Herdr session and close 2 workspaces and 1 live idle shell/).waitFor();
  await dialog.getByText(/Saved layouts and data remain. Unsaved terminal history may be lost/).waitFor();
  assert.equal(await page.locator(':focus').getAttribute('id'),'shared-confirmation-cancel');
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth));
  await page.keyboard.press('Enter');
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(actions,[{action:'review'},{action:'review'}]);
  await page.locator('#reset-review:focus').waitFor();
  for(dependencies of [undefined,null,[null],[session,session],[{...session,existing:undefined}],[{...session,existing:'true'}],[{...session,name:'Other'}],
      [{...session,shellCount:-1}],[{...session,workspaceCount:1.5}]]){
   await button.click();
   await page.locator('#toast[data-open]').getByText(/Could not verify which Herdr session/).waitFor();
   assert.equal(await dialog.isVisible(),false);
   assert.ok(actions.every(body=>body.action==='review'));
  }
  const stale='token'+(reviews+1);
  for(const token of [stale,'token'+(reviews+2)]){
   dependencies=token===stale?[]:[{...session,workspaceCount:1,shellCount:3,existing:true}];
   await button.click();
   await dialog.waitFor();
   if(token===stale)assert.doesNotMatch(await dialog.innerText(),/will stop the .*Herdr session|terminal history|live idle shell/);
   else await dialog.getByText(/If you confirm, MultiVision will stop the existing Default Herdr session and close 1 workspace and 3 live idle shells.*Saved layouts and data remain. Unsaved terminal history may be lost/).waitFor();
   const options=dialog.locator('#reset-scope input');assert.equal(await options.count(),2);
   await options.nth(0).uncheck();await options.nth(1).uncheck();
   assert.equal(await dialog.getByRole('button',{name:'Reset selected data'}).isEnabled(),false);
   await options.nth(1).check();
   await dialog.getByRole('button',{name:'Reset selected data'}).click();
   if(token===stale)await page.locator('#toast').getByText('Review expired.').waitFor();
   else await page.getByText('Run multivision to reopen the dashboard. Unchecked categories were kept.').waitFor();
   assert.deepEqual(actions.at(-1),{action:'apply',review:token,groups:['workspace']});
  }
  await page.keyboard.press('Escape');
  await page.clock.runFor(32000);
  await page.waitForLoadState('networkidle');
  await page.getByText('private/demo').waitFor();
  assert.equal(await page.locator('#toast[data-open]').count(),0);
  assert.deepEqual(late,[]);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
