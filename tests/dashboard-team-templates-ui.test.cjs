'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const plans=require('../dashboard/agent-teams.cjs');
let chromium;try{({chromium}=require('playwright'));}catch(error){if(error.code!=='MODULE_NOT_FOUND'||process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw error;}
test('Preferences creates a named starter team after review and does not create duplicate agents',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
 const page=await browser.newPage({viewport:{width:1366,height:820}});page.setDefaultTimeout(10000);
 const root=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard'),state={},owner='fixture';
 const cfg={agents:[{role:'ceo',harness:'codex',model:'choose-with-codex',ceoBrokerMcp:true},
  {role:'builder',capability:'edit',harness:'codex',model:'gpt-live'},
  {role:'docs',capability:'edit',harness:'opencode',model:'local/qwen-very-long-synthetic-model-identifier-for-wrapping',capabilities:['edit','read'],opencodeReviewed:true,appsEnabled:false,mcpServers:{}},
  {role:'checker',capability:'test',harness:'codex',model:'gpt-live'}]};
 let submissions=0,canEdit=true;const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',async route=>{
 const req=route.request(),url=new URL(req.url()),p=url.pathname;
 if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
 let json={tasks:[],tests:[],providers:[]};
 if(p==='/api/roles')json={agents:cfg.agents.map(a=>({...a,effort:'low',instructions:'',mcpServers:a.mcpServers||{}})),canManage:true,canApply:true};
 if(p==='/api/config')json={project:'demo',historyOnly:true,allProjectHistory:true,canUseSettings:true,canRunDiagnostics:true,roles:[]};
 if(p==='/api/dashboard-preferences')json={revision:'fixture',theme:'system',notifications:{},presets:[],sources:[]};
 if(p==='/api/agent-teams'){
  if(req.method()==='POST'){submissions++;const body=req.postDataJSON();assert.equal(body.action,'apply-template');assert.equal(body.template,'demo-studio');json=plans.save(state,owner,body,cfg);}
  else json=plans.view(state,owner,cfg,{canEdit});
 }
 return route.fulfill({json});
 });
 await page.goto('http://fixture.invalid/');
 await page.locator('nav a[href="#configuration"]').click();
 await page.locator('[data-settings-view="preferences"]').click();
 const add=page.getByRole('button',{name:/Add team .*Product Delivery Team/});
 await add.waitFor();
 const delivery=page.locator('#team-templates-list > li').nth(2);
 assert.equal(await delivery.getByText('Choose a model',{exact:true}).count(),1);
 assert.match(await delivery.innerText(),/Codex CLI .*gpt-live/);
 assert.doesNotMatch(await delivery.innerText(),/choose-with-codex/);
 assert.equal(await page.locator('#team-templates-list > li').count(),3);
 assert.equal(await page.locator('#team-templates-list > li').filter({hasText:'Product Delivery Team'}).getByText(/local\/qwen/).count(),1);
 const section=page.locator('.team-templates'),cards=section.locator('#team-templates-list > li');
 assert.deepEqual(await cards.locator('h3').allTextContents(),['Development Team','Engineering QA Team','Product Delivery Team']);
 assert.deepEqual(await cards.evaluateAll(nodes=>nodes.map(node=>node.querySelectorAll('ul li').length)),[2,3,4]);
 const capture=async name=>section.screenshot({path:path.join(require('node:os').tmpdir(),'mv-templates-'+name+'.png')});
 for(const colorScheme of ['light','dark']){
  await page.emulateMedia({colorScheme});
  await page.waitForFunction(value=>document.documentElement.dataset.scheme===value,colorScheme);
  for(const width of [1366,1024,390,320]){
   await page.setViewportSize({width,height:900});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   assert.ok(await cards.evaluateAll(rows=>rows.every(row=>row.scrollWidth<=row.clientWidth)));
   if(width===1366){
    const tops=await cards.locator('button').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().top));
    assert.equal(new Set(tops).size,1);
   }
   if(width===1366||width===390)await capture(width+'-'+colorScheme);
  }
 }
 await page.setViewportSize({width:1366,height:820});
 const docs=cfg.agents.splice(2,1)[0];
 await page.locator('#refresh-team-templates').click();
 const manage=cards.nth(2).getByRole('link',{name:'Create or edit agents'});
 await manage.waitFor();
 assert.equal(await manage.getAttribute('href'),'#agents');
 assert.match(await cards.nth(2).innerText(),/two different agents with Edit/);
 await capture('mv111-second-editor');
 await manage.click();
 await page.locator('#agents').waitFor();
 await page.locator('nav a[href="#configuration"]').click();
 await page.locator('[data-settings-view="preferences"]').click();
 cfg.agents.splice(2,0,docs);
 await page.locator('#refresh-team-templates').click();
 await manage.waitFor({state:'hidden'});
 await add.press('Enter');await page.locator('#shared-confirmation').waitFor();
 await page.keyboard.press('Escape');await page.locator('#shared-confirmation').waitFor({state:'hidden'});
 assert.equal(submissions,0);
 await add.click();await page.locator('#shared-confirmation').waitFor();
 const summary=await page.locator('#shared-confirmation-message').textContent();
 assert.match(summary,/CEO - Choose a model/);
 assert.doesNotMatch(summary,/choose-with-codex/);
 assert.match(await page.locator('#shared-confirmation-message').textContent(),/local\/qwen/);
 assert.equal(submissions,0);
 await page.locator('#shared-confirmation-accept').click();
 await page.locator('#toast[data-open]').filter({hasText:'Product Delivery Team added'}).waitFor();
 assert.equal(submissions,1);assert.equal(await page.getByRole('button',{name:/Added .*Product Delivery Team/}).isDisabled(),true);
 await page.locator('#toast button').click();
 await capture('saved');
 assert.equal(cfg.agents[0].model,'choose-with-codex');
 await page.locator('nav a[href="#agents"]').click();
 await page.locator('#agent-roster [data-role="ceo"]').click();
 assert.equal(await page.locator('#current-role-model').innerText(),'Choose a model');
 const team=page.locator('#planned-team-list details[data-team-id]').first();
 await team.locator(':scope > summary').click();
 const labels=await team.locator('.agent-model-label').allTextContents();
 assert.ok(labels.includes('Choose a model')&&labels.includes('gpt-live')&&labels.includes(docs.model));
 await team.getByRole('button',{name:'Details for CEO'}).click();
 assert.equal(await page.locator('#agent-info-fields dd').nth(1).innerText(),'Choose a model');
 await page.locator('#agent-info button').click();
 await page.getByRole('button',{name:'Edit Product Delivery Team',exact:true}).click();
 assert.match(await page.locator('#planned-team-members').innerText(),/Choose a model/);
 await page.locator('#planned-team-cancel').click();
 await page.locator('nav a[href="#configuration"]').click();
 assert.equal(plans.view(state,owner,cfg).agents.length,0);assert.equal(plans.view(state,owner,cfg).teams[0].directoryReady,true);
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'narrow layout overflow');
 cfg.agents=cfg.agents.filter(a=>a.role!=='checker');
 await page.locator('#refresh-team-templates').click();
 const unavailable=cards.nth(1);
 await unavailable.locator('.template-reason').waitFor();
 assert.ok(await unavailable.locator('button').isDisabled());
 assert.match(await unavailable.locator('.template-reason').innerText(),/independent/);
 await capture('unavailable');
 await page.setViewportSize({width:1366,height:820});
 await capture('unavailable-wide');
 canEdit=false;
 await page.locator('#refresh-team-templates').click();
 await page.locator('#team-templates-status').filter({hasText:'owner dashboard'}).waitFor();
 assert.equal(await cards.locator('button:enabled').count(),0);
 assert.equal(submissions,1);
 assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});