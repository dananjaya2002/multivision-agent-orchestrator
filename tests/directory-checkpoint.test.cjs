'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const checkpoint=require('../src/tasks/directory-checkpoint.cjs');
test('directory evidence verifies edits and new nested files without a predeclared file list',t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-directory-proof-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'index.html'),'before');
 fs.writeFileSync(path.join(root,'styles.css'),'unchanged');
 const before=checkpoint.inspect(root);
 fs.writeFileSync(path.join(root,'index.html'),'after');
 fs.mkdirSync(path.join(root,'src'));
 fs.writeFileSync(path.join(root,'src','main.js'),'new');
 const after=checkpoint.inspect(root);
 assert.deepEqual(checkpoint.verify(before,after),['index.html','src/main.js']);
 assert.equal(before.manifest['styles.css'],after.manifest['styles.css']);
 assert.throws(()=>checkpoint.verify(before,{...after,indexFingerprint:'different'}),/identity/);
 fs.unlinkSync(path.join(root,'styles.css'));
 assert.throws(()=>checkpoint.verify(before,checkpoint.inspect(root)),/pre-existing file disappeared/);
});
test('directory evidence refuses linked files and Git metadata',t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-directory-proof-links-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'file.txt'),'content');
 fs.linkSync(path.join(root,'file.txt'),path.join(root,'linked.txt'));
 assert.throws(()=>checkpoint.inspect(root),/hard links/);
 fs.unlinkSync(path.join(root,'linked.txt'));
 fs.mkdirSync(path.join(root,'.git'));
 assert.throws(()=>checkpoint.inspect(root),/Git metadata/);
});
test('directory specialist aliases resolve only to a unique configured identity',()=>{
 const {resolveRequestedRoles,directoryPlan}=require('../src/tasks/current-folder-task.cjs');
 const cfg={agents:[{role:'ceo'},{role:'engineer'},{role:'qa'},{role:'notetaker'}]};
 for(const name of ['notetaker','note_taker','Note Taker','note-taker','NOTETAKER'])
  assert.deepEqual(directoryPlan(cfg,[name]).required_roles,['notetaker']);
 assert.throws(()=>resolveRequestedRoles(cfg,['notetaker','note_taker']),/Duplicate/);
 assert.throws(()=>resolveRequestedRoles(cfg,['unknown']),/Configured identifiers/);
 const ambiguous={agents:[...cfg.agents,{role:'note-taker'}]};
 assert.deepEqual(resolveRequestedRoles(ambiguous,['notetaker']),['notetaker']);
 assert.throws(()=>resolveRequestedRoles(ambiguous,['Note Taker']),/ambiguous/);
});
test('a department documentation agent can combine read and edit only in a pinned approved directory task',t=>{
 const profiles=require('../src/config/permission-profiles.cjs'),scope=require('../src/tasks/task-scope.cjs'),evidence=require('../src/assignments/assignment-evidence.cjs');
 const docs={role:'notetaker',harness:'codex',capabilities:['edit','read']};
 assert.deepEqual(profiles.capabilitiesFor(docs),['read','edit']);
 assert.equal(profiles.launchSandbox(docs,'codex','implementation'), 'read-only');
 assert.throws(()=>profiles.capabilitiesFor({...docs,harness:'opencode'}),/Only native Codex/);
 assert.throws(()=>profiles.capabilitiesFor({...docs,capabilities:['read','delegate']}),/Only native Codex/);
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-docs-capability-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'index.html'),'original');
 const cp=checkpoint.inspect(root);
 const task={directoryWork:true,allowFileEdits:true,approvedAt:'now',mode:'implementation',
  taskScope:scope.normalize({implementation:true,testing:true,testing_optional:true,directory_work:true,required_roles:['notetaker']},true),
  directoryCapabilityPlan:{ceo:['delegate'],notetaker:['read','edit'],qa:['test']},gitCheckpoint:cp};
 assert.equal(profiles.launchSandbox(docs,'codex','implementation',task),'workspace-write');
 assert.equal(scope.allowed(task,'outside_role'),false);
 assert.equal(scope.directoryCanEdit(task,'notetaker'),true);
 assert.equal(scope.directoryCanEdit(task,'qa'),false);
 assert.match(scope.workerPolicy(task,'notetaker'),/Create and modify files/);
 assert.match(scope.scopeText(task),/MultiVision captures and verifies the directory checkpoint itself when the coordinator calls read_worker_report/);
 assert.match(scope.workerPolicy(task,'notetaker'),/Missing broker or Git tools alone are not a blocker/);
 assert.match(scope.workerPolicy(task,'notetaker'),/outcome completed if the authorized work succeeded/);
 assert.doesNotMatch(scope.workerPolicy(task,'qa'),/outcome completed if the authorized work succeeded/);
 assert.deepEqual(scope.requiredRoles(task),['notetaker']);
 assert.equal(scope.testingRequired(task),false);
 assert.throws(()=>profiles.launchSandbox({...docs,capabilities:['read']},'codex','implementation',task),/changed/);
 const id=evidence.newId();evidence.start(task,'notetaker',id,cp);
 fs.mkdirSync(path.join(root,'docs'));fs.writeFileSync(path.join(root,'docs','README.md'),'Notes');
 const report=evidence.parseReport('HERDR_ASSIGNMENT_RESULT '+id+':{"outcome":"completed","requests":[]}',id,'notetaker');
 assert.equal(evidence.record(task,'notetaker',report,checkpoint.inspect(root),new Date().toISOString()),true);
 task.delegations.notetaker='done';task.reportsRead={notetaker:'now'};
 assert.deepEqual(require('../src/tasks/task-milestones.cjs').completionGaps(task),[]);
 assert.equal(task.engineerHandoff.manifest['docs/README.md'].length,64);
});
test('two directory writers preserve distinct assignment evidence across a later Note-taker documentation edit',t=>{
 const scope=require('../src/tasks/task-scope.cjs'),evidence=require('../src/assignments/assignment-evidence.cjs');
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-two-writers-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'index.html'),'original');
 const before=checkpoint.inspect(root),model='localtrial/qwen3-instruct-4b';
 const task={id:'1234567890',directoryWork:true,oneTimeFolder:true,checkoutMode:'plain_folder',allowFileEdits:true,approvedAt:'now',mode:'implementation',
  taskScope:scope.normalize({implementation:true,testing:true,testing_optional:true,directory_work:true,required_roles:['notetaker']},true),
  harnessPlan:{ceo:'codex',engineer:'opencode',notetaker:'codex',qa:'codex'},opencodeDirectoryEditModel:model,
  directoryCapabilityPlan:{ceo:['delegate'],engineer:['edit'],notetaker:['read','edit'],qa:['test']},gitCheckpoint:before};
 const first=evidence.newId();evidence.start(task,'engineer',first,before);
 fs.writeFileSync(path.join(root,'index.html'),'updated');fs.writeFileSync(path.join(root,'style.css'),'body{}');
 const afterSite=checkpoint.inspect(root),siteFiles=checkpoint.verify(before,afterSite).map(p=>({path:p,beforeHash:before.manifest[p]??null,afterHash:afterSite.manifest[p]}));
 // Files changed during the first assigned worker's work, not by the owner.
 task.delegations.engineer='idle';
 const premature=evidence.newId();
 assert.throws(()=>evidence.start(task,'notetaker',premature,afterSite),/No new assignment was sent.*read_worker_report first/);
 assert.equal(task.assignmentIds.notetaker,undefined);
 const workerReport=evidence.parseReport('HERDR_ASSIGNMENT_RESULT '+first+':{"outcome":"completed","requests":[]}',first,'engineer');
 assert.equal(evidence.record(task,'engineer',workerReport,afterSite,'now',{taskId:task.id,assignmentId:first,receiptHash:'a'.repeat(64),files:siteFiles}),true);
 task.delegations.engineer='done';task.reportsRead={engineer:'now'};
 assert.equal(evidence.completed(task,'engineer'),true);
 // The real checkpoint is enforced after the first report is collected.
 fs.writeFileSync(path.join(root,'unexpected.txt'),'outside assignment');
 assert.throws(()=>evidence.start(task,'notetaker',evidence.newId(),checkpoint.inspect(root)),/Checkout changed since the last verified checkpoint/);
 fs.unlinkSync(path.join(root,'unexpected.txt'));
 const notes=evidence.newId();evidence.start(task,'notetaker',notes,afterSite);assert.notEqual(first,notes);
 fs.mkdirSync(path.join(root,'docs'));fs.writeFileSync(path.join(root,'docs','README.md'),'Documentation');
 const afterDocs=checkpoint.inspect(root),noteReport=evidence.parseReport('HERDR_ASSIGNMENT_RESULT '+notes+':{"outcome":"completed","requests":[]}',notes,'notetaker');
 assert.equal(evidence.record(task,'notetaker',noteReport,afterDocs,'now'),true);
 task.delegations.notetaker='done';task.reportsRead.notetaker='now';
 assert.equal(evidence.completed(task,'engineer'),true);assert.equal(evidence.completed(task,'notetaker'),true);
 assert.deepEqual(checkpoint.verify(task.assignmentCheckpoints.engineer,task.assignmentResults.engineer.finalCheckpoint),['index.html','style.css']);
 assert.deepEqual(checkpoint.verify(task.assignmentCheckpoints.notetaker,task.assignmentResults.notetaker.finalCheckpoint),['docs/README.md']);
 assert.equal(task.engineerHandoff.fingerprint,afterDocs.fingerprint);
 assert.equal(scope.directoryCanEdit({...task,directoryCapabilityPlan:{...task.directoryCapabilityPlan,notetaker:['read']}},'notetaker'),false);
});
test('the coordinator sees only pinned members and can choose a non-Engineer editor; read-only writes are rejected',t=>{
 const scope=require('../src/tasks/task-scope.cjs'),teams=require('../src/tasks/task-team.cjs');
 const profiles=require('../src/config/permission-profiles.cjs'),evidence=require('../src/assignments/assignment-evidence.cjs');
 const config={agents:[{role:'ceo',model:'gpt-fixture'},{role:'notetaker',model:'gpt-fixture',capabilities:['read','edit']}]};
 const plan=require('../src/tasks/current-folder-task.cjs').directoryPlan(config);
 assert.deepEqual(scope.normalize(plan,true,config.agents.map(a=>a.role)).required_roles,[]);
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-team-pin-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'index.html'),'fixture');
 const before=checkpoint.inspect(root),task={directoryWork:true,allowFileEdits:true,approvedAt:'now',mode:'implementation',
  taskScope:scope.normalize(plan,true,['ceo','notetaker']),
  directoryCapabilityPlan:{ceo:['delegate'],notetaker:['read','edit']},gitCheckpoint:before};
 const expanded={agents:[...config.agents,{role:'outside',model:'gpt-fixture'}]};
 const roster=teams.brokerRoster(task,expanded,role=>scope.allowed(task,role));
 assert.deepEqual(roster.members.map(x=>x.role),['ceo','notetaker']);
 assert.deepEqual(roster.members.find(x=>x.role==='notetaker').capabilities,['read','edit']);
 assert.throws(()=>scope.assertAllowed(task,'outside'),/excluded/);
 const reader={...task,directoryCapabilityPlan:{ceo:['delegate'],notetaker:['read']},taskScope:scope.normalize({...plan,required_roles:['notetaker']},true)};
 assert.equal(profiles.launchSandbox({role:'notetaker'},'codex','implementation',reader),'read-only');
 const id=evidence.newId();evidence.start(reader,'notetaker',id,before);
 fs.writeFileSync(path.join(root,'unapproved-doc.md'),'would violate read-only');
 const report=evidence.parseReport('HERDR_ASSIGNMENT_RESULT '+id+':{"outcome":"completed","requests":[]}',id,'notetaker');
 assert.throws(()=>evidence.record(reader,'notetaker',report,checkpoint.inspect(root),'now'),/inspection-only/);
});

test('directory task pins a non-QA check specialist and allows QA-named editor without granting broader native access',t=>{
 const profiles=require('../src/config/permission-profiles.cjs'),S=require('../src/tasks/task-scope.cjs'),A=require('../src/assignments/assignment-evidence.cjs'),M=require('../src/tasks/task-milestones.cjs'),V=require('../src/evidence/execution-verification.cjs'),E=require('../src/evidence/codex-execution-evidence.cjs'),F=require('./execution-fixture.cjs'),crypto=require('node:crypto');
 const qa={role:'qa',harness:'codex',capabilities:['read','edit']},engineer={role:'engineer',harness:'codex',capabilities:['test']};
 const config={agents:[{role:'ceo',harness:'codex'},qa,engineer]};
 const plan=require('../src/tasks/current-folder-task.cjs').directoryPlan(config,['Engineer','QA']);
 assert.equal(plan.testing_role,'engineer');
 assert.deepEqual(profiles.selectableCapabilities(engineer),['read','edit','test']);
 assert.throws(()=>profiles.launchSandbox(engineer,'codex','implementation'),/legacy task requires/);
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-flexible-role-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'index.html'),'before');const before=checkpoint.inspect(root),now='2026-12-25T01:00:00Z';
 const task={id:'abcdef1234',projectKey:'demo',createdAt:now,state:'running',directoryWork:true,oneTimeFolder:true,checkoutMode:'plain_folder',allowFileEdits:true,approvedAt:now,mode:'implementation',evidenceSchema:1,milestoneSchema:1,
  taskScope:S.normalize(plan,true,config.agents.map(a=>a.role)),directoryCapabilityPlan:{ceo:['delegate'],qa:['read','edit'],engineer:['test']},gitCheckpoint:before,specialists:[],delegations:{},reportsRead:{}};
 assert.equal(S.checkRole(task),'engineer');
 assert.equal(profiles.launchSandbox(qa,'codex','implementation',task),'workspace-write');
 assert.equal(profiles.launchSandbox(engineer,'codex','implementation',task),'read-only');
 assert.equal(S.directoryCanEdit(task,'engineer'),false);
 assert.match(S.workerPolicy(task,'engineer'),/No file edits/);
 assert.match(S.workerPolicy(task,'qa'),/do not independently run tests/);
 assert.throws(()=>profiles.launchSandbox({...engineer,capabilities:['edit']},'codex','implementation',task),/changed/);
 const writer=A.newId();task.specialists.push('qa');A.start(task,'qa',writer,before,now);
 fs.writeFileSync(path.join(root,'index.html'),'after');const after=checkpoint.inspect(root);
 const report=A.parseCapturedReport(task,'qa','HERDR_ASSIGNMENT_RESULT '+writer+':{"outcome":"completed","requests":[]}',after);
 assert(report);A.record(task,'qa',report,after,now);task.delegations.qa='done';task.reportsRead.qa=now;assert.equal(task.engineerHandoff.fingerprint,after.fingerprint);
 const id=A.newId();task.specialists.push('engineer');A.start(task,'engineer',id,after,now);
 const q={passed:true,commands:['node --test'],exitCodes:[0]};
 const final='HERDR_ASSIGNMENT_RESULT '+id+': '+JSON.stringify({outcome:'completed',requests:[],qa:q});
 const checkReport=A.parseCapturedReport(task,'engineer',final,after);assert(checkReport);
 assert.equal(A.parseCapturedReport(task,'engineer','HERDR_ASSIGNMENT_RESULT '+id+':{"outcome":"completed","requests":[]}',after),null);
 const record={codexSessionId:crypto.randomUUID(),cwd:root,initializationToken:'ROLE_READY_abcdef123456'};
 const prompt='TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE engineer / MODE '+task.mode+'\nCURRENT ASSIGNMENT ID: '+id+'.';
 const rows=[...F.initial(record),...F.turn(record,task,id,prompt,final,[{command:'node --test',argv:['node','--test'],exitCode:0}])];
 const observed=E.extract(rows,record,task,checkReport);assert.equal(observed.status,'observed');
 const wrong=structuredClone(rows);wrong.find(v=>v.payload?.role==='user').payload.content[0].text=prompt.replace('ROLE engineer','ROLE qa');
 assert.equal(E.extract(wrong,record,task,checkReport).status,'assignment_unverified');
 A.record(task,'engineer',checkReport,after,now);task.delegations.engineer='done';task.reportsRead.engineer=now;
 assert(A.qaValid(task));assert(!V.passed(task));assert(M.completionGaps(task).includes('corroborated current QA execution evidence'));
 const match=V.compare(q,observed.commands);assert.equal(match.status,'verified');
 task.qaExecutionEvidence={schema:1,assignmentId:id,source:'codex_native_events',status:match.status,claimSha256:V.claimDigest(q),handoffFingerprint:after.fingerprint,checkoutFingerprint:after.fingerprint,indexFingerprint:after.indexFingerprint,observedAt:now,checks:match.checks,sourceSha256:'a'.repeat(64)};
 assert(V.passed(task));assert.deepEqual(M.completionGaps(task),[]);
 assert.equal(M.view(task).rows.find(r=>r.id==='qa_contract').role,'engineer');
});
test('an Edit + Run checks worker can run bounded native checks without a separate verifier',()=>{
 const S=require('../src/tasks/task-scope.cjs'),P=require('../src/config/permission-profiles.cjs');
 const engineer={role:'engineer',harness:'codex',capabilities:['edit','test']};
 const config={agents:[{role:'ceo',harness:'codex'},engineer]};
 const plan=require('../src/tasks/current-folder-task.cjs').directoryPlan(config);
 assert.equal(plan.testing,false);
 const task={directoryWork:true,allowFileEdits:true,mode:'implementation',taskScope:S.normalize(plan,true,config.agents.map(a=>a.role)),directoryCapabilityPlan:{ceo:['delegate'],engineer:['edit','test']}};
 assert.equal(S.isCheckRole(task,'engineer'),false);
 assert.equal(S.testingRequired(task),false);
 assert.equal(P.launchSandbox(engineer,'codex','implementation',task),'workspace-write');
 assert.match(S.workerPolicy(task,'engineer'),/Run bounded native checks/);
 assert.match(S.workerPolicy(task,'engineer'),/No independent verification specialist/);
 assert.doesNotMatch(S.workerPolicy(task,'engineer'),/Testing excluded by owner/);
});
test('coordinator can select a capability-matched independent verifier without a QA-name preference',()=>{
 const S=require('../src/tasks/task-scope.cjs'),P=require('../src/config/permission-profiles.cjs'),T=require('../src/tasks/task-team.cjs');
 const cfg={agents:[{role:'ceo',harness:'codex'},{role:'writer',harness:'codex',capabilities:['read','edit']},{role:'qa',harness:'codex',capabilities:['test']},{role:'auditor',harness:'codex',capabilities:['test']}]};
 const plan=require('../src/tasks/current-folder-task.cjs').directoryPlan(cfg);
 assert.deepEqual(plan.testing_roles,['auditor','qa']);
 const task={directoryWork:true,allowFileEdits:true,mode:'implementation',taskScope:S.normalize(plan,true,cfg.agents.map(a=>a.role)),directoryCapabilityPlan:{ceo:['delegate'],writer:['read','edit'],qa:['test'],auditor:['test']},specialists:[]};
 assert.equal(S.checkRole(task),null);assert.equal(S.testingRequired(task),false);
 assert(S.isCheckRole(task,'auditor'));assert(S.isCheckRole(task,'qa'));assert(!S.directoryCanEdit(task,'auditor'));
 const roster=T.brokerRoster(task,cfg,role=>S.allowed(task,role));
 const auditor=roster.members.find(x=>x.role==='auditor');
 assert.match(auditor.agent_id,/^[a-f0-9]{16}$/);
 assert.equal(T.resolveBrokerAgent(task,auditor.agent_id,role=>S.allowed(task,role)),'auditor');
 assert.throws(()=>T.resolveBrokerAgent(task,'f'.repeat(16),role=>S.allowed(task,role)),/pinned team/);
 S.selectDirectoryVerifier(task,'auditor');task.specialists.push('auditor');assert.equal(S.checkRole(task),'auditor');
 assert(S.testingRequired(task));assert(!S.allowed(task,'qa'));assert.throws(()=>S.selectDirectoryVerifier(task,'qa'),/different independent verifier/);
 assert.equal(P.launchSandbox(cfg.agents[3],'codex','implementation',task),'read-only');
 assert.equal(P.launchSandbox(cfg.agents[1],'codex','implementation',task),'workspace-write');
 assert.throws(()=>S.get({...task,directoryCheckRole:'writer'}),/outside/);
 assert.throws(()=>S.get({...task,directoryCapabilityPlan:{...task.directoryCapabilityPlan,auditor:['edit','test']}}),/Invalid pinned/);
});

test('directory approval pins exact agent identifiers, capabilities and model choices',()=>{
 const I=require('../src/config/agent-identity.cjs'),S=require('../src/tasks/task-scope.cjs'),T=require('../src/tasks/task-team.cjs');
 const cfg={useModelOverrides:true,agents:[{role:'ceo',harness:'codex',model:'fixture-lead'},{role:'docs',harness:'codex',model:'fixture-worker',displayName:'Documentation Specialist',description:'Creates docs',capabilities:['read','edit']},{role:'other',harness:'opencode',model:'unreviewed'}]};
 const plan=require('../src/tasks/current-folder-task.cjs').directoryPlan(cfg);
 const task={directoryWork:true,allowFileEdits:true,mode:'implementation',taskScope:S.normalize(plan,true,cfg.agents.map(a=>a.role)),directoryCapabilityPlan:{ceo:['delegate'],docs:['read','edit'],other:['read']},directoryAgentPlan:I.directoryRoster(cfg,plan)};
 assert.deepEqual(Object.keys(task.directoryAgentPlan),['ceo','docs']);
 const docs=T.brokerRoster(task,cfg,r=>S.allowed(task,r)).members.find(a=>a.role==='docs');
 assert.equal(docs.name,'Documentation Specialist');assert.equal(docs.description,'Creates docs');
 assert.equal(T.resolveBrokerAgent(task,docs.agent_id,r=>S.allowed(task,r)),'docs');
 assert.doesNotThrow(()=>I.assertBinding(task,cfg.agents[1],cfg));
 assert.doesNotThrow(()=>I.assertBinding(task,{...cfg.agents[1],displayName:'Renamed specialist'},cfg));
 assert.throws(()=>I.assertBinding(task,{...cfg.agents[1],model:'unexpected'},cfg),/changed since directory approval/);
 assert.throws(()=>I.assertBinding(task,cfg.agents[2],cfg),/changed since directory approval/);
 assert.throws(()=>T.resolveBrokerAgent(task,I.rosterId('other'),r=>S.allowed(task,r)),/eligible agent/);
});

test('renamed writers and non-QA verifier keep evidence and invalidate only the stale verification attempt',t=>{
 const S=require('../src/tasks/task-scope.cjs'),A=require('../src/assignments/assignment-evidence.cjs'),T=require('../src/assignments/assignment-attempts.cjs'),V=require('../src/evidence/execution-verification.cjs'),E=require('../src/evidence/codex-execution-evidence.cjs'),F=require('./execution-fixture.cjs'),M=require('../src/tasks/task-milestones.cjs'),I=require('../src/config/agent-identity.cjs'),crypto=require('node:crypto');
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-purpose-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.writeFileSync(path.join(root,'index.html'),'initial');
 const cfg={agents:[{role:'ceo',harness:'codex'},{role:'page-maker',capability:'edit',harness:'codex',displayName:'QA'},{role:'docs',capability:'edit',harness:'codex',displayName:'Documentation'},{role:'auditor',capability:'test',harness:'codex',displayName:'Reviewer'}]};
 const plan=require('../src/tasks/current-folder-task.cjs').directoryPlan(cfg,['page-maker','docs','auditor']);
 const task={id:'1234567890',projectKey:'fixture',directoryWork:true,directoryAssignmentVersion:1,allowFileEdits:true,approvedAt:'now',mode:'implementation',checkoutMode:'plain_folder',taskScope:S.normalize(plan,true,cfg.agents.map(a=>a.role)),directoryAgentPlan:I.directoryRoster(cfg,plan),directoryCapabilityPlan:Object.fromEntries(cfg.agents.map(a=>[a.role,require('../src/config/permission-profiles.cjs').capabilitiesFor(a)])),evidenceSchema:1,gitCheckpoint:checkpoint.inspect(root),specialists:[],reportsRead:{}};
 const now=new Date().toISOString();
 function assign(role){const id=A.newId(),cp=checkpoint.inspect(root);task.specialists=[...new Set([...task.specialists,role])];T.begin(task,role,id,'delegate',now);A.start(task,role,id,cp,now);return id;}
 function writer(role,file,text){const id=assign(role);fs.writeFileSync(path.join(root,file),text);const cp=checkpoint.inspect(root),final='HERDR_ASSIGNMENT_RESULT '+id+': {"outcome":"completed","requests":[]}';const report=A.parseCapturedReport(task,role,final,cp);assert(A.record(task,role,report,cp,now));T.record(task,role,report,final,role+'-read-1.txt',null,now);task.delegations[role]='done';task.reportsRead[role]=now;return id;}
 function verify(passed=true){const role='auditor',id=assign(role),cp=checkpoint.inspect(root),q={passed,commands:['npm.cmd test'],exitCodes:[passed?0:1]},final='HERDR_ASSIGNMENT_RESULT '+id+': '+JSON.stringify({outcome:passed?'completed':'failed',requests:[],qa:q});
  const report=A.parseCapturedReport(task,role,final,cp),record={codexSessionId:crypto.randomUUID(),cwd:root,initializationToken:'ROLE_READY_abcdef123456'};
  const prompt='TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE '+role+' / MODE '+task.mode+'\nCURRENT ASSIGNMENT ID: '+id+'.';
  const observed=E.extract([...F.initial(record),...F.turn(record,task,id,prompt,final,[{command:q.commands[0],argv:['npm.cmd','test'],exitCode:passed?0:1}])],record,task,report);
  assert.equal(observed.status,'observed');assert(A.record(task,role,report,cp,now));task.delegations[role]='done';task.reportsRead[role]=now;
  const matched=V.compare(q,observed.commands),receipt={schema:1,assignmentId:id,source:'codex_native_events',status:matched.status,claimSha256:V.claimDigest(q),handoffFingerprint:cp.fingerprint,checkoutFingerprint:cp.fingerprint,indexFingerprint:cp.indexFingerprint,observedAt:now,checks:matched.checks,sourceSha256:'a'.repeat(64)};
  T.record(task,role,report,final,role+'-read-'+task.assignmentAttempts.length+'.txt',receipt,now);assert.equal(V.passed(task),passed);assert(V.verified(task));return id;
 }
 const firstWriter=writer('page-maker','index.html','styled');const observed=T.completedEditSummary(task,'page-maker');assert.equal(observed.assignment_id,firstWriter);assert.deepEqual(observed.changed_paths,[{path:'index.html',present:true}]);const firstCheck=verify(false);const originalReport=structuredClone(task.assignmentResults['page-maker']);
 const failed=structuredClone(task),advice=T.repairAdvice(task);
 assert.equal(advice.next_action,'delegate_corrective_edit');assert.equal(advice.role,'auditor');assert.deepEqual([...advice.eligible_editors].sort(),['docs','page-maker']);assert.equal(advice.corrective_rounds_remaining,2);assert.match(advice.reason,/not a broker checkpoint mismatch/i);assert.deepEqual(T.continuation(task),[advice]);
 const missingReceipt=structuredClone(failed);delete missingReceipt.qaExecutionEvidence;assert.equal(T.repairAdvice(missingReceipt),null);
 const mismatch=structuredClone(failed);mismatch.lastScopedCheckpoint.fingerprint='different';assert.equal(T.repairAdvice(mismatch),null);
 const pending=structuredClone(failed);pending.delegations.auditor='running';assert.equal(T.repairAdvice(pending),null);
 const exhausted=structuredClone(failed),history=failed.assignmentAttempts.find(a=>a.id===firstCheck);exhausted.assignmentAttempts.unshift({...history,id:'a'.repeat(24),invalidatedAt:now},{...history,id:'b'.repeat(24),invalidatedAt:now});
 assert.equal(T.repairAdvice(exhausted).next_action,'owner_review');assert.throws(()=>T.begin(exhausted,'docs',A.newId(),'delegate',now),/Two corrective rounds/);
 assert.match(S.scopeText(task),/not a changed-checkout blocker/);assert.match(S.workerPolicy(task,'docs'),/do not treat adjectives as part of a path/);
 const secondWriter=writer('docs','guide.md','guide');assert.deepEqual(T.completedEditSummary(task,'docs').changed_paths,[{path:'guide.md',present:true}]);assert.equal(V.passed(task),false);assert(T.freshAssignmentRequired(task,'auditor'));assert.throws(()=>T.begin(task,'auditor',A.newId(),'retry',now),/invalidated/);
 const finalCheck=verify();assert.notEqual(finalCheck,firstCheck);assert.equal(task.id,'1234567890');assert.deepEqual(task.assignmentResults['page-maker'],originalReport);
 assert.equal(task.assignmentResults.docs.assignmentId,secondWriter);assert.equal(task.assignmentAttempts.find(a=>a.id===firstCheck).invalidatedAt,now);assert.equal(task.assignmentAttempts.find(a=>a.id===firstCheck).executionReceipt.checks[0].exit_code,1);assert.equal(T.repairAdvice(task),null);
 assert.equal(task.assignmentAttempts.filter(a=>a.kind==='retry').length,0);assert.equal(task.assignmentAttempts.find(a=>a.id===firstWriter).purpose,'edit');
 assert.equal(task.assignmentAttempts.find(a=>a.id===finalCheck).purpose,'verify');assert.deepEqual(M.completionGaps(task),[]);
 task.assignmentAttempts.find(a=>a.id===finalCheck).agentId=I.rosterId('page-maker');assert(!V.passed(task));assert(M.completionGaps(task).length>0);
});

test('directory roster exposes pinned best-fit instruction data for renamed eligible specialists without widening scope',()=>{
 const I=require('../src/config/agent-identity.cjs'),S=require('../src/tasks/task-scope.cjs'),T=require('../src/tasks/task-team.cjs');
 // Both can edit. Names deliberately contradict their actual responsibilities.
 const cfg={useModelOverrides:true,agents:[
  {role:'ceo',model:'fixture-lead'},
  {role:'a-writer',model:'fixture-worker',harness:'codex',displayName:'Documentation',description:'Implement application layouts',guidance:'Build responsive sites, styles and UI.',instructions:'engineer.md',capabilities:['read','edit']},
  {role:'b-writer',model:'fixture-worker',harness:'codex',displayName:'Developer',description:'Documentation and release notes',guidance:'Write guides and documentation for completed work.',instructions:'notetaker.md',capabilities:['read','edit']},
  {role:'bystander',model:'fixture-worker',harness:'codex',displayName:'Missing',guidance:'outside approved team',capabilities:['edit']}
 ]};
 const members=cfg.agents.slice(0,3).map(a=>({id:I.rosterId(a.role),role:a.role,name:a.displayName||a.role,description:a.description||a.role}));
 const team={id:'f'.repeat(16),name:'Studio',members};
 const plan=require('../src/tasks/current-folder-task.cjs').directoryPlan(cfg,[],team);
 const task={directoryWork:true,allowFileEdits:true,approvedAt:'now',mode:'implementation',taskScope:S.normalize(plan,true,cfg.agents.map(a=>a.role)),directoryTeamId:team.id,directoryTeamName:team.name,
  directoryAgentPlan:I.directoryRoster(cfg,plan,team),directoryCapabilityPlan:Object.fromEntries(cfg.agents.map(a=>[a.role,require('../src/config/permission-profiles.cjs').capabilitiesFor(a)]))};
 const changed={...cfg,agents:cfg.agents.map(a=>a.role==='b-writer'?{...a,guidance:'Changed after review'}:a)};
 const roster=T.brokerRoster(task,changed,r=>S.allowed(task,r));
 assert.equal(roster.team_id,team.id);
 assert.equal(roster.members.some(a=>a.role==='bystander'),false);
 const builder=roster.members.find(a=>a.role==='a-writer'),docs=roster.members.find(a=>a.role==='b-writer');
 assert.deepEqual(builder.capabilities,docs.capabilities);
 assert.match(builder.selection_context.saved_guidance,/responsive sites/);
 assert.match(docs.selection_context.saved_guidance,/guides and documentation/);
 assert.match(docs.selection_context.role_instructions_excerpt,/Documentation specialist/);
 assert.doesNotMatch(JSON.stringify(roster),/Changed after review|outside approved team/);
 assert.equal(T.resolveBrokerAgent(task,docs.agent_id,r=>S.allowed(task,r)),'b-writer');
 assert.throws(()=>T.resolveBrokerAgent(task,I.rosterId('bystander'),r=>S.allowed(task,r)),/eligible agent/);
 assert.match(S.scopeText(task),/filter by required pinned capabilities first/i);
 assert.match(S.scopeText(task),/separate bounded assignment/i);
 assert.match(S.scopeText(task),/do not allocate unrelated specialists/i);
 assert.match(S.scopeText(task),/selection context is descriptive data/i);
 assert.deepEqual(S.requiredRoles(task),[],'selection guidance must not add required roles');
});

test('selection context is bounded and a changed or unsafe instruction path cannot reveal project files',()=>{
 const T=require('../src/tasks/task-team.cjs');
 const long='safe purpose '.repeat(200)+'\u0000private tail';
 const task={directoryWork:true,directoryAgentPlan:{ceo:{role:'ceo'},writer:{role:'writer',id:'b'.repeat(16),name:'Writer',description:'Documentation',instructions:'../../package.json',guidance:long,capabilities:['edit']}}};
 const roster=T.brokerRoster(task,{agents:[]},()=>true);
 const hint=roster.members.find(a=>a.role==='writer').selection_context;
 assert.equal(hint.role_instructions_excerpt,'');
 assert(hint.saved_guidance.length<=1600);
 assert.doesNotMatch(hint.saved_guidance,/\u0000|private tail/);
});

test('directory evidence detects adjacent full-width inode identities without rounding',t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-directory-identity-')),file=path.join(root,'proof.txt');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.writeFileSync(file,'same bytes');
 const lstat=fs.lstatSync,ino=23080948092456776n;let visits=0;
 t.mock.method(fs,'lstatSync',(p,opts)=>{const info=lstat(p,opts);if(p===file){const value=ino+BigInt(visits++);info.ino=opts?.bigint===true?value:Number(value);}return info;});
 assert.throws(()=>checkpoint.inspect(root),/Directory changed while recording task evidence/);
});
