'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const base=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'mv-owned-alias-'));
const actual=path.join(root,'actual'),alias=path.join(root,'configured-alias');
fs.mkdirSync(actual);fs.symlinkSync(actual,alias,process.platform==='win32'?'junction':'dir');
process.env.HSO_DATA_DIR=path.join(alias,'state');process.env.HSO_TEST_MODE='1';
const reports=require('../src/tasks/report-store.cjs'),saved=require('../src/sessions/saved-role-session.cjs'),{readVerifiedPrefix}=require('../src/verified-file.cjs');
test.after(()=>{if(path.dirname(root)===base&&fs.realpathSync.native(root)===root){fs.unlinkSync(alias);fs.rmSync(root,{recursive:true,force:true});}});
test('configured data base alias is canonicalized only after exact owned directory checks',()=>{
 const task={projectKey:'fixture',id:'0123456789',createdAt:'2026-12-29T00:00:00Z'};
 const file=reports.writeOwned(task,'REPORT.md','Owned report');
 assert.equal(reports.readFinal({...task,reportPath:file}),'Owned report');
 assert.notEqual(fs.realpathSync.native(file),file,'fixture must exercise a noncanonical configured base');
 const linked=path.join(root,'outside.txt');fs.writeFileSync(linked,'outside');
 fs.unlinkSync(file);fs.linkSync(linked,file);
 assert.throws(()=>reports.readFinal({...task,reportPath:file}),/identity changed or could not be verified/);
 fs.unlinkSync(file);fs.writeFileSync(file,'Owned report');
 assert.throws(()=>reports.readFinal({...task,reportPath:linked}),/not owned/);
});
test('saved transcript discovery returns the native canonical path from a configured home alias',()=>{
 const home=path.join(alias,'codex'),sessions=path.join(home,'sessions');fs.mkdirSync(sessions,{recursive:true});
 const id='12345678-1234-1234-1234-123456789abc',file=path.join(sessions,'rollout-'+id+'.jsonl');
 const content=JSON.stringify({type:'session_meta',payload:{id,cwd:actual}})+'\n';fs.writeFileSync(file,content);
 const resolved=saved.findTranscript(id,actual,home);
 assert.equal(resolved,fs.realpathSync.native(file));assert.equal(readVerifiedPrefix(resolved).toString(),content);
 // A transcript link pointing outside the owned sessions root cannot match.
 const wrong='12345678-1234-1234-1234-123456789abd';const outsideDir=path.join(root,'outside-sessions');fs.mkdirSync(outsideDir);const outside=path.join(outsideDir,'rollout-'+wrong+'.jsonl');
 fs.writeFileSync(outside,JSON.stringify({type:'session_meta',payload:{id:wrong,cwd:actual}})+'\n');
 const redirected=path.join(sessions,'redirect');fs.symlinkSync(outsideDir,redirected,process.platform==='win32'?'junction':'dir');
 try{assert.equal(Boolean(saved.findTranscript(wrong,actual,home)),false);}finally{fs.unlinkSync(redirected);}
});
