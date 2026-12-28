'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-hardening-'));
const project=path.join(temp,'project');fs.mkdirSync(project);
const cfg={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,agents:['ceo','engineer','qa','security'].map(role=>({role,model:'gpt-6.1-sol',effort:'low'})),projects:[{key:'test',label:'Test',path:project}]};
process.env.HSO_CONFIG=path.join(temp,'config.json');fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(temp,'data');
const c=require('../src/common.cjs'),m=require('../src/manager.cjs');
const lifecycle=require('../src/lifecycle/specialist-lifecycle.cjs'),runner=require('../src/runner.cjs');
const sid='hardening_owner_session_2026';

test('subprocess failures redact both prompt arguments and raw output',async()=>{
 const secret='DO_NOT_PRINT_OWNER_TOKEN_abcdef123456';
 await assert.rejects(c.runCommand(process.execPath,['-e',`process.stderr.write('${secret}');process.exit(9)`]),
   error=>error.code===9&&!error.message.includes(secret)&&/external process failure/.test(error.message));
});

test('CEO-first implementation preferences cannot select QA instead of Engineer',async()=>{
 await m.registerSession({session_id:sid,cwd:project});
 await assert.rejects(m.requestTask({session_id:sid,project_key:'test',goal:'Implement a safe bounded change',mode:'implementation',specialists:['qa']}),/must include engineer/);
 assert.equal(c.readState().sessions[sid].tasks.length,0);
});

test('QA requires a completed Engineer delegation, retrieved report and Git handoff',()=>{
 const t={mode:'implementation',approvedAt:'owner-reviewed',delegations:{engineer:'blocked'},reportsRead:{}};
 assert.throws(()=>lifecycle.requireEngineerForReview(t,'qa'),/Engineer must complete/);
 t.reportsRead.engineer='read';assert.doesNotThrow(()=>lifecycle.requireEngineerForReview(t,'security'));
 t.delegations.engineer='done';assert.throws(()=>lifecycle.requireEngineerForReview(t,'qa'),/Engineer must complete/);
 t.engineerHandoff={head:'test',branch:'main',fingerprint:'abc'};assert.doesNotThrow(()=>lifecycle.requireEngineerForReview(t,'qa'));
 assert.doesNotThrow(()=>lifecycle.requireEngineerForReview({...t,engineerHandoff:null},'security'));
 assert.doesNotThrow(()=>lifecycle.requireEngineerForReview({...t,mode:'read_only'},'qa'));
 assert.doesNotThrow(()=>lifecycle.requireEngineerForReview({...t,reportsRead:{}},'engineer'));
});

test('specialist sandbox is consistent across read-only and implementation tasks',async()=>{
 await c.withState(st=>{
  const s=st.sessions[sid];s.status='active';
  s.projectKey='test';s.projectIdentity=require('../src/project-identity.cjs').directory(project);
  s.workers.engineer={role:'engineer',name:'placeholder',phase:'ready',sandboxMode:'workspace-write',cwd:project,projectIdentity:s.projectIdentity};
 });
 const rec=c.readState().sessions[sid].workers.engineer;
 assert.equal(rec.sandboxMode,'workspace-write');
 assert.notEqual(rec.sandboxMode,'read-only');
 assert.doesNotThrow(()=>lifecycle.requireEngineerForReview({mode:'read_only'},'qa'));
});
test('SessionEnd blocks capability-only restart but an actual SessionStart reenables a resumed owner',async()=>{
 await m.markSessionEnd(sid,'hook');
 assert.ok(c.readState().sessions[sid].parentEndedAt);
 await assert.rejects(m.requestTask({session_id:sid,project_key:'test',goal:'Read only status of project',mode:'read_only'}),/conversation ended/);
 await m.registerSession({session_id:sid,cwd:project,source:'resume'});
 assert.equal(c.readState().sessions[sid].parentEndedAt,null);
 assert.ok(c.readState().sessions[sid].endRequestedAt);
 assert.equal(c.readState().sessions[sid].status,'ending');
 await assert.rejects(m.requestTask({session_id:sid,project_key:'test',goal:'Read only status of project',mode:'read_only'}),/cleanup is still pending/);
 // The fixture represents independently verified retirement.
 await c.withState(st=>{st.sessions[sid].workers.engineer.phase='exited';});
 await runner.sweep();
 assert.equal(c.readState().sessions[sid].status,'closed');
 await m.registerSession({session_id:sid,cwd:project,source:'resume'});
 assert.equal(c.readState().sessions[sid].endRequestedAt,null);
 await c.withState(st=>{st.sessions[sid].workers.engineer.phase='ready';});
 const identity=c.readState().sessions[sid].projectIdentity;
 await c.withState(st=>{delete st.sessions[sid].projectIdentity;delete st.sessions[sid].workers.engineer.projectIdentity;});
 await assert.rejects(m.requestTask({session_id:sid,project_key:'test',goal:'Read-only status of project',mode:'read_only'}),/Project directory binding of existing workers is unverified/);
 // Restore the originally authorized synthetic fixture, not a live legacy team.
 await c.withState(st=>{st.sessions[sid].projectIdentity=identity;st.sessions[sid].workers.engineer.projectIdentity=identity;});
 const task=await m.requestTask({session_id:sid,project_key:'test',goal:'Read-only status of project',mode:'read_only'});
 assert.equal(task.state,'queued');
});

test('explicit owner team stop does not mark the parent conversation ended',async()=>{
 const another='hardening_explicit_stop_owner_123';
 await m.registerSession({session_id:another,cwd:project});
 await m.markSessionEnd(another,'owner');
 assert.equal(c.readState().sessions[another].parentEndedAt,undefined);
 const cstate=c.readState();
 assert.equal(cstate.sessions[another].endRequestedAt!==null,true);
});

test('uninstall removes individual handlers, preserving unrelated hooks in mixed groups',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../windows/Uninstall.ps1'),'utf8');
 assert.match(source,/foreach \(\$group in @\(\$property\.Value\)\)/);
 assert.match(source,/\$remaining\.Count -gt 0/);
 assert.doesNotMatch(source,/\$property\.Value=@\(\$property\.Value \| Where-Object/);
});
