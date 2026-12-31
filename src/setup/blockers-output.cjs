'use strict';
// Presentation only: reuse the same read-only blocker inventory as removal.
const labels={blocked:'Blocked',no_recorded_blockers:'No recorded blockers',unverified:'Unverified'};
const reasons={active_runner:'Runner active or reserved',runner_launch_pending:'Runner launch requires review',active_task:'Active task recorded',pending_approval:'Owner approval pending',pending_lifecycle:'Agent lifecycle operation pending',ending_session:'Session ending',retained_agent:'Agent exit not yet verified'};
const processReason={package_path_match:'MultiVision package path observed',command_line_unavailable:'Command line unavailable; ownership unverified'};
const validId=value=>typeof value==='string'&&/^[a-f0-9]{10}$/.test(value);
function formatBlockers(report){
 const lines=['MultiVision setup blockers','Integration: '+(labels[report.integration]||labels.unverified),'Package removal: '+(labels[report.package_removal]||labels.unverified),'','Recorded sessions'];
 if(report.integration==='unverified')lines.push('  Saved session evidence could not be verified.');
 else if(!report.sessions.length)lines.push('  No recorded session blockers.');
 for(const session of report.sessions){
  lines.push('  '+(validId(session.session_tag)?'Session '+session.session_tag:'Session identity unverified')+': '+session.reasons.map(reason=>reasons[reason]||'Unverified blocker').join('; '));
  if(validId(session.session_tag))lines.push('    Inspect session: multivision session status '+session.session_tag);
  for(const task of session.tasks||[])if(validId(task.task_id))lines.push('    Inspect task: multivision task status '+task.task_id);
 }
 lines.push('','Package process observations');
 if(!Array.isArray(report.process_blockers))lines.push('  Process inventory unverified.');
 else if(!report.process_blockers.length)lines.push('  No matching or unreadable package processes observed.');
 else for(const row of report.process_blockers)if(Number.isSafeInteger(row.pid)&&row.pid>0)lines.push('  PID '+row.pid+': '+(processReason[row.reason]||'Unverified process'));
 lines.push('','What to do next', '  Finish or review pending work and close other MultiVision dashboards/MCP sessions.',
  '  Process IDs are observations, not proof of ownership or permission to stop them.',
  '  For a local ending session with verified exits, review multivision reconcile-ceo SESSION_TAG.',
  '  For a verified never-started blocked read-only task only, review multivision reconcile-task TASK_ID.',
  '  Do not delete the saved registry. Removal rechecks all guards.');
 return lines.join('\n');
}
module.exports={formatBlockers};
