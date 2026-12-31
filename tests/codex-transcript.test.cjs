'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
test('owned Codex transcript discovery works without role configuration and refuses ambiguous metadata',()=>{
 const script=`
 const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const T=require('./src/sessions/codex-transcript.cjs');
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-transcript-boundary-'));
 try{
  const id='12345678-1234-1234-1234-123456789abc',home=path.join(root,'codex'),cwd=path.join(root,'project'),folder=path.join(home,'sessions','2026','01');
  fs.mkdirSync(cwd);fs.mkdirSync(folder,{recursive:true});
  const file=path.join(folder,'rollout-original-'+id+'.jsonl'),second=path.join(folder,'rollout-second-'+id+'.jsonl');
  const meta=JSON.stringify({type:'session_meta',payload:{id,cwd}})+'\\n';
  assert.equal(T.MAX_TRANSCRIPT_HEADER_BYTES,1024*1024);
  assert.equal(T.findTranscript(id,cwd,home),null);
  assert.equal(T.findTranscript('../invalid',cwd,home),false);
  fs.writeFileSync(file,meta);
  assert.equal(T.findTranscript(id,cwd,home),file);
  assert.equal(T.verifyTranscript(id,cwd,home),true);
  assert.equal(T.findTranscript(id,path.join(root,'other'),home),null);
  process.env.CODEX_HOME=home;
  assert.equal(T.findTranscript(id,cwd),file);
  process.env.CODEX_HOME=path.join(root,'missing');
  assert.equal(T.findTranscript(id,cwd),null);
  fs.writeFileSync(second,meta);
  assert.equal(T.findTranscript(id,cwd,home),null);
  assert.equal(T.verifyTranscript(id,cwd,home),false);
  for(const name of ['./src/sessions/saved-role-session.cjs','./src/common.cjs','./src/manager.cjs','./src/runner.cjs','./src/state-repository.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'discovery loaded '+name);
  const saved=require('./src/sessions/saved-role-session.cjs');
  for(const key of ['findTranscript','verifyTranscript','MAX_TRANSCRIPT_HEADER_BYTES'])assert.equal(saved[key],T[key]);
  for(const k of ['archive','candidate','key','launchArgs'])assert.equal(T[k],undefined);
 }finally{
  const actual=fs.realpathSync.native(root);
  if(path.dirname(actual)===fs.realpathSync.native(os.tmpdir())&&/^mv-transcript-boundary-[A-Za-z0-9]{6}$/.test(path.basename(actual)))fs.rmSync(actual,{recursive:true,force:true});
 }
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
