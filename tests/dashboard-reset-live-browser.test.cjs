'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path'),os=require('node:os'),http=require('node:http');
const {create,createDependencies}=require('../dashboard/application-reset.cjs');
const backend=require('../src/setup/application-reset.cjs');
let chromium;try{({chromium}=require('playwright'));}catch(error){if(process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw error;}
test('real browser and reset controller back up only the disposable state after explicit retained idle session review', {skip:!chromium&&'Requires Playwright'},async t=>{
 const tmp=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(p.join(tmp,'mv-reset-browser-')),data=p.join(root,'fixture-data');
 const config=p.join(data,'setup','c'.repeat(64),'organization.json'),stateFile=p.join(data,'state.json'),project=p.join(root,'user-project.txt');
 fs.mkdirSync(p.dirname(config),{recursive:true});
 fs.writeFileSync(config,JSON.stringify({projects:['demo'],preferences:{theme:'dark'}}));
 fs.writeFileSync(stateFile,JSON.stringify({sessions:{},history:['synthetic data']}));
 fs.writeFileSync(project,'outside MultiVision data');
 fs.mkdirSync(p.join(data,'capability-test-workspace'));fs.writeFileSync(p.join(data,'capability-test-workspace','partial.txt'),'retained');
 let processes=1,stops=0,success,late=0;
 const proof={name:'default',default:true,workspaceCount:1,idlePanes:[['w1','w1:p1',null,'terminal','fixture',42,'digest']],socket:'C:\\fixture\\herdr.sock',stamp:'123:1234567890123'};

 const dependencies=createDependencies({
  lifecycle:{reviewOwnedReset:async()=>{throw Error('This dashboard did not start the verified running Herdr session. Stop it separately in Workspaces & sessions.');},
   applyOwnedReset:async()=>assert.fail('retained session must use native review')},
  createFinder:()=>({review:async name=>{assert.equal(name,'default');return proof;},
   apply:async pin=>{assert.equal(pin,proof);assert.equal(processes,1);assert.ok(fs.existsSync(config));stops++;processes=0;return {state:'stopped'};}}),
  processCount:async()=>processes,readState:()=>({sessions:{}}),sleep:async()=>{}
 });
 const controller=create({backend,context:()=>({data,config}),ensureBefore:async()=>{},
  ensureIdle:async()=>{if(processes!==0)throw Object.assign(Error('Herdr is still running.'),{status:409});},
  dependencies,lock:async action=>action()});
 const key='b'.repeat(22),calls=[];
 const assets=new Map([['/','index.html'],['/app.js','app.js'],['/style.css','style.css'],['/inventory.js','inventory.js'],['/product.css','product.css'],['/favicon.svg','favicon.svg']]);
 let address;
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,address||'http://127.0.0.1');
  if(assets.has(url.pathname)){
   const name=assets.get(url.pathname);
   res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.svg')?'image/svg+xml':'text/html');
   return res.end(fs.readFileSync(p.join(__dirname,'../dashboard',name)));
  }
  if(success&&url.pathname.startsWith('/api/'))late++;
  res.setHeader('Content-Type','application/json');
  if(url.pathname==='/api/config')return res.end(JSON.stringify({canReviewSetup:true,roles:[],project:'Synthetic demo'}));
  if(url.pathname==='/api/application-reset'){
   try{
    assert.equal(req.headers['x-multivision-owner'],key);assert.equal(req.headers.origin,address);
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));calls.push(body);
    const result=await controller.action('fixture-owner',body,()=>{});
    if(result.reset)success=result;
    return res.end(JSON.stringify(result));
   }catch(error){res.statusCode=error.status||409;return res.end(JSON.stringify({error:error.message}));}
  }
  res.end(JSON.stringify({tasks:[],tests:[],providers:[]}));
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});address='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(8000);
  await page.clock.install();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(address+'/#k='+key);await page.waitForLoadState('networkidle');
  await page.locator('nav a[href="#configuration"]').click();
  await page.getByRole('button',{name:'Diagnostics & maintenance',exact:true}).click();
  const reset=page.locator('#reset-review'),dialog=page.locator('#shared-confirmation');
  await reset.click();await dialog.waitFor({state:'visible'});
  assert.match(await dialog.innerText(),/Default Herdr session/i);
  assert.match(await dialog.innerText(),/existing|already running|before this dashboard/i);
  assert.match(await dialog.innerText(),/shell/i);
  assert.equal(stops,0);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  assert.equal(stops,0);assert.ok(fs.existsSync(config));assert.ok(!calls.some(c=>c.action==='apply'));
  await reset.click();await dialog.waitFor({state:'visible'});
  processes=2;await dialog.getByRole('button',{name:'Reset selected data'}).click();
  await page.locator('#toast').getByText('Herdr sessions changed after the reset review. Review reset again.').waitFor();
  assert.equal(stops,0);assert.ok(fs.existsSync(config));
  processes=1;await reset.click();await dialog.waitFor({state:'visible'});
  await dialog.locator('#reset-scope input[value="application"]').uncheck();
  await dialog.getByRole('button',{name:'Reset selected data'}).click();
  await page.getByText('Run multivision to reopen the dashboard. Unchecked categories were kept.').waitFor();
  assert.equal(stops,1);assert.equal(success.reset,true);
  assert.equal(fs.existsSync(config),true);assert.equal(fs.existsSync(stateFile),true);assert.deepEqual(calls.at(-1).groups,['workspace']);
  assert.equal(fs.readFileSync(p.join(success.backup,'capability-test-workspace','partial.txt'),'utf8'),'retained');
  assert.equal(fs.readFileSync(project,'utf8'),'outside MultiVision data');
  await page.clock.runFor(32000);await page.waitForLoadState('networkidle');
  assert.equal(late,0);assert.deepEqual(errors,[]);
 }finally{
  await browser.close();await new Promise(resolve=>server.close(resolve));
  if(p.dirname(root)===tmp&&p.basename(root).startsWith('mv-reset-browser-')&&fs.realpathSync.native(root)===root)fs.rmSync(root,{recursive:true,force:true});
 }
});
