'use strict';
const c=require('./common.cjs');
const {ACTIVE_TASKS}=require('./tasks/task-reservations.cjs');

const {verifyPendingCodexExit,verifyPendingV2Exit,observeIdleShell,verifyShell}=require('./lifecycle/worker-exit-proof.cjs');

async function reconcile(tag,role) {
 if(!/^[a-f0-9]{10}$/.test(tag||''))throw new Error('Expected exact owner session tag');
 c.assertRole(role);if(role==='ceo')throw new Error('Only specialist reservations can be reconciled');
 return c.withState(async state=>{
  const matches=Object.values(state.sessions).filter(s=>s.tag===tag);
  if(matches.length!==1)throw new Error('Owner session tag is missing or ambiguous');
  const s=matches[0],r=s.workers?.[role];
  if(s.tag!==c.sessionTag(s.id)||!s.endRequestedAt)throw new Error('Owner session must already be ending');
  if((s.tasks||[]).some(t=>ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval'))throw new Error('Owner session still has pending work');
  if(!r)throw new Error('No recorded worker');

  if(r.role!==role||r.name!==require('./session-identity.cjs').agentName(s,role))throw new Error('Recorded worker ownership mismatch');
  if(r.phase==='exited')return {role,already_exited:true};
  // Read-only checks under the registry lock; never send input or close layout.
  const roster=(await c.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
  const pane=(await c.herdr(['pane','get',r.paneId],{timeoutMs:3000})).result?.pane;
  const processInfo=(await c.herdr(['pane','process-info','--pane',r.paneId],{timeoutMs:3000})).result?.process_info;
  verifyShell(r,roster,pane,processInfo);
  // Confirm no agent appeared while inspecting the foreground process.
  const finalRoster=(await c.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
  verifyShell(r,finalRoster,pane,processInfo);
  r.phase='exited';r.exitedAt=c.ISO();r.exitVerification='owner_reconciled_foreground_shell';
  return {session_tag:tag,role,phase:r.phase,pane_id:r.paneId,layout_retained:true};
 });
}
if(require.main===module)reconcile(...process.argv.slice(2)).then(r=>console.log(JSON.stringify(r,null,2)))
 .catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={verifyPendingCodexExit,verifyPendingV2Exit,observeIdleShell,verifyShell,reconcile};
