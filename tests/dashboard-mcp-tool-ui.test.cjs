'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
let chromium;try{({chromium}=require('playwright'));}catch(error){if(process.env.MV_REQUIRE_PLAYWRIGHT==='1'||error.code!=='MODULE_NOT_FOUND')throw error;}
test('reviewed MCP tool UI explicitly approves transport, exact tools and zero; preserves unrelated drafts',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try {
  const page=await browser.newPage({viewport:{width:360,height:900}}),errors=[],posts=[];
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6000);
  const root=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard');
  let revision='fixture',expired=false;
  const roles=[
   {role:'ceo',harness:'codex',permissionProfile:'ceo',capability:'delegate',capabilities:['delegate'],model:'synthetic-ceo',effort:'low',instructions:'Coordinator',mcpServers:{}},
   {role:'engineer',harness:'codex',permissionProfile:'engineer',capability:'edit',capabilities:['edit'],selectableCapabilities:['read','edit','test'],model:'synthetic-engineer',effort:'low',instructions:'Engineer',mcpSelectionOnly:true,appsEnabled:false,mcpServers:{fixture:true,MultiVision_Report:false}}
  ];
  const models=[{id:'synthetic-engineer'},{id:'next-model'}],tools=[{name:'lookup',descriptorFingerprint:'a'.repeat(64),description:'<img src=x onerror=alert(1)> '+('longdescription'.repeat(20))},{name:'unselected',descriptorFingerprint:'b'.repeat(64),description:'Unselected tool'}];
  const inventory=[{name:'fixture',enabled:true},{name:'broad',enabled:true},{name:'MVScope_reserved',enabled:true},{name:'MultiVision_Report',enabled:true}];
  await page.route('**/*',async route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
   if(p==='/api/mcp-tool-review'){
    const body=req.postDataJSON();posts.push(body);
    if(body.action==='prepare')return route.fulfill({json:{review:'transport-token',stage:'transport',role:body.role,server:body.server,checkout:'C:/synthetic/'+('very-long-directory-name/'.repeat(8)),transport:{command:'C:/synthetic/'+('longname'.repeat(10))+'/node.exe',args:['C:/synthetic/server.cjs'],cwd:'C:/synthetic',commandSha256:'c'.repeat(64),scriptSha256:'d'.repeat(64)}}});
    if(body.action==='catalog')return expired?route.fulfill({status:409,json:{error:'Review expired'}}):route.fulfill({json:{review:'catalog-token',stage:'catalog',role:'engineer',server:'fixture',catalogFingerprint:'e'.repeat(64),tools}});
    if(body.action==='apply'){revision='scope-'+posts.length;roles[1].mcpToolSelection={server:'fixture',checkout:'C:/synthetic',catalogFingerprint:'e'.repeat(64),tools:tools.filter(t=>body.tools.includes(t.name))};roles[1].mcpServers={...(body.tools.length?{fixture:true}:{}),MultiVision_Report:false};return route.fulfill({json:{changed:true,revision}});}
   }
   if(p==='/api/role-settings'){const body=req.postDataJSON();posts.push({ordinary:body});revision='ordinary-saved';return route.fulfill({json:{revision,changed:true}});}
   const data={'/api/mcp-servers':{runtime:'codex',servers:inventory},'/api/config':{project:'demo',roles:[],canUseSettings:true},'/api/dashboard-preferences':{theme:'default',colorScheme:'system',presets:[],notifications:{},sources:[]},'/api/tasks':{tasks:[],folders:[]},'/api/ai-connections':{providers:[{id:'codex',name:'Codex',readiness:'ready',models,assignment:{roles:['engineer'],models}}]},'/api/roles':{agents:roles,useModelOverrides:true,canManage:true,canApply:true,revision},'/api/agent-teams':{canEdit:true,revision:'team',roster:roles,rosterAgents:roles.map(r=>({id:r.role,legacyRole:r.role,name:r.role,model:r.model,runtime:r.harness,builtIn:true,requiredCapabilities:r.capabilities})),defaultTeam:{id:'default',enabled:true,name:'Default Team',coordinator:'ceo'},agents:[],teams:[]}}[p]||{};
   return route.fulfill({json:data});
  });
  const get=id=>page.locator('#'+id),button=name=>page.getByRole('button',{name,exact:true});
  await page.goto('http://fixture.invalid/?view=agents');await page.locator('nav a[href="#agents"]').click();
  await get('agent-roster').locator('[data-role=engineer]').click();await get('refresh-models').click();
  await page.locator('#role-editor .agent-advanced > summary').click();await get('refresh-mcp').click();
  await get('models').selectOption('next-model');
  const prepare=button('Review server transport');await prepare.waitFor();
  assert.equal(await get('mcp-MVScope_reserved').isDisabled(),true);
  const server=page.getByRole('combobox',{name:'Server to review'});assert.deepEqual(await server.locator('option').allTextContents(),['fixture']);
  const noOverflow=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'page overflow');
  await prepare.click();await button('Start reviewed server and inspect tools').waitFor();await noOverflow();
  assert.deepEqual(posts.map(p=>p.action),['prepare']);
  await button('Cancel').click();assert.equal(posts.length,1);
  await prepare.click();await button('Start reviewed server and inspect tools').waitFor();expired=true;
  await button('Start reviewed server and inspect tools').click();await page.getByText('Review expired',{exact:true}).waitFor();assert.deepEqual(posts.map(p=>p.action),['prepare','prepare','catalog']);expired=false;
  await prepare.click();await button('Start reviewed server and inspect tools').click();await button('Apply reviewed tools').waitFor();
  assert.equal(await page.locator('#mcp-assignments img').count(),0);
  await noOverflow();
  await page.locator('#mcp-assignments input[value=lookup]').check();await button('Apply reviewed tools').click();
  await get('shared-confirmation').waitFor();await get('shared-confirmation-cancel').click();
  assert.equal(posts.filter(p=>p.action==='apply').length,0);
  await button('Apply reviewed tools').click();await get('shared-confirmation-accept').click();
  await page.getByText(/Saved tool scope: fixture/).waitFor();
  assert.deepEqual(posts.filter(p=>p.action==='apply').at(-1).tools,['lookup']);
  assert.equal(await get('mcp-fixture').isDisabled(),true);assert.equal(await get('mcp-fixture').inputValue(),'true');
  assert.equal(await get('mcp-broad').isDisabled(),true);assert.equal(await get('mcp-broad').inputValue(),'false');
  assert.equal(await get('models').inputValue(),'next-model');
  await page.setViewportSize({width:1440,height:900});await noOverflow();
  await prepare.click();await button('Start reviewed server and inspect tools').click();await button('Apply reviewed tools').click();await get('shared-confirmation-accept').click();
  await page.getByText(/Saved tool scope: fixture.*No tools/).waitFor();assert.deepEqual(posts.filter(p=>p.action==='apply').at(-1).tools,[]);
  assert.equal(await get('mcp-fixture').inputValue(),'false');
  assert.equal(await get('models').inputValue(),'next-model');await get('apply-role').click();await get('shared-confirmation-accept').click();
  await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('Engineer updated'));
  const ordinary=posts.find(p=>p.ordinary).ordinary;
  assert.equal(ordinary.model,'next-model');for(const field of ['mcpOverrides','selectedMcpServers','mcpServers','mcpToolSelection'])assert.equal(Object.hasOwn(ordinary,field),false);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
