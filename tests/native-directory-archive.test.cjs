'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const scope=require('../src/tasks/task-scope.cjs'),A=require('../src/assignments/assignment-evidence.cjs'),R=require('../src/lifecycle/resource-lifecycle.cjs');
const now='2026-12-27T07:18:00Z',role='notetaker',id='a'.repeat(24),release='b'.repeat(24),agentId='c'.repeat(16);
const hash=text=>crypto.createHash('sha256').update(text).digest('hex');
let root;
const reportStore=require.resolve('../src/tasks/report-files.cjs');
require.cache[reportStore]={id:reportStore,filename:reportStore,loaded:true,exports:{directory:()=>root}};
function fixture(t,{marker=true}={}){
 root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-native-directory-archive-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const task={id:'1234567890',projectKey:'test',createdAt:now,approvedAt:now,oneTimeFolder:true,checkoutMode:'plain_folder',directoryWork:true,directoryReportPolicy:'coordinator-v1',allowFileEdits:true,mode:'implementation',
  taskScope:scope.normalize({implementation:true,testing:false,directory_work:true,required_roles:[role]},true,[role]),
  directoryCapabilityPlan:{[role]:['read','edit']},directoryAgentPlan:{[role]:{id:agentId}},directoryAssignmentVersion:1,specialists:[role],harnessPlan:{[role]:'opencode'},opencodeDirectoryEditRole:role,opencodeDirectoryEditModel:'localtrial/qwen3-instruct-4b',delegations:{},reportsRead:{},workerReports:{},assignmentAttempts:[]};
 A.start(task,role,id,null,now);task.delegations[role]='done';task.reportsRead[role]=now;
 const text='Created docs/guide.md.\nStatus: completed'+(marker?'\nHERDR_ASSIGNMENT_RESULT '+id+':{"outcome":"completed","requests":[]}':'');
 const evidence={taskId:task.id,assignmentId:id,kind:'native_assignment_report',receiptHash:'d'.repeat(64),writeStatus:'observed_write'};
 const report=A.parseCapturedReport(task,role,text,null,{text,evidence});
 task.assignmentAttempts=[{id,role,agentId,purpose:'edit',status:'completed',reportFile:role+'-read-123.txt',reportSha256:hash(text)}];
 assert.equal(report.nativeWriteStatus,'observed_write');assert(A.record(task,role,report,null,now,evidence));
 const file=task.workerReports[role]=path.join(root,role+'-read-123.txt');fs.writeFileSync(file,text);
 return {task,text,file,evidence,report};
}
test('archiveReport reproduces a captured OpenCode native write observation with a marker',t=>{
 const {task,text}=fixture(t);
 assert.equal(A.parseReport(text,id,role).nativeWriteStatus,undefined);
 const archived=R.archiveReport(task,role,release);assert.equal(R.readArchive(task,{id:release,role,report:archived}),text);
});
test('archiveReport retains plain native report compatibility with the same evidence',t=>{
 const {task,text}=fixture(t,{marker:false});
 const archived=R.archiveReport(task,role,release);assert.equal(R.readArchive(task,{id:release,role,report:archived}),text);
});
test('archiveReport rejects mismatched receipt, report, hash or pinned assignment identity',t=>{
 const {task,text,file,evidence,report}=fixture(t);
 const result=task.assignmentResults[role],attempt=task.assignmentAttempts[0],reject=()=>assert.throws(()=>R.archiveReport(task,role,release),/Saved report does not match/);
 for(const proof of [{...evidence,assignmentId:'e'.repeat(24)},{...evidence,taskId:'0987654321'},{...evidence,receiptHash:'bad'},{...evidence,writeStatus:'reported_no_change'},null]){
  result.nativeEditEvidence=proof;reject();
 }
 result.nativeEditEvidence=evidence;
 result.report={...report,nativeWriteStatus:'reported_no_change'};reject();result.report=report;
 fs.appendFileSync(file,'\nTampered');reject();fs.writeFileSync(file,text);
 attempt.reportSha256='e'.repeat(64);reject();attempt.reportSha256=hash(text);
 attempt.reportFile=role+'-read-999.txt';reject();attempt.reportFile=path.basename(file);
 attempt.agentId='e'.repeat(16);reject();attempt.agentId=agentId;
 attempt.status='failed';reject();attempt.status='completed';
 task.assignmentAttempts.push({...attempt});reject();task.assignmentAttempts.pop();
 assert(!fs.existsSync(path.join(root,role+'-release-'+release+'.txt')));
 assert.equal(R.readArchive(task,{id:release,role,report:R.archiveReport(task,role,release)}),text);
});