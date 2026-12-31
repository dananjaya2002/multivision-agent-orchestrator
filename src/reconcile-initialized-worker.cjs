'use strict';
const c=require('./common.cjs');
const {ACTIVE_TASKS}=require('./tasks/task-reservations.cjs');

async function reconcile(tag,role,confirmation) {
 if(confirmation!=='--confirm-role-acknowledgment')throw new Error('Owner must inspect the current worker reply and pass --confirm-role-acknowledgment');
 if(!/^[a-f0-9]{10}$/.test(tag||''))throw new Error('Expected exact owner session tag');
 c.assertRole(role);if(role==='ceo')throw new Error('Only specialist initialization can be reconciled');
 return c.withState(async state=>{
  const owners=Object.values(state.sessions).filter(s=>s.tag===tag);
  if(owners.length!==1)throw new Error('Missing or ambiguous owner');
  const s=owners[0],r=s.workers?.[role];
  if(s.tag!==c.sessionTag(s.id)||s.endRequestedAt||s.status==='closed')throw new Error('Owner session is not active');
  if((s.tasks||[]).some(t=>ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval'))throw new Error('Owner still has pending work');

  if(!r||r.role!==role||r.name!==require('./session-identity.cjs').agentName(s,role))throw new Error('Worker ownership mismatch');
  if(r.initialized&&r.phase==='ready')return {role,already_initialized:true};
  if(r.phase!=='initializing'||!r.initializationAttemptedAt)throw new Error('No uncertain initialization to reconcile');
  if(require('./agent-adapters.cjs').forRecord(r).id==='opencode')throw new Error('OpenCode initialization requires native session and acknowledgment verification; owner attestation cannot replace it');
  const read=async()=>{
   const all=(await c.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
   if(!Array.isArray(all))throw new Error('Roster unavailable');
   const matches=all.filter(a=>a.name===r.name||a.pane_id===r.paneId);
   const a=matches[0];
   if(matches.length!==1||a.name!==r.name||a.pane_id!==r.paneId||a.workspace_id!==r.workspaceId||
    a.agent!==require('./agent-adapters.cjs').forRecord(r).herdrKind||!['idle','done'].includes(a.agent_status)||a.interactive_ready!==true||!a.terminal_id)
    throw new Error('Named owned worker is not verifiably ready');
   return a;
  };
  const before=await read();
  // This command records an explicit owner attestation; it does not infer role
  // acknowledgment from an idle status or resend the uncertain prompt.
  const after=await read();
  if(after.terminal_id!==before.terminal_id)throw new Error('Worker terminal changed during verification');
  r.initialized=true;r.phase='ready';r.lastUsedAt=c.ISO();
  r.initializationVerification='owner_confirmed_acknowledgment';r.initializationVerifiedAt=c.ISO();
  return {session_tag:tag,role,phase:r.phase,pane_id:r.paneId,prompt_resent:false};
 });
}
if(require.main===module)reconcile(...process.argv.slice(2)).then(r=>console.log(JSON.stringify(r,null,2)))
 .catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={reconcile};
