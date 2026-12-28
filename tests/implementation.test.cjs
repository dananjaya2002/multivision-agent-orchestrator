'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cp=require('node:child_process');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-implementation-'));
test.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const proj=path.join(tmp,'repo');fs.mkdirSync(proj);
function git(args){const x=cp.spawnSync('git',['-C',proj,...args],{encoding:'utf8'});if(x.status!==0)throw new Error(x.stderr||x.stdout);return x.stdout.trim();}
git(['init']);git(['config','user.email','test@example.invalid']);git(['config','user.name','Test']);
fs.writeFileSync(path.join(proj,'README.md'),'safe test repository\n');fs.writeFileSync(path.join(proj,'.gitignore'),'/.multivision-artifacts/\n');git(['add','.gitignore']);git(['add','README.md']);git(['commit','-m','initial']);
const isolated=path.join(tmp,'isolated');git(['worktree','add','-b','task',isolated]);
const approval={path:isolated,baseline:git(['rev-parse','HEAD'])};
const config={maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,agents:['ceo','cto','engineer','qa','security','devops'].map(role=>({role,model:'gpt-6.1-sol',effort:'low'})),projects:[{key:'test',label:'Test Repo',path:proj}]};
const file=path.join(tmp,'config.json');fs.writeFileSync(file,JSON.stringify(config));
process.env.HSO_CONFIG=file;process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(tmp,'data');process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
const m=require('../src/manager.cjs'),c=require('../src/common.cjs'),r=require('../src/runner.cjs');const sid='thr_implementation_session_7751';
test('authorized implementation queues without a separate approval',async()=>{
 await m.registerSession({session_id:sid,cwd:proj});
 const t=await m.requestTask({session_id:sid,project_key:'test',goal:'Implement a safe change in the test repository.',mode:'implementation',task_workspace:approval,specialists:['engineer','qa']});
 assert.equal(t.state,'queued');assert.equal(t.allow_file_edits,true);
 const planned=c.readState().sessions[sid].tasks[0];assert.deepEqual(planned.specialists,['engineer']);assert.deepEqual(planned.preferredRoles,['engineer','qa']);
 assert.equal(fs.existsSync(path.join(c.DATA_DIR,'worktrees')),false);
 assert.equal(fs.existsSync(process.env.HSO_MOCK_HERDR_STATE),false);
});
test('CEO and initial Engineer share the approved existing linked worktree',async()=>{
 const id=c.readState().sessions[sid].tasks[0].id;
 await assert.rejects(m.approveTask(id,true),/removed/);
 await r.runSession(sid);
 const t=c.readState().sessions[sid].tasks[0];
 assert.equal(t.state,'incomplete');
 assert.equal(c.readState().sessions[sid].workers.qa,undefined);
 const projects=require('../src/project-identity.cjs');
 assert(projects.equal(t.checkoutIdentity,projects.directory(isolated)));
 assert.equal(t.worktreePath,projects.directory(isolated).path);
 const {ceo,workers}=c.readState().sessions[sid];
 for(const record of [ceo,workers.engineer])assert(projects.equal(record.checkoutIdentity,t.checkoutIdentity));
 assert.equal(t.checkoutMode,'linked');
 assert.ok(t.gitCheckpoint.head);
 assert.equal(git(['status','--short']), '');
 assert.equal(git(['worktree','list']).split(/\r?\n/).length,2);
 assert.equal(fs.existsSync(path.join(c.DATA_DIR,'worktrees')),false);
 assert.ok(fs.existsSync(t.reportPath));
});
test('continuation retains the approved project checkout and refuses ambiguous requests',async()=>{
 const before=c.readState().sessions[sid].tasks[0];
 await assert.rejects(m.resumeTask(sid,before.id),/no unfinished delegation/);
 await c.withState(async st=>{const t=st.sessions[sid].tasks[0];t.delegations={engineer:'running'};});
 await assert.rejects(m.resumeTask('wrong_session_123456',before.id),/session|Owner/i);
 const queued=await m.resumeTask(sid,before.id);assert.equal(queued.state,'queued');
 await assert.rejects(m.resumeTask(sid,before.id),/no unfinished delegation/);
 await r.runSession(sid);
 const after=c.readState().sessions[sid].tasks[0];
 assert.equal(after.worktreePath,before.worktreePath);
 assert.deepEqual(after.checkoutIdentity,before.checkoutIdentity);
 assert.equal(after.state,'incomplete');assert.match(after.error,/engineer/);
 await c.withState(st=>{st.sessions[sid].tasks[0].worktreePath=proj;});
 await assert.rejects(m.resumeTask(sid,before.id),/directory identity/);
 assert.equal(git(['status','--short']),'');
});

test('continuation shares the submission conflict guard across two owner sessions',async()=>{
 const first='shared_checkout_first_123',second='shared_checkout_second_456';
 const target=path.join(tmp,'resume-conflict');
 git(['worktree','add','-b','resume-conflict',target]);
 const request={project_key:'test',goal:'Implement a bounded fixture change',mode:'implementation',
  task_workspace:{path:target,baseline:approval.baseline}};
 await m.registerSession({session_id:first});
 await m.registerSession({session_id:second});
 const original=await m.requestTask({...request,session_id:first});
 await c.withState(st=>Object.assign(st.sessions[first].tasks[0],{
  state:'incomplete',ceoDispatched:true,delegations:{engineer:'running'}
 }));
 const competing=await m.requestTask({...request,session_id:second});
 await assert.rejects(m.resumeTask(first,original.task_id),/checkout is already in use/i);
 assert.equal(c.readState().sessions[first].tasks[0].state,'incomplete');
 await c.withState(st=>{
  const session=st.sessions[second];
  session.tasks.find(t=>t.id===competing.task_id).state='incomplete';
  session.ceo={phase:'ready',checkoutIdentity:session.tasks[0].checkoutIdentity};
 });
 const tag=c.readState().sessions[second].tag;
 await assert.rejects(m.resumeTask(first,original.task_id),error=>
  error.message.includes(tag)&&/original owner session/.test(error.message));
 await c.withState(st=>{st.sessions[second].endRequestedAt=c.ISO();});
 await assert.rejects(m.resumeTask(first,original.task_id),/wait for verified agent exit/i);
 await c.withState(st=>{st.sessions[second].ceo.phase='exited';});
 assert.equal((await m.resumeTask(first,original.task_id)).state,'queued');
});

test('invalid committed artifact and QA prerequisites leave no provisioned checkout or branch',async()=>{
 const owner='workspace_preflight_owner_123';
 await m.registerSession({session_id:owner});
 const target=path.join(tmp,'rejected-provision'),branch='preflight-retry';
 const submit=(baseline,scope)=>m.requestTask({
  session_id:owner,project_key:'test',goal:'Implement and test a bounded fixture change',allow_file_edits:true,
  task_workspace:{path:target,baseline,create_branch:branch},task_scope:scope
 });
 const assertUnused=()=>{
  assert.equal(fs.existsSync(target),false);
  assert.equal(git(['branch','--list',branch]),'');
  assert.equal(git(['worktree','list','--porcelain']).includes('rejected-provision'),false);
  assert.deepEqual(c.readState().sessions[owner].tasks,[]);
 };
 const scope={implementation:true,testing:true};
 const ignorePath=path.join(proj,'.gitignore');
 fs.writeFileSync(ignorePath,'/unrelated-output/\n');
 git(['add','.gitignore']);git(['commit','-m','fixture without artifact rule']);
 const missingIgnore=git(['rev-parse','HEAD']);
 fs.writeFileSync(ignorePath,'/.multivision-artifacts/\n');
 fs.mkdirSync(path.join(proj,'tests'));
 fs.writeFileSync(path.join(proj,'tests','existing.test.cjs'),'fixture\n');
 git(['add','.gitignore','tests']);git(['commit','-m','fixture with existing test']);
 const existingTest=git(['rev-parse','HEAD']);
 fs.mkdirSync(path.join(proj,'.multivision-artifacts'));
 fs.writeFileSync(path.join(proj,'.multivision-artifacts','tracked.txt'),'fixture\n');
 git(['add','-f','.multivision-artifacts/tracked.txt']);git(['commit','-m','fixture with a tracked artifact']);
 const trackedArtifact=git(['rev-parse','HEAD']);
 for(const [baseline,taskScope,error] of [
  [missingIgnore,scope,/root ignore rule/],
  [trackedArtifact,scope,/untracked directory/],
  [existingTest,{...scope,qa_test_paths:['tests/existing.test.cjs']},/existing tests are protected|new test path already exists/i]
 ]){
  await assert.rejects(submit(baseline,taskScope),error);
  assertUnused();
 }
 const accepted=await submit(existingTest,{...scope,qa_test_paths:['tests/new.test.cjs']});
 assert.equal(accepted.state,'queued');
 assert.ok(fs.existsSync(target));
});
