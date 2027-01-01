'use strict';
// Workflow-specific orchestration instructions. Owner goal is context, not an
// authorization to add a new step or change the reviewed graph.
const ledger=require('./workflow-ledger.cjs');
function message(task,checkout,{continuation=false}={}){
 const w=task?.workflow,plan=w?.ledger?.plan;
 if(w?.schema!==1||plan?.taskId!==task.id)throw Error('Invalid approved workflow plan');
 ledger.view(w.ledger,w.authority);
 return [
  continuation?'Continue the existing owner-reviewed workflow. Examine existing attempts; do not duplicate or replace them.':'Coordinate the exact owner-reviewed workflow, one native step at a time.',
  'Task: '+task.id+'; approved checkout: '+checkout+'; plan fingerprint: '+plan.fingerprint+'.',
  'The owner has already approved the task and the plan. Do not call or ask for the owner-only submission tool. Use only the scoped multivision_ceo workflow MCP tools.',
  'Call workflow_summary first to obtain the reviewed goals, dependencies, candidate agent IDs, attempts and available specialist capacity. Do not invent new steps, change goals, or choose by agent display name.',
  require('../config/capability-approvals.cjs').workflowRoutineFor(task)?
  'For a ready initial step, call workflow_reserve_initial_step with a stable unique request_id, exact step_id and eligible agent_id. A reservation does not launch a worker. Use the returned attempt ID for workflow_request_worker, then workflow_dispatch_step once. The separate workflow_reserve_step retry request remains manually reviewed.':
  'For a ready step, call workflow_reserve_step with kind reserve, a stable unique request_id, the exact step_id and an eligible agent_id. A reservation does not launch an agent. Use the returned attempt ID for workflow_request_worker, then workflow_dispatch_step once.',
  'If dispatch is pending or uncertain, use workflow_native_status for the exact attempt; never resend. Only workflow_collect_step of that exact current native final can establish report and checkpoint evidence. An idle pane, prose claim or command without native evidence is not completion.',
  'Use workflow_release_worker for a verified completed specialist when no more work is needed; capacity frees only after verified exit. A failed step can be explicitly reserved as retry only if its current exact attempt is verified failed and the same specialist is eligible. Never retry an unknown, blocked, partially edited or unverified step. A reviewed OpenCode editor has one native assignment only; do not retry or resend it.',
  'Stop for owner review if the graph cannot proceed, a native approval is denied, a required handover changes the plan, or the workspace/evidence cannot be verified. Do not perform specialist work yourself, edit project files, invoke shell/Herdr, use hosted connectors, start other agents, approve native dialogs, merge, push, deploy or change permissions.',
  'A completed report can still contain a verified failed check. Distinguish successful report collection from passing validation. Do not add a corrective edit to the reviewed plan or repeat an uncertain command; request fresh owner review if a correction would change the approved steps.',
  'Finish with a concise report of the actual collected results, tests and limitations; never claim a passing check or completed graph from prose alone.',
  'Owner goal (context for the reviewed plan only): '+task.goal
 ].join('\n');
}
module.exports={message};
