'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const app = fs.readFileSync(path.join(__dirname, '../dashboard/app.js'), 'utf8');
const section = (start, end) => {
 const from = app.indexOf(start);
 const to = app.indexOf(end, from);
 assert.ok(from >= 0 && to > from);
 return app.slice(from, to);
};

test('activity separates actual participants from unused roles and recorded work from live work',()=>{
 const activity=vm.runInNewContext(section('function activityModel(', 'function renderTaskActivity(')+'\nactivityModel');
 const task={monitoring:{active:true,roles:[{role:'engineer',recorded_status:'working'},{role:'qa',allocation:'reserved'}]},
  milestones:{rows:[{role:'engineer',status:'running'},{role:'qa',status:'pending'},{role:'cto',status:'excluded'},
   {role:'owner',status:'pending'},{role:'orchestrator',status:'blocked'}]}};
 const recorded=activity(task);
 assert.equal(recorded.agents.length,1);
 assert.equal(recorded.agents[0].workingNow,false);
 assert.equal(recorded.milestones.map(x=>x.role).join(','),'engineer,owner,orchestrator');
 task.monitoring.live={status:'observed',agents:[{role:'engineer',live_status:'working'},{role:'qa',live_status:'unallocated'}]};
 assert.equal(activity(task).agents[0].workingNow,true);
 task.monitoring.active=false;
 assert.equal(activity(task).agents[0].workingNow,false);
 assert.equal(task.milestones.rows.length,5);
});

test('task titles keep the first short topic and leave the original message intact',()=>{
 const title=vm.runInNewContext(section('function taskTitle(', 'function activityModel(')+'\ntaskTitle');
 assert.equal(title('Refresh the website. Add a gradient and a new navigation bar.'),'Refresh the website.');
 assert.ok(title('long '.repeat(100)).length<=64);
});

test('a dashboard action attempted while busy gives visible feedback', async () => {
 const message = {textContent: ''};
 const context = vm.createContext({
  notify(title){message.textContent=title;},
  busy: false, settings: {ceoBrokerApprovals:{canChange:true}},
  document: {querySelectorAll:()=>buttons},
  get: id => id === 'message' ? message : null,
  updateWorkflowActions() {},
  syncApprovalControls() {for(const button of buttons)button.disabled=context.busy;}
 });
 const run = vm.runInContext(section('let rolesLoadPending', 'function route(') + '\nrun', context);
 let finish;
 const buttons=[{},{}];
 const pending = run(() => new Promise(resolve => { finish = resolve; }));
 assert.ok(buttons.every(b=>b.disabled===true));
 await run(() => assert.fail('actions must stay serialized'));
 assert.match(message.textContent, /another dashboard action is running/i);
 finish();
 await pending;
 assert.ok(buttons.every(b=>b.disabled===false));
});

function recoveryFixture({review,apply,refresh}) {
 const element=()=>({children:[],textContent:'',hidden:false,classList:{add(){}},dataset:{},
  querySelectorAll:()=>[],querySelector:()=>element(),getAttribute:()=>'',removeAttribute(){},
  append(...children){this.children.push(...children);},replaceChildren(){this.children=[];},
  addEventListener(){},setAttribute(){},focus(){this.focused=true;}});
 const status=element(),list=element(),bulk=element(),buttons=[],routes=[],confirms=[],notices=[];
 const context=vm.createContext({
  get:id=>id==='team-recovery-status'?status:id==='team-recovery-list'?list:id==='resource-state'?bulk:element(),
  resourceInventory:null,renderTargetDetails(){},document:{createElement:element,addEventListener(){},hidden:true},AbortController,setTimeout:()=>0,clearTimeout(){},iconManagementButton:(_label,_icon,handler)=>(buttons.push(handler),element()),
  notify:(...args)=>notices.push(args),uiButton:element,canShowHerdr:()=>true,run:action=>action(),
  confirmReview:async message=>(confirms.push(message),true),
  settingsPost:async(route,input)=>{routes.push([route,input]);return route.endsWith('-review')?review:apply;},
  read:async route=>{assert.equal(route,'/api/resource-inventory');return {sessions:[],missing:[],partial:false,checkedAt:new Date().toISOString(),verifiedAt:new Date().toISOString(),review:{workspaces:[],...await refresh(route)}};}
 });
 const code=section('async function reviewManagement','function iconManagementButton')+
  fs.readFileSync(path.join(__dirname,'../dashboard/inventory.js'),'utf8');
 const functions=vm.runInContext(code,context);context.document.hidden=false;
 return {status,list,buttons,routes,confirms,notices,functions,bulk};
}

test('a successful owner team apply remains visible when refresh fails',async()=>{
 let reads=0;
 const fixture=recoveryFixture({
  review:{review:'review-1',eligible:[{id:'fixture',action:'release'}],blocked:[]},
  apply:{results:[{team:'fixture',state:'released'}]},
  refresh:async()=>{if(reads++)throw Error('Fixture connection lost');return {teams:[{team:'fixture',folder:'Fixture'}]};}
 });
 await fixture.functions.refreshInventory();
 await fixture.buttons[0]();
 assert.deepEqual(fixture.notices[0].slice(0,2),['Team released','error']);
 assert.match(fixture.notices[0][2],/Fixture/);
 assert.match(fixture.bulk.textContent,/Fixture connection lost/);
 assert.equal(fixture.confirms.length,1);
 assert.equal(fixture.routes[1][0],'/api/owner-management-apply');
 assert.equal(fixture.routes[1][1].review,'review-1');
});

test('blocked owner team review marks the matching row without confirmation or apply',async()=>{
 const fixture=recoveryFixture({
  review:{eligible:[],blocked:[{team:'b',reason:'Worker exit could not be verified'}]},
  refresh:async()=>({teams:[{folder:'Fixture',team:'a'},{folder:'Fixture',team:'b'}]})
 });
 const rowText=node=>[node.textContent,...(node.children??[]).map(rowText)].filter(Boolean).join(' ');
 await fixture.functions.refreshInventory();
 await fixture.buttons[1]();
 assert.deepEqual(fixture.routes.map(([route])=>route),['/api/owner-management-review']);
 assert.equal(fixture.confirms.length,0);
 assert.doesNotMatch(rowText(fixture.list.children[0]),/Blocked/);
 assert.match(rowText(fixture.list.children[1]),/Team ID b.*Blocked: Worker exit could not be verified/);
 assert.equal(fixture.notices[0][0],'No eligible teams');
});

test('mixed team review preserves blocked reasons after applying eligible actions',async()=>{
 const fixture=recoveryFixture({
  review:{review:'review-mixed',eligible:[{id:'a',action:'stop'}],blocked:[{team:'b',reason:'Pending work'}]},
  apply:{results:[{team:'a',state:'stop requested'}]},
  refresh:async()=>({teams:[{folder:'Fixture',team:'a'},{folder:'Fixture',team:'b'}]})
 });
 const rowText=node=>[node.textContent,...(node.children??[]).map(rowText)].filter(Boolean).join(' ');
 await fixture.functions.refreshInventory();
 await fixture.functions.performTeamClose(['a','b']);
 assert.match(fixture.notices[0][2],/stop requested/);
 assert.match(rowText(fixture.list.children[1]),/Blocked: Pending work/);
 assert.match(fixture.confirms[0],/Pending work/);
});
test('closed team uses the folder label and keeps opaque recovery IDs out of notifications',async()=>{
 const team='7e97a38c90',fixture=recoveryFixture({
  review:{review:'release',eligible:[{id:team,action:'release'}],blocked:[]},
  apply:{results:[{team,state:'closed'}]},refresh:async()=>({teams:[{team,folder:'C:/Synthetic/Release notes'}]})
 });
 await fixture.functions.refreshInventory();
 await fixture.buttons[0]();
 assert.deepEqual(fixture.notices,[['Team released','success','Release notes']]);
 assert.doesNotMatch(fixture.status.textContent,/closed|7e97a38c90/);
});

test('history joins only identical pending scope reads, and invalidation fences late results',async()=>{
 const calls=[];
 const source=section('async function read(url, options)','let rolesLoadPending')+
   section('let historyRequest=','async function loadTaskHistory')+
   '\n({read,readHistory,invalidateTaskHistory})';
 const api=vm.runInNewContext(source,{URLSearchParams,ownerKey:'fixture',resetComplete:false,
   fetch:(url,options)=>new Promise(finish=>calls.push({url,options,reply:value=>finish({ok:true,json:async()=>value})}))});
 const a=api.readHistory(false,''),archived=api.readHistory(true,''),folder=api.readHistory(false,'a / b');
 assert.equal(api.readHistory(false,''),a);
 assert.deepEqual(calls.map(r=>r.url),['/api/tasks','/api/tasks?archived=1','/api/tasks?folder=a+%2F+b']);
 assert.ok(calls.every(r=>r.options.headers['X-MultiVision-Owner']==='fixture'));
 api.invalidateTaskHistory();
 const fresh=api.readHistory(false,'');
 assert.notEqual(fresh,a);
 calls[0].reply('old');await a;
 assert.equal(api.readHistory(false,''),fresh,'an older response must not remove its replacement');
 calls[1].reply('archived');calls[2].reply('folder');calls[3].reply('new');
 assert.deepEqual(await Promise.all([archived,folder,fresh]),['archived','folder','new']);
 const later=api.readHistory(false,'');
 assert.notEqual(later,fresh,'a completed read is never a cache');
 const post=api.read('/api/tasks',{method:'POST'});
 calls[5].reply('queued');await post;
 const after=api.readHistory(false,'');
 assert.notEqual(after,later,'a new task cannot reuse a pre-submit snapshot');
 calls[4].reply('previous');calls[6].reply('updated');await Promise.all([later,after]);
});
