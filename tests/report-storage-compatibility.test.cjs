'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const base=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'mv-report-compat-'));
process.env.HSO_DATA_DIR=root;process.env.HSO_TEST_MODE='1';
const c=require('../src/common.cjs'),reports=require('../src/tasks/report-store.cjs');
const sid='fixture-session-0123',tag='23e84b0654';
const task={projectKey:'fixture',id:'0123456789',createdAt:'2026-12-29T01:02:03+05:30'};
const legacy=path.join(root,'reports',tag,task.id,'REPORT.md');
test.after(()=>{
 if(path.dirname(root)===base&&fs.realpathSync.native(root)===root)fs.rmSync(root,{recursive:true,force:true});
});

test('stable session-tag path and UTC report directory preserve existing storage layout',()=>{
 assert.equal(c.sessionTag(sid),tag);
 assert.doesNotThrow(()=>c.assertSessionId(sid));
 assert.throws(()=>c.assertSessionId('../unsafe'),/session_id must be/);
 assert.equal(c.pendingEndPath(sid),path.join(root,'end-'+tag+'.pending'));
 assert.equal(reports.directory(task),path.join(root,'reports','fixture','2026','12','28','193203Z-'+task.id));
});

test('legacy report reads only the exact session-tag path for a historical task without project identity',()=>{
 fs.mkdirSync(path.dirname(legacy),{recursive:true});
 fs.writeFileSync(legacy,'historical result');
 const saved={...task,reportPath:legacy},session={id:sid,tag};
 assert.equal(reports.readFinal(saved,session),'historical result');
 assert.throws(()=>reports.readFinal(saved,{id:sid,tag:'0000000000'}),/not owned/);
 assert.throws(()=>reports.readFinal(saved,{id:'another-session',tag}),/not owned/);
 assert.throws(()=>reports.readFinal({...saved,projectIdentity:{schema:1}},session),/not owned/);
 assert.throws(()=>reports.readFinal({...saved,reportPath:path.join(root,'outside','REPORT.md')},session),/not owned/);
 assert.equal(reports.readFinal({...saved,reportPath:null},session),'');
 fs.unlinkSync(legacy);
 assert.equal(reports.readFinal(saved,session),'');
});

test('worker captures never overwrite evidence at the same timestamp, even when the collision limit is reached',t=>{
 const stamp=1790000000000;
 t.mock.method(Date,'now',()=>stamp);
 const first=reports.workerCapture(task,'engineer','first attempt');
 const second=reports.workerCapture(task,'engineer','second attempt');
 assert.equal(path.basename(first),'engineer-read-'+stamp+'.txt');
 assert.equal(path.basename(second),'engineer-read-'+(stamp+1)+'.txt');
 assert.equal(reports.readWorker(task,'engineer',first),'first attempt');
 assert.equal(reports.readWorker(task,'engineer',second),'second attempt');
 for(let i=2;i<100;i++)fs.writeFileSync(path.join(reports.directory(task),'engineer-read-'+(stamp+i)+'.txt'),'reserved '+i,{flag:'wx'});
 assert.throws(()=>reports.workerCapture(task,'engineer','must not overwrite'),/collision limit/);
 assert.equal(reports.readWorker(task,'engineer',first),'first attempt');
 assert.equal(reports.readWorker(task,'engineer',second),'second attempt');
 assert.throws(()=>reports.readWorker(task,'qa',first),/not owned/);
});

test('modern final report preserves content and redacts only the existing broker grant shape',()=>{
 const result='Completed. mvceo_'+('a'.repeat(64))+' saved.';
 const file=reports.writeOwned(task,'REPORT.md',result);
 assert.equal(reports.readFinal({...task,reportPath:file,projectIdentity:{schema:1}}),'Completed. [redacted broker grant] saved.');
 assert.throws(()=>reports.writeOwned(task,'../REPORT.md','bad'),/Invalid owned report name/);
});
