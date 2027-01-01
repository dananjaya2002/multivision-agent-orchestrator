#!/usr/bin/env node
'use strict';
const readline=require('node:readline');
const c=require('./common.cjs');
const m=require('./manager.cjs');
const runner=require('./runner.cjs');
const usage=()=>`MultiVision for Windows (multivision)
  multivision                         First-run setup, then open the dashboard
  help | --help
  --version [--json]                   Show the application version

Getting started
  init [--check]                       Guided Herdr and Codex setup
  project init KEY [PROJECT_DIR]       Set up one project (directory must be absolute)
  start [PROJECT]                      Start or reuse a private background dashboard (Windows)
  status [--json]                     Show registered background dashboard status
  stop [INSTANCE_ID]                   Stop one verified dashboard; optionally stop its Herdr server
  dashboard [--foreground] [PROJECT]   Open/reuse the dashboard without starting Herdr
  dashboard preview [PROJECT]          Inspect without saving or submitting tasks

Connections and diagnostics
  connections [PROJECT]              Open the Connections dashboard view
  connections --status [--json]       Show basic terminal connection status
  role-tests [PROJECT]               Open the Role Compatibility dashboard view
  role-tests --status [--json]        Show recorded compatibility results
  ceo-rehearsal --run                Run the local OpenCode coordination check
  compatibility codex prepare        Prepare a separate managed Codex test login
  setup status [--json | --text]      Show integration status
  setup blockers [--json | --text]    Explain recorded setup/removal blockers
  setup connect [--apply]             Review or connect only MultiVision in Codex
  setup disconnect [--apply]          Review or remove only MultiVision in Codex
  setup register-folder KEY [--apply] Register the current empty folder without Git
  setup opencode                      Prepare an isolated local OpenCode demo
  doctor | preflight [--json | --text]

Tasks and sessions
  task list [--json]                   Discover exact saved owner task IDs
  task status TASK_ID [--json]         Inspect exact saved owner task status
  session status SESSION_TAG [--json] Inspect exact saved owner session blockers
  sessions | task-index | task-report <task-id> | status <session-id>

Maintenance
  remove                              Review optional cleanup and remove the npm installation
  update <local-package.tgz> --sha256 <checksum>
${require('./setup/setup-lifecycle.cjs').schedulerAvailable()?'  install | repair | uninstall [--apply]  Full integration with scheduler (source checkout)':'  Scheduled cleanup installation is not included in this build.'}
  sweep | cleanup-status | managed-spaces [PROJECT] | cleanup-spaces | reconcile-ceo SESSION_TAG
  reconcile-task TASK_ID              Review cancellation of a verified unstarted admission

Local AI and advanced operations
  local-ai status | models | run [MODEL] [--opencode FILE] [--profile DIR]
  local-ai verify-session SESSION --opencode FILE --profile DIR
  local-ai start [COMPOSE_FILE SERVICE] [--apply]
  client-enroll PROJECT read|submit|edit | client-list | client-revoke SESSION_ID
  report <session-id> <task-id> | end <session-id> | release <session-id> <role>

Compatibility: setup wizard [--check] and init KEY [PROJECT_DIR] still work.`;
async function confirm(prompt){const rl=readline.createInterface({input:process.stdin,output:process.stdout});return new Promise(resolve=>rl.question(prompt,answer=>{rl.close();resolve(answer.trim());}));}
function confirmReconciliation(stdin,stdout,expected,action='record the verified CEO exit') {
 if(stdin.readableEnded||stdin.destroyed)return Promise.resolve(null);
 const rl=readline.createInterface({input:stdin,output:stdout});
 return new Promise(resolve=>{
  const cancel=()=>rl.close();
  stdin.prependOnceListener('end',cancel);
  rl.once('close',()=>{
   stdin.removeListener('end',cancel);
   resolve(null);
  });
  rl.once('SIGINT',cancel);
  rl.question(`Type ${expected} to ${action}: `,answer=>{
   resolve(answer);
   rl.close();
  });
 });
}

async function reconcileCeo(args,{stdin,stdout,env}=process) {
 if(env.HERDR_ENV||env.HERDR_PANE_ID||env.HERDR_WORKSPACE_ID||env.HERDR_TAB_ID||
  stdin.isTTY!==true||stdout.isTTY!==true)
  throw new Error('CEO reconciliation requires an interactive owner terminal outside Herdr');
 if(args.length!==1)throw new Error('Usage: node src/cli.cjs reconcile-ceo SESSION_TAG');
 const [suppliedTag]=args;
 if(suppliedTag.length!==10||!/^[a-fA-F0-9]+$/.test(suppliedTag))
  throw new Error('Expected exactly one ten-character hexadecimal session tag');
 const tag=suppliedTag.toLowerCase();
 const recovery=require('./recovery/reconcile-ceo.cjs');
 const review=await recovery.preview(tag);
 if(review.already_exited)return {session_tag:tag,role:'ceo',already_exited:true};
 stdout.write(JSON.stringify({
  session_tag:tag,status:'ending',workspace_id:review.workspace_id,pane_id:review.pane_id,
  action:review.action==='finalize_verified_closure'?'Finalize the already verified team closure. Retain the workspace and reports.':'Record the verified CEO exit and close the session if all managed roles have exited. Retain the workspace and reports.'
 },null,2)+'\n');
 const expected='RECONCILE '+suppliedTag;
 const answer=await confirmReconciliation(stdin,stdout,expected);
 if(answer===null||answer==='')throw new Error('CEO reconciliation cancelled by owner');
 if(answer!==expected)throw new Error('CEO reconciliation cancelled: confirmation did not exactly match');
 return recovery.reconcile(tag,true,review);
}

async function reconcileTask(args,{stdin,stdout,env}=process,deps){
 if(env.HERDR_ENV||env.HERDR_PANE_ID||env.HERDR_WORKSPACE_ID||env.HERDR_TAB_ID||
  stdin.isTTY!==true||stdout.isTTY!==true)
  throw new Error('Task reconciliation requires an interactive owner terminal outside Herdr');
 if(args.length!==1||!/^[a-fA-F0-9]{10}$/.test(args[0])||args[0].length!==10)
  throw new Error('Usage: multivision reconcile-task TASK_ID (ten hexadecimal characters)');
 const supplied=args[0],taskId=supplied.toLowerCase();
 const recovery=require('./recovery/reconcile-unstarted-task.cjs');
 const review=await recovery.preview(taskId,deps);
 stdout.write(JSON.stringify(review.summary,null,2)+'\n');
 const expected='CANCEL '+supplied;
 const answer=await confirmReconciliation(stdin,stdout,expected,'cancel the verified unstarted task');
 if(answer!==expected)throw new Error('Task reconciliation cancelled: confirmation did not exactly match');
 return recovery.reconcile(taskId,true,review,deps);
}
async function main(){
 const [op,id,...rest]=process.argv.slice(2);let result;
 if(op==='--version'||op==='-v'){
  if(rest.length||(id!==undefined&&id!=='--json'))throw new Error('Usage: multivision --version [--json]');
  const version=require('./setup/version.cjs').versionText();
  console.log(id==='--json'?JSON.stringify({name:'MultiVision',version}):'MultiVision '+version);
  return;
 }
 const nodePolicy=require('./setup/node-version-policy.cjs');
 const compatibility=nodePolicy.assessNodeVersion();
 // Keep diagnostics/help/removal usable even when the runtime is too old.
 const readOnlyInit=(op==='init'&&['--check','--help'].includes(id))||
  (op==='setup'&&id==='wizard'&&['--check','--help'].includes(rest[0]));
 const recovery=['remove','update','uninstall','doctor','preflight','help','--help','-h'].includes(op)||
  (op==='setup'&&['status','blockers','disconnect'].includes(id))||readOnlyInit;
 if(!compatibility.can_continue&&!recovery){
  const interactive=require('./setup/dashboard-owner.cjs').isOwnerTerminal();
  await nodePolicy.reviewNodeVersion({ask:interactive?nodePolicy.ownerUpdatePrompt():undefined});
  process.exitCode=1;
  return;
 }
 require('./setup/herdr-path.cjs').addManagedHerdrToProcessPath();
 if(op==='remove'){
  const removal=await require('./setup/npm-remove.cjs').guidedRemove(process.argv.slice(3));
  console.log(removal.cancelled?'\nRemoval cancelled.':'  [OK] MultiVision removed\n\nRemoval complete. Project files retained.'+(removal.dataRemoved?' Reviewed application data removed.':' MultiVision application data kept.'));
  return;
 }
 if(op==='update'){
  if(require('./setup/version.cjs').setupId()){
   if(id!==undefined)throw new Error('Standalone installs require MultiVision-Setup.exe update.');
   console.log('Close MultiVision, then run the new MultiVision-Setup.exe with the update argument. No uninstall is needed.');
   return;
  }
  console.log(JSON.stringify(await require('./setup/npm-update.cjs').update(process.argv.slice(3)),null,2));
  return;
 }
 if((op==='setup'&&id==='wizard')||(op==='init'&&(id===undefined||id.startsWith('--')))){
  await require('./setup/first-run.cjs').runGuidedInit(op==='init'?process.argv.slice(3):rest);
  return;
 }
 if(op==='project'){
  if(id!=='init'||rest.length===0||rest.length>2)
   throw new Error('Usage: multivision project init <project-key> [absolute-project-directory]');
  result=await require('./setup/setup-lifecycle.cjs').run('init',rest);
  console.log(JSON.stringify(result,null,2));
  return;
 }
 if(op==='setup'&&id==='opencode'){
  await require('./setup/opencode-demo.cjs').setupOpenCode(rest);
  return;
 }
 if(op==='setup'&&['status','blockers'].includes(id)){
  const help='Usage: multivision setup '+id+' [--json | --text]';
  if(rest.length===1&&rest[0]==='--help'){console.log(help);return;}
  if(rest.length>1||rest.some(flag=>!['--json','--text'].includes(flag)))throw new Error(help);
  result=await require('./setup/setup-lifecycle.cjs').run('setup',[id]);
  const text=rest[0]==='--text'||(!rest.length&&process.stdout.isTTY===true);
  const format=id==='blockers'?require('./setup/blockers-output.cjs').formatBlockers:require('./setup/connect-output.cjs').formatStatus;
  console.log(text?format(result):JSON.stringify(result,null,2));
  return;
 }
 if(['init','install','repair','uninstall','setup'].includes(op)){
  result=await require('./setup/setup-lifecycle.cjs').run(op,process.argv.slice(3));
  if(op==='setup'&&id==='register-folder'){
   console.log(require('./setup/setup-lifecycle.cjs').formatFolderRegistration(result));
   return;
  }
  if(op==='setup'&&id==='connect'){
   const view=require('./setup/connect-output.cjs');
   console.log(rest.includes('--apply')?view.formatResult(result):view.formatPlan(result));
   return;
  }
 }
 else if(op==='local-ai'){
  process.exitCode=await require('./runtimes/local-ai-cli.cjs').runLocalAi(process.argv.slice(3));
  return;
 }
 else if(op==='compatibility'){
  if(process.argv.slice(3).join(' ')!=='codex prepare')throw new Error('Usage: multivision compatibility codex prepare');
  const profile=require('./setup/managed-codex-profile.cjs').prepare(c.DATA_DIR);
  console.log('Use this separate Codex profile only for isolated compatibility tests:');
  console.log('PowerShell: $prev=$env:CODEX_HOME; try { $env:CODEX_HOME='+("'"+profile.home.replaceAll("'","''")+"'")+'; codex login; codex login status } finally { $env:CODEX_HOME=$prev }');
  return;
 }
 else if(op==='ceo-rehearsal'){
  process.exitCode=await require('./setup/ceo-rehearsal.cjs').run(process.argv.slice(3));
  return;
 }
 else if(['connections','role-tests'].includes(op)&&id==='--status'){
  process.exitCode=await require('./diagnostics/cli-connection-status.cjs').run(op,[id,...rest]);
  return;
 }
 else if(op==='start'||op==='stop'||op==='status'&&(!id||id==='--json')){
  const background=require('./setup/dashboard-background.cjs');
  await background[op](process.argv.slice(3));
  return;
 }
 else if(op==='dashboard'||op==='connections'||op==='role-tests'||op===undefined){
  const owner=require('./setup/dashboard-owner.cjs');
  if(op!==undefined&&compatibility.status!=='supported')console.warn('[!] '+compatibility.message);
  if(op===undefined&&!await require('./setup/first-run.cjs').prepareFirstLaunch()){
   console.log('Dashboard not started. Run multivision when setup is ready.');
   return;
  }
  const legacy=op==='dashboard'&&((!rest.length&&['--client','--allow-role-settings'].includes(id))||
   (!id&&!owner.isOwnerTerminal()&&process.env.HSO_CLIENT_CREDENTIAL_FILE));
  const shortcut=op==='connections'||op==='role-tests'?op:undefined;
  const foreground=op==='dashboard'&&id==='--foreground';
  const options=legacy?undefined:await owner.prepareOwnerDashboard(process.argv.slice(foreground?4:3));
  if(options===null){
   console.log('Dashboard setup cancelled. No project was saved.');
   return;
  }
  if(!legacy&&op!==undefined&&!foreground&&await require('./setup/dashboard-background.cjs').reuse(options,shortcut))return;
  const herdr=!legacy&&options.ownerMode!=='preview'
   ? require('./setup/herdr-lifecycle.cjs').createHerdrLifecycle() : null;
  const dashboard=require('../dashboard/server.cjs').startDashboard({...options,herdrLifecycle:herdr,initialView:shortcut});
  if(!legacy){
   const {confirmDashboardShutdown}=require('./setup/dashboard-shutdown.cjs');
   const interactiveHerdr=op===undefined&&herdr?.available;
   confirmDashboardShutdown(dashboard,interactiveHerdr?{
    chooseHerdr:async stop=>{
     if(!stop)return 'Closing dashboard and keeping Herdr running.';
     const result=await herdr.stopOwnedIdle();
     return result.action==='stopped'?'Closing dashboard. Herdr stopped.':
      'Closing dashboard. '+(result.action==='kept'?'Herdr kept: ':'')+result.reason;
    }
   }:{});
  }
  if(!legacy){
   const close=()=>dashboard.close();
   process.on('SIGINT',close);
   process.on('SIGTERM',close);
   dashboard.once('close',()=>{
    process.off('SIGINT',close);
    process.off('SIGTERM',close);
    herdr?.close();
   });
  }
  if(herdr?.available){
   if(op===undefined)dashboard.once('listening',()=>{
    void herdr.start().then(result=>{
     if(result.action==='started')console.log('Herdr server started in the background.');
     else if(result.action==='already-running')console.log('Using the existing Herdr server.');
     else console.log('Herdr is not installed or detected. Run multivision init to install it.');
    }).catch(error=>console.log('Dashboard is available. '+error.message));
   });
  }
  return;
 }
 else if(['client-enroll','client-list','client-revoke'].includes(op)){
  if(process.env.HERDR_ENV==='1'||!process.stdin.isTTY||!process.stdout.isTTY)throw new Error('Local MCP client administration requires an interactive owner terminal outside Herdr');
  const clients=require('./client-auth.cjs');
  if(op==='client-list'){if(id||rest.length)throw new Error('client-list takes no arguments');result=clients.list();}
  else if(op==='client-enroll'){
   const access=rest[0];if(!id||rest.length!==1||!['read','submit','edit'].includes(access))throw new Error('Usage: client-enroll PROJECT read|submit|edit');
   c.projectForKey(id);
   const expected='ENROLL '+id+' '+access;
   const answer=await confirm('Authorize a seven-day local MCP client for project '+id+' with '+access+' access. This grants access to private project reports and, for submit/edit, task execution. Type '+expected+': ');
   if(answer!==expected)throw new Error('Client enrollment cancelled');
   result=await clients.enroll(id,access);
  }else{
   if(!id||rest.length)throw new Error('Usage: client-revoke SESSION_ID');
   const expected='REVOKE '+id;
   if(await confirm('Revoke this MCP credential without cancelling accepted work. Type '+expected+': ')!==expected)throw new Error('Revocation cancelled');
   result=await clients.revoke(id);
  }
 }
 else if(op==='managed-spaces'){
  if(rest.length)throw new Error('Usage: managed-spaces [PROJECT]');
  result=await require('./lifecycle/workspace-lifecycle.cjs').projectSpaces(id?c.projectForKey(id).path:undefined);
 }
 else if(op==='preflight'){
  const flags=process.argv.slice(3);
  if(flags.length>1||flags.some(flag=>!['--json','--text'].includes(flag)))throw new Error('Usage: preflight [--json | --text]');
  result=await require('./setup/preflight.cjs').check();
  if(flags[0]==='--text'||(!flags.length&&process.stdout.isTTY)){
   const color=process.stdout.isTTY===true&&!process.env.NO_COLOR&&process.env.TERM!=='dumb'&&process.stdout.hasColors?.()===true;
   console.log(require('./setup/preflight-output.cjs').formatPreflight(result,{color}));
   return;
  }
 }
 else if(op==='doctor'){
  const flags=process.argv.slice(3);
  if(flags.length>1||flags.some(flag=>!['--json','--text'].includes(flag)))throw new Error('Usage: doctor [--json | --text]');
  const text=flags[0]==='--text'||(!flags.length&&process.stdout.isTTY===true);
  result=await require('./setup/doctor.cjs').check({text});
  result.build=require('./setup/version.cjs').buildDetails();
  if(text){
   const color=process.stdout.isTTY===true&&!process.env.NO_COLOR&&process.env.TERM!=='dumb'&&process.stdout.hasColors?.()===true;
   console.log(require('./setup/preflight-output.cjs').formatDoctor(result,{color}));
   return;
  }
 }
 else if(op==='task'||op==='session'){process.exitCode=require('./diagnostics/cli-owner-inspection.cjs').run(process.argv.slice(3),process,op);return;}
 else if(op==='sessions')result=Object.values(c.readState().sessions).map(m.sessionPublic);
 else if(op==='task-index')result=Object.values(c.readState().sessions).flatMap(s=>(s.tasks||[]).map(t=>({task_id:t.id,project:t.projectKey,status:t.state,created_at:t.createdAt,report_path:t.reportPath||null})));
 else if(op==='task-report'){const t=Object.values(c.readState().sessions).flatMap(s=>s.tasks||[]).find(t=>t.id===id);if(!t)throw new Error('Unknown task ID');result={task_id:t.id,status:t.state,report_path:t.reportPath||null};}
 else if(op==='status')result=await m.getStatus(id);
 else if(op==='report')result=m.getReport(id,rest[0]);
 else if(op==='end')result=await m.markSessionEnd(id);
 else if(op==='release')result=await m.requestRelease(id,rest[0]);
 else if(op==='sweep'){result=await runner.sweep();process.exitCode=result.exit_code;}
 else if(op==='cleanup-status')result=require('./diagnostics/cleanup-log.cjs').latest();
 else if(op==='reconcile-ceo')result=await reconcileCeo(process.argv.slice(3));
 else if(op==='reconcile-task')result=await reconcileTask(process.argv.slice(3));
 else if(op==='cleanup-spaces'){
  if(process.env.HERDR_ENV==='1'||!process.stdin.isTTY)throw new Error('Legacy space cleanup must be reviewed interactively in the owner PowerShell terminal outside Herdr');
  if(id||rest.length)throw new Error('cleanup-spaces takes no arguments; arbitrary workspace IDs are not accepted');
  const cleanup=require('./lifecycle/legacy-workspace-cleanup.cjs'),plan=await cleanup.plan();
  console.log(JSON.stringify({candidates:plan.candidates.map(w=>({workspace_id:w.workspaceId,label:w.label,directory:w.cwd,pane_count:w.panes.length})),blocked:plan.blocked},null,2));
  if(!plan.candidates.length){result={message:'No verified idle legacy spaces can be closed. Blocked spaces require manual inspection.'};}
  else{
   const expected='CLOSE '+plan.candidates.map(w=>w.workspaceId).join(',');
   const answer=await confirm(`\nReports, saved Codex sessions and Git worktrees will be preserved. Type ${expected} to close only the listed idle spaces: `);
   if(answer!==expected)throw new Error('Cleanup cancelled; no spaces closed');
   result=await cleanup.close(plan,true);
  }
 }
 else if(op==='approve'){
  throw new Error('This command was removed: authorize development directly through an authenticated Codex Herdr task request.');
 } else if(op==='demo-register'){
  if(process.env.HSO_TEST_MODE!=='1')throw new Error('demo-register is for test harnesses only');
  result=await m.registerSession({session_id:id,cwd:process.cwd(),source:'startup'});
 } else {
  if(op==='--help'||op==='-h'||op==='help'){console.log(usage());return;}
  console.error(usage());process.exitCode=2;return;
 }
 console.log(JSON.stringify(result,null,2));
}
if(require.main===module)main().catch(e=>{console.error('ERROR: '+e.message);process.exitCode=1;});
module.exports={reconcileCeo,reconcileTask};
