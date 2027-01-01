'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
let chromium;try{({chromium}=require('playwright'));}catch(error){if(error.code!=='MODULE_NOT_FOUND'||process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw error;}
test('initial links and recorded coordinator status use synthetic task data',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage(),root=path.join(__dirname,'../dashboard');
  await page.route('**/*',route=>{
   const p=new URL(route.request().url()).pathname;
   if(['/','/app.js','/inventory.js','/style.css','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(root,p==='/'?'index.html':p.slice(1))});
   return route.fulfill({json:p==='/api/config'?{project:'synthetic',canUseSettings:true,roles:[]}:p==='/api/tasks'?{tasks:[],folders:[]}:p==='/api/ai-connections'?{providers:[]}:p==='/api/dashboard-preferences'?{theme:'default',colorScheme:'system',notifications:{},presets:[]}: {}});
  });
  for(const [view,compat] of [['connections',false],['role-tests',true]]){
   await page.goto('http://fixture.invalid/?view='+view+'#k=AAAAAAAAAAAAAAAAAAAAAA');
   assert.equal(await page.locator('#ai-connections').isVisible(),true);
   assert.equal(await page.locator('#role-compatibility').isVisible(),compat);
  }
  for(const [state,status,expected] of [['reported','done','Done'],['failed','blocked','Waiting for input'],['reported',null,'Unknown'],['running',null,'Dispatched']]){
   const actual=await page.evaluate(({state,status})=>{renderTaskActivity({task_id:'synthetic',state,dashboard:{ceo_dispatched:true,ceo_status:status,ceo_runtime:'codex'},monitoring:{}});return document.querySelector('#output').textContent;},{state,status});
   assert.ok(actual.includes(expected),actual);
  }
 }finally{await browser.close();}
});
