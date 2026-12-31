'use strict';
// Static fixed-check protocol. Formatting a report does not prove execution or authorize a tool.
const KEY='mvmanagedqa',TOOL='check',NATIVE_TOOL=KEY+'_'+TOOL;
const CONTRACT='managed-opencode-fixed-check-v1';
const ASSIGNMENT=/^[a-f0-9]{24}$/;
const validAssignmentId=value=>ASSIGNMENT.test(value||'');
const reject=()=>{throw Error('The exact synthetic native QA assignment is not verified.');};
const fixed=operation=>operation==='PASS'||operation==='FAIL';
function fixedReport(assignmentId,status){
 if(!validAssignmentId(assignmentId)||!fixed(status))reject();
 // Deliberately distinct from HERDR_QA_RESULT and its actual-command schema.
 return 'CHECK: '+status+'\nMULTIVISION_FIXED_QA_RESULT '+assignmentId;
}
function instruction(assignmentId){
 if(!validAssignmentId(assignmentId))reject();
 return 'Call '+NATIVE_TOOL+' once with no arguments. Do not use any other tool, run commands, or edit files. '+
  'After it returns, write exactly two lines: CHECK: followed by the actual PASS or FAIL result; then '+
  'MULTIVISION_FIXED_QA_RESULT '+assignmentId+'. Do not guess a result or reuse an earlier check.';
}
module.exports={KEY,TOOL,NATIVE_TOOL,CONTRACT,validAssignmentId,reject,fixed,fixedReport,instruction};
