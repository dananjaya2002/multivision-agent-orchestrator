'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
let chromium;try{({chromium}=require('playwright'));}catch(e){if(process.env.MV_REQUIRE_PLAYWRIGHT==='1')throw e;}
test('reviewed workflow progress remains distinct from verified completion and owner recovery on desktop and mobile',{skip:!chromium&&'Requires Playwright'},async()=>{
 const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(5000);
  const errors=[],mutations=[];page.on('pageerror',e=>errors.push(e.message));
  let offline=false;
  await page.addInitScript(()=>{const original=window.setInterval;window.setInterval=(fn,delay,...args)=>{if(delay===10000){window.tickReviewedWorkflow=fn;return 0;}return original(fn,delay,...args);};});
  const taskId='0000000001',normalId='0000000002',stepGoal='Implement the reviewed feature <script>not executable</script>';
  const summary={schema:1,plan_fingerprint:'a'.repeat(64),revision:4,status:'needs_attention',graph_status:'needs_attention',total_steps:3,completed_steps:1,active_attempts:1,completion_verified:false,cleanup_pending:true,requires_owner_review:true,recovery_status:'inspect_existing_assignment'};
  let workflow={...summary,steps:[
   {id:'read',goal:'Inspect approved source',capability:'read',depends_on:[],eligible_agents:[{id:'reader',name:'Researcher'}],status:'succeeded',agent_name:'Researcher',agent_id:'reader',attempt_id:'a'.repeat(24),assignment_id:'b'.repeat(24),reason:null},
   {id:'edit',goal:stepGoal,capability:'edit',depends_on:['read'],eligible_agents:[{id:'editor',name:'Engineer'}],status:'uncertain',agent_name:'Engineer',agent_id:'editor',attempt_id:'c'.repeat(24),assignment_id:'d'.repeat(24),reason:'Delivery is uncertain. Inspect the existing assignment; never resend.'},
   {id:'check',goal:'Verify the result independently',capability:'test',depends_on:['edit'],eligible_agents:[{id:'checker',name:'Verifier'}],status:'waiting',agent_id:null,agent_name:null,attempt_id:null,assignment_id:null,reason:null}
  ],notice:'Interrupted workflow: inspect the exact saved assignment and native resources; do not resend or release unverified work.'};
  const ui=require('../dashboard/configuration.cjs'),store={dashboardPreferences:{fixture:{theme:'default',notifications:{attention:true,failed:false,completed:true},presets:[]}}};
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(['/','/app.js','/style.css','/inventory.js','/product.css','/favicon.svg'].includes(p))return route.fulfill({path:path.join(__dirname,'../dashboard',p==='/'?'index.html':p.slice(1))});
   if(req.method()!=='GET'&&p!=='/api/dashboard-preferences')mutations.push([req.method(),p]);
   let data={};
   if(p==='/api/config')data={project:'demo',canOpenHerdr:false,historyOnly:true,allProjectHistory:true,canSubmit:false,canArchiveTasks:true,canUseSettings:true,roles:[]};
   if(p==='/api/dashboard-preferences')data=ui.view(store,'fixture',{agents:[]});
   const row={task_id:taskId,project:'demo',project_label:'Demo',status:'needs_attention',goal_preview:'Reviewed workflow',created_at:'2026-01-01T10:00:00Z',can_archive:true,workflow_summary:{...summary}};
   const ordinary={...row,task_id:normalId,status:'completed',goal_preview:'Ordinary task'};delete ordinary.workflow_summary;
   if(p==='/api/tasks')data={tasks:[row,ordinary],total:2,summary:{started:2,in_progress:0,queued:0,completed:1,failed:0,needs_attention:1},folders:[]};
   if(/^\/api\/tasks\/\d{10}$/.test(p)){
    const current=p.endsWith(taskId),item=current?row:ordinary; if(current&&offline)return route.fulfill({status:503,json:{error:'Fixture temporarily unavailable'}});
    data={task_id:item.task_id,state:item.status,created_at:item.created_at,dashboard:{goal:item.goal_preview,project_label:item.project_label,can_archive:true,in_project:false},monitoring:{active:current,timeline:{events:[]}},...(current?{workflow}:{})};
   }
   return route.fulfill({json:data});
  });
  await page.goto('http://fixture.invalid/#workflow');
  await page.locator('nav a[href="#workflow"]').click();
  const row=page.locator('#tasks button[data-id="'+taskId+'"]');await row.waitFor();
  assert.match(await row.innerText(),/1\s*(?:\/|of)\s*3/i);
  await row.click();const card=page.locator('#reviewed-workflow');await card.waitFor();
  const initial=await card.innerText();assert.match(initial,/1\s*(?:\/|of)\s*3/i);assert.match(initial,/uncertain/i);assert.match(initial,/do not resend|never resend/i);assert.match(initial,/Engineer/);assert.match(initial,/Inspect approved source/);assert.ok(initial.includes(stepGoal));assert.equal(await card.locator('script').count(),0);
  assert.match(initial,/review/i);assert.equal(await card.getByRole('button').count(),0);
  assert.match(await page.locator('#task-overview-next').innerText(),/inspect/i);assert.doesNotMatch(await page.locator('#task-overview-next').innerText(),/retry|trying again/i);assert.match(await card.locator('.task-state[data-tone=complete]').innerText(),/succeeded/i);assert.match(await card.locator('.task-state[data-tone=attention]').innerText(),/uncertain/i);assert.ok(!initial.includes(summary.plan_fingerprint));
  assert.match(await row.getAttribute('aria-label'),/1\s*(?:\/|of)\s*3/i);
  await page.locator('#activity-tab').focus();
  const focused=await page.evaluate(()=>document.activeElement.id);
  const tick=async()=>{const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/tasks/'+taskId);await page.evaluate(()=>window.tickReviewedWorkflow());await response;};
  offline=true;await tick();assert.match(await card.innerText(),/uncertain/i);assert.match(await card.innerText(),/do not resend|never resend/i);
  offline=false;await tick();assert.match(await card.innerText(),/uncertain/i);assert.equal(await page.evaluate(()=>document.activeElement.id),focused);
  for(const width of [320,360,1024,1440])for(const scheme of ['light','dark']){
   await page.setViewportSize({width,height:800});await page.emulateMedia({colorScheme:scheme});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   if(process.env.MV_REVIEWED_WORKFLOW_SCREENSHOT_DIR && [360,1440].includes(width))await page.screenshot({path:path.join(process.env.MV_REVIEWED_WORKFLOW_SCREENSHOT_DIR,'workflow-'+width+'-'+scheme+'.png'),fullPage:true});
  }
  await page.setViewportSize({width:1440,height:900});
  await page.locator('#tasks button[data-id="'+normalId+'"]').click();await card.waitFor({state:'hidden'});
  workflow={...workflow,status:'awaiting_final_verification',graph_status:'completed',completed_steps:3,active_attempts:0,cleanup_pending:false,requires_owner_review:false,recovery_status:null,notice:null,steps:workflow.steps.map(s=>({...s,status:'succeeded',reason:null}))};
  await row.click();await card.waitFor();assert.match(await card.innerText(),/final verification|awaiting verification|verification pending/i);
  await page.locator('#tasks button[data-id="'+normalId+'"]').click();
  workflow={...workflow,status:'completed',completion_verified:true};
  await row.click();await card.waitFor();assert.match(await card.innerText(),/verified/i); assert.match(await row.innerText(),/3\s*(?:\/|of)\s*3/i);
  assert.deepEqual(errors,[]);assert.deepEqual(mutations,[]);
 }finally{await browser.close();}
});