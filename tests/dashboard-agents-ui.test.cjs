'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
let chromium;
try{({chromium}=require('playwright'));}catch(error){
  if(process.env.MV_REQUIRE_PLAYWRIGHT==='1'||error.code!=='MODULE_NOT_FOUND')throw error;
}

const roles=['ceo','engineer','qa','notetaker'].map((role,index)=>({
  role,permissionProfile:role,harness:index===3?'opencode':'codex',
  model:index===3?'local/synthetic-long-model-for-agent-layout-review':'synthetic-'+role,
  capability:['delegate','edit','test','read'][index],
  capabilities:[['delegate'],['edit','read','test'],['test'],['read']][index],
  selectableCapabilities:index===1?['edit','read','test']:undefined,
  soloEnabled:role==='engineer',coreInstructions:'Core rules for '+role+'\n'+'x'.repeat(160),guidance:role==='ceo'?'Delegate by skill.':'',
  effort:'low',instructions:'Synthetic role instructions',mcpServers:{}
}));
const rosterAgents=roles.map(r=>({id:r.role,legacyRole:r.role,name:r.role==='ceo'?'CEO':r.role,
  model:r.model,runtime:r.harness,builtIn:true,requiredCapabilities:r.capabilities,...(r.role==="engineer"?{checks:[{capability:"edit",direct:{lastPass:false,latest:null},managed:{lastPass:false,latest:null},eligible:false,runtimeDiagnostics:{direct:{lastPass:true,latest:"passed"},managed:{lastPass:false,latest:"failed"}}}]}:{})}));
const plans={
  canEdit:true,canReviewTeam:true,revision:'fixture',roster:roles,rosterAgents,
  defaultTeam:{id:'default',enabled:true,name:'Default Team',coordinator:'ceo'},
  capabilities:['read','edit','test','delegate'].map((id,i)=>({id,label:['Read and report','Edit','Run checks','Delegate and collect'][i]})),
  agents:[{id:'docs',legacyRole:'notetaker',name:'Documentation reviewer',runtime:'opencode',model:'local/synthetic-long-model-for-agent-layout-review',
    instructions:'Review documentation.',requiredCapabilities:['read'],checks:[]}],
  teams:[
    {id:'research',directoryReady:true,name:'Research',agents:['ceo','docs'],mode:'delegating',coordinator:'ceo',dispatchReady:true},
    {id:'inspect',directoryReady:false,readOnlyReady:true,name:'Inspection team',agents:['ceo','docs'],mode:'delegating',coordinator:'ceo'},
    {id:'deliver',directoryReady:true,readOnlyReady:false,name:'Delivery team',agents:['ceo','docs'],mode:'delegating',coordinator:'ceo'},
    {id:'both',directoryReady:true,readOnlyReady:true,name:'Both modes team',agents:['ceo','docs'],mode:'delegating',coordinator:'ceo'},
    {id:'neither',directoryReady:false,readOnlyReady:false,name:'Unavailable team',agents:['ceo','docs'],mode:'delegating',coordinator:'ceo'},
    {id:'solo-old',directoryReady:true,readOnlyReady:true,name:'Previous solo',agents:['docs'],mode:'solo'},
    {id:'qa',name:'Release quality and integration checks',agents:['engineer','qa'],dispatchReady:false,dispatchReason:'A managed check is unavailable.'}
  ]
};

test('Agents shows teams, capabilities and review controls without changing the roster',{skip:!chromium&&'Requires Playwright'},async()=>{
  const browser=await chromium.launch(process.env.MV_BUNDLED_CHROMIUM==='1'?{}:{channel:'chrome'});
  try{
    const root=process.env.MV_TEST_DASHBOARD_DIR||path.join(__dirname,'../dashboard');
    const page=await browser.newPage();
    const errors=[],writes=[],changes=[],guidancePosts=[];
    let revision='fixture',blocked='';
    let canApply=true,submitted;
    const models=[{id:'synthetic-engineer'},{id:'next-model'}];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',dialog=>{errors.push('Native dialog');void dialog.dismiss();});
    page.setDefaultTimeout(5000);
    await page.route('**/*',route=>{
      const req=route.request(),p=new URL(req.url()).pathname;
      if(['/','/app.js','/style.css','/product.css','/inventory.js','/favicon.svg'].includes(p))
        return route.fulfill({path:path.join(root,p==='/'?'index.html':p)});
      if(req.method()!=='GET')writes.push(p);
      if(p==='/api/agent-teams'&&req.method()==='POST'){
        const change=req.postDataJSON();changes.push(change);
        plans.defaultTeam.enabled=change.enabled;plans.revision='rev'+changes.length;
      }
      if(p==='/api/agent-roster'){
        const body=req.postDataJSON();guidancePosts.push(body);
        if(blocked)return route.fulfill({status:409,json:{error:blocked}});
        roles.find(a=>a.role===body.role).guidance=body.guidance;
        revision='g'+guidancePosts.length;
        return route.fulfill({json:{changed:true,revision}});
      }
      if(p==='/api/role-settings'){
        submitted=req.postDataJSON();
        return route.fulfill({json:{revision:'saved',changed:true}});
      }
      const json={
        '/api/mcp-servers':{runtime:'codex',servers:[{name:'docs',enabled:false},...['multivision','herdr-session','multivision_ceo','MultiVision_Report','mvreport'].map(name=>({name,enabled:true}))]},
        '/api/config':{project:'demo',roles:[],canUseSettings:true},
        '/api/dashboard-preferences':{theme:'default',colorScheme:'system',presets:[],notifications:{},sources:[]},
        '/api/tasks':{tasks:[],folders:[]},
        '/api/ai-connections':{providers:[{id:'codex',name:'Codex',readiness:'ready',models,assignment:{roles:['engineer'],models}}]},
        '/api/roles':{agents:roles,opencodeModelRoles:['notetaker'],canManage:canApply,canApply,revision},
        '/api/agent-teams':plans
      }[p]||{};
      return route.fulfill({json});
    });
    const get=id=>page.locator('#'+id);
    const team=page.locator('details[data-team-id="research"]');
    for(const width of [1440,1024,360]){
      for(const scheme of ['light','dark']){
        await page.setViewportSize({width,height:900});
        await page.emulateMedia({colorScheme:scheme});
        await page.goto('http://fixture.invalid/?view=connections');
        await page.locator('nav a[href="#agents"]').click();
        await team.waitFor();
        for(const [id,label] of Object.entries({
          inspect:'Compatible with inspection only',deliver:'Compatible with delivery only',
          both:'Compatible with inspection and delivery',neither:'Unavailable for inspection and delivery',
          research:'Available for current-directory tasks',
          'solo-old':'Previous solo record. Unavailable for direct requests.'
        })) assert.equal(await page.locator(`details[data-team-id="${id}"] .team-folder-status`).first().textContent(),label);
        await get('agent-roster').locator('[data-role=engineer]').waitFor();
        await page.waitForFunction(value=>document.documentElement.dataset.scheme===value,scheme);
        const capture=async(name,anchor)=>{
          if(anchor)await anchor.evaluate(node=>node.scrollIntoView({block:'start'}));
          await page.screenshot({path:path.join(os.tmpdir(),'mv-agents-'+name+'-'+width+'-'+scheme+'.png')});
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' '+width);
        };
        assert.equal(await team.evaluate(d=>d.open),false);
        const engineer=get('agent-roster').locator('[data-role=engineer]');
        assert.equal(await engineer.locator('.agent-model-label').innerText(),'synthetic-engineer');
        assert.doesNotMatch(await engineer.innerText(),/Run checks/);
        const info=engineer.locator('..').getByRole('button',{name:/Details for/i});
        await info.click();
        const agentInfo=await get('agent-info').innerText();
        assert.match(agentInfo,/Edit, Read and report, Run checks/);
        assert.match(agentInfo,/Runtime diagnostic\s+Direct: Passed · Managed: Failed/);
        assert.match(agentInfo,/Configured agent verification\s+Direct: Not verified · Managed: Not verified · Not eligible/);
        assert.match(agentInfo,/do not verify this configured agent or grant capabilities/);
        assert.ok(await get('agent-info').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await page.keyboard.press('Escape');
        assert.ok(await info.evaluate(el=>el===document.activeElement));
        assert.ok(await team.locator('summary .muted').first().isVisible());
        await capture('roster');
        await team.locator('summary').first().focus();
        await page.keyboard.press('Enter');
        assert.equal(await team.locator('.team-member-row').count(),2);
        await capture('expanded',team);
        await team.getByRole('button',{name:'Edit CEO',exact:true}).click();
        assert.equal(await get('agent-guidance').inputValue(),'Delegate by skill.');
        assert.ok(await get('instructions').isHidden());
        await get('core-guidance').locator('summary').click();
        assert.equal(await get('instructions').textContent(),roles[0].coreInstructions);
        await get('guidance-editor').screenshot({path:path.join(os.tmpdir(),'mv109-guidance-'+width+'-'+scheme+'.png')});
        assert.ok(await get('guidance-editor').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await team.getByRole('button',{name:'Edit Documentation reviewer'}).click();
        assert.equal(await get('planned-agent-instructions').inputValue(),'Review documentation.');
        assert.equal(await get('role').inputValue(),'ceo');
        assert.equal(await get('agent-guidance').inputValue(),'Delegate by skill.');
        await get('planned-agent-cancel').click();
        await team.getByRole('button',{name:'Review read-only run'}).click();
        await get('planned-run-dialog').waitFor();
        await page.keyboard.press('Escape');
        await team.locator('summary').first().focus();
        await page.keyboard.press('Space');
        assert.equal(await team.evaluate(d=>d.open),false);
        await get('agent-roster').locator('[data-role=engineer]').click();
        await page.locator('#role-editor .agent-advanced > summary').click();
        const caps=get('agent-capabilities');
        await capture('editor',get('agent-capability-fieldset'));
        assert.equal(await get('role-settings-mode').isVisible(),false);
        await get('refresh-models').click();
        await get('models').locator('option[value=next-model]').waitFor({state:'attached'});
        await caps.locator('input[value=edit]').uncheck();
        await caps.locator('input[value=test]').uncheck();
        await caps.locator('input[value=test]').check();
        await get('models').selectOption('next-model');
        assert.equal(await caps.locator('input[value=edit]').isChecked(),false);
        assert.equal(await caps.locator('input[value=test]').isChecked(),true);
        assert.equal(await caps.locator('input[value=delegate]').isDisabled(),true);
        await get('apply-role').click();
        const dialog=get('shared-confirmation');
        await dialog.waitFor();
        assert.equal(await get('shared-confirmation-title').textContent(),'Update Engineer?');
        assert.deepEqual(await dialog.locator('tr th:first-child').allTextContents(),['Setting','Model','Capabilities']);
        assert.deepEqual(await dialog.locator('td').allTextContents(),['synthetic-engineer','next-model','Read and report, Edit files, Run checks','Read and report, Run checks']);
        assert.doesNotMatch(await dialog.innerText(),/organization.json|Effort|MCP|Permission profile/);
        assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
        await dialog.screenshot({path:path.join(os.tmpdir(),'mv-review-'+width+'-'+scheme+'.png')});
        await get('shared-confirmation-cancel').click();
        assert.equal(await caps.locator('input[value=read]').isChecked(),true);
        await caps.locator('input[value=read]').uncheck();
        assert.equal(await caps.locator('input[value=read]').isChecked(),false);
        await caps.locator('input[value=test]').uncheck();
        await get('apply-role').click();
        assert.match(await get('role-status').innerText(),/at least one capability/);
        await get('agent-roster').locator('[data-role=notetaker]').click();
        assert.equal(await caps.locator('input:enabled').count(),0);
        assert.match(await get('agent-capability-help').innerText(),/Only the model can change/);
        await get('agent-roster').locator('[data-role=ceo]').click();
        assert.equal(await caps.locator('input[value=delegate]').isChecked(),true);
        assert.equal(await caps.locator('input[value=delegate]').isDisabled(),true);
        await get('planned-team-list').getByRole('button',{name:'Edit Research'}).click();
        assert.equal(await get('planned-team-name').inputValue(),'Research');
        await get('planned-team-cancel').click();
        await get('planned-team-list').getByRole('button',{name:'Remove Research'}).click();
        await get('shared-confirmation').waitFor();await page.keyboard.press('Escape');
        assert.deepEqual(errors,[]);
        assert.deepEqual(writes,[]);
      }
    }
    // An edit-only assignment can be replaced by checks without silently retaining edit.
    roles[1].capabilities=['edit'];
    roles.push({...roles[1],role:'writer',displayName:'Custom Writer',directoryOnly:true});
    await page.reload();
    await get('agent-roster').locator('[data-role=engineer]').click();
    await get('refresh-models').click();
    await page.locator('#role-editor .agent-advanced > summary').click();
    await get('refresh-mcp').click();
    for(const name of ['multivision','herdr-session','multivision_ceo','MultiVision_Report','mvreport']){
      const protectedControl=get('mcp-'+name);
      await protectedControl.waitFor();
      assert.equal(await protectedControl.isDisabled(),true);
      assert.deepEqual(await protectedControl.locator('option').allTextContents(),['Managed internally']);
    }
    await get('mcp-docs').selectOption('true');
    assert.equal(await get('permission-profile').count(),0);
    assert.equal(await get('new-profile').count(),0);
    await get('role-editor').screenshot({path:path.join(os.tmpdir(),'mv111-agent-controls.png')});
    await get('apply-role').click();
    await get('shared-confirmation').waitFor();
    assert.deepEqual(await page.locator('.agent-changes td').allTextContents(),['Inherit','Enabled']);
    await get('shared-confirmation-cancel').click();
    await get('mcp-docs').selectOption('');
    await get('agent-capabilities').locator('input[value=edit]').uncheck();
    await get('agent-capabilities').locator('input[value=test]').check();
    await get('apply-role').click();
    await get('shared-confirmation').waitFor();
    assert.deepEqual(await page.locator('.agent-changes td').allTextContents(),['Edit files','Run checks']);
    assert.deepEqual(writes,[]);
    await get('shared-confirmation-accept').click();
    await get('toast').filter({hasText:'Engineer updated'}).waitFor();
    assert.equal(submitted.permissionProfile,'engineer');
    assert.deepEqual(submitted.capabilities,['test']);
    assert.deepEqual(writes,['/api/role-settings']);
    assert.deepEqual(errors,[]);
    const toggle=get('default-team-toggle');
    assert.doesNotMatch(await team.textContent(),/local Codex chat/);
    await toggle.click();await page.keyboard.press('Escape');assert.deepEqual(changes,[]);
    for(const enabled of [false,true]){
      await toggle.click();await get('shared-confirmation-accept').click();
      await get('toast').filter({hasText:enabled?'Default Team enabled':'Default Team disabled'}).waitFor();
      assert.equal(await get('default-team-disabled').isVisible(),!enabled);
      const members=get('agent-roster');
      assert.equal(await members.locator('.agent-remove').count(),0);
      assert.equal(await members.locator('.agent-edit').count(),4);
      assert.equal(await members.locator('.agent-info').count(),4);
      const shared=get('solo-roster').locator('li:has([data-role=engineer])');
      assert.equal(await shared.locator('.agent-remove').count(),0);
      assert.ok(await shared.locator('.agent-edit').isVisible());
      assert.ok(await shared.locator('.agent-info').isVisible());
      assert.ok(await get('solo-roster').getByRole('button',{name:'Remove Custom Writer',exact:true}).isEnabled());
      if(!enabled)await get('default-team').screenshot({path:path.join(os.tmpdir(),'mv109-disabled-team.png')});
      assert.deepEqual(changes.at(-1),{action:'set-default-team-enabled',id:'default',enabled,revision:enabled?'rev1':'fixture'});
      assert.equal(await toggle.getAttribute('aria-label'),enabled?'Disable Default Team':'Enable Default Team');
      assert.equal(await toggle.getAttribute('title'),await toggle.getAttribute('aria-label'));
      await page.locator('.default-folder').screenshot({path:path.join(os.tmpdir(),'mv111-default-'+enabled+'.png')});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    const input=get('agent-guidance'),save=get('save-guidance'),accept=get('shared-confirmation-accept');
    await get('agent-roster').locator('[data-role=ceo]').click();
    assert.equal(await get('models').inputValue(),'');
    await input.fill('Delegate by expertise.');
    await get('solo-roster').locator('[data-role=engineer]').click();
    assert.equal(await input.inputValue(),'');
    await get('agent-roster').locator('[data-role=ceo]').click();
    assert.equal(await input.inputValue(),'Delegate by expertise.');
    await save.click();await get('toast').filter({hasText:'Instructions saved'}).waitFor();
    assert.deepEqual(guidancePosts[0],{action:'set-guidance',role:'ceo',revision:'saved',guidance:'Delegate by expertise.'});
    await input.fill('   ');await save.click();await get('toast').filter({hasText:'Instructions cleared'}).waitFor();
    assert.deepEqual(guidancePosts[1],{action:'set-guidance',role:'ceo',revision:'g1',guidance:''});
    await get('solo-roster').locator('[data-role=engineer]').click();
    await input.fill('x'.repeat(1601));assert.equal((await input.inputValue()).length,1600);
    await get('discard-guidance').click();assert.ok(await save.isDisabled());
    await input.fill('Run focused tests.');
    blocked='Finish active tasks and release this agent before saving its custom instructions.';
    await save.click();await get('guidance-status').filter({hasText:'active task'}).waitFor();
    assert.match(await get('toast').innerText(),/active tasks and release this agent/);
    blocked='Agent settings changed. Reload and review again.';
    await save.click();await get('reload-guidance').waitFor();assert.ok(await save.isDisabled());
    revision='external';roles[1].guidance='Other changes';blocked='';
    await get('reload-guidance').click();await accept.click();
    await get('shared-confirmation-message').filter({hasText:'Other changes'}).waitFor();
    await accept.click();await page.waitForFunction(()=>!busy);
    assert.equal(await input.inputValue(),'Run focused tests.');
    await save.click();await get('toast').filter({hasText:'Instructions saved'}).waitFor();
    assert.deepEqual(guidancePosts[4],{action:'set-guidance',role:'engineer',revision:'external',guidance:'Run focused tests.'});
    assert.deepEqual(errors,[]);
    plans.canEdit=false;
    canApply=false;
    await page.reload();
    await get('role-settings-mode').filter({hasText:'Read-only preview'}).waitFor();
    assert.ok(await toggle.isHidden());
    assert.ok(await save.isHidden());assert.ok(await input.evaluate(el=>el.readOnly));
    assert.equal(await get('apply-role').isVisible(),false);
    assert.equal(await get('agent-capabilities').locator('input:enabled').count(),0);
  }finally{await browser.close();}
});
