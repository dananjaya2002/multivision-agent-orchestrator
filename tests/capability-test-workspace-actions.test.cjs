'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path'),os=require('node:os');
const {create}=require('../dashboard/connections/test-workspace-actions.cjs');
const native=require('../src/setup/capability-test-workspace.cjs'),auth=require('../src/client-auth.cjs');
function fixture(t){const temp=fs.realpathSync.native(os.tmpdir()),root=p.join(temp,'mv-test-workspace-route-'+require('node:crypto').randomBytes(8).toString('hex'));if(process.platform==='win32')auth.createPrivateWindowsDirectory(root);else fs.mkdirSync(root,{mode:0o700});t.after(()=>{if(p.dirname(root)===temp&&/^mv-test-workspace-route-[a-f0-9]{16}$/.test(p.basename(root))&&fs.realpathSync.native(root)===root)fs.rmSync(root,{recursive:true,force:true})});return root;}
test('owner review creates only exact fixture, is one-time and rejects path injection',async t=>{
 const data=fixture(t),owner='owner-one',c=create({data,platform:'win32',terminal:{openNativeReview:async()=>({opened:false,reason:'Unavailable'})}});
 const start=await c.view(owner);assert.equal(start.workspace.status,'missing');assert.equal(start.canCreate,true);
 await assert.rejects(()=>c.action(owner,{action:'review-create',path:p.join(data,'foreign')}),/arbitrary paths/);
 const {review}=await c.action(owner,{action:'review-create'});
 assert.deepEqual(review.fixtures,['probe.txt','check-fixture.cjs']);
 assert.equal(fs.existsSync(review.path),false);
 await assert.rejects(()=>c.action('owner-two',{action:'apply',reviewId:review.id}),/Review the workspace/);
 const done=await c.action(owner,{action:'apply',reviewId:review.id});
 assert.equal(done.workspace.status,'approved');assert.equal(done.workspace.path,review.path);assert.equal(done.workspace.canOpenNativeReview,true);
 assert.deepEqual(fs.readdirSync(review.path).sort(),['check-fixture.cjs','probe.txt']);
 assert.equal((await c.view('owner-two')).workspace.path,undefined);
 await assert.rejects(()=>c.action(owner,{action:'apply',reviewId:review.id}),/Review the workspace/);
});
test('native review receives only exact owned identity and fixed runtime, no task or implicit trust',async t=>{
 const data=fixture(t),owner='owner-one',calls=[];
 const c=create({data,platform:'win32',terminal:{openNativeReview:async x=>{calls.push(x);return {opened:false,reason:'Native terminal unavailable',manualCommand:'codex'}}}});
 await assert.rejects(()=>c.action(owner,{action:'open-native-review',runtime:'codex'}),/Create and review/);
 const {review}=await c.action(owner,{action:'review-create'});await c.action(owner,{action:'apply',reviewId:review.id});
 await assert.rejects(()=>c.action(owner,{action:'open-native-review',runtime:'codex',path:'C:\\foreign'}),/Choose Codex/);
 await assert.rejects(()=>c.action(owner,{action:'open-native-review',runtime:'cmd'}),/Choose Codex/);
 const res=await c.action(owner,{action:'open-native-review',runtime:'codex'});
 assert.equal(res.nativeReview.opened,false);assert.equal(res.nativeReview.manualCommand,'codex');assert.equal(res.workspace.status,'approved');
 assert.deepEqual(Object.keys(calls[0]).sort(),['runtime','workspaceIdentity']);assert.equal(calls[0].workspaceIdentity.path,review.path);
 assert.equal(res.workspace.canOpenTerminal,false);await assert.rejects(()=>c.action(owner,{action:'open-terminal'}),/No verified pending/);
});
test('reset requires verified idle even when exact fixture has expected edited bytes',async t=>{
 const data=fixture(t),owner='owner-one';let idle=false;
 const c=create({data,verifyIdle:async()=>idle});
 const {review}=await c.action(owner,{action:'review-create'});await c.action(owner,{action:'apply',reviewId:review.id});
 const f=p.join(review.path,'probe.txt');fs.writeFileSync(f,'Feature status: ready\n');
 const reset=(await c.action(owner,{action:'review-reset'})).review;
 await assert.rejects(()=>c.action(owner,{action:'apply',reviewId:reset.id}),/idle/);
 assert.equal(fs.readFileSync(f,'utf8'),'Feature status: ready\n');
 idle=true;const next=(await c.action(owner,{action:'review-reset'})).review;
 await c.action(owner,{action:'apply',reviewId:next.id});assert.equal(fs.readFileSync(f,'utf8'),'Feature status: draft\n');
});
test('native blocked terminal needs a verified server-owned binding at action time',async t=>{
 const data=fixture(t),owner='owner-one';let context=null,openCount=0,verified=true;
 const c=create({data,platform:'win32',terminalContext:async()=>context,terminal:{
  status:async ctx=>({state:verified&&ctx.id==='owned'?'waiting_for_owner':'unavailable',reason:'Native trust required.',canOpenTerminal:verified}),
  openTerminal:async ctx=>{assert.equal(ctx.id,'owned');openCount++;return {opened:true,reason:'Focused existing exact pane'};}
 }});
 const {review}=await c.action(owner,{action:'review-create'});await c.action(owner,{action:'apply',reviewId:review.id});
 assert.equal((await c.view(owner)).workspace.canOpenTerminal,false);
 context={id:'owned'};assert.equal((await c.view(owner)).workspace.status,'blocked');
 await assert.rejects(()=>c.action(owner,{action:'open-terminal',paneId:'foreign'}),/does not accept/);
 verified=false;await assert.rejects(()=>c.action(owner,{action:'open-terminal'}),/no longer verified/);assert.equal(openCount,0);
 verified=true;assert.equal((await c.action(owner,{action:'open-terminal'})).terminal.opened,true);assert.equal(openCount,1);
});


test('isolated terminal action refuses the wrong owner, expired run, and injected path',async t=>{
 const data=fixture(t),owner='owner-one',run='abcabc0123',calls=[];
 let active=true;
 const c=create({data,platform:'win32',managedTerminal:{
  status:who=>who===owner&&active?{runId:run}:null,
  open:async(...args)=>{calls.push(args);return {opened:true,reason:'Exact isolated terminal'};}
 }});
 const {review}=await c.action(owner,{action:'review-create'});
 await c.action(owner,{action:'apply',reviewId:review.id});
 assert.deepEqual((await c.view(owner)).managedTerminal,{runId:run});
 assert.equal((await c.view('foreign')).managedTerminal,undefined);
 await assert.rejects(()=>c.action(owner,{action:'open-managed-test-terminal',runId:run,path:'C:\\Default'}),/does not accept terminal arguments/);
 await assert.rejects(()=>c.action(owner,{action:'open-managed-test-terminal',runId:'aaaaaa0123'}),/no longer verified/);
 await assert.rejects(()=>c.action('foreign',{action:'open-managed-test-terminal',runId:run}),/no longer verified/);
 assert.deepEqual(calls,[]);
 const result=await c.action(owner,{action:'open-managed-test-terminal',runId:run});
 assert.equal(result.managedTerminalAction.opened,true);
 assert.deepEqual(calls,[[owner,run]]);
 active=false;
 await assert.rejects(()=>c.action(owner,{action:'open-managed-test-terminal',runId:run}),/no longer verified/);
 assert.deepEqual(calls,[[owner,run]]);
});

test('active batch prevents separate native review and stale fixture reset without hiding approved status',async t=>{
 const data=fixture(t),owner='owner-one';let running=false;
 const c=create({data,platform:'win32',batchActive:()=>running,verifyIdle:async()=>true,
  terminal:{openNativeReview:async()=>assert.fail('Must not start a new chat')}});
 const {review}=await c.action(owner,{action:'review-create'});await c.action(owner,{action:'apply',reviewId:review.id});
 fs.writeFileSync(p.join(review.path,'probe.txt'),'Feature status: ready\n');
 const reset=await c.action(owner,{action:'review-reset'});running=true;
 const state=await c.view(owner);assert.equal(state.workspace.status,'approved');assert.equal(state.workspace.canReset,false);
 assert.equal(state.workspace.canOpenNativeReview,false);
 await assert.rejects(()=>c.action(owner,{action:'open-native-review',runtime:'codex'}),/in use/);
 await assert.rejects(()=>c.action(owner,{action:'apply',reviewId:reset.review.id}),/in use/);
 running=false;assert.equal((await c.view(owner)).workspace.canReset,true);
});
