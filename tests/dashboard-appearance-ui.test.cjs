'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
let chromium;try{({chromium}=require('playwright'));}catch(error){if(error.code!=='MODULE_NOT_FOUND'||process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw error;}
test('owner appearance persists across dashboard origins',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage(),root=path.join(__dirname,'../dashboard');
  let saved={palette:'indigo',colorScheme:'light',revision:'r0'},writes=0;
  await page.route('**/*',route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(['/','/app.js','/inventory.js','/style.css','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(root,p==='/'?'index.html':p.slice(1))});
   if(p==='/api/dashboard-appearance'&&req.method()==='POST'){const body=req.postDataJSON();assert.equal(body.revision,saved.revision);saved={...saved,...body,revision:'r'+(++writes)};}
   return route.fulfill({json:p==='/api/config'?{project:null,roles:[],canUseSettings:false,canUseAppearance:true}:p==='/api/dashboard-appearance'?saved:p==='/api/dashboard-local-preferences'?{theme:'default',colorScheme:saved.colorScheme,notifications:{attention:true,failed:false,completed:false},revision:'pref-'+saved.revision}:p==='/api/tasks'?{tasks:[],folders:[]}:p==='/api/ai-connections'?{providers:[]}:{}});
  });
  for(const origin of ['http://fixture.invalid:10001','http://fixture.invalid:10002']){
   await page.goto(origin+'/');await page.locator('nav a[href="#configuration"]').click();await page.locator('[data-settings-view=preferences]').click();
   await page.locator('#appearance-palette').waitFor({state:'visible'});
   if(writes===0){assert.equal(await page.locator('#appearance-palette').inputValue(),'indigo');await page.locator('#appearance-palette').selectOption('green');await page.getByText('Appearance saved.').waitFor();await page.locator('#appearance-scheme').selectOption('dark');await page.waitForFunction(()=>document.documentElement.dataset.scheme==='dark');}
   assert.equal(await page.locator('#appearance-palette').inputValue(),'green');
   assert.equal(await page.locator('html').getAttribute('data-scheme'),'dark');
  }
  assert.equal(writes,2);
  // Claims about theme colours are grounded in computed tokens in a real browser.
  for(const palette of ['green','indigo'])for(const scheme of ['light','dark']){
   if(await page.locator('#appearance-palette').inputValue()!==palette){await page.locator('#appearance-palette').selectOption(palette);await page.waitForFunction(value=>document.documentElement.dataset.palette===value,palette);}
   if(await page.locator('#appearance-scheme').inputValue()!==scheme){await page.locator('#appearance-scheme').selectOption(scheme);await page.waitForFunction(value=>document.documentElement.dataset.scheme===value,scheme);}
   const colors=await page.evaluate(()=>{
    const css=getComputedStyle(document.documentElement),action=css.getPropertyValue('--action').trim(),surface=css.getPropertyValue('--surface').trim(),ink=css.getPropertyValue('--ink').trim();
    function luminance(hex){let normalized=hex.replace('#','');if(normalized.length===3)normalized=[...normalized].map(x=>x+x).join('');const rgb=normalized.match(/.{2}/g).map(x=>parseInt(x,16)/255);return rgb.map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);}
    function ratio(a,b){const values=[luminance(a),luminance(b)].sort((x,y)=>x-y);return(values[1]+.05)/(values[0]+.05);}
    return {action,surface,ink,whiteContrast:ratio(action,'#ffffff'),bodyContrast:ratio(ink,surface)};
   });
   assert.ok(colors.whiteContrast>=4.5,JSON.stringify({palette,scheme,colors}));
   assert.ok(colors.bodyContrast>=4.5,JSON.stringify({palette,scheme,colors}));
   for(const width of [360,917,1585]){await page.setViewportSize({width,height:618});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),palette+' '+scheme+' '+width);}
  }
  await page.emulateMedia({forcedColors:'active'});
  await page.locator('#appearance-palette').focus();
  const focus=await page.evaluate(()=>({forced:matchMedia('(forced-colors: active)').matches,outline:getComputedStyle(document.activeElement).outlineStyle}));
  assert.equal(focus.forced,true);assert.notEqual(focus.outline,'none');
 }finally{await browser.close();}
});
