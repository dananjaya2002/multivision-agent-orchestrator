'use strict';
// Keep the existing facade for callers assembling reports and metadata.
const fs=require('node:fs'),path=require('node:path');
const {ROOT,directory,ensure,workerCapture,gitState,readFinal,readWorker,writeOwned}=require('./report-files.cjs');
const milestones=require('./task-milestones.cjs'),scope=require('./task-scope.cjs'),resources=require('../lifecycle/resource-release-records.cjs');
function record(task,metadata={}){
 const dir=ensure(task),file=path.join(dir,'metadata.json');
 const safe={schema:1,id:task.id,project:task.projectKey,created_at:task.createdAt,started_at:task.startedAt||null,
  settled_at:task.settledAt||null,deadline_at:task.deadlineAt||null,status:task.state,report_file:task.reportPath||null,
  parent_task:task.resumeOf||null,background:!!task.background,...(task.artifactPath?{task_workspace:{checkout:task.worktreePath,artifact_path:task.artifactPath,mode:task.checkoutMode,baseline:task.gitCheckpoint?.head}}:{}),...metadata,monitoring:require('../monitoring/monitoring.cjs').snapshot(task,{now:task.settledAt||new Date().toISOString()}),milestones:milestones.view(task),...(scope.dynamic(task)?{resources:resources.view(task)}:{})};
 const temp=file+'.'+process.pid+'.tmp';
 fs.writeFileSync(temp,JSON.stringify(safe,null,2)+'\n',{encoding:'utf8',mode:0o600});
 fs.renameSync(temp,file);return file;
}
module.exports={ROOT,directory,ensure,workerCapture,record,gitState,readFinal,readWorker,writeOwned};
