'use strict';
// Exact approved implementation/checkpoint requirement before independent review.
const scope=require('../tasks/task-scope.cjs'),assignments=require('./assignment-evidence.cjs');
function requireEngineerForReview(task,role) {
 if(scope.dynamic(task)){
  scope.assertAllowed(task,role);
  if(!scope.isCheckRole(task,role)||scope.fixedQa(task,role))return;
  if(scope.coordinatorReports(task)){
   if(scope.get(task).verification_policy==='required'&&scope.implementation(task)&&(!task.approvedAt||!scope.requiredRoles(task).some(r=>scope.directoryCanEdit(task,r)&&assignments.completed(task,r))))throw Error('An eligible editor must complete its report before required independent verification.');
   return;
  }
  if(!scope.implementation(task)){
   if(!task.gitCheckpoint?.fingerprint)throw new Error('Testing-only task requires the recorded existing-checkout baseline');
   return;
  }
  if(!task.approvedAt||!(task.directoryWork&&task.taskScope?.directory_work?scope.requiredRoles(task).some(r=>scope.directoryCanEdit(task,r)&&assignments.completed(task,r)):assignments.completed(task,'engineer'))||!task.engineerHandoff?.fingerprint)
   throw new Error(task.directoryWork?'An edit-capable team member must complete its assignment and have its report and directory checkpoint read before QA':'Engineer must complete its current assignment and have its report and Git checkpoint read before QA');
  return;
 }
 if((!task.allowFileEdits&&task.mode!=='implementation')||role!=='qa')return;
 if(!task.approvedAt||!task.reportsRead?.engineer||!['idle','done'].includes(task.delegations?.engineer)||!task.engineerHandoff)
  throw new Error('Engineer must complete implementation and have its report read before QA starts testing');
}
module.exports={requireEngineerForReview};
