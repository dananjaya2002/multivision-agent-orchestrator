'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-saved-role-'));
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(tmp,'data');process.env.CODEX_HOME=path.join(tmp,'codex');
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../examples/organization.example.json'),'utf8'));
fixture.projects=[{key:'sample-site',label:'Sample Site',path:path.join(tmp,'project')}];
process.env.HSO_CONFIG=path.join(tmp,'config.json');fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(fixture));
const saved=require('../src/sessions/saved-role-session.cjs'),c=require('../src/common.cjs'),r=require('../src/runner.cjs');
const id='12345678-1234-1234-1234-123456789abc',sid='saved_role_owner_12345',cwd=path.join(tmp,'project');fs.mkdirSync(cwd);
const directory=path.join(process.env.CODEX_HOME,'sessions','2026','01','01');fs.mkdirSync(directory,{recursive:true});
const file=path.join(directory,`rollout-old-${id}.jsonl`);
fs.writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id,cwd}})+'\n');
function owner(){return {id:sid,tag:c.sessionTag(sid),projectKey:'sample-site',status:'active',tasks:[],workers:{},ceo:null};}
test('saved context is scoped to owner, role, checkout, project and launch settings',()=>{
 const s=owner(),rec={role:'engineer',cwd,codexSessionId:id,sessionContextKey:saved.key('engineer',cwd,s.projectKey)};
 assert.equal(saved.archive(s,rec),true);assert.equal(saved.candidate(s,'engineer',cwd),id);
 assert.equal(s.savedRoleSessions[rec.sessionContextKey].harness,'codex');
 delete s.savedRoleSessions[rec.sessionContextKey].harness; // legacy archive still resumes exactly
 assert.equal(saved.candidate(s,'engineer',cwd),id);
 s.savedRoleSessions[rec.sessionContextKey].harness='other';
 assert.throws(()=>saved.candidate(s,'engineer',cwd),/ownership/);
 s.savedRoleSessions[rec.sessionContextKey].harness='codex';
 assert.equal(saved.candidate(s,'qa',cwd),null);assert.equal(saved.candidate(s,'engineer',path.join(tmp,'other')),null);
 assert.equal(saved.candidate({...s,projectKey:'mail'},'engineer',cwd),null);
 assert.throws(()=>saved.candidate({...s,id:'another_owner_1234'},'engineer',cwd),/ownership/);
 const key=Object.keys(s.savedRoleSessions)[0];s.savedRoleSessions[key].id='missing';
 assert.throws(()=>saved.candidate(s,'engineer',cwd),/missing or ambiguous/);
 assert.equal(saved.verifyTranscript(id,path.join(tmp,'other')),false);
 assert.equal(saved.verifyTranscript('../invalid',cwd),false);
});
test('new custom instructions are separate from core, appear once and invalidate saved context',()=>{
 const file=process.env.HSO_CONFIG,original=fs.readFileSync(file,'utf8'),s=owner(),role='engineer';
 const core=c.roleInstructionParts(role).coreInstructions,oldKey=saved.key(role,cwd,s.projectKey);
 assert.equal(saved.archive(s,{role,cwd,codexSessionId:id,sessionContextKey:oldKey}),true);
 try{
  const cfg=JSON.parse(original),agent=cfg.agents.find(a=>a.role===role),guidance='Use a unique short summary.\nPrefer examples.';
  agent.guidance=guidance;fs.writeFileSync(file,JSON.stringify(cfg));
  assert.deepEqual(c.roleInstructionParts(role),{coreInstructions:core,guidance});
  assert.equal(c.roleText(role),core+'\n\nOwner instructions within the approved role and task scope:\n'+guidance);
  assert.notEqual(saved.key(role,cwd,s.projectKey),oldKey);
  assert.equal(saved.candidate(s,role,cwd),null);
 }finally{fs.writeFileSync(file,original);}
 assert.equal(saved.candidate(s,role,cwd),id);
});

test('native launch uses an exact UUID and retains configured role options',()=>{
 const args=saved.launchArgs('engineer',id);assert.equal(args[0],'--');
 assert.equal(args[args.indexOf('resume')+1],id);assert.ok(!args.includes('--last'));
 assert.deepEqual(args.slice(1,args.indexOf('resume')),c.modelArgs('engineer').slice(1));
});
test('returning role starts with resume and fresh acknowledgment in a new owned pane',async()=>{
 const s=owner();s.ceo={role:'ceo',name:r.agentName(s,'ceo'),cwd,paneId:'old:p1',workspaceId:'old',phase:'exited'};
 saved.archive(s,{role:'ceo',cwd,codexSessionId:id,sessionContextKey:saved.key('ceo',cwd,s.projectKey)});
 await c.withState(st=>{st.sessions={[sid]:s};});
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({agents:[],panes:[],workspaces:[],calls:[]}));
 const rec=await r.ensureAgent(sid,'ceo',cwd);
 assert.equal(rec.codexSessionId,id);assert.equal(rec.resumeSessionId,id);assert.equal(rec.initialized,true);assert.equal(rec.harness,'codex');
 const calls=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE)).calls;
 assert.ok(calls.some(x=>x[0]==='agent'&&x[1]==='start'&&x.includes('resume')&&x.includes(id)));
 const greeting=calls.find(x=>x[1]==='prompt')[3];assert.match(greeting,/Previous assignments are historical/);
 assert.notEqual(rec.paneId,'old:p1');
});

test('specialist launch uses a consistent workspace sandbox for QA test writing',()=>{
 const readKey=saved.key('engineer',cwd,'sample-site','read-only');
 const writeKey=saved.key('engineer',cwd,'sample-site','workspace-write');
 assert.notEqual(readKey,writeKey);
 const replaced=path.join(tmp,'same-path-new-directory');
 fs.mkdirSync(replaced);
 const oldKey=saved.key('engineer',replaced,'sample-site','workspace-write');
 fs.renameSync(replaced,replaced+'-old');
 fs.mkdirSync(replaced);
 assert.notEqual(saved.key('engineer',replaced,'sample-site','workspace-write'),oldKey);
 const writeArgs=saved.launchArgs('qa',null,'workspace-write');
 assert.deepEqual(writeArgs.slice(-2),['--sandbox','workspace-write']);
 const resumed=saved.launchArgs('qa',id,'workspace-write');
 assert.ok(resumed.indexOf('--sandbox')<resumed.indexOf('resume'));
});
