'use strict';
// Fixed new scoped tool vocabulary, independent of the live broker.
const attempt_id={type:'string',pattern:'^[a-f0-9]{24}$'};
const workflowDefinitions=[
 ['workflow_summary','summary','Read the exact owner-reviewed workflow graph, eligible specialist IDs, current attempts and real specialist capacity. Call this first.',{}],
 ['workflow_reserve_step','reserve','Reserve one ready reviewed step, with a stable request ID for exact replay. This does not start a worker. Use retry only for a verified failed same-specialist attempt.',{kind:{type:'string',enum:['reserve','retry']},request_id:{type:'string',pattern:'^[A-Za-z0-9_-]{8,64}$'},step_id:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,31}$'},agent_id:{type:'string',pattern:'^[a-f0-9]{16}$'}}],
 ['workflow_request_worker','request','Request the exact specialist of a reserved workflow attempt. No unreviewed replacement or goal.',{attempt_id}],
 ['workflow_dispatch_step','dispatch','Dispatch the exact reviewed goal once for a reserved attempt with its owned worker. Check the same attempt after uncertain delivery; never resend.',{attempt_id}],
 ['workflow_native_status','status','Inspect the current exact native assignment of this workflow attempt.',{attempt_id}],
 ['workflow_collect_step','read','Collect the current exact native final and verify the report, checkout, and native test evidence. No success from idle state alone.',{attempt_id}],
 ['workflow_release_worker','release','Release the verified completed exact workflow worker using the existing owned exit process.',{attempt_id}]
];
const names=Object.freeze(workflowDefinitions.map(([name])=>name));
// Keep the existing combined reservation tool manually prompted for compatibility.
// The new tool cannot accept kind=retry, and its action maps to an initial reservation only.
const initialReservation=['workflow_reserve_initial_step','reserve_initial',
 'Reserve only a ready, initial owner-reviewed step, using a stable replay ID. No retries or worker launch.',
 Object.fromEntries(Object.entries(workflowDefinitions[1][3]).filter(([key])=>key!=='kind'))];
const scopedRoutineDefinitions=Object.freeze([...workflowDefinitions,initialReservation]);
const scopedRoutineNames=Object.freeze(scopedRoutineDefinitions.map(([name])=>name));
const routineNames=Object.freeze(['workflow_summary','workflow_reserve_initial_step','workflow_request_worker','workflow_dispatch_step','workflow_native_status','workflow_collect_step','workflow_release_worker']);
module.exports={workflowDefinitions,names,scopedRoutineDefinitions,scopedRoutineNames,routineNames};
