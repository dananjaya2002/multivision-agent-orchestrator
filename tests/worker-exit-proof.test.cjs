'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
test('worker exit proof accepts only fresh owned shell samples and cannot mutate reconciliation state',()=>{
 const script=`
 const assert=require('node:assert/strict'),P=require('./src/lifecycle/worker-exit-proof.cjs');
 const record={name:'owned',paneId:'w6:p1',workspaceId:'w6',tabId:'tab',allocationTerminalId:'terminal',harness:'codex'};
 const v2={...record,harness:'opencode',opencodeV2:{terminalId:'terminal',shellPid:42}};
 const sample=()=>({roster:[],pane:{pane_id:'w6:p1',workspace_id:'w6',tab_id:'tab',terminal_id:'terminal'},processInfo:{pane_id:'w6:p1',shell_pid:42,foreground_process_group_id:42,foreground_processes:[{pid:42,name:'powershell.exe'}]}});
 const first=sample(),second=sample();
 assert.equal(P.verifyPendingCodexExit(record,first,second),42);
 assert.equal(P.verifyPendingV2Exit(v2,first,second),42);
 for(const [role,check] of [[record,P.verifyPendingCodexExit],[v2,P.verifyPendingV2Exit]]){
  assert.throws(()=>check(role,first,first));
  assert.throws(()=>check(role,first,{...second,pane:first.pane}));
  assert.throws(()=>check(role,first,{...second,processInfo:first.processInfo}));
  for(const alter of [s=>s.roster.push({name:'owned'}),s=>s.pane.workspace_id='foreign',s=>s.pane.terminal_id='changed',s=>s.processInfo.foreground_processes.push({pid:43,name:'node.exe'}),s=>s.processInfo={...s.processInfo,shell_pid:43,foreground_process_group_id:43,foreground_processes:[{pid:43,name:'powershell.exe'}]}]){
   const bad=sample();alter(bad);assert.throws(()=>check(role,first,bad));
  }
 }
 assert.equal(P.observeIdleShell(record,first.roster,first.pane,first.processInfo),42);
 assert.equal(P.reconcile,undefined);
 for(const name of ['./src/reconcile-exited-worker.cjs','./src/common.cjs','./src/manager.cjs','./src/state-repository.cjs','./src/runner.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'proof loaded '+name);
 const legacy=require('./src/reconcile-exited-worker.cjs');
 for(const k of Object.keys(P))assert.equal(legacy[k],P[k]);
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
